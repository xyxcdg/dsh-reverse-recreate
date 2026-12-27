/**
 * framescan.js — 帧级深层取证层（零依赖 ESM）
 *
 * 回答「最细微的变化」：
 *  - 精确到帧的剪辑点（ffmpeg scene detect → 帧号 + 时间码 + 切点类型）
 *  - 每个镜头的帧数 / 秒数 / 起止时间码 / 时长差（帧级，不是秒级）
 *  - 每镜头色彩档案：RGB 均值、亮度、饱和度、对比度、色温(R/B)、锐度
 *  - 逐帧运动曲线（帧间差分），用来区分「硬切」与「镜头内运动」
 *  - 亮度 / 色彩随时间弧线（判断调色是否分段）
 *
 * 设计纪律：零 npm 依赖、不 import 其它 lib；外部工具缺失时优雅降级，结论写 notes。
 */
import { spawnSync } from 'node:child_process';

const FFMPEG_PATHS = [
  'C:\\Tools\\ffmpeg\\bin\\ffmpeg.exe',
  'C:/Tools/ffmpeg/bin/ffmpeg.exe',
  'C:/ffmpeg/bin/ffmpeg.exe',
  'C:/Program Files/ffmpeg/bin/ffmpeg.exe',
  'D:/Tools/ffmpeg/bin/ffmpeg.exe',
];
const FFPROBE_PATHS = FFMPEG_PATHS.map((p) => p.replace(/ffmpeg(\.exe)?$/i, 'ffprobe$1'));

// 采样预算：逐帧指标默认最多取 6000 帧（64x36 rgb24 ≈ 41MB），控制内存与耗时
const TARGET_SAMPLES = 6000;
const SW = 64;
const SH = 36;

const _bin = { ffmpeg: undefined, ffprobe: undefined };

function resolveBin(name, extra) {
  const cands = [name + '.exe', name].concat(extra || []);
  for (const c of cands) {
    try {
      const r = spawnSync(c, ['-version'], { timeout: 8000, windowsHide: true, encoding: 'utf8' });
      if (r && r.status === 0) return c;
    } catch { /* 试下一个 */ }
  }
  return null;
}

export function bins() {
  if (_bin.ffmpeg === undefined) _bin.ffmpeg = resolveBin('ffmpeg', FFMPEG_PATHS);
  if (_bin.ffprobe === undefined) _bin.ffprobe = resolveBin('ffprobe', FFPROBE_PATHS);
  return { ffmpeg: _bin.ffmpeg, ffprobe: _bin.ffprobe };
}

/* ------------------------------------------------------------------ 小工具 */

function clamp(v, lo, hi) { return v < lo ? lo : v > hi ? hi : v; }
function round(v, d) { const p = Math.pow(10, d == null ? 3 : d); return Math.round(v * p) / p; }
function mean(a) { if (!a || !a.length) return 0; let s = 0; for (const x of a) s += x; return s / a.length; }
function median(a) {
  if (!a || !a.length) return 0;
  const b = a.slice().sort((x, y) => x - y);
  const m = b.length >> 1;
  return b.length % 2 ? b[m] : (b[m - 1] + b[m]) / 2;
}
function mad(a, mu) {
  if (!a || !a.length) return 0;
  const m = mu == null ? median(a) : mu;
  return median(a.map((x) => Math.abs(x - m)));
}

function parseFps(s) {
  const t = String(s == null ? '' : s);
  if (t.includes('/')) {
    const [a, b] = t.split('/').map(Number);
    if (b) return { num: a, den: b, fps: a / b };
    return { num: a, den: 1, fps: a };
  }
  const v = Number(t);
  return isFinite(v) && v > 0 ? { num: v, den: 1, fps: v } : { num: 0, den: 1, fps: 0 };
}

// 帧号 → 时间码 HH:MM:SS:FF（用整数帧号换算，避免浮点误差）
export function frameToTC(frame, fps, fpsInt) {
  const fi = Math.max(0, Math.round(fpsInt || fps || 25));
  const f = Math.max(0, Math.round(frame));
  const totalSec = Math.floor(f / fi);
  const ff = f % fi;
  const hh = Math.floor(totalSec / 3600);
  const mm = Math.floor((totalSec % 3600) / 60);
  const ss = totalSec % 60;
  const p2 = (n) => String(n).padStart(2, '0');
  return `${p2(hh)}:${p2(mm)}:${p2(ss)}:${p2(ff)}`;
}

/* -------------------------------------------------------------- 元数据 */

function probeMeta(ffprobe, file) {
  const r = spawnSync(ffprobe, [
    '-v', 'error', '-show_format', '-show_streams', '-of', 'json', file,
  ], { timeout: 60000, maxBuffer: 16 * 1024 * 1024, windowsHide: true, encoding: 'utf8' });
  if (!r || r.status !== 0) {
    return { ok: false, note: String((r && r.stderr) || 'ffprobe 执行失败').split('\n').slice(-3).join(' ').trim() };
  }
  let j;
  try { j = JSON.parse(r.stdout); } catch { return { ok: false, note: 'ffprobe JSON 解析失败' }; }
  const streams = j.streams || [];
  const fmt = j.format || {};
  const v = streams.find((s) => s.codec_type === 'video' && !(s.disposition && s.disposition.attached_pic));
  const a = streams.find((s) => s.codec_type === 'audio');
  if (!v) return { ok: false, note: '没有视频流（该文件不含画面）' };

  const fr = parseFps(v.r_frame_rate || v.avg_frame_rate);
  const durationSec = Number(fmt.duration) || Number(v.duration) || 0;
  const nbFrames = Number(v.nb_frames) || (durationSec && fr.fps ? Math.round(durationSec * fr.fps) : 0);
  const sar = v.sample_aspect_ratio && v.sample_aspect_ratio !== '0:1' ? v.sample_aspect_ratio : null;

  return {
    ok: true,
    durationSec: round(durationSec, 4),
    sizeBytes: Number(fmt.size) || 0,
    bitRate: Number(fmt.bit_rate) || (v.bit_rate ? Number(v.bit_rate) : 0),
    formatName: fmt.format_name || '',
    video: {
      codec: v.codec_name,
      profile: v.profile || null,
      level: v.level != null ? v.level : null,
      width: v.width,
      height: v.height,
      sar,
      pixFmt: v.pix_fmt || null,
      colorSpace: v.color_space || null,
      colorTransfer: v.color_transfer || null,
      colorPrimaries: v.color_primaries || null,
      colorRange: v.color_range || null,
      fpsNum: fr.num,
      fpsDen: fr.den,
      fps: round(fr.fps, 4),
      nbFrames,
    },
    audio: a ? {
      codec: a.codec_name,
      sampleRate: Number(a.sample_rate) || 0,
      channels: a.channels || 0,
      channelLayout: a.channel_layout || null,
      bitRate: a.bit_rate ? Number(a.bit_rate) : null,
      durationSec: Number(a.duration) || null,
    } : null,
  };
}

/* -------------------------------------------------- 精确切点（scene detect） */

/**
 * 用 ffmpeg 的 scene 分数找切点，解析 showinfo 拿到 pts_time 与帧号。
 * 返回 [{ sec, frame, sceneScore }]，按时间升序。
 */
function detectCuts(ffmpeg, file, threshold, durationSec, fps) {
  const vf = `select='gt(scene,${threshold})',showinfo`;
  const r = spawnSync(ffmpeg, [
    '-hide_banner', '-nostats', '-i', file,
    '-vf', vf, '-an', '-sn', '-f', 'null', '-',
  ], { timeout: 600000, maxBuffer: 64 * 1024 * 1024, windowsHide: true, encoding: 'utf8' });

  const stderr = (r && r.stderr) || '';
  const out = [];
  // showinfo 行样例： [Parsed_showinfo_1 @ ...] n:  42 pts: 1260000 pts_time:4.2 ...
  const re = /n:\s*(\d+)[^\n]*?pts_time:([0-9]+(?:\.[0-9]+)?)/g;
  let m;
  while ((m = re.exec(stderr)) !== null) {
    const sec = Number(m[2]);
    if (!isFinite(sec)) continue;
    out.push({ sec, n: Number(m[1]) });
  }
  // 有些 ffmpeg 版本 showinfo 的 n 是「已选出的帧序号」而非源帧号，所以帧号一律用时间反算
  const fpsSafe = fps > 0 ? fps : 25;
  const uniq = [];
  for (const c of out) {
    const frame = Math.round(c.sec * fpsSafe);
    if (uniq.length && frame - uniq[uniq.length - 1].frame <= 1) continue; // 去重（相邻 1 帧内视为同一切点）
    uniq.push({ sec: round(c.sec, 4), frame });
  }
  if (!uniq.length && durationSec > 0) return [];
  return uniq;
}

/* ------------------------------------------------- 逐帧指标（色彩/运动/锐度） */

/**
 * 抽降采样帧 → 逐帧指标。返回 { fpsSample, step, frames:[...], motion:[...] }
 * 每帧：{ t, lum, sat, r, g, b, contrast, sharp }
 */
function scanFrames(ffmpeg, file, durationSec, fps) {
  const totalFrames = Math.max(1, Math.round(durationSec * fps));
  const step = Math.max(1, Math.ceil(totalFrames / TARGET_SAMPLES));
  const fpsSample = fps / step;

  const r = spawnSync(ffmpeg, [
    '-hide_banner', '-nostats', '-i', file,
    '-vf', `fps=${round(fpsSample, 6)},scale=${SW}:${SH}:flags=area`,
    '-an', '-sn', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-',
  ], { timeout: 600000, maxBuffer: 512 * 1024 * 1024, windowsHide: true });

  const buf = r && r.stdout;
  if (!buf || !buf.length) return { ok: false, note: 'ffmpeg 抽帧无输出', fpsSample, step, frames: [], motion: [] };

  const FS = SW * SH * 3;
  const n = Math.floor(buf.length / FS);
  const frames = [];
  let prevLum = null;

  for (let f = 0; f < n; f++) {
    const base = f * FS;
    let sr = 0, sg = 0, sb = 0, sl = 0, sSat = 0;
    const lums = new Float32Array(SW * SH);
    let grad = 0;
    for (let y = 0; y < SH; y++) {
      for (let x = 0; x < SW; x++) {
        const i = base + (y * SW + x) * 3;
        const R = buf[i], G = buf[i + 1], B = buf[i + 2];
        const L = 0.299 * R + 0.587 * G + 0.114 * B;
        lums[y * SW + x] = L;
        sr += R; sg += G; sb += B; sl += L;
        const mx = Math.max(R, G, B), mn = Math.min(R, G, B);
        sSat += mx === 0 ? 0 : (mx - mn) / mx;
      }
    }
    // 锐度：水平/垂直梯度均值
    for (let y = 0; y < SH; y++) {
      for (let x = 0; x < SW - 1; x++) grad += Math.abs(lums[y * SW + x + 1] - lums[y * SW + x]);
    }
    for (let y = 0; y < SH - 1; y++) {
      for (let x = 0; x < SW; x++) grad += Math.abs(lums[(y + 1) * SW + x] - lums[y * SW + x]);
    }
    const np = SW * SH;
    const mu = sl / np;
    let varSum = 0;
    for (let i = 0; i < np; i++) { const d = lums[i] - mu; varSum += d * d; }

    let motion = 0;
    if (prevLum) {
      let s = 0;
      for (let i = 0; i < np; i++) s += Math.abs(lums[i] - prevLum[i]);
      motion = s / np;
    }

    frames.push({
      t: round(f / fpsSample, 4),
      lum: round(mu / 255, 4),
      sat: round(sSat / np, 4),
      r: Math.round(sr / np),
      g: Math.round(sg / np),
      b: Math.round(sb / np),
      contrast: round(Math.sqrt(varSum / np) / 255, 4),
      sharp: round((grad / (SW * SH * 2)) / 255, 4),
      motion: round(motion / 255, 4),
    });
    prevLum = lums;
  }

  return { ok: true, fpsSample: round(fpsSample, 4), step, frames };
}

/* ------------------------------------------------------------------ 主入口 */

/**
 * frameScan(file, opts) -> 深度取证结果
 * opts: { sensitive:boolean, maxCuts:number, withFrames:boolean }
 */
export function frameScan(file, opts = {}) {
  const notes = [];
  const { ffmpeg, ffprobe } = bins();
  if (!ffprobe) return { ok: false, note: '未找到 ffprobe：无法读取视频。请安装 ffmpeg 并加入 PATH（或放到 C:/Tools/ffmpeg/bin）。' };

  const meta = probeMeta(ffprobe, file);
  if (!meta.ok) return { ok: false, note: '无法解析该文件：' + (meta.note || '未知') };

  const fps = meta.video.fps || 25;
  const fpsInt = Math.round(fps) || 25;
  const durationSec = meta.durationSec;
  const fpsNum = meta.video.fpsNum || fps;
  const fpsDen = meta.video.fpsDen || 1;
  let totalFrames = meta.video.nbFrames;
  if (!totalFrames) totalFrames = Math.round(durationSec * fps / (fpsDen || 1) * (fpsDen || 1));
  if (!totalFrames) totalFrames = Math.round(durationSec * fps);

  // 1) 切点：默认用较敏感阈值抓「细微切换」，用户要更狠可加 sensitive
  const th = opts.sensitive ? 0.06 : 0.12;
  let cuts = [];
  if (!ffmpeg) {
    notes.push('未找到 ffmpeg：切点/逐帧指标/运动曲线全部跳过，只给元数据。');
  } else {
    try { cuts = detectCuts(ffmpeg, file, th, durationSec, fps); }
    catch (e) { notes.push('切点检测失败：' + ((e && e.message) || e)); }
  }
  const maxCuts = Number(opts.maxCuts) || 2000;
  if (cuts.length > maxCuts) {
    notes.push(`切点数 ${cuts.length} 超过上限 ${maxCuts}，已截断（可用 maxCuts 提高）。`);
    cuts = cuts.slice(0, maxCuts);
  }

  // 2) 逐帧指标
  let scan = { ok: false, frames: [], motion: [], fpsSample: fps, step: 1 };
  if (ffmpeg) {
    try { scan = scanFrames(ffmpeg, file, durationSec, fps); }
    catch (e) { notes.push('逐帧采样失败：' + ((e && e.message) || e)); }
    if (!scan.ok) notes.push('逐帧指标未取到：' + (scan.note || '未知'));
  }
  const frames = scan.frames || [];

  // 3) 组装镜头表（帧级）
  const bounds = [{ sec: 0, frame: 0 }].concat(cuts).concat([{ sec: durationSec, frame: Math.round(durationSec * fps) }]);
  const shots = [];
  for (let i = 1; i < bounds.length; i++) {
    const s = bounds[i - 1], e = bounds[i];
    if (e.frame <= s.frame) continue;
    shots.push({
      index: shots.length,
      startFrame: s.frame,
      endFrame: e.frame - 1,
      durFrames: e.frame - s.frame,
      startSec: round(s.sec, 4),
      endSec: round(e.sec, 4),
      durSec: round((e.frame - s.frame) / fps, 4),
      // 毫秒级（与秒并存）：帧号决定真实切点，ms 是给人看的读数
      startMs: Math.round(s.sec * 1000),
      endMs: Math.round(e.sec * 1000),
      durMs: Math.round(((e.frame - s.frame) / fps) * 1000),
      startTC: frameToTC(s.frame, fps, fpsInt),
      endTC: frameToTC(e.frame, fps, fpsInt),
      cutType: i === 1 ? 'first' : null,
    });
  }
  // 切点类型判定：看切点前后 2 帧的亮度/色彩跳变幅度
  for (let i = 1; i < shots.length; i++) {
    const prev = shots[i - 1], cur = shots[i];
    const a = sampleAt(frames, prev.endSec, scan.fpsSample);
    const b = sampleAt(frames, cur.startSec, scan.fpsSample);
    if (!a || !b) { cur.cutType = 'cut'; continue; }
    const dL = Math.abs(a.lum - b.lum);
    const dC = (Math.abs(a.r - b.r) + Math.abs(a.g - b.g) + Math.abs(a.b - b.b)) / (3 * 255);
    if (dC > 0.35 || dL > 0.45) cur.cutType = 'hard-cut';
    else if (dC > 0.12 || dL > 0.15) cur.cutType = 'cut';
    else cur.cutType = 'soft-cut';
  }

  // 4) 每镜头色彩/运动聚合
  for (const sh of shots) {
    const seg = frames.filter((f) => f.t >= sh.startSec && f.t < sh.endSec + 1e-6);
    if (!seg.length) { sh.color = null; sh.motionAvg = null; sh.sharpAvg = null; continue; }
    const avg = (k) => round(mean(seg.map((f) => f[k])), 4);
    const r = avg('r'), g = avg('g'), b = avg('b');
    sh.color = {
      r, g, b,
      hex: '#' + [r, g, b].map((x) => clamp(Math.round(x), 0, 255).toString(16).padStart(2, '0')).join(''),
      brightness: avg('lum'),
      saturation: avg('sat'),
      contrast: avg('contrast'),
      colorTemp: round(r / Math.max(b, 1), 3),
      tint: round(g / Math.max((r + b) / 2, 1), 3),
    };
    sh.motionAvg = avg('motion');
    sh.sharpAvg = avg('sharp');
    // 镜头内运动峰值位置（用于看动作点在镜头的哪儿）
    let peak = seg[0], peakV = -1;
    for (const f of seg) { if (f.motion > peakV) { peakV = f.motion; peak = f; } }
    sh.motionPeak = { t: peak.t, v: round(peakV, 4), relPos: round((peak.t - sh.startSec) / Math.max(sh.durSec, 1e-6), 3) };
  }

  // 5) 汇总
  const durs = shots.map((s) => s.durFrames);
  const summary = {
    shotCount: shots.length,
    totalFrames,
    fps: round(fps, 4),
    fpsNum, fpsDen,
    durationSec,
    avgDurFrames: round(mean(durs), 2),
    medianDurFrames: median(durs),
    minDurFrames: durs.length ? Math.min(...durs) : 0,
    maxDurFrames: durs.length ? Math.max(...durs) : 0,
    avgDurSec: round(mean(durs) / fps, 3),
    medianDurSec: round(median(durs) / fps, 3),
    cutRatePerMin: durationSec > 0 ? round(cuts.length / (durationSec / 60), 2) : 0,
    cutTypes: shots.reduce((acc, s) => { if (s.cutType) acc[s.cutType] = (acc[s.cutType] || 0) + 1; return acc; }, {}),
    shortShotRatio: durs.length ? round(durs.filter((d) => d < fps).length / durs.length, 3) : 0,
    veryShortShotCount: durs.filter((d) => d <= 2).length,
    // 毫秒级汇总：最短/中位/最长镜头（ms），以及相邻镜头时长差最大的「最突兀切换」
    minDurMs: durs.length ? Math.round((Math.min(...durs) / fps) * 1000) : 0,
    medianDurMs: Math.round((median(durs) / fps) * 1000),
    maxDurMs: durs.length ? Math.round((Math.max(...durs) / fps) * 1000) : 0,
  };

  // 6) 曲线（降采样到 100 点，方便看调色/节奏弧线）
  const curve = (key) => downsample(frames.map((f) => ({ t: f.t, v: f[key] })), 100);
  const brightnessCurve = curve('lum');
  const saturationCurve = curve('sat');
  const motionCurve = curve('motion');
  const colorArc = buildColorArc(frames, durationSec, 10);

  // 7) 调色分段检测：把影片均分 10 段，看色温/饱和是否突变（说明有多段调色）
  const gradeSegments = detectGradeSegments(frames, durationSec);

  // 8) 问题清单（机械判据，不作主观评价）
  const issues = [];
  if (!cuts.length && durationSec > 3) issues.push('全片未检测到切点：可能是一镜到底，或阈值过高（可加 sensitive 重扫）。');
  if (summary.veryShortShotCount > 0) {
    issues.push(`${summary.veryShortShotCount} 个镜头 ≤2 帧（可能是闪白/闪切/压缩伪影引起的误判）。`);
  }
  if (frames.length && mean(frames.map((f) => f.motion)) > 0.12) {
    issues.push('全片平均帧间差分偏高：可能存在大量运动/抖动/噪点（也可能是压缩质量差）。');
  }

  return {
    ok: true,
    file,
    meta: {
      durationSec: round(durationSec, 4),
      sizeBytes: meta.sizeBytes,
      bitRate: meta.bitRate,
      formatName: meta.formatName,
      video: meta.video,
      audio: meta.audio,
    },
    summary,
    shots,
    cuts: cuts.map((c) => Object.assign({}, c, { ms: Math.round((c.sec || 0) * 1000) })),
    curves: { brightness: brightnessCurve, saturation: saturationCurve, motion: motionCurve },
    colorArc,
    gradeSegments,
    issues,
    notes,
  };
}

/* ------------------------------------------------------------------ 辅助 */

function sampleAt(frames, t, fpsSample) {
  if (!frames.length) return null;
  const idx = Math.round(t * fpsSample);
  if (idx < 0 || idx >= frames.length) return frames[frames.length - 1];
  return frames[idx];
}

function downsample(arr, n) {
  if (!arr.length) return [];
  if (arr.length <= n) return arr;
  const out = [];
  const bucket = arr.length / n;
  for (let i = 0; i < n; i++) {
    const a = Math.floor(i * bucket), b = Math.floor((i + 1) * bucket);
    const part = arr.slice(a, Math.max(b, a + 1));
    out.push({ t: round(mean(part.map((x) => x.t)), 2), v: round(mean(part.map((x) => x.v)), 4) });
  }
  return out;
}

function buildColorArc(frames, durationSec, segs) {
  if (!frames.length || durationSec <= 0) return [];
  const out = [];
  for (let i = 0; i < segs; i++) {
    const t0 = (durationSec * i) / segs, t1 = (durationSec * (i + 1)) / segs;
    const part = frames.filter((f) => f.t >= t0 && f.t < t1);
    if (!part.length) { out.push(null); continue; }
    const r = Math.round(mean(part.map((f) => f.r)));
    const g = Math.round(mean(part.map((f) => f.g)));
    const b = Math.round(mean(part.map((f) => f.b)));
    out.push({
      startSec: round(t0, 2), endSec: round(t1, 2),
      r, g, b,
      hex: '#' + [r, g, b].map((x) => clamp(x, 0, 255).toString(16).padStart(2, '0')).join(''),
      brightness: round(mean(part.map((f) => f.lum)), 4),
      saturation: round(mean(part.map((f) => f.sat)), 4),
      colorTemp: round(r / Math.max(b, 1), 3),
    });
  }
  return out;
}

// 把影片按时间均分，检测相邻段的色温/饱和度是否发生跳变 → 提示「可能是分段调色」
function detectGradeSegments(frames, durationSec) {
  if (!frames.length || durationSec <= 0) return { segments: [], jumps: [] };
  const n = 12;
  const segs = [];
  for (let i = 0; i < n; i++) {
    const t0 = (durationSec * i) / n, t1 = (durationSec * (i + 1)) / n;
    const part = frames.filter((f) => f.t >= t0 && f.t < t1);
    if (!part.length) continue;
    segs.push({
      startSec: round(t0, 2), endSec: round(t1, 2),
      brightness: round(mean(part.map((f) => f.lum)), 4),
      saturation: round(mean(part.map((f) => f.sat)), 4),
      colorTemp: round(mean(part.map((f) => f.r)) / Math.max(mean(part.map((f) => f.b)), 1), 3),
    });
  }
  const jumps = [];
  for (let i = 1; i < segs.length; i++) {
    const db = Math.abs(segs[i].brightness - segs[i - 1].brightness);
    const ds = Math.abs(segs[i].saturation - segs[i - 1].saturation);
    const dt = Math.abs(segs[i].colorTemp - segs[i - 1].colorTemp);
    if (db > 0.12 || ds > 0.12 || dt > 0.12) {
      jumps.push({
        atSec: segs[i].startSec,
        dBrightness: round(db, 4), dSaturation: round(ds, 4), dColorTemp: round(dt, 4),
        note: '该处调色可能发生分段切换',
      });
    }
  }
  return { segments: segs, jumps };
}

/* --------------------------------------------------- 渲染成可读文本（工具层） */

export function renderFrameScan(r, opts = {}) {
  if (!r || !r.ok) return `帧级取证未完成：${(r && r.note) || '无法读取该文件'}`;
  const s = r.summary;
  const m = r.meta;
  const base = String(r.file).split(/[\\/]/).pop();
  const maxShots = Number(opts.maxShots) || 80;
  const L = [];

  L.push(`🔬 帧级深度取证：${base}`);
  L.push('');
  L.push('—— 技术规格 ——');
  const v = m.video || {};
  L.push(`画面：${v.width}×${v.height}　编码 ${v.codec}${v.profile ? ' / ' + v.profile : ''}${v.level ? ' / L' + v.level : ''}　像素 ${v.pixFmt || '?'}`);
  L.push(`帧率：${v.fps} fps（${v.fpsNum}/${v.fpsDen}）　总帧数 ${s.totalFrames}　时长 ${m.durationSec}s`);
  if (v.colorSpace || v.colorPrimaries || v.colorTransfer) {
    L.push(`色彩：空间 ${v.colorSpace || '?'}　传输 ${v.colorTransfer || '?'}　原色 ${v.colorPrimaries || '?'}　范围 ${v.colorRange || '?'}`);
  }
  if (m.audio) L.push(`音频：${m.audio.codec} ${m.audio.sampleRate}Hz ${m.audio.channels}ch（${m.audio.channelLayout || '—'}）`);
  L.push(`码率：${Math.round((m.bitRate || 0) / 1000)} kbps　封装 ${m.formatName}`);
  L.push('');

  L.push('—— 剪辑结构（帧级 + 毫秒）——');
  L.push(`镜头数 ${s.shotCount}　平均 ${s.avgDurFrames} 帧（${s.avgDurSec}s）　中位 ${s.medianDurFrames} 帧`);
  L.push(`最短 ${s.minDurFrames} 帧　最长 ${s.maxDurFrames} 帧　切点密度 ${s.cutRatePerMin} 切/分`);
  if (s.minDurMs != null) {
    L.push(`毫秒级：最短 ${s.minDurMs}ms　中位 ${s.medianDurMs}ms　最长 ${s.maxDurMs}ms　总长 ${Math.round((m.durationSec || 0) * 1000)}ms`);
  }
  L.push(`短镜（<1s）占比 ${Math.round(s.shortShotRatio * 100)}%　≤2帧镜头 ${s.veryShortShotCount} 个`);
  L.push(`切点类型：${JSON.stringify(s.cutTypes)}`);
  L.push('');

  if (r.shots && r.shots.length) {
    L.push(`—— 镜头表（前 ${Math.min(maxShots, r.shots.length)} / 共 ${r.shots.length}）——`);
    L.push('镜号　起时间码→止时间码　帧数　毫秒区间　类型　主色　亮度/饱和/对比　色温　运动');
    for (const sh of r.shots.slice(0, maxShots)) {
      const c = sh.color || {};
      L.push(
        `${String(sh.index + 1).padStart(3, '0')}　${sh.startTC}→${sh.endTC}　${sh.durFrames}f　` +
        `${sh.startMs != null ? sh.startMs : Math.round(sh.startSec * 1000)}–${sh.endMs != null ? sh.endMs : Math.round(sh.endSec * 1000)}ms（${Math.round(sh.durSec * 1000)}ms）　${sh.cutType || '-'}　` +
        `${c.hex || '—'}　${c.brightness != null ? c.brightness : '—'}/${c.saturation != null ? c.saturation : '—'}/${c.contrast != null ? c.contrast : '—'}　` +
        `${c.colorTemp != null ? c.colorTemp : '—'}　${sh.motionAvg != null ? sh.motionAvg : '—'}`
      );
    }
    if (r.shots.length > maxShots) L.push(`…（其余 ${r.shots.length - maxShots} 个镜头见 JSON 结果）`);
    L.push('');
  }

  if (r.colorArc && r.colorArc.length) {
    L.push('—— 色彩弧（按时间等分 10 段）——');
    for (const seg of r.colorArc) {
      if (!seg) continue;
      L.push(`${seg.startSec}s–${seg.endSec}s　${seg.hex}　亮度 ${seg.brightness}　饱和 ${seg.saturation}　色温 ${seg.colorTemp}`);
    }
    L.push('');
  }

  if (r.gradeSegments && r.gradeSegments.jumps && r.gradeSegments.jumps.length) {
    L.push('—— 调色分段预警 ——');
    for (const j of r.gradeSegments.jumps) {
      L.push(`· ${j.atSec}s 处：Δ亮度 ${j.dBrightness}　Δ饱和 ${j.dSaturation}　Δ色温 ${j.dColorTemp}（${j.note}）`);
    }
    L.push('');
  }

  if (r.curves && r.curves.brightness) {
    L.push('—— 亮度曲线（100 点，0-1）——');
    L.push(r.curves.brightness.map((p) => p.v).join(' '));
    L.push('—— 运动曲线（100 点，0-1，帧间差分）——');
    L.push(r.curves.motion.map((p) => p.v).join(' '));
    L.push('');
  }

  if (r.issues && r.issues.length) {
    L.push('—— 机械判据提示 ——');
    for (const x of r.issues) L.push('- ' + x);
    L.push('');
  }
  if (r.notes && r.notes.length) {
    L.push('—— 降级说明 ——');
    for (const x of r.notes) L.push('- ' + x);
  }
  return L.join('\n');
}

export default { frameScan, renderFrameScan, frameToTC, bins };
