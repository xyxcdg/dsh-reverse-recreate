/**
 * vindex.js — 本地视觉检索索引（真人影视 / 电视剧 / 游戏CG / 二创，零 key、完全离线）
 *
 * 为什么需要它：trace.moe 只覆盖动漫，真人影视/国剧/游戏CG 没有免费公开帧识别接口。
 * 唯一能「自己掌握、随时可用」的路子是本机建视觉索引：
 *   enroll：把一个源片按固定步长抽帧 → 每帧 pHash/dHash/aHash + 亮度/对比 → 落 state/vindex/
 *   query ：对待查片段在若干位置抽帧 → 在全部已建档源片里做汉明近邻 → 投票得「作品 + 时间偏移」
 *
 * 三条关键设计（都是踩过的坑，别改回去）：
 *  1) 纯黑/纯白/淡入淡出帧的 pHash 彼此几乎相同，会把不相干的片子判成命中 —— 匹配时必须
 *     跳过 contrast < 0.02 或 luma < 0.03 的「平坦帧」，两侧都跳。
 *  2) 单帧命中不足以确认：必须多帧投票，且同一作品的「时间偏移」要收敛（offsetSpread 小），
 *     偏移发散说明是巧合撞图，不是同一段。
 *  3) 索引步长自适应：2 小时影片按 2s 抽会得到 3600 帧、抽帧一分多钟，所以默认按
 *     maxFrames=600 反推步长（2h 影片 → 12s 一步），慢不了但仍是场景级精度。
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { bins } from './framescan.js';
import { fingerprint, hammingHex } from './image.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIR = path.join(ROOT, 'state', 'vindex');
const INDEX_FILE = path.join(DIR, 'index.json');

const MAX_FRAMES = 600;
/**
 * 步长下限按文件体积分档：指纹要能定位「短片段」，步长必须密到让查询帧落在源帧附近；
 * 但 13.5GB 无损 AVI 抽一帧要上千毫秒，不能按 0.5s 抽（76s 片 = 152 帧 = 十几分钟）。
 * 实测 480p 60s 绿幕片：步长 2s 时裁剪段只命中 1/6 帧（定位失败），0.5s 时命中过半。
 */
const STEP_FLOOR = { big: 2, mid: 1, small: 0.5 };   // >1GB / >200MB / 其余
const MIN_STEP = 0.5;
const PHASH_VER = 2;        // 指纹算法/采样版本：变了就强制重建，避免新老帧混着比
const SAMPLE_W = 48;            // 抽帧宽度（高度按原片比例，任意都能指纹）
const DEFAULT_MAX_DIST = 12;    // pHash 64bit 汉明距离阈值（≤12 视为同帧，实测同源重编码 0–8）
const FLAT_CONTRAST = 0.02;     // 低于此视为平坦帧（黑场/纯色/淡出）不参与匹配
const FLAT_LUMA = 0.03;

function round(v, d = 3) { const p = Math.pow(10, d); return Math.round(v * p) / p; }
function clamp(v, lo, hi) { return v < lo ? lo : v > hi ? hi : v; }
function nowIso() { return new Date().toISOString(); }

function ensure() { try { fs.mkdirSync(DIR, { recursive: true }); } catch { /* ignore */ } }
function readJson(f, dflt) { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return dflt; } }
function writeJsonAtomic(f, o) {
  ensure();
  const t = f + '.tmp-' + process.pid;
  fs.writeFileSync(t, JSON.stringify(o), 'utf8');
  fs.renameSync(t, f);
}

export function vindexDir() { return DIR; }

/** 源片 id：按「真实路径」哈希，同一文件重复 enroll 会覆盖而不是堆副本 */
function entryId(file) {
  let p = String(file);
  try { p = fs.realpathSync(p); } catch { /* 用原路径 */ }
  return 'v' + crypto.createHash('sha1').update(p.toLowerCase()).digest('hex').slice(0, 12);
}

/** 文件级指纹：整文件 SHA-256（分块同步读，1MB 一块） */
export function fileSha256(file) {
  const h = crypto.createHash('sha256');
  const fd = fs.openSync(file, 'r');
  try {
    const buf = Buffer.allocUnsafe(1024 * 1024);
    let n;
    while ((n = fs.readSync(fd, buf, 0, buf.length, null)) > 0) h.update(buf.subarray(0, n));
  } finally { try { fs.closeSync(fd); } catch { /* ignore */ } }
  return h.digest('hex');
}

const VIDEO_EXT = new Set(['.mp4', '.mkv', '.mov', '.avi', '.flv', '.webm', '.m4v', '.wmv', '.ts']);
// 整文件 SHA-256 的上限：这里给到 20GB —— 实测本机 13.5GB 无损 AVI 整文件哈希约 90s，
// 而「来源级指纹」要的是全部源片都能给出文件级指纹，不该因为体积把大文件降级成只有帧级。
const SHA_MAX_BYTES = 20 * 1024 * 1024 * 1024;
const SHA_QUERY_MAX = 20 * 1024 * 1024 * 1024;

/* ------------------------------------------------------------------ 取数 */

function probeVideo(ffprobe, file) {
  const r = spawnSync(ffprobe, [
    '-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', file,
  ], { maxBuffer: 16 * 1024 * 1024, timeout: 120000, windowsHide: true });
  if (!r || r.status !== 0) {
    const err = String((r && r.stderr) || '').slice(0, 200);
    return { ok: false, note: 'ffprobe 读取失败' + (err ? '：' + err : '') };
  }
  let j;
  try { j = JSON.parse(r.stdout.toString('utf8')); } catch { return { ok: false, note: 'ffprobe 输出解析失败' }; }
  const v = (j.streams || []).find((s) => s.codec_type === 'video') || null;
  const dur = Number((j.format && j.format.duration) || (v && v.duration) || 0);
  if (!v) return { ok: false, note: '没有视频流（纯音频无法做视觉检索）' };
  if (!(dur > 0)) return { ok: false, note: '读不到时长' };
  const rr = String(v.r_frame_rate || '0/1').split('/').map(Number);
  const fps = rr[1] ? round(rr[0] / rr[1], 3) : null;
  return {
    ok: true,
    durationSec: round(dur, 3),
    width: v.width, height: v.height, fps,
    codec: v.codec_name || null,
    sizeBytes: Number((j.format && j.format.size) || 0) || null,
  };
}

function frameDims(meta, W) {
  const w = Number(meta.width) || 16, h = Number(meta.height) || 9;
  return { W, H: Math.max(8, Math.round((W * h) / w)) };
}

function frameRgb(ffmpeg, file, atSec, W, H) {
  const r = spawnSync(ffmpeg, [
    '-hide_banner', '-nostats', '-ss', String(Math.max(0, atSec)), '-i', file,
    '-frames:v', '1', '-an', '-sn',
    '-vf', `scale=${W}:${H}`, '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-',
  ], { maxBuffer: 8 * 1024 * 1024, timeout: 60000, windowsHide: true });
  const b = r && r.stdout;
  if (!b || b.length < W * H * 3) return null;
  return b.subarray(0, W * H * 3);
}

/** 亮度均值与对比（标准差）：用来判定黑场/纯色/淡出帧 */
function grayStats(buf, W, H) {
  const n = W * H;
  let s = 0, s2 = 0;
  for (let i = 0; i < n; i++) {
    const g = (0.299 * buf[i * 3] + 0.587 * buf[i * 3 + 1] + 0.114 * buf[i * 3 + 2]) / 255;
    s += g; s2 += g * g;
  }
  const mu = s / n;
  return { luma: round(mu, 4), contrast: round(Math.sqrt(Math.max(0, s2 / n - mu * mu)), 4) };
}

function hashFrame(ffmpeg, file, atSec, dims) {
  const buf = frameRgb(ffmpeg, file, atSec, dims.W, dims.H);
  if (!buf) return null;
  const h = fingerprint(buf, dims.W, dims.H);
  const g = grayStats(buf, dims.W, dims.H);
  return { luma: g.luma, contrast: g.contrast, pHash: h.pHash, dHash: h.dHash, aHash: h.aHash };
}

function isFlat(f) {
  return !f || f.contrast < FLAT_CONTRAST || f.luma < FLAT_LUMA;
}

/* -------------------------------------------------------------- 索引读写 */

/** 读 index.json；缺失/损坏时按目录里的分片自愈重建 */
export function listVindex() {
  let idx = readJson(INDEX_FILE, null);
  if (!idx || !Array.isArray(idx.entries)) {
    const entries = [];
    try {
      for (const f of fs.readdirSync(DIR)) {
        if (!f.endsWith('.json') || f === 'index.json') continue;
        const e = readJson(path.join(DIR, f), null);
        if (e && e.id && Array.isArray(e.frames)) {
          entries.push({
            id: e.id, title: e.title, file: e.file, frames: e.frames.length,
            stepSec: e.stepSec, durationSec: e.meta && e.meta.durationSec,
            width: e.meta && e.meta.width, height: e.meta && e.meta.height, at: e.at,
            sizeBytes: e.sizeBytes, mtimeMs: e.mtimeMs, sha256: e.sha256 || null,
            phashVer: e.phashVer || null,
          });
        }
      }
    } catch { /* ignore */ }
    idx = { at: nowIso(), entries };
    if (entries.length) writeJsonAtomic(INDEX_FILE, idx);
  }
  return idx;
}

function loadEntry(id) {
  if (!/^v[A-Za-z0-9]{1,20}$/.test(String(id))) return null;
  const e = readJson(path.join(DIR, id + '.json'), null);
  return e && Array.isArray(e.frames) ? e : null;
}

function saveEntrySummary(entry) {
  const idx = listVindex();
  const row = {
    id: entry.id, title: entry.title, file: entry.file, frames: entry.frames.length,
    stepSec: entry.stepSec, durationSec: entry.meta.durationSec,
    width: entry.meta.width, height: entry.meta.height, at: entry.at,
    sizeBytes: entry.sizeBytes, mtimeMs: entry.mtimeMs, sha256: entry.sha256 || null,
    phashVer: entry.phashVer || null,
  };
  const i = idx.entries.findIndex((x) => x && x.id === entry.id);
  if (i >= 0) idx.entries[i] = row; else idx.entries.push(row);
  idx.at = nowIso();
  writeJsonAtomic(INDEX_FILE, idx);
}

export function removeVindex(id) {
  const e = loadEntry(id);
  if (!e) return { ok: false, note: '没有这个索引：' + id };
  try { fs.unlinkSync(path.join(DIR, id + '.json')); } catch { /* ignore */ }
  const idx = listVindex();
  const before = idx.entries.length;
  idx.entries = idx.entries.filter((x) => x && x.id !== id);
  idx.at = nowIso();
  writeJsonAtomic(INDEX_FILE, idx);
  return { ok: true, removed: e.id, title: e.title, entriesBefore: before, entriesAfter: idx.entries.length };
}

/* -------------------------------------------------------------- 批量建档 */

function walkVideos(dir, recursive, out, depth) {
  let ents = [];
  try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const d of ents) {
    const p = path.join(dir, d.name);
    if (d.isDirectory()) {
      if (recursive && depth < 6) walkVideos(p, recursive, out, depth + 1);
      continue;
    }
    if (!d.isFile()) continue;
    if (!VIDEO_EXT.has(path.extname(d.name).toLowerCase())) continue;
    out.push(p);
  }
  return out;
}

/**
 * 批量建档：扫目录把每个视频都建成视觉索引（全部源片，不做来源筛选）。
 * 三条自适应（都是为「一次把几十个素材全吃下去」设计的）：
 *  - 大文件（>200MB）压到 120 帧：无损 AVI 抽帧慢，帧多了只是白等；
 *  - 已有索引且 size+mtime 未变则跳过（幂等，可反复跑）；
 *  - 单个失败不中断，最后汇总 ok/skipped/failed。
 * opts: { recursive, max, skipExisting=true, maxFrames, stepSec }
 */
export function enrollDir(dir, opts = {}) {
  if (!dir) return { ok: false, note: '需要 dir（素材目录绝对路径）。' };
  let st;
  try { st = fs.statSync(dir); } catch { return { ok: false, note: '目录不存在：' + dir }; }
  if (!st.isDirectory()) return { ok: false, note: '不是目录：' + dir };

  const recursive = opts.recursive !== false;
  let files = walkVideos(dir, recursive, [], 0);
  files.sort();
  const max = clamp(Number(opts.max) || 200, 1, 500);
  files = files.slice(0, max);
  if (!files.length) return { ok: false, note: '目录里没有可识别的视频文件（mp4/mkv/mov/avi/flv/webm/m4v/wmv/ts）。' };

  const idx = listVindex();
  const byFile = new Map();
  for (const s of idx.entries) {
    try { byFile.set(fs.realpathSync(s.file).toLowerCase(), s); } catch { /* ignore */ }
  }

  const done = [], skipped = [], failed = [];
  for (const f of files) {
    let stat;
    try { stat = fs.statSync(f); } catch { failed.push({ file: f, note: 'stat 失败' }); continue; }
    let real = String(f);
    try { real = fs.realpathSync(f); } catch { /* ignore */ }
    const prev = byFile.get(real.toLowerCase());
    // 跳过条件里带「已有 sha256 或该文件本来就不做整文件哈希」：这样把 SHA 上限调高之后，
    // 重跑一次会自动把之前只做了帧级的大文件补上文件级指纹，不用手工删索引。
    // 再带 phashVer：采样/指纹算法升级后自动重建，否则新老帧的指纹不可比。
    const prevComplete = prev && (prev.sha256 || stat.size > SHA_MAX_BYTES) && prev.phashVer === PHASH_VER;
    if (opts.skipExisting !== false && prev && prevComplete && prev.sizeBytes === stat.size && prev.mtimeMs === stat.mtimeMs) {
      skipped.push({ file: f, id: prev.id, frames: prev.frames });
      continue;
    }
    // 只缺文件级指纹（帧级版本已对、文件未变）：补算 SHA-256 即可，不必重抽几百帧。
    if (prev && !prev.sha256 && prev.phashVer === PHASH_VER && prev.sizeBytes === stat.size && prev.mtimeMs === stat.mtimeMs && stat.size <= SHA_MAX_BYTES) {
      const e = loadEntry(prev.id);
      if (e && Array.isArray(e.frames) && e.frames.length) {
        let sha = null;
        try { sha = fileSha256(f); } catch { sha = null; }
        if (sha) {
          e.sha256 = sha;
          writeJsonAtomic(path.join(DIR, e.id + '.json'), e);
          saveEntrySummary(e);
          done.push({ file: f, id: e.id, frames: e.frames.length, stepSec: e.stepSec, durationSec: e.meta && e.meta.durationSec, sha256: sha.slice(0, 16), sizeMB: round(stat.size / (1024 * 1024), 1), shaOnly: true });
          continue;
        }
      }
    }
    const mb = stat.size / (1024 * 1024);
    const mf = Number(opts.maxFrames) || (mb > 200 ? 120 : (mb > 50 ? 300 : MAX_FRAMES));
    const keepSha = (prev && prev.sha256 && prev.sizeBytes === stat.size && prev.mtimeMs === stat.mtimeMs) ? prev.sha256 : null;
    const r = enrollVideo(f, { title: opts.title || null, stepSec: opts.stepSec, maxFrames: mf, keepSha });
    if (r.ok) done.push({ file: f, id: r.id, frames: r.frameCount, stepSec: r.stepSec, durationSec: r.durationSec, sha256: r.sha256, sizeMB: round(mb, 1) });
    else failed.push({ file: f, note: r.note, sizeMB: round(mb, 1) });
  }

  const stats = vindexStats();
  return {
    ok: true,
    dir, recursive,
    scanned: files.length,
    enrolled: done, skipped, failed,
    enrolledCount: done.length, skippedCount: skipped.length, failedCount: failed.length,
    index: { count: stats.count, totalFrames: stats.totalFrames },
  };
}

/** 源状态（给 sourcesStatus 用，必须便宜：只读 index.json） */
export function vindexStats() {
  const idx = listVindex();
  const totalFrames = idx.entries.reduce((a, x) => a + (x.frames || 0), 0);
  return { count: idx.entries.length, totalFrames, dir: DIR, entries: idx.entries };
}

/* ------------------------------------------------------------------ 建档 */

/**
 * 把一个源片建成视觉索引。
 * opts: { title, stepSec, maxFrames, entryId? }
 */
export function enrollVideo(file, opts = {}) {
  const { ffmpeg, ffprobe } = bins();
  if (!ffmpeg || !ffprobe) return { ok: false, note: '需要 ffmpeg + ffprobe 才能抽帧建索引。' };
  if (!file) return { ok: false, note: '需要 file（源片绝对路径）。' };
  let st;
  try { st = fs.statSync(file); } catch { return { ok: false, note: '文件不存在：' + file }; }
  if (!st.isFile()) return { ok: false, note: '不是文件：' + file };

  const meta = probeVideo(ffprobe, file);
  if (!meta.ok) return { ok: false, note: meta.note };

  let sha256 = null;
  if (/^[0-9a-f]{64}$/.test(String(opts.keepSha || ''))) sha256 = String(opts.keepSha);
  else if (opts.sha256 !== false && st.size <= SHA_MAX_BYTES) {
    try { sha256 = fileSha256(file); } catch { sha256 = null; }
  }

  const maxFrames = clamp(Number(opts.maxFrames) || MAX_FRAMES, 12, 4000);
  const dur = meta.durationSec;
  const sizeMb = st.size / (1024 * 1024);
  const floor = sizeMb > 1024 ? STEP_FLOOR.big : (sizeMb > 200 ? STEP_FLOOR.mid : STEP_FLOOR.small);
  const step = Math.max(Number(opts.stepSec) || 0, floor, MIN_STEP, dur / maxFrames);
  const dims = frameDims(meta, SAMPLE_W);

  const frames = [];
  let tried = 0, failed = 0;
  // 从 0.5 步长处开始、到片尾前 0.5 步长结束：避开首帧黑场与尾帧黑场
  for (let t = step * 0.5; t < dur - step * 0.2; t += step) {
    tried += 1;
    const f = hashFrame(ffmpeg, file, t, dims);
    if (!f) { failed += 1; continue; }
    frames.push({ ms: Math.round(t * 1000), pHash: f.pHash, dHash: f.dHash, aHash: f.aHash, luma: f.luma, contrast: f.contrast });
  }
  if (frames.length < 3) return { ok: false, note: `只抽到 ${frames.length} 帧（尝试 ${tried}），无法建索引。` };

  const id = entryId(file);
  const entry = {
    id,
    file,
    title: (opts.title || opts.label || path.basename(file)).trim(),
    sizeBytes: st.size, mtimeMs: st.mtimeMs,
    sha256,
    meta, stepSec: round(step, 3), frames, phashVer: PHASH_VER, at: nowIso(),
  };
  writeJsonAtomic(path.join(DIR, id + '.json'), entry);
  saveEntrySummary(entry);

  const flat = frames.filter(isFlat).length;
  return {
    ok: true,
    id, title: entry.title, file,
    sha256: sha256 ? sha256.slice(0, 16) : null,
    durationSec: meta.durationSec, width: meta.width, height: meta.height, fps: meta.fps,
    frameCount: frames.length, tried, failed, stepSec: entry.stepSec,
    flatFrames: flat,
    sampleDims: dims,
    path: path.join(DIR, id + '.json'),
    notes: failed ? [`${failed}/${tried} 帧抽帧失败（编码不支持或坏帧）`] : [],
  };
}

/* ------------------------------------------------------------------ 检索 */

function matchOne(entry, qHash) {
  let best = null;
  for (const f of entry.frames) {
    if (isFlat(f)) continue;
    const d = hammingHex(qHash.pHash, f.pHash);
    if (!best || d < best.dist) {
      best = { dist: d, ms: f.ms };
      if (d === 0) break;
    }
  }
  return best;
}

function median(a) {
  if (!a.length) return null;
  const s = a.slice().sort((x, y) => x - y);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

/**
 * 用一段待查视频去检索本地视觉索引。
 * opts: { samples=5, maxDist=12, entryId, minContrast }
 */
export function queryVideo(file, opts = {}) {
  const { ffmpeg, ffprobe } = bins();
  if (!ffmpeg || !ffprobe) return { ok: false, note: '需要 ffmpeg + ffprobe 才能抽帧检索。' };
  if (!file) return { ok: false, note: '需要 file（待查视频绝对路径）。' };
  const meta = probeVideo(ffprobe, file);
  if (!meta.ok) return { ok: false, note: meta.note };

  const stats = vindexStats();
  if (!stats.count) {
    return {
      ok: false, empty: true,
      note: '视觉索引为空：先用 rr_vindex op=enroll 把已知出处的源片建档（真人影视/电视剧/游戏CG/二创都行），之后同源片段即可自动定位。',
      index: { count: 0, totalFrames: 0 },
    };
  }

  const entries = [];
  if (opts.entryId) {
    const e = loadEntry(opts.entryId);
    if (!e) return { ok: false, note: '没有这个索引：' + opts.entryId };
    entries.push(e);
  } else {
    for (const s of stats.entries) { const e = loadEntry(s.id); if (e) entries.push(e); }
  }

  // 级别 0：文件级精确命中（整文件 SHA-256 一致）。只有存在「字节数相同」的条目时才去哈希待查文件，避免无谓读盘。
  if (opts.exact !== false) {
    let qSize = 0;
    try { qSize = fs.statSync(file).size; } catch { /* ignore */ }
    const sameSize = entries.filter((e) => e.sha256 && e.sizeBytes && e.sizeBytes === qSize);
    if (sameSize.length && qSize <= SHA_QUERY_MAX) {
      let qsha = null;
      try { qsha = fileSha256(file); } catch { qsha = null; }
      const hit = qsha ? sameSize.find((e) => e.sha256 === qsha) : null;
      if (hit) {
        const best = {
          entryId: hit.id, title: hit.title, file: hit.file, exact: true, level: 'file-sha256',
          libraryDurationSec: hit.meta && hit.meta.durationSec, libraryStepSec: hit.stepSec,
          matchedFrames: 0, totalFrames: 0, meanDist: 0, offsetMs: 0, offsetSpreadMs: 0, confidence: 1, pairs: [],
        };
        return {
          ok: true, exact: true, matchLevel: 'file-sha256',
          query: { file, durationSec: meta.durationSec, width: meta.width, height: meta.height, samples: 0, maxDist: DEFAULT_MAX_DIST, frames: [] },
          index: { count: stats.count, totalFrames: stats.totalFrames, scannedEntries: entries.length },
          best, candidates: [best], montage: false, distinctWorks: 1,
          notes: ['文件级精确命中：整文件 SHA-256 与索引内源片一致（confidence=1）。'],
        };
      }
    }
  }

  const n = clamp(Number(opts.samples) || 5, 1, 12);
  const dims = frameDims(meta, SAMPLE_W);
  const probes = [];
  for (let i = 0; i < n; i++) {
    const frac = 0.1 + (0.8 * (i + 0.5)) / n;
    probes.push(round(meta.durationSec * frac, 3));
  }

  const qFrames = [];
  for (const t of probes) {
    const f = hashFrame(ffmpeg, file, t, dims);
    qFrames.push({ ms: Math.round(t * 1000), ...(f || {}), ok: !!f, flat: isFlat(f) });
  }
  const usable = qFrames.filter((f) => f.ok && !f.flat);
  if (!usable.length) {
    return { ok: false, note: `抽到的 ${qFrames.length} 帧全是黑场/纯色（或抽帧失败），无法检索。`, query: { file, frames: qFrames } };
  }

  const maxDist = clamp(Number(opts.maxDist) || DEFAULT_MAX_DIST, 0, 32);
  const per = new Map(); // entryId -> { entry, hits:[], dists:[], offsets:[] }

  for (const q of usable) {
    for (const e of entries) {
      const m = matchOne(e, q);
      if (!m || m.dist > maxDist) continue;
      let rec = per.get(e.id);
      if (!rec) { rec = { entry: e, hits: 0, dists: [], offsets: [], pairs: [] }; per.set(e.id, rec); }
      rec.hits += 1;
      rec.dists.push(m.dist);
      rec.offsets.push(m.ms - q.ms);
      rec.pairs.push({ qMs: q.ms, idxMs: m.ms, dist: m.dist });
    }
  }

  const candidates = [];
  for (const rec of per.values()) {
    // 强命中优先：同一片段里「绿幕/纯色背景」这类高相似画面会带来一批 d=12 的弱命中，
    // 它们的时间偏移是错的，会把中位偏移和离散度拉歪。只要有 d ≤ 10 的帧，就只用这些算偏移。
    const strong = rec.pairs.filter((p) => p.dist <= 10);
    const pool = strong.length ? strong : rec.pairs;
    const meanDist = rec.dists.reduce((a, x) => a + x, 0) / rec.dists.length;
    const off = median(pool.map((p) => p.idxMs - p.qMs));
    const spread = median(pool.map((p) => Math.abs((p.idxMs - p.qMs) - off)));
    const cover = pool.length / usable.length;
    const distQ = 1 - meanDist / 64;
    const convQ = 1 - clamp(spread / 4000, 0, 1);       // 偏移 4s 内视为收敛
    const confidence = clamp(cover * 0.5 + distQ * 0.3 + convQ * 0.2, 0, 1);
    candidates.push({
      entryId: rec.entry.id,
      title: rec.entry.title,
      file: rec.entry.file,
      libraryDurationSec: rec.entry.meta && rec.entry.meta.durationSec,
      libraryStepSec: rec.entry.stepSec,
      matchedFrames: pool.length,
      totalFrames: usable.length,
      weakHits: rec.hits - pool.length,
      meanDist: round(meanDist, 2),
      offsetMs: Math.round(off),
      offsetSpreadMs: Math.round(spread),
      confidence: round(confidence, 4),
      pairs: rec.pairs,
    });
  }
  candidates.sort((a, b) => (b.confidence - a.confidence) || (a.meanDist - b.meanDist));

  const best = candidates[0] || null;
  const notes = [];
  if (!best) {
    notes.push(`本地视觉库 ${stats.count} 个源片、${stats.totalFrames} 帧，${usable.length} 个查询帧全部未命中（阈值 pHash ≤ ${maxDist}）。可能是库里没有这个作品，或画幅/裁剪差异太大。`);
  } else if (best.matchedFrames < Math.ceil(usable.length / 2)) {
    notes.push(`最佳候选只命中 ${best.matchedFrames}/${usable.length} 帧，置信度 ${Math.round(best.confidence * 100)}%，建议当作「可能来自」而非结论。`);
  }
  if (best && best.offsetSpreadMs > 2000) {
    notes.push(`偏移不收敛（中位 ${best.offsetMs}ms，离散 ±${best.offsetSpreadMs}ms）：多帧撞图而非同一段，结论不可靠。`);
  }
  const distinct = new Set(candidates.filter((c) => c.matchedFrames >= Math.ceil(usable.length / 2)).map((c) => c.entryId));
  if (distinct.size > 1) notes.push(`命中 ${distinct.size} 个不同作品 —— 判定为混剪（多源拼接）。`);

  return {
    ok: true,
    matchLevel: 'frame-phash',
    query: { file, durationSec: meta.durationSec, width: meta.width, height: meta.height, samples: n, maxDist, frames: qFrames },
    index: { count: stats.count, totalFrames: stats.totalFrames, scannedEntries: entries.length },
    best,
    candidates: candidates.slice(0, 8),
    montage: distinct.size > 1,
    distinctWorks: distinct.size,
    notes,
  };
}

/* ------------------------------------------------------------------ 渲染 */

export function renderVindex(r, op = 'query') {
  const L = [];
  if (op === 'enroll') {
    if (!r || !r.ok) return `建档未完成：${(r && r.note) || '无有效输入'}`;
    L.push(`🗂 视觉索引建档：${r.title}`);
    L.push('');
    L.push(`源片 ${r.width}×${r.height}　${r.durationSec}s　${r.fps || '?'}fps`);
    L.push(`关键帧 ${r.frameCount} 张（步长 ${r.stepSec}s，尝试 ${r.tried}，失败 ${r.failed}）　平坦帧 ${r.flatFrames}（黑场/纯色，匹配时自动跳过）`);
    L.push(`索引 id：${r.id}`);
    L.push(`落盘：${r.path}`);
    if (r.notes && r.notes.length) L.push('', ...r.notes.map((x) => '- ' + x));
    return L.join('\n');
  }

  if (op === 'list') {
    const st = r && r.entries ? r : vindexStats();
    const count = st.count != null ? st.count : st.entries.length;
    const totalFrames = st.totalFrames != null ? st.totalFrames : st.entries.reduce((a, x) => a + (x.frames || 0), 0);
    if (!count) return '视觉索引为空。用 rr_vindex op=enroll 把已知出处的源片（真人影视/电视剧/游戏CG/二创）建档。';
    L.push(`🗂 视觉索引：${count} 个源片　${totalFrames} 帧　目录 ${st.dir || vindexDir()}`);
    L.push('');
    for (const e of st.entries) {
      L.push(`· ${e.title}　${e.durationSec ? Math.round(e.durationSec) + 's' : '?'}　${e.frames} 帧 / 步长 ${e.stepSec}s　${e.width}×${e.height}　id ${e.id}`);
      L.push(`  ${e.file}`);
    }
    return L.join('\n');
  }

  if (op === 'remove') {
    if (!r || !r.ok) return `删除失败：${(r && r.note) || '未知'}`;
    return `已从视觉索引移除：${r.title}（${r.removed}）　剩余 ${r.entriesAfter} 个源片`;
  }

  if (op === 'scan') {
    if (!r || !r.ok) return `批量建档未完成：${(r && r.note) || '无有效输入'}`;
    L.push(`🗂 批量建档：${r.dir}`);
    L.push(`扫到 ${r.scanned} 个视频　新建 ${r.enrolledCount}　跳过（未变）${r.skippedCount}　失败 ${r.failedCount}`);
    L.push(`库内合计 ${r.index.count} 个源片 / ${r.index.totalFrames} 帧`);
    if (r.enrolled.length) {
      L.push('');
      L.push('—— 新建 ——');
      for (const e of r.enrolled) {
        const tag = e.shaOnly ? '　（仅补文件级指纹，帧未重抽）' : '';
        L.push(`· ${String(e.file).split(/[\\/]/).pop()}　${e.durationSec}s　${e.frames} 帧 / 步长 ${e.stepSec}s　${e.sizeMB}MB${e.sha256 ? '　sha256 ' + e.sha256 : ''}${tag}`);
      }
    }
    if (r.skipped.length) {
      L.push('');
      L.push('—— 跳过（size+mtime 未变）——');
      for (const e of r.skipped) L.push(`· ${String(e.file).split(/[\\/]/).pop()}　${e.frames} 帧　id ${e.id}`);
    }
    if (r.failed.length) {
      L.push('');
      L.push('—— 失败 ——');
      for (const e of r.failed) L.push(`· ${String(e.file).split(/[\\/]/).pop()}　${e.sizeMB}MB　${e.note}`);
    }
    return L.join('\n');
  }

  // query
  if (!r || !r.ok) {
    const extra = r && r.empty ? '' : '';
    return `视觉检索未完成：${(r && r.note) || '无有效输入'}${extra}`;
  }
  const q = r.query || {};
  L.push(`🔎 本地视觉检索：${String(q.file).split(/[\\/]/).pop()}`);
  L.push(`查询帧 ${q.frames.length} 个（采样 ${q.samples}，阈值 pHash ≤ ${q.maxDist}）　库内 ${r.index.count} 个源片 / ${r.index.totalFrames} 帧`);
  L.push('');
  if (!r.best) {
    L.push('❌ 没有命中（见下方说明）。');
  } else {
    const b = r.best;
    L.push('—— 判定 ——');
    L.push(`作品：${b.title}`);
    if (r.exact) {
      L.push('匹配级别：文件级（整文件 SHA-256 一致）　置信度 100%');
      L.push('时间偏移 0ms → 同一个文件');
    } else {
      L.push(`匹配级别：帧级（pHash/dHash 多帧投票）　置信度 ${Math.round(b.confidence * 1000) / 10}%　命中 ${b.matchedFrames}/${b.totalFrames} 帧　平均汉明距离 ${b.meanDist}`);
      L.push(`时间偏移 ${b.offsetMs}ms（离散 ±${b.offsetSpreadMs}ms）→ 该片段对应源片 ${Math.max(0, Math.round(b.offsetMs / 1000))}s 起`);
    }
    L.push(`源片：${b.file}`);
    if (!r.exact) {
      L.push('');
      L.push('—— 逐帧对位 ——');
      for (const p of b.pairs.slice(0, 12)) {
        L.push(`· 查询 ${p.qMs}ms ↔ 源片 ${p.idxMs}ms　距离 ${p.dist}`);
      }
    }
    if (r.candidates.length > 1 && !r.exact) {
      L.push('');
      L.push('—— 候选榜 ——');
      for (const c of r.candidates.slice(0, 6)) {
        L.push(`· ${c.title}　${Math.round(c.confidence * 100)}%　命中 ${c.matchedFrames}/${c.totalFrames}　距离 ${c.meanDist}　偏移 ${c.offsetMs}ms`);
      }
    }
    if (r.montage) L.push('', `—— 混剪判定：命中 ${r.distinctWorks} 个不同作品 ——`);
  }
  if (r.notes && r.notes.length) {
    L.push('');
    L.push('—— 说明 ——');
    for (const n of r.notes) L.push('- ' + n);
  }
  return L.join('\n');
}

export default { enrollVideo, enrollDir, queryVideo, listVindex, removeVindex, vindexStats, renderVindex, vindexDir, fileSha256 };
