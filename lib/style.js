/**
 * style.js — 风格档案 + 素材池批量体检（零依赖 ESM）
 *
 * 两件事：
 *  1) styleProfile(items)：给一组同风格素材（同作者/同系列/同账号），
 *     抽出「统一的风格向量」——亮度/饱和/对比/色温/色调/颗粒/锐度、
 *     镜头时长中位、切点密度、宽高比、帧率；并给出：
 *       - 一致性（每个维度的离散程度，越低说明越统一）
 *       - 离群条目（哪一条不像这一批）
 *       - 可执行参数（PS 曲线/色相饱和/色彩平衡数值、AE grade.filmic 参数、剪辑节奏指标）
 *  2) batchProbe(dir)：扫一个素材目录，出「规格表 + 价值分」，回答「哪些素材够格用」。
 *
 * 纪律：价值分是可解释的加权（分辨率/码率/时长/音轨/编码），不是主观好坏。
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { bins, frameScan } from './framescan.js';
import { imageScan } from './image.js';
import { audioScan } from './audio.js';

function round(v, d) { const p = Math.pow(10, d == null ? 3 : d); return Math.round(v * p) / p; }
function clamp(v, lo, hi) { return v < lo ? lo : v > hi ? hi : v; }
function mean(a) { if (!a || !a.length) return 0; let s = 0; for (const x of a) s += x; return s / a.length; }
function median(a) {
  if (!a || !a.length) return 0;
  const b = a.slice().sort((x, y) => x - y);
  const m = Math.floor(b.length / 2);
  return b.length % 2 ? b[m] : (b[m - 1] + b[m]) / 2;
}
function stdev(a) {
  if (!a || a.length < 2) return 0;
  const mu = mean(a);
  return Math.sqrt(mean(a.map((x) => (x - mu) * (x - mu))));
}
function cv(a) { const mu = mean(a); return mu ? stdev(a) / Math.abs(mu) : 0; }

const VIDEO_EXT = /\.(mp4|mkv|mov|avi|flv|webm|m4v|ts|wmv|mpg|mpeg)$/i;
const IMAGE_EXT = /\.(png|jpe?g|webp|bmp|tif|tiff)$/i;
const AUDIO_EXT = /\.(mp3|wav|flac|aac|m4a|ogg|opus)$/i;

export function kindOf(file) {
  if (VIDEO_EXT.test(file)) return 'video';
  if (IMAGE_EXT.test(file)) return 'image';
  if (AUDIO_EXT.test(file)) return 'audio';
  return 'other';
}

/* ------------------------------------------------- 单条目取证 → 风格向量 */

function vectorOf(file, opts) {
  const kind = kindOf(file);
  try {
    if (kind === 'image') {
      const r = imageScan(file, { size: opts.size || 256 });
      if (!r.ok) return { file, kind, ok: false, note: r.note };
      const m = r.metrics || {};
      return {
        file, kind, ok: true,
        width: r.meta.width, height: r.meta.height,
        aspect: r.meta.aspect,
        luminance: m.luminance, saturation: m.saturation, contrast: m.contrast,
        colorTemp: m.colorTemp, tint: m.tint,
        noise: m.noise, sharpness: m.sharpness, blockiness: m.blockiness,
        vignette: m.vignette,
        hex: (m.palette && m.palette[0] && m.palette[0].hex) || null,
        palette: (m.palette || []).slice(0, 5).map((p) => p.hex),
        medianShotSec: null, cutRatePerMin: null, fps: null,
      };
    }
    if (kind === 'video') {
      const r = frameScan(file, { maxCuts: opts.maxCuts || 600 });
      if (!r.ok) return { file, kind, ok: false, note: r.note };
      const arc = (r.colorArc || []).filter(Boolean);
      const v = (r.meta.video) || {};
      return {
        file, kind, ok: true,
        width: v.width, height: v.height,
        aspect: v.width && v.height ? round(v.width / v.height, 3) : null,
        fps: v.fps,
        luminance: arc.length ? round(mean(arc.map((x) => x.brightness)), 4) : null,
        saturation: arc.length ? round(mean(arc.map((x) => x.saturation)), 4) : null,
        contrast: (r.shots && r.shots[0] && r.shots[0].color && r.shots[0].color.contrast) || null,
        colorTemp: arc.length ? round(mean(arc.map((x) => x.colorTemp)), 3) : null,
        tint: arc.length ? round(mean(arc.map((x) => x.tint)), 3) : null,
        noise: null,
        sharpness: (r.shots || []).length ? round(mean(r.shots.map((s) => s.sharpAvg || 0)), 4) : null,
        blockiness: null,
        vignette: null,
        hex: arc.length ? arc[Math.floor(arc.length / 2)].hex : null,
        palette: arc.slice(0, 5).map((x) => x.hex),
        medianShotSec: r.summary.medianDurSec,
        cutRatePerMin: r.summary.cutRatePerMin,
        shotCount: r.summary.shotCount,
        durationSec: r.meta.durationSec,
      };
    }
    if (kind === 'audio') {
      const r = audioScan(file, { maxSeconds: opts.maxSeconds || 600 });
      if (!r.ok) return { file, kind, ok: false, note: r.note };
      return {
        file, kind, ok: true,
        width: null, height: null, aspect: null,
        luminance: null, saturation: null, contrast: null, colorTemp: null, tint: null,
        noise: null, sharpness: null, blockiness: null, vignette: null,
        hex: null, palette: [],
        integratedLufs: r.loudness && r.loudness.integratedLufs,
        truePeakDb: r.loudness && r.loudness.truePeakDb,
        lra: r.loudness && r.loudness.loudnessRangeLu,
        bpm: r.structure && r.structure.bpm,
        beatIntervalMs: r.structure && r.structure.beatIntervalMs,
        medianShotSec: null, cutRatePerMin: null, fps: null,
      };
    }
  } catch (e) {
    return { file, kind, ok: false, note: String((e && e.message) || e) };
  }
  return { file, kind, ok: false, note: '不支持的媒体类型' };
}

/* ------------------------------------------------------------ 风格档案 */

const KEYS = ['luminance', 'saturation', 'contrast', 'colorTemp', 'tint', 'noise', 'sharpness', 'blockiness', 'vignette', 'medianShotSec', 'cutRatePerMin'];

function agg(items, key) {
  const v = items.map((x) => x[key]).filter((x) => x != null && isFinite(x));
  if (!v.length) return null;
  return {
    n: v.length,
    mean: round(mean(v), 4),
    median: round(median(v), 4),
    min: round(Math.min(...v), 4),
    max: round(Math.max(...v), 4),
    cv: round(cv(v), 4),
  };
}

/**
 * styleProfile(items, opts)
 *  items: 文件路径数组，或 [{file}] 。视频会真扫（慢，建议 ≤8 条）
 */
export function styleProfile(items, opts = {}) {
  const files = (Array.isArray(items) ? items : [items])
    .map((x) => (typeof x === 'string' ? x : x && x.file))
    .filter(Boolean);
  if (!files.length) return { ok: false, note: '需要至少一个文件路径。' };
  if (files.length > 24) return { ok: false, note: `一次最多 24 条（给了 ${files.length}），分批跑更稳。` };

  const missing = files.filter((f) => !fs.existsSync(f));
  const valid = files.filter((f) => fs.existsSync(f));
  if (!valid.length) return { ok: false, note: '所有文件都不存在：' + missing.join('、') };

  const vecs = valid.map((f) => vectorOf(f, opts));
  const good = vecs.filter((v) => v.ok);
  const bad = vecs.filter((v) => !v.ok);

  const stats = {};
  for (const k of KEYS) stats[k] = agg(good, k);
  stats.integratedLufs = agg(good, 'integratedLufs');
  stats.truePeakDb = agg(good, 'truePeakDb');
  stats.lra = agg(good, 'lra');
  stats.bpm = agg(good, 'bpm');

  // 一致性：各维度 cv 越低越统一（只统计有 ≥2 个样本的维度）
  const cons = [];
  for (const k of KEYS.concat(['integratedLufs', 'bpm'])) {
    const s = stats[k];
    if (s && s.n >= 2) cons.push({ key: k, cv: s.cv, consistency: round(1 - clamp(s.cv, 0, 1), 3) });
  }
  const overallConsistency = cons.length ? round(mean(cons.map((c) => c.consistency)), 3) : null;

  // 离群：与中位数偏离超过 1.5 倍 MAD 的条目
  const outliers = [];
  for (const k of ['luminance', 'saturation', 'colorTemp', 'contrast']) {
    const s = stats[k];
    if (!s || s.n < 3) continue;
    const vals = good.map((x) => x[k]).filter((x) => x != null);
    const med = median(vals);
    const mad = median(vals.map((x) => Math.abs(x - med))) || 1e-6;
    for (const v of good) {
      if (v[k] == null) continue;
      if (Math.abs(v[k] - med) > mad * 3) {
        outliers.push({ file: v.file, key: k, value: round(v[k], 4), median: round(med, 4), note: `偏离中位 ${round(Math.abs(v[k] - med), 4)}（MAD ${round(mad, 4)}）` });
      }
    }
  }

  // 可执行参数：往「这一批的中位」对齐（不是往某个理想值）
  const recipe = {};
  const L = stats.luminance, S = stats.saturation, C = stats.contrast, T = stats.colorTemp, G = stats.tint;
  if (L && S && C) {
    recipe.ps = {
      note: '以本批中位为目标，用于把新素材拉齐到同一风格（对单条素材算的是它相对本批的偏移）',
      targetLuminance: L.median, targetSaturation: S.median, targetContrast: C.median,
      colorBalanceTarget: { yellowBlue: round((T && T.median ? (T.median - 1) * 40 : 0), 1), magentaGreen: round((G && G.median ? (G.median - 1) * -40 : 0), 1) },
    };
    recipe.ae = {
      gradeFilmic: { vibrance: round(clamp((0.24 - S.median) * 100, -30, 40), 1), exposure: round(clamp((0.46 - L.median) * 120, -40, 40), 1) },
      colorGrade: { contrast: round(clamp((C.median - 0.16) * -60, -30, 30), 1), saturation: round(clamp((0.22 - S.median) * 60, -30, 30), 1) },
    };
  }
  if (stats.medianShotSec && stats.cutRatePerMin) {
    recipe.edit = {
      medianShotSec: stats.medianShotSec.median,
      cutRatePerMin: stats.cutRatePerMin.median,
      hint: `按 ${stats.medianShotSec.median}s 中位镜长、${stats.cutRatePerMin.median} 切/分 的节奏剪`,
    };
  }
  if (stats.integratedLufs) {
    recipe.audio = {
      targetLufs: stats.integratedLufs.median,
      targetTruePeak: stats.truePeakDb ? stats.truePeakDb.max : null,
      hint: `把成品响度拉到 ${stats.integratedLufs.median} LUFS 与本批一致`,
    };
  }

  return {
    ok: good.length > 0,
    count: valid.length,
    okCount: good.length,
    items: vecs,
    failed: bad,
    missing,
    stats,
    consistency: { overall: overallConsistency, detail: cons },
    outliers: outliers.slice(0, 20),
    recipe,
    notes: valid.length !== files.length ? [`${files.length - valid.length} 个路径不存在已跳过`] : [],
  };
}

export function renderStyleProfile(r) {
  if (!r || !r.ok) return `风格档案未完成：${(r && r.note) || '无有效输入'}`;
  const L = [];
  L.push(`🎨 风格档案（${r.okCount}/${r.count} 条有效）`);
  L.push('');
  L.push('—— 统一向量（中位 / 范围）——');
  const rows = [
    ['亮度', 'luminance'], ['饱和', 'saturation'], ['对比', 'contrast'],
    ['色温 R/B', 'colorTemp'], ['色调 G/均', 'tint'], ['噪声', 'noise'],
    ['锐度', 'sharpness'], ['块效应', 'blockiness'], ['暗角比', 'vignette'],
    ['镜长中位(s)', 'medianShotSec'], ['切点密度', 'cutRatePerMin'],
    ['响度 LUFS', 'integratedLufs'], ['BPM', 'bpm'],
  ];
  for (const [label, k] of rows) {
    const s = r.stats[k];
    if (!s) continue;
    L.push(`${label}：${s.median}　（${s.min} ~ ${s.max}，n=${s.n}，cv=${s.cv}）`);
  }
  L.push('');
  if (r.consistency.overall != null) {
    L.push(`—— 一致性 ${Math.round(r.consistency.overall * 100)}% ——`);
    const sorted = r.consistency.detail.slice().sort((a, b) => a.consistency - b.consistency).slice(0, 4);
    for (const c of sorted) L.push(`· ${c.key} 一致性 ${Math.round(c.consistency * 100)}%（cv ${c.cv}）`);
    L.push('');
  }
  if (r.outliers && r.outliers.length) {
    L.push('—— 离群条目（不像这一批）——');
    for (const o of r.outliers.slice(0, 8)) {
      L.push(`· ${String(o.file).split(/[\\/]/).pop()}　${o.key}=${o.value}（批中位 ${o.median}）`);
    }
    L.push('');
  }
  if (Object.keys(r.recipe).length) {
    L.push('—— 可执行参数 ——');
    if (r.recipe.ps) {
      L.push(`PS：目标亮度 ${r.recipe.ps.targetLuminance}　饱和 ${r.recipe.ps.targetSaturation}　对比 ${r.recipe.ps.targetContrast}`);
      L.push(`　　色彩平衡 黄蓝 ${r.recipe.ps.colorBalanceTarget.yellowBlue}　品绿 ${r.recipe.ps.colorBalanceTarget.magentaGreen}`);
    }
    if (r.recipe.ae) {
      L.push(`AE grade.filmic：vibrance ${r.recipe.ae.gradeFilmic.vibrance}　exposure ${r.recipe.ae.gradeFilmic.exposure}`);
      L.push(`AE color.grade：contrast ${r.recipe.ae.colorGrade.contrast}　saturation ${r.recipe.ae.colorGrade.saturation}`);
    }
    if (r.recipe.edit) L.push(`剪辑节奏：${r.recipe.edit.hint}`);
    if (r.recipe.audio) L.push(`音频：${r.recipe.audio.hint}`);
    L.push('');
  }
  L.push('—— 逐条 ——');
  for (const v of r.items) {
    const base = String(v.file).split(/[\\/]/).pop();
    if (!v.ok) { L.push(`· ${base}　（失败：${v.note}）`); continue; }
    const bits = [
      v.kind,
      v.width ? v.width + '×' + v.height : null,
      v.fps ? v.fps + 'fps' : null,
      v.luminance != null ? 'L' + v.luminance : null,
      v.saturation != null ? 'S' + v.saturation : null,
      v.colorTemp != null ? 'T' + v.colorTemp : null,
      v.medianShotSec != null ? '镜长' + v.medianShotSec + 's' : null,
      v.integratedLufs != null ? v.integratedLufs + 'LUFS' : null,
      v.bpm != null ? v.bpm + 'BPM' : null,
      v.hex || null,
    ].filter(Boolean).join('　');
    L.push(`· ${base}　${bits}`);
  }
  if (r.missing && r.missing.length) {
    L.push('', '—— 不存在已跳过 ——');
    for (const f of r.missing) L.push('- ' + f);
  }
  return L.join('\n');
}

/* ------------------------------------------------------- 素材池批量体检 */

function probeOne(ffprobe, file) {
  const r = spawnSync(ffprobe, ['-v', 'error', '-show_format', '-show_streams', '-of', 'json', file], {
    timeout: 30000, maxBuffer: 8 * 1024 * 1024, windowsHide: true, encoding: 'utf8',
  });
  if (!r || r.status !== 0) return { ok: false, note: 'ffprobe 失败' };
  let j;
  try { j = JSON.parse(r.stdout); } catch { return { ok: false, note: 'JSON 解析失败' }; }
  const streams = j.streams || [];
  const v = streams.find((s) => s.codec_type === 'video' && !(s.disposition && s.disposition.attached_pic));
  const a = streams.find((s) => s.codec_type === 'audio');
  const fmt = j.format || {};
  return {
    ok: true,
    width: v ? v.width : null,
    height: v ? v.height : null,
    fps: v ? (() => { const m = String(v.r_frame_rate || '').split('/').map(Number); return m[1] ? round(m[0] / m[1], 3) : null; })() : null,
    vcodec: v ? v.codec_name : null,
    acodec: a ? a.codec_name : null,
    sampleRate: a ? Number(a.sample_rate) || null : null,
    channels: a ? Number(a.channels) || null : null,
    durationSec: round(Number(fmt.duration) || 0, 3),
    sizeBytes: Number(fmt.size) || 0,
    bitRate: Number(fmt.bit_rate) || 0,
    formatName: fmt.format_name || '',
  };
}

function valueScore(p, kind) {
  const why = [];
  let score = 0;
  if (kind === 'image') {
    const mp = p.width && p.height ? (p.width * p.height) / 1e6 : 0;
    if (p.width >= 1920 || mp >= 2) { score += 40; why.push(`分辨率 ${p.width}×${p.height} 够大 +40`); }
    else if (p.width >= 1280) { score += 28; why.push(`分辨率 ${p.width}×${p.height} 中等 +28`); }
    else { score += 12; why.push(`分辨率 ${p.width}×${p.height} 偏小 +12`); }
    if (p.sizeBytes >= 800 * 1024) { score += 25; why.push('文件体积足（细节多）+25'); }
    else if (p.sizeBytes >= 200 * 1024) { score += 15; why.push('体积中等 +15'); }
    else { score += 5; why.push('体积很小 +5'); }
    score += 35; why.push('可解码图像 +35');
  } else if (kind === 'video') {
    if (p.width >= 1920) { score += 30; why.push(`分辨率 ${p.width}×${p.height} +30`); }
    else if (p.width >= 1280) { score += 20; why.push(`分辨率 ${p.width}×${p.height} +20`); }
    else { score += 6; why.push(`分辨率 ${p.width}×${p.height} 偏低 +6`); }
    const kbps = Math.round(p.bitRate / 1000);
    if (kbps >= 8000) { score += 22; why.push(`码率 ${kbps}kbps 高 +22`); }
    else if (kbps >= 3000) { score += 14; why.push(`码率 ${kbps}kbps 中 +14`); }
    else if (kbps >= 1000) { score += 7; why.push(`码率 ${kbps}kbps 低 +7`); }
    const d = p.durationSec;
    if (d >= 5 && d <= 900) { score += 20; why.push(`时长 ${d}s 合适 +20`); }
    else if (d > 0) { score += 8; why.push(`时长 ${d}s +8`); }
    if (p.fps && p.fps >= 24) { score += 8; why.push(`帧率 ${p.fps} +8`); }
    if (p.acodec) { score += 10; why.push('有音轨 +10'); }
    if (p.vcodec) { score += 10; why.push(`编码 ${p.vcodec} 已知 +10`); }
  } else if (kind === 'audio') {
    if (p.sampleRate >= 44100) { score += 40; why.push(`采样率 ${p.sampleRate}Hz +40`); }
    else if (p.sampleRate >= 22050) { score += 25; why.push(`采样率 ${p.sampleRate}Hz +25`); }
    else { score += 10; why.push(`采样率 ${p.sampleRate}Hz 偏低 +10`); }
    if (p.bitRate >= 256000) { score += 30; why.push(`码率 ${Math.round(p.bitRate / 1000)}kbps +30`); }
    else if (p.bitRate >= 128000) { score += 20; why.push(`码率 ${Math.round(p.bitRate / 1000)}kbps +20`); }
    else { score += 8; why.push('码率偏低 +8'); }
    if (p.durationSec >= 10) { score += 20; why.push(`时长 ${p.durationSec}s +20`); }
    else if (p.durationSec > 0) { score += 8; why.push(`时长 ${p.durationSec}s +8`); }
  }
  score = clamp(Math.round(score), 0, 100);
  const verdict = score >= 80 ? 'gold' : score >= 55 ? 'usable' : score >= 30 ? 'weak' : 'reject';
  return { score, verdict, why };
}

/**
 * batchProbe(dir, opts) — 目录扫描 + 规格 + 价值分
 * opts: { recursive, max, exts, minScore }
 */
export function batchProbe(dir, opts = {}) {
  const { ffprobe } = bins();
  if (!ffprobe) return { ok: false, note: '未找到 ffprobe：无法批量取数。' };
  if (!dir || !fs.existsSync(dir)) return { ok: false, note: '目录不存在：' + dir };
  const max = Math.max(1, Math.min(Number(opts.max) || 80, 500));
  const recursive = !!opts.recursive;

  const files = [];
  const walk = (d, depth) => {
    if (files.length >= max) return;
    let ents;
    try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      if (files.length >= max) return;
      const full = path.join(d, e.name);
      if (e.isDirectory()) { if (recursive && depth < 6) walk(full, depth + 1); continue; }
      if (kindOf(e.name) === 'other') continue;
      files.push(full);
    }
  };
  walk(dir, 0);

  const rows = [];
  for (const f of files) {
    const kind = kindOf(f);
    const p = probeOne(ffprobe, f);
    if (!p.ok) { rows.push({ file: f, kind, ok: false, note: p.note }); continue; }
    const val = valueScore(p, kind);
    rows.push({
      file: f, kind, ok: true,
      width: p.width, height: p.height, fps: p.fps,
      durationSec: p.durationSec, sizeBytes: p.sizeBytes, bitRate: p.bitRate,
      vcodec: p.vcodec, acodec: p.acodec, sampleRate: p.sampleRate, channels: p.channels,
      score: val.score, verdict: val.verdict, why: val.why,
    });
  }

  rows.sort((a, b) => (b.score || 0) - (a.score || 0));
  const sum = { gold: 0, usable: 0, weak: 0, reject: 0 };
  let bytes = 0;
  for (const r of rows) {
    if (r.verdict) sum[r.verdict]++;
    bytes += r.sizeBytes || 0;
  }
  const minScore = Number(opts.minScore) || 0;

  return {
    ok: true,
    dir,
    scanned: rows.length,
    truncated: files.length >= max,
    totals: { ...sum, bytes, gb: round(bytes / 1024 / 1024 / 1024, 3) },
    aboveMin: minScore ? rows.filter((r) => (r.score || 0) >= minScore).length : null,
    minScore: minScore || null,
    rows,
    notes: files.length >= max ? [`已达上限 ${max} 个文件，可能没扫完（可用 max 提高）`] : [],
  };
}

export function renderBatchProbe(r) {
  if (!r || !r.ok) return `素材池体检未完成：${(r && r.note) || '无有效输入'}`;
  const L = [];
  L.push(`📦 素材池体检：${r.dir}`);
  L.push('');
  L.push(`扫描 ${r.scanned} 个文件　gold ${r.totals.gold} / usable ${r.totals.usable} / weak ${r.totals.weak} / reject ${r.totals.reject}　合计 ${r.totals.gb} GB${r.truncated ? '（已达上限，可能未扫完）' : ''}`);
  if (r.minScore) L.push(`价值分 ≥ ${r.minScore} 的有 ${r.aboveMin} 个`);
  L.push('');
  L.push('—— 按价值分排序 ——');
  for (const x of r.rows.slice(0, 40)) {
    const base = String(x.file).split(/[\\/]/).pop();
    if (!x.ok) { L.push(`· ${base}　读取失败：${x.note}`); continue; }
    const bits = [
      x.kind,
      x.width ? x.width + '×' + x.height : null,
      x.fps ? x.fps + 'fps' : null,
      x.durationSec ? x.durationSec + 's' : null,
      x.bitRate ? Math.round(x.bitRate / 1000) + 'kbps' : null,
      x.vcodec || null,
      x.acodec ? 'A:' + x.acodec : null,
      Math.round((x.sizeBytes || 0) / 1024 / 1024) + 'MB',
    ].filter(Boolean).join('　');
    L.push(`· [${x.score}] ${x.verdict}　${base}　${bits}`);
  }
  if (r.rows.length > 40) L.push(`…（其余 ${r.rows.length - 40} 个见返回 JSON）`);
  if (r.notes && r.notes.length) {
    L.push('', '—— 说明 ——');
    for (const n of r.notes) L.push('- ' + n);
  }
  return L.join('\n');
}

export default { styleProfile, renderStyleProfile, batchProbe, renderBatchProbe, kindOf };
