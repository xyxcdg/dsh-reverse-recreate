/**
 * 逆向复刻工坊 · 素材溯源（provenance）——零依赖 ESM
 *
 * 给一段媒体文件，回答「这是什么素材、对应参考的哪个片段/时间码、哪个版本」。
 *
 * 两条腿：
 *   1) 音频 —— Shazam 式「频谱星座图指纹」（FFT 取峰值 → 峰值对哈希 → 时间偏移投票）。
 *      命中本地参考库 → 给出曲名/来源 + 在参考里的时间偏移与片段区间。
 *      没有参考库或无命中时：如实给出「未能确认真实曲名」+ 可测声学特征（时长/BPM/调性/能量弧），
 *      并给补齐路径（rr_trace op=enroll 建参考库，或配 RR_TRACE_URL 在线识别钩子）。
 *   2) 视频 —— 1fps 灰度缩略帧 dHash 序列：差分突变切场景，每场景存 dHash 签名；
 *      命中本地视频参考库（影视/动漫/游戏CG 的片段签名）→ 给出作品/版本 + 片段区间。
 *
 * 纯本地、零 npm 依赖（只 ffmpeg/ffprobe + Node 内置）。真正的商业曲库识别需参考指纹库
 * 或在线服务（ACRCloud/AudD 之类），本模块把在线识别做成可选钩子，绝不假装离线能认出任意歌曲。
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const REF_DIR = path.join(ROOT, 'state', 'refs');

const FFMPEG_PATHS = [
  'C\\:\\\\Tools\\\\ffmpeg\\\\bin\\\\ffmpeg.exe',
  'C:/Tools/ffmpeg/bin/ffmpeg.exe',
  'C:/ffmpeg/bin/ffmpeg.exe',
  'C:/Program Files/ffmpeg/bin/ffmpeg.exe',
];
const FFPROBE_PATHS = FFMPEG_PATHS.map((p) => p.replace(/ffmpeg(\.exe)?$/i, 'ffprobe$1'));

const SR = 11025;            // 音频指纹采样率
const FFT_N = 1024;          // 窗长
const HOP = 512;             // 帧移
const DEFAULT_MAX_SECONDS = 240; // 指纹默认最多分析前 240s（控制耗时与内存）

/* ------------------------------------------------------------------ 工具 */
function resolveBin(name, extra) {
  const cands = [name, ...(extra || [])];
  for (const c of cands) {
    try {
      const r = spawnSync(c, ['-version'], { stdio: 'ignore', timeout: 8000, windowsHide: true });
      if (r.status === 0) return c;
    } catch { /* try next */ }
  }
  for (const p of (extra || [])) { try { if (fs.existsSync(p)) return p; } catch { /* ignore */ } }
  return null;
}
const FFMPEG = resolveBin('ffmpeg', FFMPEG_PATHS);
const FFPROBE = resolveBin('ffprobe', FFPROBE_PATHS);

function clamp(x, a, b) { return Math.max(a, Math.min(b, x)); }
function round(x, n) { const m = Math.pow(10, n == null ? 2 : n); return Math.round(x * m) / m; }
function fmtTime(sec) {
  if (sec == null || !isFinite(sec)) return '?';
  sec = Math.max(0, sec);
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
  const ss = s.toFixed(1).padStart(4, '0');
  return (h > 0 ? `${h}:` : '') + String(m).padStart(2, '0') + ':' + ss;
}
function nowIso() { return new Date().toISOString(); }

/* ---------------------------------------------------------------- 探测 */
function probe(file) {
  if (!FFPROBE) return { ok: false, note: '未找到 ffprobe' };
  let r;
  try {
    r = spawnSync(FFPROBE, ['-v', 'error', '-show_format', '-show_streams', '-of', 'json', file], { encoding: 'utf8', timeout: 60000, windowsHide: true, maxBuffer: 16 * 1024 * 1024 });
  } catch (e) { return { ok: false, note: 'ffprobe 调用失败: ' + (e && e.message || e) }; }
  if (r.status !== 0) return { ok: false, note: 'ffprobe 非零退出: ' + String(r.stderr || '').slice(0, 300) };
  let j;
  try { j = JSON.parse(r.stdout || '{}'); } catch (e) { return { ok: false, note: 'ffprobe 输出解析失败' }; }
  const streams = j.streams || [];
  const v = streams.find((s) => s.codec_type === 'video' && !(s.disposition && s.disposition.attached_pic));
  const a = streams.find((s) => s.codec_type === 'audio');
  const fmt = j.format || {};
  const durationSec = Number(fmt.duration) || (v && Number(v.duration)) || (a && Number(a.duration)) || 0;
  return {
    ok: true,
    path: file,
    durationSec,
    sizeBytes: Number(fmt.size) || null,
    bitRate: fmt.bit_rate ? Number(fmt.bit_rate) : null,
    formatName: fmt.format_name || null,
    hasVideo: !!v,
    hasAudio: !!a,
    video: v ? { codec: v.codec_name, width: v.width, height: v.height, fps: v.r_frame_rate, durationSec: Number(v.duration) || null } : null,
    audio: a ? { codec: a.codec_name, sampleRate: Number(a.sample_rate) || null, channels: a.channels || null, durationSec: Number(a.duration) || null } : null,
  };
}

/* ------------------------------------------------------------------ FFT */
function hann(n) {
  const w = new Float32Array(n);
  for (let i = 0; i < n; i++) w[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (n - 1));
  return w;
}
function fftMag(re, im, n) {
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) { const tr = re[i]; re[i] = re[j]; re[j] = tr; const ti = im[i]; im[i] = im[j]; im[j] = ti; }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len, wr = Math.cos(ang), wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cr = 1, ci = 0;
      const half = len >> 1;
      for (let k = 0; k < half; k++) {
        const ur = re[i + k], ui = im[i + k];
        const xr = re[i + k + half], xi = im[i + k + half];
        const vr = xr * cr - xi * ci, vi = xr * ci + xi * cr;
        re[i + k] = ur + vr; im[i + k] = ui + vi;
        re[i + k + half] = ur - vr; im[i + k + half] = ui - vi;
        const tcr = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = tcr;
      }
    }
  }
  const mag = new Float32Array(n >> 1);
  for (let i = 0; i < (n >> 1); i++) mag[i] = Math.hypot(re[i], im[i]);
  return mag;
}

/* ------------------------------------------------- 音频指纹（星座图） */
function decodeAudio(file, maxSeconds) {
  if (!FFMPEG) return { ok: false, note: '未找到 ffmpeg' };
  const secs = clamp(maxSeconds || DEFAULT_MAX_SECONDS, 5, 1800);
  const args = ['-v', 'error', '-i', file, '-vn', '-ac', '1', '-ar', String(SR), '-t', String(secs), '-f', 's16le', '-'];
  let r;
  try {
    r = spawnSync(FFMPEG, args, { timeout: 180000, windowsHide: true, maxBuffer: 256 * 1024 * 1024 });
  } catch (e) { return { ok: false, note: 'ffmpeg 解码失败: ' + (e && e.message || e) }; }
  if (r.status !== 0 || !r.stdout || !r.stdout.length) return { ok: false, note: 'ffmpeg 解码无输出' };
  const buf = r.stdout;
  const n = Math.floor(buf.length / 2);
  const f = new Float32Array(n);
  for (let i = 0; i < n; i++) f[i] = buf.readInt16LE(i * 2) / 32768;
  return { ok: true, samples: f, sr: SR, seconds: n / SR };
}

function buildFingerprint(samples) {
  const win = hann(FFT_N);
  const frameCount = Math.max(0, Math.floor((samples.length - FFT_N) / HOP) + 1);
  const re = new Float32Array(FFT_N), im = new Float32Array(FFT_N);
  const lo = Math.max(1, Math.floor((300 * FFT_N) / SR));
  const hi = Math.min((FFT_N >> 1) - 1, Math.ceil((5000 * FFT_N) / SR));
  const peaksByFrame = [];
  const frameEnergy = new Float32Array(frameCount);
  const chroma = new Float64Array(12);

  for (let fi = 0; fi < frameCount; fi++) {
    const off = fi * HOP;
    let e = 0;
    for (let i = 0; i < FFT_N; i++) { const s = samples[off + i] || 0; re[i] = s * win[i]; im[i] = 0; e += s * s; }
    frameEnergy[fi] = e;
    const mag = fftMag(re, im, FFT_N);
    const cand = [];
    for (let k = lo; k <= hi; k++) {
      if (mag[k] > mag[k - 1] && mag[k] >= mag[k + 1] && mag[k] > 1e-4) cand.push([k, mag[k]]);
    }
    cand.sort((a, b) => b[1] - a[1]);
    const chosen = [];
    for (const c of cand) {
      if (chosen.length >= 6) break;
      if (chosen.every((x) => Math.abs(x[0] - c[0]) > 2)) chosen.push(c);
    }
    peaksByFrame.push(chosen.map((c) => c[0]));
    // 粗 chroma
    for (const c of cand.slice(0, 12)) {
      const freq = (c[0] * SR) / FFT_N;
      if (freq < 55 || freq > 2100) continue;
      const pc = ((Math.round(12 * Math.log2(freq / 440)) % 12) + 12) % 12;
      chroma[pc] += c[1];
    }
  }

  // 峰值对 → 哈希 [anchorTimeSec, hash32]
  const hashes = [];
  for (let fi = 0; fi < peaksByFrame.length; fi++) {
    const anchor = peaksByFrame[fi];
    if (!anchor.length) continue;
    for (let dt = 1; dt <= 48 && fi + dt < peaksByFrame.length; dt++) {
      const tgt = peaksByFrame[fi + dt];
      if (!tgt.length) continue;
      for (let a = 0; a < anchor.length; a++) {
        let used = 0;
        for (let b = 0; b < tgt.length && used < 3; b++) {
          const h = ((anchor[a] & 0x3ff) | ((tgt[b] & 0x3ff) << 10) | ((dt & 0x3ff) << 20)) >>> 0;
          hashes.push([Math.round((fi * HOP) / SR * 100) / 100, h]);
          used++;
        }
      }
    }
  }

  // BPM：谱通量自相关
  const onset = new Float32Array(frameCount);
  for (let i = 1; i < frameCount; i++) onset[i] = Math.max(0, frameEnergy[i] - frameEnergy[i - 1]);
  const fps = SR / HOP; // 帧/秒
  let bestBpm = 0, bestScore = 0;
  for (let bpm = 60; bpm <= 180; bpm += 1) {
    const lag = Math.round((fps * 60) / bpm);
    if (lag < 1 || lag >= frameCount) continue;
    let s = 0;
    for (let i = lag; i < frameCount; i++) s += onset[i] * onset[i - lag];
    if (s > bestScore) { bestScore = s; bestBpm = bpm; }
  }

  // 能量弧（20 段）
  const arc = [];
  const seg = Math.max(1, Math.floor(frameCount / 20));
  let gmax = 1e-9;
  for (let i = 0; i < 20; i++) {
    let s = 0, c = 0;
    for (let k = i * seg; k < (i + 1) * seg && k < frameCount; k++) { s += frameEnergy[k]; c++; }
    const v = c ? s / c : 0; arc.push(v); if (v > gmax) gmax = v;
  }
  for (let i = 0; i < arc.length; i++) arc[i] = round(arc[i] / gmax, 3);

  return {
    hashes,
    hashCount: hashes.length,
    frameCount,
    bpm: bestBpm || null,
    chroma: Array.from(chroma).map((x) => round(x, 3)),
    key: estimateKey(chroma),
    energyArc: arc,
    durationSec: round(samples.length / SR, 2),
  };
}

const MAJOR = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
const MINOR = [6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];
const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
function estimateKey(chroma) {
  const tot = chroma.reduce((a, b) => a + b, 0);
  if (!tot) return null;
  const norm = chroma.map((x) => x / tot);
  let best = { key: null, score: -Infinity };
  for (let r = 0; r < 12; r++) {
    let majS = 0, minS = 0;
    for (let i = 0; i < 12; i++) { const c = norm[(i + r) % 12]; majS += c * MAJOR[i]; minS += c * MINOR[i]; }
    if (majS > best.score) best = { key: NOTE_NAMES[r] + ' 大调', score: majS };
    if (minS > best.score) best = { key: NOTE_NAMES[r] + ' 小调', score: minS };
  }
  return best.key;
}

/* --------------------------------------------------- 指纹匹配（投票） */
function matchHashes(queryHashes, refHashes) {
  const map = new Map();
  for (const [t, h] of refHashes) {
    let arr = map.get(h);
    if (!arr) { arr = []; map.set(h, arr); }
    arr.push(t);
  }
  const votes = new Map(); // deltaKept*100 -> count
  let matched = 0;
  for (const [tq, h] of queryHashes) {
    const arr = map.get(h);
    if (!arr) continue;
    matched++;
    for (const tr of arr) {
      const d = Math.round((tr - tq) * 10) / 10; // 0.1s 粒度
      votes.set(d, (votes.get(d) || 0) + 1);
    }
  }
  let bestDelta = 0, bestCount = 0;
  for (const [d, c] of votes) if (c > bestCount) { bestCount = c; bestDelta = d; }
  const ratio = queryHashes.length ? bestCount / queryHashes.length : 0;
  const confidence = clamp(ratio / 0.20, 0, 1); // 20% 对齐即满分
  return { score: bestCount, matchedRaw: matched, offsetSec: bestDelta, queryHashes: queryHashes.length, ratio: round(ratio, 4), confidence: round(confidence, 3) };
}

/* ------------------------------------------------------ 视频场景签名 */
function extractVideoSignatures(file, maxSeconds) {
  if (!FFMPEG) return { ok: false, note: '未找到 ffmpeg' };
  const secs = clamp(maxSeconds || DEFAULT_MAX_SECONDS, 5, 1800);
  const args = ['-v', 'error', '-i', file, '-t', String(secs), '-vf', 'fps=1,scale=32:32:flags=area,format=gray', '-f', 'rawvideo', '-'];
  let r;
  try {
    r = spawnSync(FFMPEG, args, { timeout: 180000, windowsHide: true, maxBuffer: 128 * 1024 * 1024 });
  } catch (e) { return { ok: false, note: 'ffmpeg 抽帧失败: ' + (e && e.message || e) }; }
  if (r.status !== 0 || !r.stdout || !r.stdout.length) return { ok: false, note: 'ffmpeg 抽帧无输出' };
  const buf = r.stdout;
  const FSIZE = 32 * 32; // 1024 字节/帧（Y 灰）
  const nFrames = Math.floor(buf.length / FSIZE);
  const frames = [];
  for (let f = 0; f < nFrames; f++) {
    const base = f * FSIZE;
    // 9x8 平均池化
    const small = new Float32Array(9 * 8);
    for (let y = 0; y < 8; y++) {
      for (let x = 0; x < 9; x++) {
        let s = 0, c = 0;
        const x0 = Math.floor((x * 32) / 9), x1 = Math.floor(((x + 1) * 32) / 9);
        const y0 = Math.floor((y * 32) / 8), y1 = Math.floor(((y + 1) * 32) / 8);
        for (let yy = y0; yy < y1; yy++) for (let xx = x0; xx < x1; xx++) { s += buf[base + yy * 32 + xx]; c++; }
        small[y * 9 + x] = c ? s / c : 0;
      }
    }
    // dHash 64bit
    let hash = 0n;
    let mean = 0;
    for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) {
      const bit = small[y * 9 + x] > small[y * 9 + x + 1] ? 1n : 0n;
      hash = (hash << 1n) | bit;
    }
    for (let i = 0; i < small.length; i++) mean += small[i];
    mean /= small.length;
    frames.push({ t: f, hash, mean: round(mean, 1) });
  }
  // 差分突变切场景
  const scenes = [];
  let segStart = 0;
  const jump = (a, b) => { let x = a ^ b, c = 0; while (x) { c += Number(x & 1n); x >>= 1n; } return c; };
  for (let i = 1; i < frames.length; i++) {
    const d = jump(frames[i - 1].hash, frames[i].hash);
    const brightJump = Math.abs(frames[i].mean - frames[i - 1].mean);
    if (d >= 20 || brightJump >= 40) { scenes.push({ start: segStart, end: frames[i].t }); segStart = frames[i].t; }
  }
  if (frames.length) scenes.push({ start: segStart, end: frames[frames.length - 1].t + 1 });
  // 每场景取中位帧签名
  const withSig = scenes.map((s, idx) => {
    const midT = Math.min(frames.length - 1, Math.floor((s.start + s.end) / 2));
    const fr = frames[midT] || frames[0] || { hash: 0n, mean: 0 };
    return { index: idx, start: s.start, end: s.end, durationSec: s.end - s.start, hashHex: fr.hash.toString(16).padStart(16, '0'), mean: fr.mean };
  });
  return { ok: true, sceneCount: withSig.length, scenes: withSig, sampledFrames: frames.length, sampledSeconds: nFrames };
}

function hexToBig(h) { try { return BigInt('0x' + h); } catch { return 0n; } }
function hammingHex(a, b) { let x = hexToBig(a) ^ hexToBig(b), c = 0; while (x) { c += Number(x & 1n); x >>= 1n; } return c; }

/* ---------------------------------------------------------- 参考库 */
function ensureRefDir() { try { fs.mkdirSync(REF_DIR, { recursive: true }); } catch { /* ignore */ } }
function refFiles() {
  try { return fs.readdirSync(REF_DIR).filter((n) => n.endsWith('.json')); } catch { return []; }
}
function loadRef(name) { try { return JSON.parse(fs.readFileSync(path.join(REF_DIR, name), 'utf8')); } catch { return null; } }
function slug(s) { return String(s || '').replace(/[^A-Za-z0-9\u4e00-\u9fa5]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'ref'; }
function shortHash(s) { let h = 5381; for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) >>> 0; return h.toString(36).slice(0, 6); }

export function listRefs() {
  return refFiles().map((n) => {
    const r = loadRef(n);
    if (!r) return null;
    return {
      id: r.id, kind: r.kind, title: r.title || r.work || r.id,
      artist: r.artist || null, version: r.version || null,
      durationSec: r.durationSec || null,
      audioHashes: r.audio ? (r.audio.hashes || []).length : 0,
      videoScenes: r.video ? (r.video.scenes || []).length : 0,
      createdAt: r.createdAt,
    };
  }).filter(Boolean);
}

/**
 * 注册一条参考素材（建立本地指纹库）。文件可以是纯音频、纯视频或含音轨的视频。
 * meta: { title, artist, work, version, kind, maxSeconds }
 */
export function enrollReference(file, meta = {}) {
  if (!file || !fs.existsSync(file)) return { ok: false, note: '参考文件不存在: ' + file };
  ensureRefDir();
  const p = probe(file);
  const id = slug(meta.title || meta.work || path.basename(file)) + '-' + shortHash(String(file) + Date.now());
  const rec = {
    id, kind: meta.kind || (p.hasVideo ? (p.hasAudio ? 'av' : 'video') : 'audio'),
    title: meta.title || null, artist: meta.artist || null, work: meta.work || null,
    version: meta.version || null, durationSec: p.durationSec || null,
    sourcePath: file, createdAt: nowIso(),
  };
  const notes = [];
  if (p.hasAudio) {
    const dec = decodeAudio(file, meta.maxSeconds);
    if (dec.ok) {
      const fp = buildFingerprint(dec.samples);
      rec.audio = { durationSec: fp.durationSec, bpm: fp.bpm, key: fp.key, hashCount: fp.hashCount, hashes: fp.hashes };
    } else notes.push('音频指纹失败: ' + dec.note);
  }
  if (p.hasVideo) {
    const sig = extractVideoSignatures(file, meta.maxSeconds);
    if (sig.ok) rec.video = { sceneCount: sig.sceneCount, scenes: sig.scenes, sampledSeconds: sig.sampledSeconds };
    else notes.push('视频签名失败: ' + sig.note);
  }
  if (!rec.audio && !rec.video) return { ok: false, note: '该文件既无可用音频也无可用视频：' + notes.join('；') };
  const fpout = path.join(REF_DIR, id + '.json');
  fs.writeFileSync(fpout, JSON.stringify(rec), 'utf8');
  return { ok: true, id, path: fpout, record: { ...rec, audio: rec.audio ? { ...rec.audio, hashes: undefined, hashCount: rec.audio.hashCount } : undefined } };
}

export function deleteRef(id) {
  if (!id || !/^[A-Za-z0-9_\-\u4e00-\u9fa5]{1,80}$/.test(id)) return { ok: false, note: '非法 id' };
  const f = path.join(REF_DIR, id + '.json');
  try { if (fs.existsSync(f)) { fs.unlinkSync(f); return { ok: true, deleted: id }; } } catch { /* ignore */ }
  return { ok: false, note: '参考不存在: ' + id };
}

/* ------------------------------------------------- 在线识别（可选钩子） */
async function onlineIdentify(file, p, opts) {
  const url = process.env.RR_TRACE_URL || opts.onlineUrl || '';
  if (!url) return { enabled: false, note: '未配置在线识别（设 RR_TRACE_URL 或传 onlineUrl；应指向自建 ACRCloud/AudD 代理）' };
  try {
    const body = JSON.stringify({ path: file, durationSec: p.durationSec, hasAudio: p.hasAudio, hasVideo: p.hasVideo });
    const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body });
    const j = await res.json().catch(() => ({}));
    return { enabled: true, ok: !!res.ok, status: res.status, data: j };
  } catch (e) { return { enabled: true, ok: false, note: '在线识别请求失败: ' + (e && e.message || e) }; }
}

/* -------------------------------------------------------------- 主入口 */
/**
 * traceFile(file, opts) -> 结构化溯源结果
 * opts: { maxSeconds, online, onlineUrl }
 */
export async function traceFile(file, opts = {}) {
  const notes = [];
  if (!file || !fs.existsSync(file)) return { ok: false, note: '文件不存在: ' + file };
  const p = probe(file);
  if (!p.ok) return { ok: false, note: '探测失败: ' + p.note };
  const maxSeconds = opts.maxSeconds || DEFAULT_MAX_SECONDS;

  const out = {
    ok: true, file, kind: p.hasVideo ? (p.hasAudio ? 'av' : 'video') : (p.hasAudio ? 'audio' : 'unknown'),
    meta: p, identification: null, segments: [], notes,
  };

  /* -------- 音频 -------- */
  let queryHashes = null, audioFp = null;
  if (p.hasAudio) {
    const dec = decodeAudio(file, maxSeconds);
    if (dec.ok) {
      audioFp = buildFingerprint(dec.samples);
      queryHashes = audioFp.hashes;
      out.audio = {
        analyzedSec: audioFp.durationSec, bpm: audioFp.bpm, key: audioFp.key,
        hashCount: audioFp.hashCount, energyArc: audioFp.energyArc,
      };
      // 本地音频参考匹配
      const refs = listRefs().filter((r) => r.audioHashes > 0);
      let best = null;
      for (const rl of refs) {
        const rec = loadRef(rl.id + '.json');
        if (!rec || !rec.audio) continue;
        const m = matchHashes(queryHashes, rec.audio.hashes || []);
        if (!best || m.score > best.m.score) best = { rec, m };
      }
      if (best && best.m.score >= 6 && best.m.confidence >= 0.25) {
        const rec = best.rec, m = best.m;
        const clipDur = audioFp.durationSec;
        const refStart = Math.max(0, m.offsetSec);
        const seg = { startSec: round(refStart, 1), endSec: round(refStart + clipDur, 1), durationSec: round(clipDur, 1), matchScore: m.score, matchConfidence: m.confidence };
        out.identification = {
          method: 'audio-fingerprint-library', confidence: m.confidence,
          title: rec.title || rec.work || rec.id, artist: rec.artist || null, version: rec.version || null,
          album: rec.album || null, refId: rec.id,
        };
        out.segments.push(seg);
      } else {
        const online = await onlineIdentify(file, p, opts);
        out.audio.online = online;
        if (online.enabled && online.ok && online.data && (online.data.title || online.data.work)) {
          out.identification = {
            method: 'online', confidence: online.data.confidence != null ? online.data.confidence : 0.6,
            title: online.data.title || online.data.work, artist: online.data.artist || null,
            version: online.data.version || null, raw: online.data,
          };
        } else {
          notes.push('本地音频参考库无匹配（' + (refs.length ? `已比对 ${refs.length} 条参考` : '参考库为空') + '），未能确认真实曲名。');
        }
      }
    } else notes.push('音频分析失败: ' + dec.note);
  }

  /* -------- 视频 -------- */
  if (p.hasVideo) {
    const sig = extractVideoSignatures(file, maxSeconds);
    if (sig.ok) {
      out.video = { sceneCount: sig.sceneCount, sampledSeconds: sig.sampledSeconds, scenes: sig.scenes };
      // 与视频参考库逐场景比对
      const refs = listRefs().filter((r) => r.videoScenes > 0);
      let bestV = null;
      for (const rl of refs) {
        const rec = loadRef(rl.id + '.json');
        if (!rec || !rec.video) continue;
        let hit = 0, hitScenes = [];
        for (const qs of sig.scenes) {
          let bestD = 99, bestRef = null;
          for (const rs of rec.video.scenes) { const d = hammingHex(qs.hashHex, rs.hashHex); if (d < bestD) { bestD = d; bestRef = rs; } }
          if (bestD <= 10) { hit++; hitScenes.push({ qStart: qs.start, qEnd: qs.end, refStart: bestRef.start, refEnd: bestRef.end, dist: bestD }); }
        }
        const conf = sig.sceneCount ? hit / sig.sceneCount : 0;
        if (hit > 0 && (!bestV || conf > bestV.conf)) bestV = { rec, conf, hit, hitScenes };
      }
      if (bestV && bestV.conf >= 0.3) {
        out.identification = out.identification || {
          method: 'video-scene-library', confidence: round(bestV.conf, 3),
          title: bestV.rec.work || bestV.rec.title || bestV.rec.id, artist: null, version: bestV.rec.version || null, refId: bestV.rec.id,
        };
        for (const h of bestV.hitScenes) {
          out.segments.push({ queryStartSec: h.qStart, queryEndSec: h.qEnd, refStartSec: h.refStart, refEndSec: h.refEnd, sceneMatchDist: h.dist });
        }
        out.video.matchConfidence = round(bestV.conf, 3);
        out.video.matchedRef = bestV.rec.id;
      } else if (!refs.length) {
        notes.push('视频参考库为空：可对已确认出处的影视/动漫/游戏CG 片段用 rr_trace op=enroll 建档，之后同源片段即可自动定位。');
      } else {
        notes.push('视频场景与现有参考库无足够匹配（' + refs.length + ' 条参考）。');
      }
    } else notes.push('视频分析失败: ' + sig.note);
  }

  if (!p.hasAudio && !p.hasVideo) notes.push('该文件没有可分析的音频或视频流。');
  return out;
}

/* -------------------------------------------------- 文本渲染（工具用） */
export function renderTrace(r) {
  if (!r || !r.ok) return `溯源未完成：${(r && r.note) || '无法读取该文件'}`;
  const base = String(r.file).split(/[\\/]/).pop();
  const L = [];
  L.push(`🔎 素材溯源：${base}`);
  const m = r.meta || {};
  L.push(`规格：${m.durationSec ? fmtTime(m.durationSec) : '?'}｜${r.kind}${m.video ? `｜${m.video.width}×${m.video.height}` : ''}${m.audio ? `｜${m.audio.codec}` : ''}`);
  L.push('');

  if (r.identification) {
    const id = r.identification;
    const pct = Math.round((id.confidence || 0) * 1000) / 10;
    L.push(`✅ 判定：${id.title}${id.artist ? ' — ' + id.artist : ''}${id.version ? `（${id.version}）` : ''}`);
    L.push(`置信度：${pct}%　方法：${id.method}`);
    if (r.segments && r.segments.length) {
      L.push('', '—— 片段/时间码 ——');
      for (const s of r.segments) {
        if (s.refStartSec != null) {
          L.push(`· 对应参考片段 ${fmtTime(s.refStartSec)} – ${fmtTime(s.refEndSec)}（时长 ${s.durationSec != null ? s.durationSec + 's' : '?'}）　匹配度 ${s.matchConfidence != null ? s.matchConfidence : ''}`);
        } else if (s.queryStartSec != null) {
          L.push(`· 本片 ${fmtTime(s.queryStartSec)} – ${fmtTime(s.queryEndSec)} ≈ 参考 ${fmtTime(s.refStartSec)} – ${fmtTime(s.refEndSec)}（签名距离 ${s.sceneMatchDist}）`);
        }
      }
    }
  } else {
    L.push('⚠️ 未能确认真实来源（离线参考库无匹配 / 未配置在线识别）');
    if (r.audio) {
      L.push(`可测声学特征：${r.audio.analyzedSec}s 音频｜BPM≈${r.audio.bpm || '?'}｜调性 ${r.audio.key || '?'}｜指纹 ${r.audio.hashCount} 哈希`);
    }
    if (r.video) L.push(`视频：${r.video.sceneCount} 个场景（抽样 ${r.video.sampledSeconds}s）`);
  }

  if (r.audio && r.audio.energyArc) {
    L.push('', '—— 能量弧（20 段，0-1）——');
    L.push(r.audio.energyArc.join(' '));
  }
  if (r.notes && r.notes.length) {
    L.push('', '—— 说明与补齐路径 ——');
    for (const n of r.notes) L.push('- ' + n);
    L.push('- 建参考库：rr_trace op=enroll file=<已确认出处的素材> title=<曲名/作品> [version=…]');
    L.push('- 在线识别：设环境变量 RR_TRACE_URL 指向自建 ACRCloud/AudD 代理（POST {path,durationSec} 回 {title,artist,version,confidence}）');
  }
  return L.join('\n');
}

export default { traceFile, enrollReference, listRefs, deleteRef, renderTrace, probe };
