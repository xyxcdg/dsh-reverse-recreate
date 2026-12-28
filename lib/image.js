/**
 * image.js — 图片全方位取证（零依赖 ESM）
 *
 * 回答「这张图的一切可测事实」：
 *  - 技术：宽高 / 像素格式 / 色彩空间 / 位深 / 文件大小 / 是否带 alpha
 *  - 色彩：RGB 均值、主色板（量化统计 top-N + 占比）、亮度直方图 16 档、
 *          饱和度/对比度/色温(R/B)/色调(G/平均)、纯黑纯白占比
 *  - 质感：锐度（梯度）、噪声（高频残差）、边缘密度、块效应（8×8 边界跳变）
 *  - 构图：九宫格亮度分布、中心/四角亮度差（暗角）、水平/垂直对称度
 *  - 指纹：aHash / dHash / pHash（DCT 低频）——用于去重、溯源、找同源
 *  - EXIF：能读到的相机/软件/时间戳（ffprobe tags）
 *
 * 纪律：只报可测数字，不做「好看/难看」这类主观评价；缺工具时降级并写 notes。
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { bins } from './framescan.js';

function round(v, d) { const p = Math.pow(10, d == null ? 4 : d); return Math.round(v * p) / p; }
function clamp(v, lo, hi) { return v < lo ? lo : v > hi ? hi : v; }
function mean(a) { if (!a || !a.length) return 0; let s = 0; for (const x of a) s += x; return s / a.length; }

/* ------------------------------------------------------------ 元数据 */

function probeImage(ffprobe, file) {
  const r = spawnSync(ffprobe, [
    '-v', 'error', '-show_format', '-show_streams', '-of', 'json', file,
  ], { timeout: 60000, maxBuffer: 16 * 1024 * 1024, windowsHide: true, encoding: 'utf8' });
  if (!r || r.status !== 0) return { ok: false, note: 'ffprobe 读取失败：' + String((r && r.stderr) || '').slice(-200) };
  let j;
  try { j = JSON.parse(r.stdout); } catch { return { ok: false, note: 'ffprobe JSON 解析失败' }; }
  const v = (j.streams || []).find((s) => s.codec_type === 'video');
  if (!v) return { ok: false, note: '该文件没有可解码的图像流' };
  const fmt = j.format || {};
  return {
    ok: true,
    width: v.width,
    height: v.height,
    pixFmt: v.pix_fmt || null,
    colorSpace: v.color_space || null,
    colorRange: v.color_range || null,
    bitDepth: /p10|p12|p16|10le|12le|16le/.test(v.pix_fmt || '') ? 10 : 8,
    hasAlpha: /a$/.test(v.pix_fmt || '') || /a/.test((v.pix_fmt || '').replace(/^(yuv|rgb|gbr)/, '')),
    codec: v.codec_name,
    sizeBytes: Number(fmt.size) || 0,
    formatName: fmt.format_name || '',
    tags: Object.assign({}, fmt.tags || {}, v.tags || {}),
  };
}

/* ---------------------------------------------------------- 解码缩略 */

function decodeRgb(ffmpeg, file, w, h) {
  const r = spawnSync(ffmpeg, [
    '-hide_banner', '-nostats', '-i', file,
    '-vf', `scale=${w}:${h}:flags=area`, '-frames:v', '1',
    '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-',
  ], { timeout: 120000, maxBuffer: 64 * 1024 * 1024, windowsHide: true });
  const buf = r && r.stdout;
  if (!buf || buf.length < w * h * 3) return null;
  return buf;
}

/* ------------------------------------------------------------ 指标 */

function analyzeRgb(buf, W, H) {
  const np = W * H;
  const lum = new Float32Array(np);
  let sr = 0, sg = 0, sb = 0, sl = 0, sSat = 0, black = 0, white = 0;
  const hist = new Array(16).fill(0);
  const q = new Map(); // 量化主色：每通道 5bit

  for (let i = 0; i < np; i++) {
    const R = buf[i * 3], G = buf[i * 3 + 1], B = buf[i * 3 + 2];
    const L = 0.299 * R + 0.587 * G + 0.114 * B;
    lum[i] = L;
    sr += R; sg += G; sb += B; sl += L;
    const mx = Math.max(R, G, B), mn = Math.min(R, G, B);
    sSat += mx === 0 ? 0 : (mx - mn) / mx;
    if (L < 8) black++;
    if (L > 247) white++;
    hist[clamp(Math.floor(L / 16), 0, 15)]++;
    const key = ((R >> 3) << 10) | ((G >> 3) << 5) | (B >> 3);
    const cur = q.get(key) || { n: 0, r: 0, g: 0, b: 0 };
    cur.n++; cur.r += R; cur.g += G; cur.b += B;
    q.set(key, cur);
  }

  const mu = sl / np;
  let varSum = 0;
  for (let i = 0; i < np; i++) { const d = lum[i] - mu; varSum += d * d; }

  // 梯度（锐度）+ 块效应（8×8 边界与内部梯度比）
  let grad = 0, edge = 0;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W - 1; x++) {
      const d = Math.abs(lum[y * W + x + 1] - lum[y * W + x]);
      grad += d;
      if (d > 24) edge++;
    }
  }
  for (let y = 0; y < H - 1; y++) {
    for (let x = 0; x < W; x++) grad += Math.abs(lum[(y + 1) * W + x] - lum[y * W + x]);
  }
  let boundary = 0, interior = 0, bN = 0, iN = 0;
  for (let x = 8; x < W; x += 8) {
    for (let y = 0; y < H; y++) { boundary += Math.abs(lum[y * W + x] - lum[y * W + x - 1]); bN++; }
  }
  for (let y = 8; y < H; y += 8) {
    for (let x = 0; x < W; x++) { boundary += Math.abs(lum[y * W + x] - lum[(y - 1) * W + x]); bN++; }
  }
  for (let y = 0; y < H; y++) {
    for (let x = 1; x < W; x++) {
      if (x % 8 === 0) continue;
      interior += Math.abs(lum[y * W + x] - lum[y * W + x - 1]); iN++;
    }
  }
  const blockiness = (bN && iN) ? (boundary / bN) / Math.max(interior / iN, 1e-6) : 1;

  // 噪声：与 3×3 均值差的平均（高频残差）
  let noise = 0, nN = 0;
  for (let y = 1; y < H - 1; y++) {
    for (let x = 1; x < W - 1; x++) {
      let s = 0;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) s += lum[(y + dy) * W + (x + dx)];
      noise += Math.abs(lum[y * W + x] - s / 9); nN++;
    }
  }

  // 九宫格亮度
  const grid = [];
  for (let gy = 0; gy < 3; gy++) {
    const row = [];
    for (let gx = 0; gx < 3; gx++) {
      let s = 0, n = 0;
      const x0 = Math.floor((gx * W) / 3), x1 = Math.floor(((gx + 1) * W) / 3);
      const y0 = Math.floor((gy * H) / 3), y1 = Math.floor(((gy + 1) * H) / 3);
      for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) { s += lum[y * W + x]; n++; }
      row.push(round(s / Math.max(n, 1), 2));
    }
    grid.push(row);
  }
  // 暗角：中心 1/3 区域 vs 四角
  const cx0 = Math.floor(W / 3), cx1 = Math.floor((2 * W) / 3);
  const cy0 = Math.floor(H / 3), cy1 = Math.floor((2 * H) / 3);
  let cs = 0, cn = 0;
  for (let y = cy0; y < cy1; y++) for (let x = cx0; x < cx1; x++) { cs += lum[y * W + x]; cn++; }
  const cornerR = Math.max(1, Math.floor(W / 8)), cornerC = Math.max(1, Math.floor(H / 8));
  let ks = 0, kn = 0;
  for (let y = 0; y < cornerC; y++) for (let x = 0; x < cornerR; x++) {
    ks += lum[y * W + x] + lum[y * W + (W - 1 - x)] + lum[(H - 1 - y) * W + x] + lum[(H - 1 - y) * W + (W - 1 - x)];
    kn += 4;
  }
  const center = cs / Math.max(cn, 1), corner = ks / Math.max(kn, 1);
  const vignette = corner > 1 ? round(center / corner, 3) : 1;

  // 水平/垂直对称度（镜像差）
  let hd = 0, vd = 0;
  for (let y = 0; y < H; y++) for (let x = 0; x < Math.floor(W / 2); x++) hd += Math.abs(lum[y * W + x] - lum[y * W + (W - 1 - x)]);
  for (let y = 0; y < Math.floor(H / 2); y++) for (let x = 0; x < W; x++) vd += Math.abs(lum[y * W + x] - lum[(H - 1 - y) * W + x]);
  const symH = round(1 - (hd / (H * Math.floor(W / 2))) / 255, 3);
  const symV = round(1 - (vd / (W * Math.floor(H / 2))) / 255, 3);

  const palette = [...q.values()]
    .sort((a, b) => b.n - a.n).slice(0, 8)
    .map((c) => {
      const r = Math.round(c.r / c.n), g = Math.round(c.g / c.n), b = Math.round(c.b / c.n);
      return { hex: '#' + [r, g, b].map((x) => clamp(x, 0, 255).toString(16).padStart(2, '0')).join(''), share: round(c.n / np, 4), r, g, b };
    });

  return {
    avgRgb: [round(sr / np, 2), round(sg / np, 2), round(sb / np, 2)],
    luminance: round(mu / 255, 4),
    saturation: round(sSat / np, 4),
    contrast: round(Math.sqrt(varSum / np) / 255, 4),
    colorTemp: round((sr / np) / Math.max(sb / np, 1), 4),
    tint: round((sg / np) / Math.max((sr / np + sb / np) / 2, 1), 4),
    sharpness: round(grad / (W * H * 2) / 255, 5),
    edgeDensity: round(edge / (W * H), 4),
    noise: round(noise / Math.max(nN, 1) / 255, 5),
    blockiness: round(blockiness, 4),
    blackRatio: round(black / np, 4),
    whiteRatio: round(white / np, 4),
    histogram: hist.map((n) => round(n / np, 4)),
    grid,
    vignette,
    symmetry: { horizontal: symH, vertical: symV },
    palette,
  };
}

/* ------------------------------------------------------------ 指纹 */

function grayOf(buf, W, H) {
  const g = new Float32Array(W * H);
  for (let i = 0; i < W * H; i++) g[i] = 0.299 * buf[i * 3] + 0.587 * buf[i * 3 + 1] + 0.114 * buf[i * 3 + 2];
  return g;
}

// 32×32 灰度：aHash/dHash/pHash 共用
export function fingerprint(buf, W, H) {
  const S = 32;
  const small = new Float32Array(S * S);
  for (let y = 0; y < S; y++) {
    for (let x = 0; x < S; x++) {
      const x0 = Math.floor((x * W) / S), x1 = Math.max(x0 + 1, Math.floor(((x + 1) * W) / S));
      const y0 = Math.floor((y * H) / S), y1 = Math.max(y0 + 1, Math.floor(((y + 1) * H) / S));
      let s = 0, n = 0;
      for (let yy = y0; yy < y1; yy++) for (let xx = x0; xx < x1; xx++) {
        const i = (yy * W + xx) * 3;
        s += 0.299 * buf[i] + 0.587 * buf[i + 1] + 0.114 * buf[i + 2]; n++;
      }
      small[y * S + x] = s / Math.max(n, 1);
    }
  }
  const mu = mean(small);
  // 8×8 降采样灰度：aHash / dHash 用 64 位级（与 pHash 同量级，才可比对）
  const G8 = 8;
  const g8 = new Float32Array(G8 * G8);
  for (let y = 0; y < G8; y++) {
    for (let x = 0; x < G8; x++) {
      let s = 0, n = 0;
      for (let yy = Math.floor((y * S) / G8); yy < Math.floor(((y + 1) * S) / G8); yy++) {
        for (let xx = Math.floor((x * S) / G8); xx < Math.floor(((x + 1) * S) / G8); xx++) { s += small[yy * S + xx]; n++; }
      }
      g8[y * G8 + x] = s / Math.max(n, 1);
    }
  }
  const mu8 = mean(g8);
  // aHash（64 位）
  let aBits = '';
  for (let i = 0; i < G8 * G8; i++) aBits += g8[i] > mu8 ? '1' : '0';
  // dHash（8 行 × 7 个水平相邻 = 56 位）
  let dBits = '';
  for (let y = 0; y < G8; y++) for (let x = 0; x < G8 - 1; x++) dBits += g8[y * G8 + x] > g8[y * G8 + x + 1] ? '1' : '0';
  // pHash：2D DCT 取左上 8×8（去掉 DC 后与中位数比）
  const N = S;
  const cos = [];
  for (let u = 0; u < 8; u++) {
    const arr = new Float32Array(N);
    for (let x = 0; x < N; x++) arr[x] = Math.cos(((2 * x + 1) * u * Math.PI) / (2 * N));
    cos.push(arr);
  }
  const dct = [];
  for (let u = 0; u < 8; u++) {
    for (let v = 0; v < 8; v++) {
      let s = 0;
      for (let y = 0; y < N; y++) {
        const cy = cos[v][y];
        if (cy === 0) continue;
        let rowSum = 0;
        for (let x = 0; x < N; x++) rowSum += small[y * N + x] * cos[u][x];
        s += rowSum * cy;
      }
      dct.push(s);
    }
  }
  const rest = dct.slice(1).sort((a, b) => a - b);
  const med = rest[Math.floor(rest.length / 2)] || 0;
  let pBits = '';
  for (let i = 0; i < dct.length; i++) pBits += (i === 0 ? true : dct[i] > med) ? '1' : '0';

  const hex = (bits) => {
    let h = '';
    for (let i = 0; i < bits.length; i += 4) h += parseInt(bits.slice(i, i + 4).padEnd(4, '0'), 2).toString(16);
    return h;
  };
  return { aHash: hex(aBits), dHash: hex(dBits), pHash: hex(pBits) };
}

export function hammingHex(a, b) {
  if (!a || !b || a.length !== b.length) return 999;
  let d = 0;
  for (let i = 0; i < a.length; i++) {
    let x = parseInt(a[i], 16) ^ parseInt(b[i], 16);
    while (x) { d += x & 1; x >>= 1; }
  }
  return d;
}

/* ------------------------------------------------------------ 主入口 */

export function imageScan(file, opts = {}) {
  const notes = [];
  const issues = [];
  const { ffmpeg, ffprobe } = bins();
  if (!ffprobe) return { ok: false, note: '未找到 ffprobe：无法读取图片。' };
  const meta = probeImage(ffprobe, file);
  if (!meta.ok) return { ok: false, note: meta.note };

  let metrics = null, hashes = null;
  if (!ffmpeg) {
    notes.push('未找到 ffmpeg：像素级指标与指纹全部跳过，只给元数据。');
  } else {
    const MAX = Number(opts.size) || 256;
    const ar = meta.width / meta.height;
    let W = Math.min(MAX, meta.width), H = Math.round(W / ar);
    if (H > MAX) { H = MAX; W = Math.round(H * ar); }
    W = Math.max(2, W); H = Math.max(2, H);
    const buf = decodeRgb(ffmpeg, file, W, H);
    if (!buf) {
      notes.push('像素解码失败（编码可能不受支持）。');
    } else {
      try { metrics = analyzeRgb(buf, W, H); } catch (e) { notes.push('指标计算失败：' + ((e && e.message) || e)); }
      try { hashes = fingerprint(buf, W, H); } catch (e) { notes.push('指纹计算失败：' + ((e && e.message) || e)); }
      metrics && (metrics.sampledAt = W + '×' + H);
    }
  }

  if (metrics) {
    if (metrics.blockiness > 1.45) issues.push(`块效应比 ${metrics.blockiness}（偏高：可能是微信/QQ 转发压缩图或强 JPEG 压缩）。`);
    if (metrics.whiteRatio > 0.35) issues.push(`纯白占比 ${(metrics.whiteRatio * 100).toFixed(1)}%（大片白底：可能是截图/长图/公众号图）。`);
    if (metrics.blackRatio > 0.4) issues.push(`纯黑占比 ${(metrics.blackRatio * 100).toFixed(1)}%（大面积纯黑：可能是黑边或夜戏截图）。`);
    if (metrics.vignette < 0.75) issues.push(`中心/四角亮度比 ${metrics.vignette}（明显暗角，可能加了暗角效果）。`);
    if (metrics.noise > 0.02) issues.push(`噪声 ${metrics.noise}（偏高：高 ISO 拍摄或后期加噪）。`);
    if (metrics.saturation < 0.06) issues.push(`饱和度 ${metrics.saturation}（接近灰阶：可能是黑白/低饱和调色）。`);
  }

  // EXIF 摘要
  const exif = {};
  for (const k of Object.keys(meta.tags || {})) {
    const kk = k.toLowerCase();
    if (/make|model|software|datetime|artist|copyright|comment|creation|encoder|handler/i.test(kk)) exif[k] = meta.tags[k];
  }

  return {
    ok: true,
    file,
    meta: {
      width: meta.width, height: meta.height,
      aspect: round(meta.width / meta.height, 3),
      megapixels: round((meta.width * meta.height) / 1e6, 2),
      codec: meta.codec, pixFmt: meta.pixFmt, bitDepth: meta.bitDepth, hasAlpha: meta.hasAlpha,
      colorSpace: meta.colorSpace, colorRange: meta.colorRange,
      sizeBytes: meta.sizeBytes, formatName: meta.formatName,
    },
    metrics,
    hashes,
    exif,
    issues,
    notes,
  };
}

function fmtBytes(n) {
  if (!n) return '0';
  if (n < 1024) return n + ' B';
  if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB';
  return (n / 1024 / 1024).toFixed(2) + ' MB';
}

export function renderImageScan(r) {
  if (!r || !r.ok) return `图片取证未完成：${(r && r.note) || '未知原因'}`;
  const m = r.meta, k = r.metrics || {}, L = [];
  L.push(`🖼 图片取证：${String(r.file).split(/[\\/]/).pop()}`);
  L.push('');
  L.push('—— 技术规格 ——');
  L.push(`${m.width}×${m.height}（${m.aspect}:1，${m.megapixels}MP）　${m.codec} / ${m.pixFmt} / ${m.bitDepth}bit${m.hasAlpha ? ' / 带 alpha' : ''}`);
  L.push(`色彩空间 ${m.colorSpace || '—'}　范围 ${m.colorRange || '—'}　大小 ${fmtBytes(m.sizeBytes)}　封装 ${m.formatName}`);
  if (r.exif && Object.keys(r.exif).length) {
    L.push('EXIF：' + Object.entries(r.exif).map(([a, b]) => a + '=' + b).join('　'));
  }
  if (!r.metrics) {
    L.push('', '（像素级指标缺失）');
    if (r.notes && r.notes.length) L.push(...r.notes.map((n) => '- ' + n));
    return L.join('\n');
  }
  L.push('');
  L.push('—— 色彩 ——');
  L.push(`RGB 均值 ${k.avgRgb.join(' / ')}　主色 ${(k.palette && k.palette[0] && k.palette[0].hex) || '—'}`);
  L.push(`亮度 ${k.luminance}　饱和 ${k.saturation}　对比 ${k.contrast}　色温(R/B) ${k.colorTemp}　色调(G/均) ${k.tint}`);
  L.push(`纯黑 ${(k.blackRatio * 100).toFixed(2)}%　纯白 ${(k.whiteRatio * 100).toFixed(2)}%　暗角比 ${k.vignette}`);
  if (k.palette && k.palette.length) {
    L.push('主色板：' + k.palette.map((p) => `${p.hex}(${Math.round(p.share * 1000) / 10}%)`).join(' '));
  }
  L.push('亮度直方图(16档)：' + k.histogram.map((x) => Math.round(x * 100)).join(' '));
  L.push('');
  L.push('—— 质感 ——');
  L.push(`锐度 ${k.sharpness}　边缘密度 ${(k.edgeDensity * 100).toFixed(2)}%　噪声 ${k.noise}　块效应 ${k.blockiness}`);
  L.push('');
  L.push('—— 构图 ——');
  L.push(`九宫格亮度（左→右，上→下）：`);
  for (const row of k.grid) L.push('  ' + row.map((x) => x.toFixed(1).padStart(6)).join(''));
  L.push(`对称度：水平 ${k.symmetry.horizontal}　垂直 ${k.symmetry.vertical}　采样 ${k.sampledAt}`);
  if (r.hashes) {
    L.push('');
    L.push('—— 指纹（用于去重/找同源）——');
    L.push(`pHash ${r.hashes.pHash}`);
    L.push(`dHash ${r.hashes.dHash}`);
    L.push(`aHash ${r.hashes.aHash}`);
  }
  if (r.issues && r.issues.length) {
    L.push('', '—— 机械判据提示 ——');
    for (const s of r.issues) L.push('- ' + s);
  }
  if (r.notes && r.notes.length) {
    L.push('', '—— 降级说明 ——');
    for (const s of r.notes) L.push('- ' + s);
  }
  return L.join('\n');
}

/* -------------------------------------------------- 图片库：建档/比对 */

const LIB_DIR = new URL('../state/', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');

function libFile() {
  const dir = decodeURIComponent(LIB_DIR).replace(/\/$/, '');
  return { dir, file: dir + '/images.json' };
}

export function ensureImageLib() {
  const { dir, file } = libFile();
  try { fs.mkdirSync(dir, { recursive: true }); } catch { /* ignore */ }
  if (!fs.existsSync(file)) { try { fs.writeFileSync(file, '[]', 'utf8'); } catch { /* ignore */ } }
  return file;
}

export function listImages() {
  try {
    const f = ensureImageLib();
    return JSON.parse(fs.readFileSync(f, 'utf8'));
  } catch { return []; }
}

export function enrollImage(file, meta) {
  const f = ensureImageLib();
  const scan = imageScan(file, { size: 256 });
  if (!scan.ok) return { ok: false, note: scan.note };
  const lib = listImages();
  const id = 'img' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
  const rec = {
    id,
    path: file,
    title: (meta && meta.title) || String(file).split(/[\\/]/).pop(),
    work: (meta && meta.work) || null,
    version: (meta && meta.version) || null,
    note: (meta && meta.note) || null,
    width: scan.meta.width, height: scan.meta.height,
    hashes: scan.hashes,
    enrolledAt: new Date().toISOString(),
  };
  lib.push(rec);
  try { fs.writeFileSync(f, JSON.stringify(lib, null, 2), 'utf8'); } catch (e) { return { ok: false, note: String(e && e.message || e) }; }
  return { ok: true, id, record: rec, path: f };
}

export function traceImage(file, opts = {}) {
  const scan = imageScan(file, { size: 256 });
  if (!scan.ok) return scan;
  const lib = listImages();
  const th = Number(opts.threshold) || 12;
  const hits = [];
  for (const rec of lib) {
    if (!rec.hashes || !scan.hashes) continue;
    const dP = hammingHex(scan.hashes.pHash, rec.hashes.pHash);
    const dD = hammingHex(scan.hashes.dHash, rec.hashes.dHash);
    const best = Math.min(dP, dD);
    if (best <= th) hits.push({ id: rec.id, title: rec.title, work: rec.work, version: rec.version, path: rec.path, pHashDist: dP, dHashDist: dD, confidence: round(clamp(1 - best / 64, 0, 1), 3) });
  }
  hits.sort((a, b) => b.confidence - a.confidence);
  return {
    ok: true,
    file,
    kind: 'image',
    scan,
    hits,
    librarySize: lib.length,
    notes: lib.length ? [] : ['图片库为空：先用 rr_image op=enroll 把已知出处的图片建档，之后即可比对同源。'],
  };
}

export function renderImageTrace(r) {
  if (!r || !r.ok) return `图片溯源未完成：${(r && r.note) || '未知'}`;
  const L = [`🔎 图片溯源：${String(r.file).split(/[\\/]/).pop()}`, '', `图片库 ${r.librarySize} 条`];
  if (r.hits && r.hits.length) {
    L.push('', '—— 命中 ——');
    for (const h of r.hits) {
      L.push(`· ${h.title}${h.work ? '（' + h.work + '）' : ''}${h.version ? ' ' + h.version : ''}　置信度 ${Math.round(h.confidence * 1000) / 10}%　pHash差 ${h.pHashDist} / dHash差 ${h.dHashDist}`);
      L.push(`  ${h.path}`);
    }
  } else {
    L.push('', '未命中图片库（换算出的指纹如下，可用于外部比对或人工核对）：');
    if (r.scan && r.scan.hashes) {
      L.push(`pHash ${r.scan.hashes.pHash}`);
      L.push(`dHash ${r.scan.hashes.dHash}`);
    }
  }
  if (r.notes && r.notes.length) { L.push('', ...r.notes.map((n) => '- ' + n)); }
  return L.join('\n');
}

export default { imageScan, renderImageScan, traceImage, renderImageTrace, enrollImage, listImages, hammingHex };
