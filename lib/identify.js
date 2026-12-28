/**
 * identify.js — 认源层（零依赖 ESM）
 *
 * 回答「这是哪个作品、第几集、第几分几秒、在哪个区间」：
 *  1) 动漫/番剧 → trace.moe 公开接口（截帧上传，返回番剧名/集数/该集内秒数区间/相似度）
 *  2) 本地参考库 → 与 provenance.js 的音视频指纹库比对（影视/动漫/游戏CG/素材片段）
 *  3) 音频结构 → 音乐段/人声段/静音段分段 + 节拍点，用来定位 BGM 出现在几分几秒
 *
 * 诚实边界：trace.moe 只覆盖动漫；真人影视没有免费公开识别接口 —— 那条路靠本地参考库
 * （rr_identify op=enroll 建档）或用户自建的在线识别代理（RR_TRACE_URL）。
 * 认不出时如实给「可测特征 + 补齐路径」，不编造作品名。
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { bins } from './framescan.js';
import { queryVideo as vindexQuery, vindexStats } from './vindex.js';
import { acrIdentify, acrStatus } from './acr.js';

const TRACE_MOE = 'https://api.trace.moe/search';

// trace.moe 免费接口限速较严：默认最多查 4 帧，帧间隔 900ms
const DEFAULT_SAMPLES = 4;
const REQ_GAP_MS = 900;

function round(v, d) { const p = Math.pow(10, d == null ? 3 : d); return Math.round(v * p) / p; }
function mean(a) { if (!a || !a.length) return 0; let s = 0; for (const x of a) s += x; return s / a.length; }
function clamp(v, lo, hi) { return v < lo ? lo : v > hi ? hi : v; }
function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

/* ---------------------------------------------------------------- 抽帧 */

function grabFrameJpeg(ffmpeg, file, atSec) {
  const r = spawnSync(ffmpeg, [
    '-hide_banner', '-nostats', '-ss', String(Math.max(0, atSec)), '-i', file,
    '-frames:v', '1', '-an', '-sn',
    '-vf', 'scale=480:-2', '-q:v', '4',
    '-f', 'image2pipe', '-vcodec', 'mjpeg', '-',
  ], { timeout: 60000, maxBuffer: 32 * 1024 * 1024, windowsHide: true });
  const buf = r && r.stdout;
  if (!buf || buf.length < 512) return null;
  return buf;
}

/* ------------------------------------------------------- trace.moe 查询 */

async function queryTraceMoe(jpegBuf, timeoutMs) {
  const url = `${TRACE_MOE}?anilistInfo&cutBorders`;
  const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => ctrl.abort(), timeoutMs || 20000) : null;
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'image/jpeg', 'accept': 'application/json' },
      body: jpegBuf,
      signal: ctrl ? ctrl.signal : undefined,
    });
    if (timer) clearTimeout(timer);
    if (!res.ok) return { ok: false, status: res.status, note: `trace.moe 返回 ${res.status}` };
    const j = await res.json();
    return { ok: true, data: j };
  } catch (e) {
    if (timer) clearTimeout(timer);
    return { ok: false, note: 'trace.moe 请求失败：' + ((e && e.message) || e) };
  }
}

function pickTitle(anilist) {
  if (!anilist) return null;
  const t = anilist.title || {};
  return t.chinese || t.native || t.romaji || t.english || null;
}

function normTraceHit(hit, atSec) {
  const an = hit.anilist || {};
  return {
    source: 'trace.moe',
    queryAtSec: round(atSec, 2),
    title: pickTitle(an),
    titleNative: (an.title && an.title.native) || null,
    titleRomaji: (an.title && an.title.romaji) || null,
    titleEnglish: (an.title && an.title.english) || null,
    synonyms: (an.synonyms || []).slice(0, 6),
    anilistId: an.id || null,
    malId: an.idMal || null,
    isAdult: !!an.isAdult,
    episode: hit.episode != null ? hit.episode : null,
    fromSec: hit.from != null ? round(hit.from, 2) : null,
    toSec: hit.to != null ? round(hit.to, 2) : null,
    similarity: hit.similarity != null ? round(hit.similarity, 4) : null,
    file: hit.filename || null,
    previewVideo: hit.video || null,
    previewImage: hit.image || null,
  };
}

/**
 * 多帧采样查 trace.moe，按（作品, 集数）聚合投票。
 * 返回 { ok, samples:[...], best, candidates, notes }
 */
async function traceMoeIdentify(file, meta, opts) {
  const notes = [];
  const { ffmpeg } = bins();
  if (!ffmpeg) return { ok: false, notes: ['未找到 ffmpeg：无法抽帧上传识别。'] };

  const dur = meta.durationSec || 0;
  if (dur < 1) return { ok: false, notes: ['视频过短（<1s），无法抽帧识别。'] };

  // 采样点：避开片头片尾（10%~85%），等距
  const n = clamp(Number(opts.samples) || DEFAULT_SAMPLES, 1, 8);
  const points = [];
  for (let i = 0; i < n; i++) {
    const frac = 0.12 + (0.72 * (i + 0.5)) / n;
    points.push(round(dur * frac, 2));
  }
  // 混剪判定所需：多帧命中不同作品时，用切点把它们切成「段落」再逐段识别
  const cuts = Array.isArray(opts.cuts) ? opts.cuts.filter((c) => c && isFinite(c.sec)) : [];

  const samples = [];
  const votes = new Map(); // key=title|episode -> { hit, count, bestSim }

  for (let i = 0; i < points.length; i++) {
    const t = points[i];
    const jpg = grabFrameJpeg(ffmpeg, file, t);
    if (!jpg) { notes.push(`在 ${t}s 抽帧失败，跳过该采样点。`); continue; }
    const q = await queryTraceMoe(jpg, opts.timeoutMs);
    if (!q.ok) { notes.push(q.note || 'trace.moe 查询失败'); break; }
    const list = (q.data && q.data.result) || [];
    if (!list.length) { samples.push({ t, hit: null }); }
    else {
      const hit = normTraceHit(list[0], t);
      samples.push({ t, hit });
      const key = `${hit.title || '?'}|${hit.episode == null ? '?' : hit.episode}`;
      const cur = votes.get(key) || { hit, count: 0, bestSim: 0 };
      cur.count += 1;
      cur.bestSim = Math.max(cur.bestSim, hit.similarity || 0);
      if ((hit.similarity || 0) > (cur.hit.similarity || 0)) cur.hit = hit;
      votes.set(key, cur);
    }
    if (i < points.length - 1) await sleep(REQ_GAP_MS);
  }

  if (!votes.size) {
    return {
      ok: false,
      samples,
      notes: notes.concat(['trace.moe 未返回任何匹配（可能是真人影视、游戏CG、同人/二创，或截帧内容不在其索引里）。']),
    };
  }

  const ranked = [...votes.values()].sort((a, b) => (b.count - a.count) || (b.bestSim - a.bestSim));
  const top = ranked[0];
  const best = Object.assign({}, top.hit, {
    voteCount: top.count,
    sampleCount: samples.filter((s) => s.hit).length,
    confidence: round(clamp(top.bestSim * 0.75 + (top.count / Math.max(samples.length, 1)) * 0.25, 0, 1), 3),
  });

  // 混剪判定：有多少个不同作品被命中，各自占比
  const hitTitles = new Set(ranked.map((v) => v.hit.title || '?'));
  const montage = ranked.length > 1 && ranked.some((v) => v.count >= 1);
  const byTitle = ranked.map((v) => Object.assign({}, v.hit, {
    voteCount: v.count,
    bestSim: round(v.bestSim, 4),
    share: round(v.count / Math.max(samples.filter((s) => s.hit).length, 1), 3),
  }));

  // 若给了切点，把采样时刻映射到镜头号，便于把「哪一镜来自哪个作品」对上
  const shotOfSample = samples.map((s) => {
    if (!cuts.length) return null;
    let shot = 0;
    for (const c of cuts) if (s.t >= c.sec) shot = (c.shot != null ? c.shot : shot + 1);
    return shot;
  });

  if (montage) {
    notes.push(`多帧命中 ${hitTitles.size} 个不同作品：本片很可能是混剪（多个来源拼接）。逐条见 candidates。`);
  }

  return {
    ok: true,
    samples,
    best,
    candidates: ranked.slice(0, 8).map((v) => Object.assign({}, v.hit, { voteCount: v.count, bestSim: round(v.bestSim, 4) })),
    byTitle,
    montage,
    distinctTitles: hitTitles.size,
    shotOfSample,
    notes,
  };
}

/* ------------------------------------------------- 音频结构（BGM/人声/静音分段） */

/**
 * 一次导出 8kHz mono s16le，逐 50ms 窗算 RMS + 过零率，识别：
 *  - music  段：能量高 + 过零率偏低（有低频铺底的持续音）
 *  - speech 段：能量中高 + 过零率偏高（齿音/辅音密集）
 *  - quiet  段：能量低
 * 并给节拍点（能量正向差分的局部峰）。
 */
function audioStructure(file, meta, opts) {
  const { ffmpeg } = bins();
  const notes = [];
  if (!meta.audio) return { ok: false, notes: ['该文件没有音频流。'] };
  if (!ffmpeg) return { ok: false, notes: ['未找到 ffmpeg：音频结构分析跳过。'] };

  const SR = 8000;
  const WIN = 400; // 50ms
  const maxSec = Number(opts.maxSeconds) || 1800;
  const r = spawnSync(ffmpeg, [
    '-hide_banner', '-nostats', '-i', file, '-t', String(maxSec),
    '-vn', '-ac', '1', '-ar', String(SR), '-f', 's16le', '-',
  ], { timeout: 600000, maxBuffer: 256 * 1024 * 1024, windowsHide: true });

  const buf = r && r.stdout;
  if (!buf || buf.length < WIN * 2) return { ok: false, notes: ['音频解码无输出（编码可能不受支持）。'] };

  const nSamp = Math.floor(buf.length / 2);
  const winCount = Math.floor(nSamp / WIN);
  const rms = new Float32Array(winCount);
  const zcr = new Float32Array(winCount);

  for (let w = 0; w < winCount; w++) {
    let acc = 0, zc = 0, prev = null;
    for (let i = 0; i < WIN; i++) {
      const v = buf.readInt16LE((w * WIN + i) * 2);
      const nv = v / 32768;
      acc += nv * nv;
      if (prev != null && ((nv >= 0) !== (prev >= 0))) zc += 1;
      prev = nv;
    }
    rms[w] = Math.sqrt(acc / WIN);
    zcr[w] = zc / WIN;
  }

  const maxR = Math.max(...rms) || 1e-9;
  const norm = Array.from(rms).map((x) => x / maxR);

  // 分档阈值（用分位数，避免绝对值受母带响度影响）
  const sorted = norm.slice().sort((a, b) => a - b);
  const p20 = sorted[Math.floor(sorted.length * 0.2)] || 0;
  const p55 = sorted[Math.floor(sorted.length * 0.55)] || 0;
  const zSorted = Array.from(zcr).sort((a, b) => a - b);
  const zMed = zSorted[Math.floor(zSorted.length / 2)] || 0;

  const cls = [];
  for (let w = 0; w < winCount; w++) {
    const e = norm[w], z = zcr[w];
    let c;
    if (e < Math.max(p20, 0.06)) c = 'quiet';
    else if (e >= p55 && z <= zMed * 1.15) c = 'music';
    else if (z > zMed * 1.15) c = 'speech';
    else c = 'music';
    cls.push(c);
  }

  // 合并成段（最短 0.5s = 10 窗）
  const MIN_W = 10;
  const segs = [];
  let curType = cls[0], curStart = 0;
  for (let w = 1; w <= winCount; w++) {
    if (w === winCount || cls[w] !== curType) {
      const len = w - curStart;
      if (len >= MIN_W) {
        segs.push({
          type: curType,
          startSec: round((curStart * WIN) / SR, 2),
          endSec: round((w * WIN) / SR, 2),
          durSec: round((len * WIN) / SR, 2),
          avgEnergy: round(mean(norm.slice(curStart, w)), 3),
          avgZcr: round(mean(Array.from(zcr).slice(curStart, w)), 4),
        });
      } else if (segs.length) {
        // 太短：并入上一段
        segs[segs.length - 1].endSec = round((w * WIN) / SR, 2);
        segs[segs.length - 1].durSec = round(segs[segs.length - 1].endSec - segs[segs.length - 1].startSec, 2);
      }
      if (w < winCount) { curType = cls[w]; curStart = w; }
    }
  }

  // 节拍点：能量正向差分的局部峰（相对阈值）
  const onset = [];
  for (let w = 1; w < winCount; w++) onset.push(Math.max(0, norm[w] - norm[w - 1]));
  const oMax = Math.max(...onset) || 1e-9;
  const beats = [];
  const minGapW = Math.round(0.28 / (WIN / SR)); // 最小 280ms 间隔 ≈ 214BPM 上限
  let lastW = -1e9;
  for (let w = 1; w < onset.length - 1; w++) {
    const v = onset[w] / oMax;
    if (v < 0.35) continue;
    if (onset[w] >= onset[w - 1] && onset[w] >= onset[w + 1] && w - lastW >= minGapW) {
      beats.push({ t: round(((w + 1) * WIN) / SR, 2), strength: round(v, 3) });
      lastW = w;
    }
  }

  // BGM 段落 = music 段里持续 ≥2s 的
  const musicSegments = segs.filter((s) => s.type === 'music' && s.durSec >= 2);
  const speechSegments = segs.filter((s) => s.type === 'speech' && s.durSec >= 1);

  // 毫秒级补齐：50ms 窗决定真实分辨率，ms 由窗号精确换算（不靠浮点四舍五入）
  const withMs = (s) => Object.assign({}, s, {
    startMs: Math.round(s.startSec * 1000),
    endMs: Math.round(s.endSec * 1000),
    durMs: Math.round(s.durSec * 1000),
  });
  const segsMs = segs.map(withMs);
  const musicMs = musicSegments.map(withMs);
  const speechMs = speechSegments.map(withMs);
  const beatsMs = beats.map((b) => ({ t: b.t, ms: Math.round(b.t * 1000), strength: b.strength }));

  return {
    ok: true,
    analyzedSec: round(nSamp / SR, 2),
    resolutionMs: Math.round((WIN / SR) * 1000),
    segments: segsMs.slice(0, 300),
    musicSegments: musicMs.slice(0, 60),
    speechSegments: speechMs.slice(0, 60),
    beats: beatsMs.slice(0, 400),
    beatCount: beats.length,
    notes,
  };
}

/* ------------------------------------------------------------------ 本地库桥接 */

async function localLibraryIdentify(file, meta, opts) {
  try {
    const prov = await import('./provenance.js');
    const r = await prov.traceFile(file, { maxSeconds: opts.maxSeconds || 240 });
    return r;
  } catch (e) {
    return { ok: false, note: '本地参考库比对失败：' + ((e && e.message) || e) };
  }
}

/* ------------------------------------------- 互联网多源适配器（动漫/音频/绘画） */

/**
 * 源能力表：告诉用户「哪些源现在能用、哪些需要自备 key」。
 * 不编造能力——没 key 的源明确标 needKey。
 */
export function sourcesStatus(opts = {}) {
  const env = process.env || {};
  const vs = vindexStats();
  return [
    { id: 'trace.moe', kind: 'anime', covers: '动漫 / 番剧（TV·剧场版·OVA）', ready: true, needKey: false, note: '公开接口，无需 key，有限速' },
    { id: 'anilist', kind: 'meta', covers: '作品元数据（集数/年份/评分/工作室/封面）', ready: true, needKey: false, note: 'GraphQL 公开接口' },
    { id: 'local-library', kind: 'any', covers: '任何已建档素材（真人影视/游戏CG/二创/音乐）', ready: true, needKey: false, note: '靠 rr_identify op=enroll 建库；条目越多命中越高' },
    {
      id: 'vindex', kind: 'video', covers: '真人电影 / 电视剧 / 游戏CG / 二创（画面 → 作品 + 时间偏移）',
      ready: true, needKey: false,
      note: `本地视觉索引：${vs.count} 个源片 / ${vs.totalFrames} 帧${vs.count ? '' : '（库空：先 rr_vindex op=enroll 建档）'}`,
      library: { entries: vs.count, frames: vs.totalFrames },
    },
    acrStatus(opts),
    { id: 'audd', kind: 'audio', covers: '音乐 / BGM 曲名·艺术家·专辑', ready: !!(opts.auddToken || env.RR_AUDD_TOKEN), needKey: true, note: '需 RR_AUDD_TOKEN（audd.io）' },
    { id: 'saucenao', kind: 'image', covers: '插画 / 漫画 / 动画截图 / 游戏立绘', ready: !!(opts.sauceKey || env.RR_SAUCENAO_KEY), needKey: true, note: '需 RR_SAUCENAO_KEY（saucenao.com）' },
    { id: 'online-proxy', kind: 'any', covers: '真人影视 / 游戏CG / 任意来源（自建识别代理）', ready: !!(env.RR_TRACE_URL || opts.onlineUrl), needKey: false, note: '配 RR_TRACE_URL 指向自建代理；本仓库自带 acr-proxy.mjs，一条命令起服务' },
  ];
}

/** AniList 元数据补全（公开 GraphQL） */
async function anilistEnrich(anilistId, timeoutMs) {
  if (!anilistId) return null;
  const q = `query($id:Int){Media(id:$id){id episodes duration format status seasonYear averageScore popularity genres isAdult siteUrl title{romaji native english} studios{edges{node{name}}} coverImage{large color}}}`;
  const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => ctrl.abort(), timeoutMs || 15000) : null;
  try {
    const res = await fetch('https://graphql.anilist.co', {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({ query: q, variables: { id: Number(anilistId) } }),
      signal: ctrl ? ctrl.signal : undefined,
    });
    if (timer) clearTimeout(timer);
    if (!res.ok) return { ok: false, note: 'AniList 返回 ' + res.status };
    const j = await res.json();
    const m = j && j.data && j.data.Media;
    if (!m) return { ok: false, note: 'AniList 无该 id' };
    const studios = ((m.studios && m.studios.edges) || []).map((e) => e.node && e.node.name).filter(Boolean);
    return {
      ok: true,
      anilistId: m.id,
      episodes: m.episodes,
      durationMin: m.duration,
      format: m.format,
      status: m.status,
      year: m.seasonYear,
      score: m.averageScore,
      popularity: m.popularity,
      genres: m.genres || [],
      studios,
      cover: (m.coverImage && m.coverImage.large) || null,
      siteUrl: m.siteUrl,
    };
  } catch (e) {
    if (timer) clearTimeout(timer);
    return { ok: false, note: 'AniList 请求失败：' + ((e && e.message) || e) };
  }
}

function grabAudioWav(ffmpeg, file, atSec, durSec) {
  const r = spawnSync(ffmpeg, [
    '-hide_banner', '-nostats', '-ss', String(Math.max(0, atSec)), '-t', String(durSec || 12),
    '-i', file, '-vn', '-ac', '1', '-ar', '16000', '-f', 'wav', '-acodec', 'pcm_s16le', '-',
  ], { timeout: 120000, maxBuffer: 64 * 1024 * 1024, windowsHide: true });
  const buf = r && r.stdout;
  return buf && buf.length > 4096 ? buf : null;
}

/** audd.io 音乐识别（需 token）：抽 12s 片段上传 */
async function auddIdentify(file, meta, opts) {
  const token = opts.auddToken || (process.env && process.env.RR_AUDD_TOKEN);
  if (!token) return { ok: false, needKey: true, note: '未配置 RR_AUDD_TOKEN，音乐识别跳过（建库或配 key 后可给出曲名/艺术家/专辑）。' };
  const { ffmpeg } = bins();
  if (!ffmpeg) return { ok: false, note: '未找到 ffmpeg：无法抽取音频片段。' };
  const dur = meta.durationSec || 0;
  const at = dur > 30 ? Math.min(dur * 0.3, dur - 14) : 0;
  const wav = grabAudioWav(ffmpeg, file, at, 12);
  if (!wav) return { ok: false, note: '音频抽取失败（可能无音轨）。' };
  try {
    const fd = new FormData();
    fd.append('api_token', token);
    fd.append('return', 'apple_music,spotify');
    fd.append('file', new Blob([wav], { type: 'audio/wav' }), 'rr_clip.wav');
    const res = await fetch('https://api.audd.io/', { method: 'POST', body: fd });
    const j = await res.json().catch(() => ({}));
    if (j && j.status === 'success' && j.result) {
      return {
        ok: true,
        source: 'audd',
        queryAtSec: round(at, 2),
        title: j.result.title, artist: j.result.artist, album: j.result.album,
        releaseDate: j.result.release_date, timecode: j.result.timecode,
        songLink: j.result.song_link || null,
      };
    }
    return { ok: false, note: 'audd 未识别到曲目' + (j && j.error ? '：' + (j.error.error_message || j.error) : '') };
  } catch (e) {
    return { ok: false, note: 'audd 请求失败：' + ((e && e.message) || e) };
  }
}

/** SauceNAO 图片识别（需 key）：单帧上传 */
async function sauceIdentify(file, meta, opts) {
  const key = opts.sauceKey || (process.env && process.env.RR_SAUCENAO_KEY);
  if (!key) return { ok: false, needKey: true, note: '未配置 RR_SAUCENAO_KEY，插画/漫画识别跳过。' };
  const { ffmpeg } = bins();
  if (!ffmpeg) return { ok: false, note: '未找到 ffmpeg。' };
  const jpg = grabFrameJpeg(ffmpeg, file, Math.max(0, (meta.durationSec || 0) * 0.4));
  if (!jpg) return { ok: false, note: '抽帧失败。' };
  try {
    const fd = new FormData();
    fd.append('output_type', '2');
    fd.append('api_key', key);
    fd.append('db', '999');
    fd.append('file', new Blob([jpg], { type: 'image/jpeg' }), 'rr_frame.jpg');
    const res = await fetch('https://saucenao.com/search.php', { method: 'POST', body: fd });
    const j = await res.json().catch(() => ({}));
    const results = (j && j.results) || [];
    const hits = results
      .filter((x) => x && x.header && Number(x.header.similarity) > 55)
      .slice(0, 5)
      .map((x) => ({
        similarity: Number(x.header.similarity),
        index: x.header.index_id,
        title: (x.data && (x.data.title || x.data.jp_name || x.data.source)) || null,
        author: (x.data && (x.data.author_name || x.data.member_name)) || null,
        part: (x.data && x.data.part) || null,
        extUrls: (x.data && x.data.ext_urls) || [],
      }));
    if (!hits.length) return { ok: false, note: 'SauceNAO 无高置信命中' };
    return { ok: true, source: 'saucenao', hits };
  } catch (e) {
    return { ok: false, note: 'SauceNAO 请求失败：' + ((e && e.message) || e) };
  }
}

/* ------------------------------------------------------------------ 主入口 */

/**
 * identifyFile(file, opts) -> 认源结果
 * opts: { samples, timeoutMs, maxSeconds, skipTraceMoe, skipLocal }
 */
export async function identifyFile(file, opts = {}) {
  const notes = [];
  if (!file || !fs.existsSync(file)) return { ok: false, note: '文件不存在：' + file };

  const { ffprobe } = bins();
  if (!ffprobe) return { ok: false, note: '未找到 ffprobe。' };

  // 元数据（复用 framescan 的 probe 逻辑：这里做精简版）
  const pr = spawnSync(ffprobe, ['-v', 'error', '-show_format', '-show_streams', '-of', 'json', file], {
    timeout: 60000, maxBuffer: 16 * 1024 * 1024, windowsHide: true, encoding: 'utf8',
  });
  let meta = { durationSec: 0, hasVideo: false, hasAudio: false };
  if (pr && pr.status === 0) {
    try {
      const j = JSON.parse(pr.stdout || '{}');
      const streams = j.streams || [];
      const v = streams.find((s) => s.codec_type === 'video' && !(s.disposition && s.disposition.attached_pic));
      const a = streams.find((s) => s.codec_type === 'audio');
      meta = {
        durationSec: Number((j.format || {}).duration) || 0,
        hasVideo: !!v,
        hasAudio: !!a,
        width: v ? v.width : null,
        height: v ? v.height : null,
      };
    } catch { notes.push('ffprobe 输出解析失败。'); }
  } else {
    notes.push('ffprobe 读取失败：' + String((pr && pr.stderr) || '').slice(0, 200));
  }

  const out = {
    ok: true,
    file,
    meta,
    video: null,
    anime: null,
    audio: null,
    local: null,
    vindex: null,
    acr: null,
    music: null,
    art: null,
    meta2: null,
    sources: sourcesStatus(opts),
    best: null,
    notes,
  };

  // 1) 动漫识别（trace.moe）
  if (meta.hasVideo && !opts.skipTraceMoe) {
    try {
      const r = await traceMoeIdentify(file, meta, opts);
      out.anime = r;
      if (r.notes && r.notes.length) notes.push(...r.notes);
      if (r.ok && r.best) {
        out.best = {
          kind: 'anime',
          title: r.best.title,
          episode: r.best.episode,
          fromSec: r.best.fromSec,
          toSec: r.best.toSec,
          fromMs: r.best.fromSec != null ? Math.round(r.best.fromSec * 1000) : null,
          toMs: r.best.toSec != null ? Math.round(r.best.toSec * 1000) : null,
          confidence: r.best.confidence,
          source: 'trace.moe',
        };
        // AniList 元数据补全（集数/年份/评分/工作室/封面）
        if (r.best.anilistId) {
          try {
            const en = await anilistEnrich(r.best.anilistId, opts.timeoutMs);
            out.meta2 = en && en.ok ? en : null;
            if (!en || !en.ok) notes.push('AniList 元数据补全失败：' + ((en && en.note) || '未知'));
          } catch (e) { notes.push('AniList 补全异常：' + ((e && e.message) || e)); }
        }
      }
    } catch (e) {
      notes.push('trace.moe 识别异常：' + ((e && e.message) || e));
    }
  } else if (!meta.hasVideo) {
    notes.push('没有视频流，跳过画面识别。');
  }

  // 2) 本地参考库（音视频指纹）
  if (!opts.skipLocal) {
    try {
      const r = await localLibraryIdentify(file, meta, opts);
      out.local = r;
      if (r && r.ok && r.identification) {
        if (!out.best || (r.identification.confidence || 0) > (out.best.confidence || 0)) {
          out.best = {
            kind: 'local-library',
            title: r.identification.title,
            episode: null,
            fromSec: (r.segments && r.segments[0] && r.segments[0].startSec) || null,
            toSec: (r.segments && r.segments[0] && r.segments[0].endSec) || null,
            confidence: r.identification.confidence || 0,
            source: 'local-library',
            refId: r.identification.refId || null,
          };
        }
      }
    } catch (e) {
      notes.push('本地库比对异常：' + ((e && e.message) || e));
    }
  }

  // 2b) 本地视觉检索库（真人影视/电视剧/游戏CG/二创：画面 → 作品 + 时间偏移，零 key）
  if (meta.hasVideo && !opts.skipVindex) {
    try {
      const vx = vindexQuery(file, {
        samples: opts.samples,
        maxDist: opts.maxDist,
        entryId: opts.vindexEntry,
      });
      out.vindex = vx;
      if (vx && vx.ok && vx.best) {
        const b = vx.best;
        const c = b.confidence;
        if (!out.best || c > (out.best.confidence || 0)) {
          const offMs = Math.max(0, b.offsetMs || 0);
          out.best = {
            kind: 'visual',
            title: b.title,
            episode: null,
            fromSec: Math.round(offMs / 100) / 10,
            toSec: Math.round((offMs + (meta.durationSec || 0) * 1000) / 100) / 10,
            confidence: c,
            source: 'vindex',
            offsetMs: b.offsetMs,
            matchedFrames: b.matchedFrames,
            totalFrames: b.totalFrames,
            meanDist: b.meanDist,
          };
        }
        if (vx.notes && vx.notes.length) notes.push(...vx.notes);
      } else if (vx && !vx.ok && vx.note) {
        notes.push('视觉检索：' + vx.note);
      }
    } catch (e) {
      notes.push('视觉检索异常：' + ((e && e.message) || e));
    }
  }

  // 2c) ACRCloud 音频识别（需 key）：只认音乐/BGM，不认影视画面
  if (meta.hasAudio && !opts.skipAcr) {
    try {
      const a = await acrIdentify(file, opts);
      out.acr = a;
      if (a && a.ok && a.title) {
        const c = Math.min(0.9, (Number(a.score) || 60) / 100);
        if (!out.best || c > (out.best.confidence || 0)) {
          out.best = {
            kind: 'music',
            title: a.title,
            artist: a.artist,
            album: a.album,
            fromSec: a.queryAtSec,
            fromMs: a.queryAtSec != null ? Math.round(a.queryAtSec * 1000) : null,
            confidence: c,
            source: 'acrcloud',
          };
        }
      } else if (a && a.note && !a.needKey) {
        notes.push('ACRCloud：' + a.note);
      }
    } catch (e) {
      notes.push('ACRCloud 识别异常：' + ((e && e.message) || e));
    }
  }

  // 3) 音频结构（BGM/人声/静音 + 节拍）
  if (meta.hasAudio) {
    try {
      const a = audioStructure(file, meta, opts);
      out.audio = a;
      if (a.notes && a.notes.length) notes.push(...a.notes);
    } catch (e) {
      notes.push('音频结构分析异常：' + ((e && e.message) || e));
    }
    // 3b) 音乐识别（audd，需 key）：回答「BGM 是哪首/什么版本」
    if (!opts.skipMusic) {
      try {
        const mu = await auddIdentify(file, meta, opts);
        out.music = mu;
        if (mu.notes) notes.push(mu.notes);
        if (mu.ok && mu.title) {
          const c = 0.8;
          if (!out.best || c > (out.best.confidence || 0)) {
            out.best = { kind: 'music', title: mu.title, artist: mu.artist, album: mu.album, fromSec: mu.queryAtSec, fromMs: mu.queryAtSec != null ? Math.round(mu.queryAtSec * 1000) : null, confidence: c, source: 'audd' };
          }
        }
      } catch (e) { notes.push('音乐识别异常：' + ((e && e.message) || e)); }
    }
  }
  // 3c) 插画/漫画/游戏立绘识别（SauceNAO，需 key）
  if (meta.hasVideo && !opts.skipArt) {
    try {
      const ar = await sauceIdentify(file, meta, opts);
      out.art = ar;
      if (ar.notes) notes.push(ar.notes);
    } catch (e) { notes.push('绘画识别异常：' + ((e && e.message) || e)); }
  }

  // 4) 在线识别钩子（用户自建代理，覆盖真人影视）
  const hook = process.env.RR_TRACE_URL || opts.onlineUrl;
  if (hook && !opts.skipOnline) {
    try {
      const body = JSON.stringify({ path: file, durationSec: meta.durationSec, hasAudio: meta.hasAudio, hasVideo: meta.hasVideo });
      const res = await fetch(hook, { method: 'POST', headers: { 'content-type': 'application/json' }, body });
      const j = await res.json().catch(() => ({}));
      out.online = { enabled: true, ok: !!res.ok, status: res.status, data: j };
      if (res.ok && j && (j.title || j.work)) {
        const c = j.confidence != null ? Number(j.confidence) : 0.6;
        if (!out.best || c > (out.best.confidence || 0)) {
          out.best = {
            kind: 'online', title: j.title || j.work, episode: j.episode != null ? j.episode : null,
            fromSec: j.fromSec != null ? j.fromSec : null, toSec: j.toSec != null ? j.toSec : null,
            confidence: c, source: 'online-proxy',
          };
        }
      }
    } catch (e) {
      notes.push('在线识别钩子失败：' + ((e && e.message) || e));
    }
  }

  if (!out.best) {
    notes.push('未确认到具体作品。补齐路径：①动漫/番剧→trace.moe 需要联网，确认网络可达；②真人影视/游戏CG/二创→用 rr_identify op=enroll 把已确认片段建档，之后同源片段即可自动定位；③配置 RR_TRACE_URL 指向自建识别代理。');
  }

  // 毫秒级统一补齐（凡是给了秒的，都给一份 ms）
  if (out.best) {
    if (out.best.fromMs == null && out.best.fromSec != null) out.best.fromMs = Math.round(out.best.fromSec * 1000);
    if (out.best.toMs == null && out.best.toSec != null) out.best.toMs = Math.round(out.best.toSec * 1000);
  }

  return out;
}

/* --------------------------------------------------------- 渲染成可读文本 */

export function renderIdentify(r) {
  if (!r || !r.ok) return `认源未完成：${(r && r.note) || '无法读取该文件'}`;
  const L = [];
  const base = String(r.file).split(/[\\/]/).pop();
  L.push(`🕵️ 认源结果：${base}`);
  L.push(`时长 ${r.meta && r.meta.durationSec ? round(r.meta.durationSec, 2) : '?'}s　${r.meta && r.meta.hasVideo ? (r.meta.width + '×' + r.meta.height) : '无画面'}　${r.meta && r.meta.hasAudio ? '有音频' : '无音频'}`);
  L.push('');

  if (r.best) {
    const b = r.best;
    const pct = Math.round((b.confidence || 0) * 1000) / 10;
    L.push('—— 判定 ——');
    L.push(`作品：${b.title || '?'}${b.episode != null ? `　第 ${b.episode} 集` : ''}`);
    if (b.fromSec != null) {
      const fmt = (s) => {
        const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), ss = round(s % 60, 1);
        return (h ? h + ':' : '') + String(m).padStart(2, '0') + ':' + String(ss).padStart(4, '0');
      };
      L.push(`该集内区间：${fmt(b.fromSec)} – ${fmt(b.toSec != null ? b.toSec : b.fromSec)}（${round((b.toSec || b.fromSec) - b.fromSec, 2)}s）`);
    }
    L.push(`置信度 ${pct}%　来源 ${b.source}`);
    if (b.fromMs != null) L.push(`毫秒定位：${b.fromMs}ms${b.toMs != null ? ' – ' + b.toMs + 'ms' : ''}`);
    if (b.artist) L.push(`艺术家：${b.artist}${b.album ? '　专辑：' + b.album : ''}`);
    L.push('');
  } else {
    L.push('⚠️ 未确认到具体作品（见下方补齐路径）');
    L.push('');
  }

  if (r.meta2) {
    const m2 = r.meta2;
    L.push('—— 作品元数据（AniList）——');
    L.push(`${m2.format || '?'}　${m2.year || '?'} 年　共 ${m2.episodes != null ? m2.episodes : '?'} 集　单集 ${m2.durationMin != null ? m2.durationMin + ' 分钟' : '?'}　评分 ${m2.score != null ? m2.score : '?'}/100`);
    if (m2.studios && m2.studios.length) L.push(`制作：${m2.studios.join(' / ')}`);
    if (m2.genres && m2.genres.length) L.push(`类型：${m2.genres.join('、')}`);
    L.push('');
  }

  if (r.music) {
    if (r.music.ok) {
      L.push('—— 音乐识别（audd）——');
      L.push(`曲名：${r.music.title || '?'}${r.music.artist ? '　艺术家：' + r.music.artist : ''}${r.music.album ? '　专辑：' + r.music.album : ''}`);
      if (r.music.timecode) L.push(`曲内位置：${r.music.timecode}　本片采样点 ${r.music.queryAtSec}s`);
    } else if (r.music.needKey) {
      L.push('—— 音乐识别 ——');
      L.push(r.music.note || '未配置音乐识别 key。');
      L.push('');
    }
  }

  if (r.art && r.art.ok && r.art.hits && r.art.hits.length) {
    L.push('—— 绘画/截图识别（SauceNAO）——');
    for (const h of r.art.hits) {
      L.push(`· ${h.title || '?'}${h.author ? '　作者 ' + h.author : ''}${h.part ? '　' + h.part : ''}　相似度 ${h.similarity}%`);
    }
    L.push('');
  } else if (r.art && r.art.needKey) {
    L.push('—— 绘画识别 ——');
    L.push(r.art.note || '未配置 SauceNAO key。');
    L.push('');
  }

  if (r.anime && r.anime.samples && r.anime.samples.length) {
    L.push('—— 逐帧识别采样（trace.moe）——');
    for (const s of r.anime.samples) {
      if (!s.hit) { L.push(`· ${s.t}s　无匹配`); continue; }
      const h = s.hit;
      L.push(`· ${s.t}s　${h.title || '?'}${h.episode != null ? ' 第' + h.episode + '集' : ''}　该集 ${h.fromSec}s–${h.toSec}s　相似度 ${Math.round((h.similarity || 0) * 1000) / 10}%`);
    }
    L.push('');
  }

  if (r.anime && r.anime.candidates && r.anime.candidates.length) {
    L.push('—— 候选榜 ——');
    for (const c of r.anime.candidates) {
      L.push(`· ${c.title || '?'}${c.episode != null ? ' 第' + c.episode + '集' : ''}　票数 ${c.voteCount}　最高相似度 ${Math.round((c.bestSim || 0) * 1000) / 10}%${c.anilistId ? '　anilist ' + c.anilistId : ''}`);
    }
    L.push('');
  }

  if (r.anime && r.anime.montage) {
    L.push(`—— 混剪判定：命中 ${r.anime.distinctTitles} 个不同作品 ——`);
    for (const t of (r.anime.byTitle || [])) {
      L.push(`· ${t.title || '?'}${t.episode != null ? ' 第' + t.episode + '集' : ''}　占比 ${Math.round((t.share || 0) * 100)}%　该集 ${t.fromSec}s–${t.toSec}s`);
    }
    L.push('');
  }

  if (r.audio && r.audio.ok) {
    L.push('—— 音频结构（BGM / 人声 / 静音）——');
    L.push(`分析 ${r.audio.analyzedSec}s　节拍点 ${r.audio.beatCount} 个`);
    if (r.audio.musicSegments && r.audio.musicSegments.length) {
      L.push('音乐段：');
      for (const s of r.audio.musicSegments.slice(0, 20)) {
        L.push(`· ${s.startSec}s – ${s.endSec}s（${s.durSec}s）能量 ${s.avgEnergy}`);
      }
    }
    if (r.audio.speechSegments && r.audio.speechSegments.length) {
      L.push(`人声段：${r.audio.speechSegments.length} 段，首段 ${r.audio.speechSegments[0].startSec}s – ${r.audio.speechSegments[0].endSec}s`);
    }
    if (r.audio.beats && r.audio.beats.length) {
      L.push(`前 20 个节拍点：${r.audio.beats.slice(0, 20).map((b) => b.t + 's').join(' ')}`);
    }
    L.push('');
  }

  if (r.local && r.local.ok && r.local.identification) {
    L.push('—— 本地参考库命中 ——');
    L.push(`${r.local.identification.title}　置信 ${Math.round((r.local.identification.confidence || 0) * 1000) / 10}%　refId ${r.local.identification.refId || '—'}`);
    L.push('');
  }

  if (r.vindex && r.vindex.ok && r.vindex.best) {
    const b = r.vindex.best;
    L.push('—— 本地视觉检索命中（画面 → 作品）——');
    L.push(`${b.title}　置信 ${Math.round((b.confidence || 0) * 1000) / 10}%　命中 ${b.matchedFrames}/${b.totalFrames} 帧　平均距离 ${b.meanDist}`);
    L.push(`时间偏移 ${b.offsetMs}ms（±${b.offsetSpreadMs}ms）→ 对应源片 ${Math.max(0, Math.round(b.offsetMs / 1000))}s 起　源片 ${b.file}`);
    if (r.vindex.montage) L.push(`混剪：命中 ${r.vindex.distinctWorks} 个不同作品`);
    if (r.vindex.candidates && r.vindex.candidates.length > 1) {
      for (const c of r.vindex.candidates.slice(0, 4)) {
        L.push(`· 候选 ${c.title}　${Math.round(c.confidence * 100)}%　命中 ${c.matchedFrames}/${c.totalFrames}　偏移 ${c.offsetMs}ms`);
      }
    }
    L.push('');
  } else if (r.vindex && !r.vindex.ok && r.vindex.empty) {
    L.push('—— 本地视觉检索 ——');
    L.push(r.vindex.note || '视觉索引为空。');
    L.push('');
  }

  if (r.acr) {
    if (r.acr.ok) {
      L.push('—— ACRCloud 音乐识别 ——');
      L.push(`曲名：${r.acr.title || '?'}${r.acr.artist ? '　艺术家：' + r.acr.artist : ''}${r.acr.album ? '　专辑：' + r.acr.album : ''}`);
      L.push(`匹配分 ${r.acr.score != null ? r.acr.score : '?'}　曲内偏移 ${r.acr.playOffsetMs != null ? r.acr.playOffsetMs + 'ms' : '—'}　本片采样点 ${r.acr.queryAtSec}s　host ${r.acr.host}`);
      L.push('');
    } else if (r.acr.needKey) {
      L.push('—— ACRCloud 音乐识别 ——');
      L.push('未配置 key（' + r.acr.note + '）');
      L.push('');
    }
  }

  if (r.notes && r.notes.length) {
    L.push('—— 说明 ——');
    for (const n of r.notes) L.push('- ' + n);
  }
  if (r.sources && r.sources.length) {
    L.push('');
    L.push('—— 识别源状态 ——');
    for (const s of r.sources) {
      L.push(`· ${s.id}　${s.ready ? '✅ 可用' : '⚪ 未启用'}　覆盖 ${s.covers}${s.note ? '　· ' + s.note : ''}`);
    }
  }
  return L.join('\n');
}

export default { identifyFile, renderIdentify };
