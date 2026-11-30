/* analyze.js — 逆向复刻工坊 · 成片自动分析层（零依赖 ESM）
 *
 * 设计原则：
 *  1. 自包含：只用 node 内置模块（spawnSync/fs/path），不 import core.js，
 *     避免 core.js <-> analyze.js 循环依赖；ffprobe 逻辑在此独立实现一份。
 *  2. 优雅降级：外部工具缺失或某子步骤失败，不抛异常，记进 notes[] 后继续，
 *     能算多少算多少。
 *  3. 可测：scoreGenres() 是纯函数（不吃 IO），verify-core 可直接单测。
 *
 * 输出：analyzeFile(file) -> {
 *   ok, meta(ffprobe), features, classification:{verdict,confidence,scores,evidence}, notes[]
 * }
 */

import { spawnSync } from 'node:child_process';

/* ------------------------------------------------------------------ 常量 */

// ffmpeg/ffprobe 已知安装路径（PATH 找不到时兜底）
const FFMPEG_PATHS = [
  'C:\\Tools\\ffmpeg\\bin\\ffmpeg.exe',
  'D:\\Tools\\ffmpeg\\bin\\ffmpeg.exe',
  'C:\\ffmpeg\\bin\\ffmpeg.exe',
];
const FFPROBE_PATHS = [
  'C:\\Tools\\ffmpeg\\bin\\ffprobe.exe',
  'D:\\Tools\\ffmpeg\\bin\\ffprobe.exe',
  'C:\\ffmpeg\\bin\\ffprobe.exe',
];

// 采样上限：视觉/音频只取前 900 秒，避免超长片把内存/耗时顶穿
const SAMPLE_SECONDS = 900;
const CUT_SCENE_THRESHOLD = 0.20;

/* ------------------------------------------------------------ 小工具函数 */

function clamp(v, lo, hi) { return v < lo ? lo : v > hi ? hi : v; }
function mean(a) { if (!a.length) return 0; let s = 0; for (const x of a) s += x; return s / a.length; }
function median(a) {
  if (!a.length) return 0;
  const b = a.slice().sort((x, y) => x - y);
  const m = b.length >> 1;
  return b.length % 2 ? b[m] : (b[m - 1] + b[m]) / 2;
}
function std(a) { if (a.length < 2) return 0; const mu = mean(a); let s = 0; for (const x of a) s += (x - mu) * (x - mu); return Math.sqrt(s / (a.length - 1)); }
function round(v, d) { const p = Math.pow(10, d || 0); return Math.round(v * p) / p; }

/* 解析可执行文件：先查 PATH，再查已知 winPaths —— 返回可用的绝对/裸名，找不到返回 null */
function resolveBin(name, extraPaths) {
  const cands = [name, name + '.exe'].concat(extraPaths || []);
  for (const c of cands) {
    try {
      const r = spawnSync(c, ['-version'], { timeout: 5000, windowsHide: true, encoding: 'utf8' });
      if (r && r.status === 0) return c;
    } catch (e) { /* 试下一个 */ }
  }
  return null;
}

/* -------------------------------------------------------------- ffprobe 元数据 */

function probeStreams(ffprobe, file) {
  const r = spawnSync(ffprobe, ['-v', 'error', '-show_format', '-show_streams', '-of', 'json', file], {
    timeout: 30000, maxBuffer: 8 * 1024 * 1024, windowsHide: true, encoding: 'utf8',
  });
  if (!r || r.status !== 0) {
    const err = (r && (r.stderr || '')) || 'ffprobe 执行失败';
    return { ok: false, note: String(err).split('\n').slice(-3).join(' ').trim() };
  }
  let j;
  try { j = JSON.parse(r.stdout); } catch (e) { return { ok: false, note: 'ffprobe JSON 解析失败' }; }
  const streams = j.streams || [];
  const fmt = j.format || {};
  const v = streams.find((s) => s.codec_type === 'video');
  const a = streams.find((s) => s.codec_type === 'audio');
  const fps = v && v.r_frame_rate ? (() => { const p = String(v.r_frame_rate).split('/'); return Number(p[0]) / Number(p[1] || 1); })() : null;
  return {
    ok: true,
    durationSec: Number(fmt.duration) || (v && Number(v.duration)) || 0,
    bitRate: Number(fmt.bit_rate) || 0,
    formatName: fmt.format_name || '',
    hasVideo: !!v,
    hasAudio: !!a,
    video: v ? { codec: v.codec_name, width: v.width, height: v.height, fps: fps ? round(fps, 3) : null, pixFmt: v.pix_fmt } : null,
    audio: a ? { codec: a.codec_name, sampleRate: Number(a.sample_rate) || 0, channels: a.channels } : null,
  };
}

/* -------------------------------------------------------------- 切点/镜长统计 */

function detectCuts(ffmpeg, file, durationSec) {
  const vf = "select='gt(scene," + CUT_SCENE_THRESHOLD + ")',showinfo";
  const r = spawnSync(ffmpeg, ['-hide_banner', '-nostats', '-i', file, '-vf', vf, '-an', '-f', 'null', '-'], {
    timeout: 180000, maxBuffer: 64 * 1024 * 1024, windowsHide: true, encoding: 'utf8',
  });
  const stderr = (r && r.stderr) || '';
  const cuts = [];
  const re = /pts_time:([0-9]+(?:\.[0-9]+)?)/g;
  let m;
  while ((m = re.exec(stderr)) !== null) {
    const t = Number(m[1]);
    if (isFinite(t)) cuts.push(t);
  }
  // 去重 + 排序
  cuts.sort((x, y) => x - y);
  const uniq = [];
  for (const t of cuts) { if (!uniq.length || t - uniq[uniq.length - 1] > 0.04) uniq.push(t); }

  const dur = durationSec && durationSec > 0 ? durationSec : (uniq.length ? uniq[uniq.length - 1] : 0);
  const shotDurations = [];
  if (uniq.length) {
    for (let i = 1; i < uniq.length; i++) shotDurations.push(uniq[i] - uniq[i - 1]);
    if (dur > uniq[uniq.length - 1]) shotDurations.push(dur - uniq[uniq.length - 1]);
  } else if (dur > 0) {
    shotDurations.push(dur); // 全片一个镜头
  }
  const cpm = dur > 0 ? (uniq.length / (dur / 60)) : 0;
  const shortShots = shotDurations.filter((x) => x < 1).length;
  return {
    cutCount: uniq.length,
    cuts: uniq,
    shotDurations,
    cpm: round(cpm, 2),
    avgShotSec: round(mean(shotDurations), 2),
    medianShotSec: round(median(shotDurations), 2),
    longestShotSec: round(shotDurations.length ? Math.max(...shotDurations) : 0, 2),
    shortShotRatio: shotDurations.length ? round(shortShots / shotDurations.length, 3) : 0,
  };
}

/* -------------------------------------------------------------- 视觉采样 */

// 用 fps=1 抽帧 -> rawvideo rgb24 -> Buffer，做亮度/饱和度/调色板；另一路 32x18 做字幕/黑边
function sampleVisual(ffmpeg, file) {
  const out = { ok: false, brightness: 0, saturation: 0, palette: [], subtitleLikelihood: 0, letterbox: false };
  // 第一路：16x16
  const r1 = spawnSync(ffmpeg, ['-hide_banner', '-nostats', '-i', file, '-t', String(SAMPLE_SECONDS),
    '-vf', 'fps=1,scale=16:16', '-an', '-sn', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], {
    timeout: 180000, maxBuffer: 256 * 1024 * 1024, windowsHide: true,
  });
  const buf1 = r1 && r1.stdout;
  if (!buf1 || !buf1.length) return out;
  const F1 = 16 * 16 * 3;
  const frames1 = Math.floor(buf1.length / F1);

  let bSum = 0, sSum = 0, px = 0;
  const buckets = new Map(); // key(4bit) -> count
  for (let f = 0; f < frames1; f++) {
    const base = f * F1;
    for (let i = 0; i < F1; i += 3) {
      const r = buf1[base + i], g = buf1[base + i + 1], b = buf1[base + i + 2];
      const luma = 0.299 * r + 0.587 * g + 0.114 * b;
      bSum += luma;
      const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
      sSum += mx === 0 ? 0 : (mx - mn) / mx;
      px++;
      const key = ((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4);
      buckets.set(key, (buckets.get(key) || 0) + 1);
    }
  }
  out.brightness = round(bSum / Math.max(px, 1) / 255, 3);
  out.saturation = round(sSum / Math.max(px, 1), 3);

  const totalPx = px || 1;
  const top = [...buckets.entries()].sort((a, b) => b[1] - a[1]).slice(0, 6);
  out.palette = top.map(([key, cnt]) => {
    const r = ((key >> 8) & 0xf) * 16 + 8, g = ((key >> 4) & 0xf) * 16 + 8, b = (key & 0xf) * 16 + 8;
    const hex = '#' + [r, g, b].map((x) => clamp(x, 0, 255).toString(16).padStart(2, '0')).join('');
    return { hex, ratio: round(cnt / totalPx, 3) };
  });

  // 黑边检测（基于 16x16 帧的顶/底行）
  let lbFrames = 0;
  for (let f = 0; f < frames1; f++) {
    const base = f * F1;
    let topL = 0, botL = 0;
    for (let c = 0; c < 16; c++) {
      const ti = base + (0 * 16 + c) * 3;
      const bi = base + (15 * 16 + c) * 3;
      topL += 0.299 * buf1[ti] + 0.587 * buf1[ti + 1] + 0.114 * buf1[ti + 2];
      botL += 0.299 * buf1[bi] + 0.587 * buf1[bi + 1] + 0.114 * buf1[bi + 2];
    }
    topL /= 16; botL /= 16;
    if (topL < 24 && botL < 24) lbFrames++;
  }
  out.letterbox = frames1 > 0 && lbFrames / frames1 > 0.5;

  // 第二路：32x18 估字幕（底部条带亮度/对比度）
  const r2 = spawnSync(ffmpeg, ['-hide_banner', '-nostats', '-i', file, '-t', String(SAMPLE_SECONDS),
    '-vf', 'fps=1,scale=32:18', '-an', '-sn', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], {
    timeout: 180000, maxBuffer: 256 * 1024 * 1024, windowsHide: true,
  });
  const buf2 = r2 && r2.stdout;
  if (buf2 && buf2.length) {
    const W = 32, H = 18, F2 = W * H * 3;
    const frames2 = Math.floor(buf2.length / F2);
    // 字幕区：底部 20% (y >= 14)
    let score = 0, count = 0;
    for (let f = 0; f < frames2; f++) {
      const base = f * F2;
      const lumas = [];
      for (let y = 14; y < H; y++) {
        for (let x = 0; x < W; x++) {
          const i = base + (y * W + x) * 3;
          lumas.push(0.299 * buf2[i] + 0.587 * buf2[i + 1] + 0.114 * buf2[i + 2]);
        }
      }
      const mu = mean(lumas);
      const contrast = std(lumas);
      // 文字特征：中等偏亮的平均亮度 + 明显局部对比
      const bright = lumas.filter((l) => l > 190).length / lumas.length;
      score += clamp((contrast / 55) * 0.6 + bright * 1.2, 0, 1);
      count++;
    }
    out.subtitleLikelihood = count ? round(clamp(score / count, 0, 1), 3) : 0;
  }
  out.ok = true;
  out.frames = frames1;
  return out;
}

/* -------------------------------------------------------------- 音频包络 + BPM */

function sampleAudio(ffmpeg, file) {
  const out = { ok: false, energy8: new Array(8).fill(0), energyArc: 0, bpm: null, bpmConfidence: 0, rms: 0 };
  const AR = 8000, HOP = 512;
  const r = spawnSync(ffmpeg, ['-hide_banner', '-nostats', '-i', file, '-t', String(SAMPLE_SECONDS),
    '-vn', '-ac', '1', '-ar', String(AR), '-f', 's16le', '-'], {
    timeout: 180000, maxBuffer: 256 * 1024 * 1024, windowsHide: true,
  });
  const buf = r && r.stdout;
  if (!buf || buf.length < 4) return out;
  const nSamp = Math.floor(buf.length / 2);
  const env = [];
  for (let s = 0; s + HOP <= nSamp; s += HOP) {
    let acc = 0;
    for (let i = 0; i < HOP; i++) { const v = buf.readInt16LE((s + i) * 2) / 32768; acc += v * v; }
    env.push(Math.sqrt(acc / HOP));
  }
  if (!env.length) return out;
  const maxE = Math.max(...env) || 1e-9;
  // energy8：分 8 段取均值后按峰值归一
  const seg = Math.max(1, Math.floor(env.length / 8));
  const energy8 = [];
  for (let k = 0; k < 8; k++) {
    const part = env.slice(k * seg, k === 7 ? env.length : (k + 1) * seg);
    energy8.push(part.length ? mean(part) / maxE : 0);
  }
  out.energy8 = energy8.map((x) => round(x, 3));
  out.energyArc = round(std(energy8), 3);
  out.rms = round(mean(env), 4);

  // onset = 正向差分
  const onset = [];
  for (let i = 1; i < env.length; i++) onset.push(Math.max(0, env[i] - env[i - 1]));
  const envRate = AR / HOP; // 约 15.625 帧/秒
  // 自相关，lag 对应 60-180 BPM
  let best = 0, bestLag = 0, energy = 0;
  for (const o of onset) energy += o * o;
  if (energy > 1e-9) {
    const minLag = Math.max(2, Math.floor(envRate * 60 / 180)); // 180BPM
    const maxLag = Math.min(Math.floor(envRate * 60 / 60), onset.length - 1); // 60BPM
    for (let lag = minLag; lag <= maxLag; lag++) {
      let acc = 0;
      for (let i = 0; i + lag < onset.length; i++) acc += onset[i] * onset[i + lag];
      acc /= (onset.length - lag);
      if (acc > best) { best = acc; bestLag = lag; }
    }
  }
  if (bestLag > 0) {
    const bpm = 60 * envRate / bestLag;
    // 置信度 = 归一化自相关峰
    const conf = clamp(best / (energy / onset.length + 1e-9) * 0.15, 0, 1);
    if (bpm >= 50 && bpm <= 200) { out.bpm = Math.round(bpm); out.bpmConfidence = round(conf, 3); }
  }
  out.ok = true;
  return out;
}

/* -------------------------------------------------------------- 类型判定（纯函数） */

// features: { durationSec, hasVideo, hasAudio, width, height, aspect, cpm, medianShotSec, avgShotSec,
//   longestShotSec, shortShotRatio, bpm, bpmConfidence, energy8, energyArc, saturation, brightness,
//   subtitleLikelihood, letterbox, palette }
// 返回 { verdict, confidence, scores:[{id,label,score,reasons}], evidence:[...] }
// 序：镜头结构 > 声音形态 > 视觉 > 时长（结构命中权重最大，同分时结构优先）
export function scoreGenres(features) {
  const f = features || {};
  const d = Number(f.durationSec) || 0;
  const aspect = f.aspect || (f.width && f.height ? (f.height > f.width ? 'vertical' : f.width === f.height ? 'square' : 'horizontal') : 'unknown');
  const vertical = aspect === 'vertical';
  const horizontal = aspect === 'horizontal';
  const c = Number(f.cpm) || 0;
  const m = Number(f.medianShotSec) || 0;
  const sr = Number(f.shortShotRatio) || 0;
  const sat = Number(f.saturation) || 0;
  const sub = Number(f.subtitleLikelihood) || 0;
  const lb = !!f.letterbox;
  const bpm = f.bpm == null ? null : Number(f.bpm);
  const bpmConf = Number(f.bpmConfidence) || 0;
  const hasBpm = bpm != null && bpmConf >= 0.25;
  const eArc = Number(f.energyArc) || 0;
  const e8 = Array.isArray(f.energy8) && f.energy8.length === 8 ? f.energy8 : [0, 0, 0, 0, 0, 0, 0, 0];
  const eRise = e8[7] - e8[0];                 // 能量是否上扬
  const eHighVar = eArc >= 0.22;               // 能量起伏大（现场/欢呼/鼓点强）

  // 时长档
  const shortDur = d > 0 && d <= 65;
  const gamePvDur = d > 0 && d <= 120;
  const midDur = d > 65 && d <= 360;           // 1–6 分钟
  const microFilmDur = d > 300 && d <= 900;    // 5–15 分钟
  const longDur = d > 600;                      // 10 分钟以上
  const animeDur = d >= 1250 && d <= 1650;      // 约 21–27.5 分钟（番剧单集）
  // 剪辑密度档
  const highCut = c >= 40;
  const veryHighCut = c >= 60;
  const lowCut = c > 0 && c <= 12;   // c=0 表示无切点数据，不能当"低切"
  const midCut = c > 12 && c < 40;
  const veryShortShots = m > 0 && m <= 1.5;
  const longShots = m >= 4;
  const highShort = sr >= 0.5;

  // 定义 9 个类型
  const G = {};
  const def = (id, label) => { G[id] = { id, label, score: 0, reasons: [] }; };
  def('short', '短视频切片');
  def('ad', '广告TVC');
  def('promo', '企业城市宣传片');
  def('doc', '纪录片');
  def('gala', '晚会实录');
  def('mv', 'MV');
  def('microfilm', '微电影');
  def('anime', '动画番剧');
  def('gamepv', '游戏PV');

  const add = (id, w, cond, reason) => { if (cond) { G[id].score += w; G[id].reasons.push(reason); } };

  // —— 短视频切片（竖屏、短、极密切、有节拍）
  add('short', 6, vertical, '竖屏画幅');
  add('short', 5, shortDur, '时长短(≤65s)');
  add('short', 5, highCut, '高切点密度');
  add('short', 4, hasBpm, '强节拍');
  add('short', 3, sat >= 0.4, '色彩饱和');
  add('short', 2, veryHighCut, '极密切点');
  add('short', 2, highShort, '大量<1s短镜');

  // —— 广告TVC（短、密切、饱和、横屏、上扬）
  add('ad', 6, shortDur, '时长短(≤60s)');
  add('ad', 6, highCut, '高切点密度');
  add('ad', 5, sat >= 0.5, '高饱和精致调色');
  add('ad', 4, horizontal, '横屏成片');
  add('ad', 3, hasBpm, '有配乐节拍');
  add('ad', 2, eRise > 0.1, '能量上扬');

  // —— 企业城市宣传片（中长、横屏、饱和、电影感黑边、航拍长镜）
  add('promo', 5, midDur || (d > 90 && d <= 480), '中长时长');
  add('promo', 4, horizontal, '横屏成片');
  add('promo', 4, sat >= 0.45, '高饱和写实调色');
  add('promo', 3, midCut || lowCut, '中低切点密度(含长镜航拍)');
  add('promo', 3, lb, '电影感黑边');
  add('promo', 2, sub >= 0.3, '含字幕/解说');

  // —— 纪录片（长、长镜、横屏、偏冷、有字幕）
  add('doc', 6, longDur, '长时长(>10min)');
  add('doc', 5, lowCut, '低切点密度(长镜头)');
  add('doc', 4, longShots, '长镜头为主');
  add('doc', 3, horizontal, '横屏成片');
  add('doc', 3, sub >= 0.4, '大量字幕/解说');
  add('doc', 2, sat > 0 && sat < 0.45, '写实偏冷却调色');

  // —— 晚会实录（长、横屏、低切、能量起伏大、现场）
  add('gala', 6, longDur, '长时长(整场)');
  add('gala', 5, horizontal, '横屏成片');
  add('gala', 4, lowCut || midCut, '长镜/中低切');
  add('gala', 4, eHighVar, '能量起伏大(现场/欢呼/鼓点)');
  add('gala', 3, sat >= 0.4, '舞台饱和光');
  add('gala', 2, sub >= 0.3, '含字幕/节目单');

  // —— MV（中长、密切、强节拍、横屏、饱和）
  add('mv', 5, midDur, 'MV常见时长(1–6min)');
  add('mv', 5, highCut, '高切点密度');
  add('mv', 6, hasBpm, '强节拍(卡点)');
  add('mv', 4, horizontal, '横屏成片');
  add('mv', 3, sat >= 0.5, '高饱和风格化');
  add('mv', 2, eHighVar, '能量/情绪起伏');

  // —— 微电影（中长、横屏、电影感、中切、叙事字幕）
  add('microfilm', 5, microFilmDur, '中长时长(5–15min)');
  add('microfilm', 4, horizontal, '横屏成片');
  add('microfilm', 4, lb, '电影感黑边');
  add('microfilm', 3, midCut, '中等切点密度');
  add('microfilm', 2, sub >= 0.4, '大量对白字幕');
  add('microfilm', 2, sat < 0.5, '偏写实调色');

  // —— 动画番剧（约24min、密切、横屏、饱和、有配乐/字幕）
  add('anime', 6, animeDur, '番剧单集时长(约24min)');
  add('anime', 6, highCut, '高切点密度(动画节奏)');
  add('anime', 4, horizontal, '横屏成片');
  add('anime', 4, sat >= 0.5, '高饱和动画调色');
  add('anime', 3, hasBpm, '有配乐');
  add('anime', 2, sub >= 0.4, '含字幕');

  // —— 游戏PV（短、极密切、高饱和、有节拍、能量高）
  add('gamepv', 6, gamePvDur, 'PV时长(≤120s)');
  add('gamepv', 3, horizontal, '横屏成片');
  add('gamepv', 7, veryHighCut, '极密切点(PV快剪)');
  add('gamepv', 5, sat >= 0.55, '高饱和炫光');
  add('gamepv', 4, hasBpm, '强节拍');
  add('gamepv', 3, eHighVar || eRise > 0.15, '能量爆点');
  add('gamepv', 2, lb, '电影感黑边');

  const scores = Object.values(G).sort((a, b) => b.score - a.score);
  const top = scores[0], second = scores[1] || { score: 0 };

  if (!top || top.score < 8 || top.reasons.length < 2) {
    return { verdict: '未识别', confidence: 0, scores: scores.map((s) => ({ id: s.id, label: s.label, score: s.score, reasons: s.reasons })), evidence: ['特征不足以判定任一类型'] };
  }

  const margin = top.score - second.score;
  const confidence = round(clamp((margin / Math.max(top.score, 1)) * 0.65 + Math.min(top.score / 30, 1) * 0.35, 0, 1), 3);

  const evidence = top.reasons.slice(0, 5);
  // 附若干关键特征叙述，作为可核对的依据
  const featBits = [];
  if (d) featBits.push(`时长${round(d, 1)}s`);
  if (c) featBits.push(`${round(c, 1)}切/分`);
  if (m) featBits.push(`中位镜长${round(m, 2)}s`);
  if (aspect && aspect !== 'unknown') featBits.push(aspect === 'vertical' ? '竖屏' : aspect === 'horizontal' ? '横屏' : '方屏');
  if (hasBpm) featBits.push(`BPM≈${bpm}`);
  if (featBits.length) evidence.push('关键特征：' + featBits.join('，'));

  return {
    verdict: top.label,
    confidence,
    scores: scores.map((s) => ({ id: s.id, label: s.label, score: s.score, reasons: s.reasons })),
    evidence,
  };
}

// 分类别名（便于外部按不同语义调用）
export const classify = scoreGenres;

/* -------------------------------------------------------------- 主入口 */

export function analyzeFile(file, opts) {
  const notes = [];
  const options = opts || {};
  if (!file || typeof file !== 'string') {
    return { ok: false, note: '缺少文件路径', notes: ['缺少 file 参数'] };
  }

  const ffprobe = resolveBin('ffprobe', FFPROBE_PATHS);
  const ffmpeg = resolveBin('ffmpeg', FFMPEG_PATHS);
  if (!ffprobe) {
    return { ok: false, note: '未找到 ffprobe（PATH 与已知安装路径都没有）。请安装 ffmpeg 并加入 PATH。', notes };
  }

  // 1) 元数据
  let meta;
  try {
    meta = probeStreams(ffprobe, file);
  } catch (e) {
    return { ok: false, note: 'ffprobe 读取失败：' + (e && e.message || e), notes };
  }
  if (!meta.ok) {
    return { ok: false, note: '无法解析该文件（' + (meta.note || '未知') + '）', notes };
  }
  if (!meta.hasVideo) notes.push('该文件没有视频轨，视觉分析跳过（只做音频/时长分析）。');

  const durationSec = meta.durationSec || 0;
  const aspect = meta.video && meta.video.width && meta.video.height
    ? (meta.video.height > meta.video.width ? 'vertical' : meta.video.width === meta.video.height ? 'square' : 'horizontal')
    : 'unknown';

  // 2) 切点/镜长
  let cuts = { cutCount: 0, cuts: [], shotDurations: [], cpm: 0, avgShotSec: 0, medianShotSec: 0, longestShotSec: 0, shortShotRatio: 0 };
  if (ffmpeg && meta.hasVideo) {
    try { cuts = detectCuts(ffmpeg, file, durationSec); }
    catch (e) { notes.push('切点检测失败：' + (e && e.message || e)); }
  } else if (!ffmpeg) {
    notes.push('未找到 ffmpeg，切点/视觉/音频分析跳过。');
  }

  // 3) 视觉
  let vis = { ok: false, brightness: 0, saturation: 0, palette: [], subtitleLikelihood: 0, letterbox: false };
  if (ffmpeg && meta.hasVideo) {
    try { vis = sampleVisual(ffmpeg, file); }
    catch (e) { notes.push('视觉采样失败：' + (e && e.message || e)); }
  }

  // 4) 音频
  let aud = { ok: false, energy8: new Array(8).fill(0), energyArc: 0, bpm: null, bpmConfidence: 0, rms: 0 };
  if (ffmpeg && meta.hasAudio) {
    try { aud = sampleAudio(ffmpeg, file); }
    catch (e) { notes.push('音频分析失败：' + (e && e.message || e)); }
  } else if (!meta.hasAudio) {
    notes.push('无音频轨，节拍/能量分析跳过。');
  }

  const features = {
    durationSec: round(durationSec, 2),
    hasVideo: meta.hasVideo,
    hasAudio: meta.hasAudio,
    width: meta.video ? meta.video.width : null,
    height: meta.video ? meta.video.height : null,
    aspect,
    cpm: cuts.cpm,
    avgShotSec: cuts.avgShotSec,
    medianShotSec: cuts.medianShotSec,
    longestShotSec: cuts.longestShotSec,
    shortShotRatio: cuts.shortShotRatio,
    cutCount: cuts.cutCount,
    bpm: aud.bpm,
    bpmConfidence: aud.bpmConfidence,
    energy8: aud.energy8,
    energyArc: aud.energyArc,
    saturation: vis.saturation,
    brightness: vis.brightness,
    subtitleLikelihood: vis.subtitleLikelihood,
    letterbox: vis.letterbox,
    palette: vis.palette,
  };

  const classification = scoreGenres(features);

  if (!aud.ok && meta.hasAudio) notes.push('音频特征未取到（可能编码不受支持），BPM/能量留空。');
  if (!vis.ok && meta.hasVideo) notes.push('视觉特征未取到，调色/字幕/黑边留空。');

  return {
    ok: true,
    file,
    meta,
    features,
    classification,
    notes,
  };
}

export default { analyzeFile, scoreGenres, classify };
