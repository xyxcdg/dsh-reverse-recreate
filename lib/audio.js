/**
 * audio.js — 音频全方位取证（零依赖 ESM）
 *
 * 回答「这段声音的一切可测事实」：
 *  - 响度：EBU R128 积分响度 LUFS、响度范围 LRA、真峰值 dBFS、均值/最大电平 dB
 *  - 分段：静音 / 人声 / 音乐（50ms 窗的 RMS + 过零率分位分类）
 *  - 节奏：onset 峰 → 节拍点序列、间隔中位数 → BPM 估计、拍点毫秒表
 *  - 卡点：把给定切点与节拍点对齐，统计 50/100/250ms 命中率与平均偏移
 *  - 判据：与短视频（-14 LUFS）/ 广播（-23 LUFS）基准的差值、削波风险、动态范围
 *
 * 纪律：只报可测数字；缺 ffmpeg 时降级并写 notes，不编造。
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { bins } from './framescan.js';

function round(v, d) { const p = Math.pow(10, d == null ? 3 : d); return Math.round(v * p) / p; }
function clamp(v, lo, hi) { return v < lo ? lo : v > hi ? hi : v; }
function mean(a) { if (!a || !a.length) return 0; let s = 0; for (const x of a) s += x; return s / a.length; }
function median(a) {
  if (!a || !a.length) return 0;
  const b = a.slice().sort((x, y) => x - y);
  const m = Math.floor(b.length / 2);
  return b.length % 2 ? b[m] : (b[m - 1] + b[m]) / 2;
}

/* ------------------------------------------------------------ 元数据 */

function probeAudio(ffprobe, file) {
  const r = spawnSync(ffprobe, [
    '-v', 'error', '-show_format', '-show_streams', '-of', 'json', file,
  ], { timeout: 60000, maxBuffer: 16 * 1024 * 1024, windowsHide: true, encoding: 'utf8' });
  if (!r || r.status !== 0) return { ok: false, note: 'ffprobe 读取失败：' + String((r && r.stderr) || '').slice(-200) };
  let j;
  try { j = JSON.parse(r.stdout); } catch { return { ok: false, note: 'ffprobe JSON 解析失败' }; }
  const a = (j.streams || []).find((s) => s.codec_type === 'audio');
  const fmt = j.format || {};
  if (!a) return { ok: false, noAudio: true, durationSec: Number(fmt.duration) || 0, note: '该文件没有音频流。' };
  return {
    ok: true,
    durationSec: Number(fmt.duration) || Number(a.duration) || 0,
    sizeBytes: Number(fmt.size) || 0,
    formatName: fmt.format_name || '',
    codec: a.codec_name,
    sampleRate: Number(a.sample_rate) || 0,
    channels: Number(a.channels) || 0,
    channelLayout: a.channel_layout || '',
    bitRate: Number(a.bit_rate) || Number(fmt.bit_rate) || 0,
    sampleFmt: a.sample_fmt || '',
  };
}

/* ------------------------------------------------------- 响度（EBU R128） */

function parseLast(re, text) {
  const all = [...String(text || '').matchAll(re)];
  if (!all.length) return null;
  const m = all[all.length - 1];
  return m && m[1] != null ? Number(m[1]) : null;
}

function loudness(ffmpeg, file, maxSeconds) {
  const cap = ['-t', String(maxSeconds)];
  const e = spawnSync(ffmpeg, [
    '-hide_banner', '-nostats', '-i', file, ...cap, '-vn',
    '-af', 'ebur128=peak=true', '-f', 'null', '-',
  ], { timeout: 900000, maxBuffer: 64 * 1024 * 1024, windowsHide: true, encoding: 'utf8' });
  const err = (e && e.stderr) || '';
  const integrated = parseLast(/I:\s*(-?\d+(?:\.\d+)?)\s*LUFS/g, err);
  const lra = parseLast(/LRA:\s*(-?\d+(?:\.\d+)?)\s*LU/g, err);
  const truePeak = parseLast(/Peak:\s*(-?\d+(?:\.\d+)?)\s*dBFS/g, err);

  const v = spawnSync(ffmpeg, [
    '-hide_banner', '-nostats', '-i', file, ...cap, '-vn',
    '-af', 'volumedetect', '-f', 'null', '-',
  ], { timeout: 900000, maxBuffer: 64 * 1024 * 1024, windowsHide: true, encoding: 'utf8' });
  const verr = (v && v.stderr) || '';
  const meanVol = (verr.match(/mean_volume:\s*(-?\d+(?:\.\d+)?)\s*dB/) || [])[1];
  const maxVol = (verr.match(/max_volume:\s*(-?\d+(?:\.\d+)?)\s*dB/) || [])[1];

  const out = {
    integratedLufs: integrated,
    loudnessRangeLu: lra,
    truePeakDb: truePeak,
    meanVolumeDb: meanVol != null ? Number(meanVol) : null,
    maxVolumeDb: maxVol != null ? Number(maxVol) : null,
  };
  if (out.maxVolumeDb != null) out.headroomDb = round(-out.maxVolumeDb, 1);
  if (out.integratedLufs != null) {
    out.vsShortVideoLufs = round(out.integratedLufs - (-14), 1);
    out.vsBroadcastLufs = round(out.integratedLufs - (-23), 1);
  }
  return out;
}

/* --------------------------------------------- 解码 → RMS / 过零率 / 分段 */

function decodeMono(ffmpeg, file, maxSeconds, sr) {
  const r = spawnSync(ffmpeg, [
    '-hide_banner', '-nostats', '-i', file, '-t', String(maxSeconds),
    '-vn', '-ac', '1', '-ar', String(sr), '-f', 's16le', '-',
  ], { timeout: 900000, maxBuffer: 256 * 1024 * 1024, windowsHide: true });
  const buf = r && r.stdout;
  return buf && buf.length > 1024 ? buf : null;
}

function structure(ffmpeg, file, maxSeconds) {
  const SR = 8000;
  const WIN = 400; // 50ms
  const buf = decodeMono(ffmpeg, file, maxSeconds, SR);
  if (!buf) return { ok: false, note: '音频解码无输出（编码可能不受支持）。' };

  const nSamp = Math.floor(buf.length / 2);
  const winCount = Math.floor(nSamp / WIN);
  const rms = new Float32Array(winCount);
  const zcr = new Float32Array(winCount);
  for (let w = 0; w < winCount; w++) {
    let acc = 0, zc = 0, prev = null;
    for (let i = 0; i < WIN; i++) {
      const v = buf.readInt16LE((w * WIN + i) * 2) / 32768;
      acc += v * v;
      if (prev != null && ((v >= 0) !== (prev >= 0))) zc += 1;
      prev = v;
    }
    rms[w] = Math.sqrt(acc / WIN);
    zcr[w] = zc / WIN;
  }
  const maxR = Math.max(...rms) || 1e-9;
  const norm = Array.from(rms).map((x) => x / maxR);
  const sorted = norm.slice().sort((a, b) => a - b);
  const p15 = sorted[Math.floor(sorted.length * 0.15)] || 0;
  const p50 = sorted[Math.floor(sorted.length * 0.5)] || 0;
  const p85 = sorted[Math.floor(sorted.length * 0.85)] || 0;
  const zSorted = Array.from(zcr).sort((a, b) => a - b);
  const zMed = zSorted[Math.floor(zSorted.length / 2)] || 0;

  const cls = [];
  for (let w = 0; w < winCount; w++) {
    const en = norm[w], z = zcr[w];
    let c;
    if (en < Math.max(p15, 0.05)) c = 'silence';
    else if (en >= p50 && z <= zMed * 1.12) c = 'music';
    else if (z > zMed * 1.12) c = 'speech';
    else c = 'music';
    cls.push(c);
  }

  // 合并连续同类段
  const segs = [];
  let cur = null;
  for (let w = 0; w < winCount; w++) {
    const t0 = (w * WIN) / SR;
    if (!cur || cur.type !== cls[w]) {
      if (cur) { cur.endSec = round(t0, 3); cur.endMs = Math.round(t0 * 1000); cur.durSec = round(cur.endSec - cur.startSec, 3); cur.durMs = Math.round(cur.durSec * 1000); segs.push(cur); }
      cur = { type: cls[w], startSec: round(t0, 3), startMs: Math.round(t0 * 1000), endSec: null, endMs: null, durSec: 0, durMs: 0 };
    }
  }
  if (cur) {
    const endSec = round((winCount * WIN) / SR, 3);
    cur.endSec = endSec; cur.endMs = Math.round(endSec * 1000);
    cur.durSec = round(endSec - cur.startSec, 3); cur.durMs = Math.round(cur.durSec * 1000);
    segs.push(cur);
  }
  const keep = (t, minMs) => segs.filter((s) => s.type === t && s.durMs >= minMs);

  // onset：归一 RMS 的正向差分局部峰
  const onset = new Float32Array(winCount);
  for (let w = 1; w < winCount; w++) {
    const d = norm[w] - norm[w - 1];
    onset[w] = d > 0 ? d : 0;
  }
  const oMax = Math.max(...onset) || 1e-9;
  const minGapW = Math.round(0.18 / (WIN / SR)); // 最短 180ms 间隔
  const beats = [];
  let lastW = -1e9;
  for (let w = 1; w < winCount - 1; w++) {
    const v = onset[w] / oMax;
    if (v < 0.32) continue;
    if (onset[w] >= onset[w - 1] && onset[w] >= onset[w + 1] && w - lastW >= minGapW) {
      const t = round(((w + 1) * WIN) / SR, 3);
      beats.push({ t, ms: Math.round(t * 1000), strength: round(v, 3) });
      lastW = w;
    }
  }

  // BPM：节拍间隔中位数（只报数据，不强凑整数）
  let bpm = null, beatIntervalMs = null, bpmStability = null;
  if (beats.length >= 4) {
    const iv = [];
    for (let i = 1; i < beats.length; i++) iv.push(beats[i].ms - beats[i - 1].ms);
    const med = median(iv);
    beatIntervalMs = Math.round(med);
    if (med > 0) bpm = round(60000 / med, 1);
    const dev = iv.map((x) => Math.abs(x - med));
    bpmStability = round(1 - clamp(median(dev) / Math.max(med, 1), 0, 1), 3);
  }

  return {
    ok: true,
    analyzedSec: round((nSamp / SR), 2),
    resolutionMs: Math.round((WIN / SR) * 1000),
    windowCount: winCount,
    energyProfile: {
      peak: round(Math.max(...norm), 3),
      median: round(p50, 3),
      quiet: round(p15, 3),
      loud: round(p85, 3),
      dynamicRatio: round(p85 / Math.max(p15, 0.001), 2),
    },
    segments: segs.slice(0, 400),
    silenceSegments: keep('silence', 400).slice(0, 100),
    musicSegments: keep('music', 1000).slice(0, 100),
    speechSegments: keep('speech', 500).slice(0, 100),
    beats: beats.slice(0, 800),
    beatCount: beats.length,
    bpm,
    beatIntervalMs,
    bpmStability,
  };
}

/* ------------------------------------------------------- 卡点对齐（切点×节拍） */

function cutSync(cuts, beats) {
  if (!Array.isArray(cuts) || !cuts.length) return null;
  if (!Array.isArray(beats) || !beats.length) return null;
  const pairs = [];
  let hit50 = 0, hit100 = 0, hit250 = 0;
  const offs = [];
  for (const c of cuts) {
    const ms = c.ms != null ? c.ms : Math.round((c.sec || 0) * 1000);
    let best = null, bestD = Infinity;
    for (const b of beats) {
      const d = Math.abs(b.ms - ms);
      if (d < bestD) { bestD = d; best = b; }
    }
    if (!best) continue;
    offs.push(bestD);
    if (bestD <= 50) hit50++;
    if (bestD <= 100) hit100++;
    if (bestD <= 250) hit250++;
    pairs.push({ cutMs: ms, beatMs: best.ms, offsetMs: bestD, signedOffsetMs: ms - best.ms });
  }
  return {
    cutCount: cuts.length,
    compared: pairs.length,
    hit50ms: hit50,
    hit100ms: hit100,
    hit250ms: hit250,
    hitRate50: round(hit50 / Math.max(pairs.length, 1), 3),
    hitRate100: round(hit100 / Math.max(pairs.length, 1), 3),
    hitRate250: round(hit250 / Math.max(pairs.length, 1), 3),
    avgOffsetMs: pairs.length ? Math.round(mean(offs)) : null,
    maxOffsetMs: pairs.length ? Math.max(...offs) : null,
    pairs: pairs.slice(0, 200),
  };
}

/* ------------------------------------------------------------ 主入口 */

/**
 * audioScan(file, opts) -> 音频取证
 * opts: { maxSeconds, cuts:[{sec|ms}] }
 */
export function audioScan(file, opts = {}) {
  const notes = [];
  const issues = [];
  const { ffmpeg, ffprobe } = bins();
  if (!ffprobe) return { ok: false, note: '未找到 ffprobe：无法读取音频。' };
  if (!file || !fs.existsSync(file)) return { ok: false, note: '文件不存在：' + file };

  const meta = probeAudio(ffprobe, file);
  if (!meta.ok) {
    return { ok: false, note: meta.note, noAudio: !!meta.noAudio, meta: { durationSec: meta.durationSec || 0 } };
  }
  const maxSeconds = Number(opts.maxSeconds) || Math.max(1, Math.min(meta.durationSec || 600, 3600));

  const out = {
    ok: true,
    file,
    meta: {
      durationSec: round(meta.durationSec, 3),
      durationMs: Math.round((meta.durationSec || 0) * 1000),
      codec: meta.codec,
      sampleRate: meta.sampleRate,
      channels: meta.channels,
      channelLayout: meta.channelLayout,
      bitRate: meta.bitRate,
      formatName: meta.formatName,
      sizeBytes: meta.sizeBytes,
    },
    loudness: null,
    structure: null,
    cutSync: null,
    issues,
    notes,
  };

  if (!ffmpeg) {
    notes.push('未找到 ffmpeg：响度、分段、节拍全部跳过，只给元数据。');
    return out;
  }

  try { out.loudness = loudness(ffmpeg, file, maxSeconds); }
  catch (e) { notes.push('响度分析失败：' + ((e && e.message) || e)); }

  try {
    const s = structure(ffmpeg, file, maxSeconds);
    if (s.ok) out.structure = s; else notes.push(s.note || '结构分析失败');
  } catch (e) { notes.push('结构分析异常：' + ((e && e.message) || e)); }

  const beats = (out.structure && out.structure.beats) || [];
  if (Array.isArray(opts.cuts) && opts.cuts.length) {
    out.cutSync = cutSync(opts.cuts, beats);
    if (!out.cutSync) notes.push('已给切点但没有可用节拍点，卡点对齐跳过。');
  }

  // 机械判据
  const L = out.loudness || {};
  if (L.integratedLufs != null) {
    if (L.integratedLufs > -9) issues.push(`积分响度 ${L.integratedLufs} LUFS 偏响（高于 -9）：流媒体会二次压限，可能失真。`);
    else if (L.integratedLufs < -26) issues.push(`积分响度 ${L.integratedLufs} LUFS 偏轻（低于 -26）：手机外放会听不清。`);
  }
  if (L.truePeakDb != null && L.truePeakDb > -0.3) issues.push(`真峰值 ${L.truePeakDb} dBFS 接近 0：转码/重采样可能削波。`);
  if (L.loudnessRangeLu != null && L.loudnessRangeLu > 18) issues.push(`响度范围 ${L.loudnessRangeLu} LU 过大：段落间音量落差明显。`);
  if (out.structure && out.structure.dynamicRatio > 12) issues.push(`强弱比 ${out.structure.dynamicRatio}：静音段与高潮段落差大，套用固定音量会失衡。`);
  if (out.cutSync && out.cutSync.compared >= 4 && out.cutSync.hitRate100 < 0.4) {
    issues.push(`切点与节拍 100ms 内命中率仅 ${Math.round(out.cutSync.hitRate100 * 100)}%：本片不是严格卡点剪法。`);
  }
  if (!out.structure || !out.structure.beatCount) issues.push('未检到节拍点：可能是纯人声/环境声，或节奏过弱。');

  return out;
}

/* --------------------------------------------------- 渲染成可读文本 */

function fmtTime(ms) {
  const s = ms / 1000;
  const m = Math.floor(s / 60);
  const ss = (s % 60).toFixed(3);
  return m > 0 ? `${m}:${ss.padStart(6, '0')}` : `${ss}s`;
}

export function renderAudioScan(r) {
  if (!r || !r.ok) return `音频取证未完成：${(r && r.note) || '无法读取该文件'}`;
  const L = [];
  const base = String(r.file).split(/[\\/]/).pop();
  const m = r.meta || {};
  L.push(`🔊 音频取证：${base}`);
  L.push('');
  L.push('—— 技术规格 ——');
  L.push(`${m.codec}　${m.sampleRate}Hz　${m.channels}ch${m.channelLayout ? '（' + m.channelLayout + '）' : ''}　${Math.round((m.bitRate || 0) / 1000)} kbps　封装 ${m.formatName}`);
  L.push(`时长 ${m.durationSec}s（${m.durationMs}ms）`);
  L.push('');

  const lo = r.loudness;
  if (lo) {
    L.push('—— 响度（EBU R128）——');
    L.push(`积分响度 ${lo.integratedLufs != null ? lo.integratedLufs + ' LUFS' : '—'}　响度范围 ${lo.loudnessRangeLu != null ? lo.loudnessRangeLu + ' LU' : '—'}　真峰值 ${lo.truePeakDb != null ? lo.truePeakDb + ' dBFS' : '—'}`);
    L.push(`均值电平 ${lo.meanVolumeDb != null ? lo.meanVolumeDb + ' dB' : '—'}　最大电平 ${lo.maxVolumeDb != null ? lo.maxVolumeDb + ' dB' : '—'}　余量 ${lo.headroomDb != null ? lo.headroomDb + ' dB' : '—'}`);
    if (lo.vsShortVideoLufs != null) {
      L.push(`相对基准：短视频(-14 LUFS) 差 ${lo.vsShortVideoLufs > 0 ? '+' : ''}${lo.vsShortVideoLufs} LU　广播(-23 LUFS) 差 ${lo.vsBroadcastLufs > 0 ? '+' : ''}${lo.vsBroadcastLufs} LU`);
    }
    L.push('');
  }

  const s = r.structure;
  if (s) {
    L.push('—— 结构分段（50ms 窗）——');
    L.push(`分析 ${s.analyzedSec}s　分辨率 ${s.resolutionMs}ms　静音 ${(s.silenceSegments || []).length} 段　人声 ${(s.speechSegments || []).length} 段　音乐 ${(s.musicSegments || []).length} 段`);
    const ep = s.energyProfile || {};
    L.push(`能量：峰值 ${ep.peak}　中位 ${ep.median}　弱 ${ep.quiet}　强 ${ep.loud}　强弱比 ${ep.dynamicRatio}`);
    if ((s.silenceSegments || []).length) {
      L.push('静音段（前 10）：' + s.silenceSegments.slice(0, 10).map((x) => `${fmtTime(x.startMs)}–${fmtTime(x.endMs)}`).join('　'));
    }
    if ((s.musicSegments || []).length) {
      L.push('音乐段（前 10）：' + s.musicSegments.slice(0, 10).map((x) => `${fmtTime(x.startMs)}–${fmtTime(x.endMs)}`).join('　'));
    }
    if ((s.speechSegments || []).length) {
      L.push('人声段（前 10）：' + s.speechSegments.slice(0, 10).map((x) => `${fmtTime(x.startMs)}–${fmtTime(x.endMs)}`).join('　'));
    }
    L.push('');
    L.push('—— 节奏 ——');
    L.push(`节拍点 ${s.beatCount} 个${s.bpm != null ? `　估计 BPM ${s.bpm}` : ''}${s.beatIntervalMs != null ? `　拍间隔 ${s.beatIntervalMs}ms` : ''}${s.bpmStability != null ? `　稳定度 ${Math.round(s.bpmStability * 100)}%` : ''}`);
    if ((s.beats || []).length) {
      L.push('前 24 拍（ms）：' + s.beats.slice(0, 24).map((b) => b.ms).join(' '));
    }
    L.push('');
  }

  if (r.cutSync) {
    const c = r.cutSync;
    L.push('—— 卡点对齐（切点 × 节拍）——');
    L.push(`切点 ${c.cutCount} 个　可比 ${c.compared} 个　50ms 内 ${c.hit50ms}（${Math.round(c.hitRate50 * 100)}%）　100ms 内 ${c.hit100ms}（${Math.round(c.hitRate100 * 100)}%）　250ms 内 ${c.hit250ms}（${Math.round(c.hitRate250 * 100)}%）`);
    L.push(`平均偏移 ${c.avgOffsetMs}ms　最大偏移 ${c.maxOffsetMs}ms`);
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
  return L.join('\n').trim();
}

export default { audioScan, renderAudioScan };
