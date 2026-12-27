/**
 * match.js — 复刻对拍验收（零依赖 ESM）
 *
 * 复刻最容易犯的错：做完了没人验。本模块拿「原片」与「复刻成品」逐项对拍，
 * 给出一张可核的差异表和一个总分，回答「像到什么程度、差在哪儿」：
 *
 *  - 时长差（ms）与相对偏差
 *  - 镜头数 / 切点密度差
 *  - 切点对齐：把两边的切点归一到 [0,1] 时间轴做贪心匹配，
 *    算命中率（容差内）、平均偏移 ms、最大偏移 ms
 *  - 逐段色彩差：10 段 RGB 距离、亮度差、饱和差、色温差
 *  - 节奏分布差：镜头时长直方图余弦相似度
 *  - 运动量差
 *
 * 评分是加权机械分（0–100），不给主观「好看」判断。
 */
import { frameScan } from './framescan.js';
import { imageScan, hammingHex } from './image.js';

function round(v, d) { const p = Math.pow(10, d == null ? 3 : d); return Math.round(v * p) / p; }
function clamp(v, lo, hi) { return v < lo ? lo : v > hi ? hi : v; }
function mean(a) { if (!a || !a.length) return 0; let s = 0; for (const x of a) s += x; return s / a.length; }

/* ---------------------------------------------------------- 切点对齐 */

function alignCuts(refCuts, testCuts, refDur, testDur, tolSec) {
  const norm = (arr, dur) => (arr || []).map((c) => {
    const sec = c.sec != null ? c.sec : (c.ms != null ? c.ms / 1000 : 0);
    return { sec, frac: dur > 0 ? sec / dur : 0, ms: Math.round(sec * 1000) };
  });
  const A = norm(refCuts, refDur);
  const B = norm(testCuts, testDur);
  if (!A.length && !B.length) return { refCount: 0, testCount: 0, matched: 0, pairs: [], note: '两边都没有切点' };

  const tolFrac = refDur > 0 ? (tolSec || 0.35) / refDur : 0.02;
  const used = new Set();
  const pairs = [];
  let matched = 0;
  const offs = [];
  for (const a of A) {
    let best = -1, bestD = Infinity;
    for (let j = 0; j < B.length; j++) {
      if (used.has(j)) continue;
      const d = Math.abs(B[j].frac - a.frac);
      if (d < bestD) { bestD = d; best = j; }
    }
    if (best >= 0 && bestD <= tolFrac) {
      used.add(best);
      matched++;
      const offMs = Math.round(Math.abs(B[best].sec - a.sec) * 1000);
      offs.push(offMs);
      pairs.push({ refMs: a.ms, testMs: B[best].ms, offsetMs: offMs, signedMs: B[best].ms - a.ms, deltaFrac: round(B[best].frac - a.frac, 4) });
    } else {
      pairs.push({ refMs: a.ms, testMs: null, offsetMs: null, missing: true });
    }
  }
  const extra = B.filter((_, j) => !used.has(j));
  return {
    refCount: A.length,
    testCount: B.length,
    matched,
    matchRate: round(matched / Math.max(A.length, 1), 3),
    avgOffsetMs: offs.length ? Math.round(mean(offs)) : null,
    maxOffsetMs: offs.length ? Math.max(...offs) : null,
    toleranceMs: Math.round((tolSec || 0.35) * 1000),
    missingInTest: A.length - matched,
    extraInTest: extra.length,
    pairs: pairs.slice(0, 300),
  };
}

/* ------------------------------------------------------- 色彩弧对拍 */

function compareColorArc(arcA, arcB) {
  const a = (arcA || []).filter(Boolean);
  const b = (arcB || []).filter(Boolean);
  const n = Math.min(a.length, b.length);
  if (!n) return null;
  const segs = [];
  let sumRgb = 0, sumLum = 0, sumSat = 0, sumTemp = 0;
  for (let i = 0; i < n; i++) {
    const x = a[i], y = b[i];
    const dr = (x.r != null && y.r != null) ? x.r - y.r : 0;
    const dg = (x.g != null && y.g != null) ? x.g - y.g : 0;
    const db = (x.b != null && y.b != null) ? x.b - y.b : 0;
    const dist = Math.sqrt(dr * dr + dg * dg + db * db);
    const dLum = Math.abs((x.brightness || 0) - (y.brightness || 0));
    const dSat = Math.abs((x.saturation || 0) - (y.saturation || 0));
    const dTemp = Math.abs((x.colorTemp || 1) - (y.colorTemp || 1));
    sumRgb += dist; sumLum += dLum; sumSat += dSat; sumTemp += dTemp;
    segs.push({
      index: i,
      refHex: x.hex, testHex: y.hex,
      rgbDistance: round(dist, 2),
      dLum: round(dLum, 4), dSat: round(dSat, 4), dTemp: round(dTemp, 3),
    });
  }
  return {
    segments: n,
    avgRgbDistance: round(sumRgb / n, 2),
    maxRgbDistance: round(Math.max(...segs.map((s) => s.rgbDistance)), 2),
    avgDLum: round(sumLum / n, 4),
    avgDSat: round(sumSat / n, 4),
    avgDTemp: round(sumTemp / n, 3),
    detail: segs,
  };
}

/* --------------------------------------------- 镜头时长分布相似度 */

function durationHistogram(shots, fps, bins) {
  const n = bins || 12;
  const h = new Array(n).fill(0);
  const secs = (shots || []).map((s) => s.durSec || (s.durFrames ? s.durFrames / (fps || 25) : 0)).filter((x) => x > 0);
  if (!secs.length) return { bins: h, maxSec: 0 };
  const max = Math.max(...secs);
  for (const s of secs) {
    const idx = clamp(Math.floor((s / max) * (n - 1)), 0, n - 1);
    h[idx]++;
  }
  const total = secs.length;
  return { bins: h.map((x) => round(x / total, 4)), maxSec: round(max, 3) };
}

function cosine(a, b) {
  const n = Math.min(a.length, b.length);
  let dot = 0, na = 0, nb = 0;
  for (let i = 0; i < n; i++) { dot += a[i] * b[i]; na += a[i] * a[i]; nb += b[i] * b[i]; }
  if (!na || !nb) return 0;
  return dot / (Math.sqrt(na) * Math.sqrt(nb));
}

/* ------------------------------------------------------------ 主入口 */

/**
 * matchVideo(refScan, testScan, opts) -> 对拍报告
 * 两边都传 frameScan 结果（推荐复用），或传 { file } 让它自己扫。
 */
export function matchVideo(ref, test, opts = {}) {
  const notes = [];
  const A = (ref && ref.ok) ? ref : null;
  const B = (test && test.ok) ? test : null;
  if (!A || !B) return { ok: false, note: '两边都需要有效的帧级取证结果（先跑 rr_deep）。' };

  const durA = (A.meta && A.meta.durationSec) || 0;
  const durB = (B.meta && B.meta.durationSec) || 0;
  const fpsA = (A.meta && A.meta.video && A.meta.video.fps) || 25;
  const fpsB = (B.meta && B.meta.video && B.meta.video.fps) || 25;

  const durDiffMs = Math.round(Math.abs(durA - durB) * 1000);
  const durDiffRatio = durA > 0 ? round(Math.abs(durA - durB) / durA, 4) : 0;

  const align = alignCuts(A.cuts, B.cuts, durA, durB, Number(opts.tolSec) || 0.35);
  const color = compareColorArc(A.colorArc, B.colorArc);

  const hA = durationHistogram(A.shots, fpsA, 12);
  const hB = durationHistogram(B.shots, fpsB, 12);
  const rhythmSim = round(cosine(hA.bins, hB.bins), 4);

  const motionA = mean((A.shots || []).map((s) => s.motionAvg || 0));
  const motionB = mean((B.shots || []).map((s) => s.motionAvg || 0));
  const motionDiff = round(Math.abs(motionA - motionB), 4);

  // 子分（0–1，越高越像）
  const sDur = 1 - clamp(durDiffRatio / 0.1, 0, 1); // 差 10% 归零
  const sCut = 1 - clamp(Math.abs((A.summary.shotCount || 0) - (B.summary.shotCount || 0)) / Math.max(A.summary.shotCount || 1, 1), 0, 1);
  const sAlign = align.matchRate != null ? align.matchRate : 0;
  const sColor = color ? 1 - clamp(color.avgRgbDistance / 60, 0, 1) : 0; // RGB 距离 60 归零
  const sRhythm = rhythmSim;
  const sMotion = motionA > 0.001 ? 1 - clamp(motionDiff / Math.max(motionA, 0.01), 0, 1) : (motionDiff < 0.01 ? 1 : 0);

  const W = { dur: 0.18, cut: 0.12, align: 0.30, color: 0.20, rhythm: 0.12, motion: 0.08 };
  const score = round(
    (sDur * W.dur + sCut * W.cut + sAlign * W.align + sColor * W.color + sRhythm * W.rhythm + sMotion * W.motion) * 100,
    1,
  );
  const verdict = score >= 85 ? '可交付' : score >= 70 ? '需小修' : score >= 50 ? '需大修' : '不复刻';

  const issues = [];
  if (durDiffRatio > 0.02) issues.push(`时长差 ${durDiffMs}ms（${round(durDiffRatio * 100, 1)}%）：超过 2% 会明显不同步。`);
  if (Math.abs((A.summary.shotCount || 0) - (B.summary.shotCount || 0)) > Math.max(2, (A.summary.shotCount || 1) * 0.15)) {
    issues.push(`镜头数 ${A.summary.shotCount} vs ${B.summary.shotCount}：切点数量差得较多。`);
  }
  if (align.matchRate != null && align.matchRate < 0.7) {
    issues.push(`切点命中率 ${Math.round(align.matchRate * 100)}%（容差 ${align.toleranceMs}ms）：切点位置没跟上。`);
  }
  if (align.missingInTest) issues.push(`原片有 ${align.missingInTest} 个切点在成品里找不到对应。`);
  if (align.extraInTest) issues.push(`成品多出 ${align.extraInTest} 个原片没有的切点。`);
  if (color && color.avgRgbDistance > 18) issues.push(`平均色彩距离 ${color.avgRgbDistance}（>18）：调色基准不一致。`);
  if (color && Math.abs(color.avgDLum) > 0.06) issues.push(`平均亮度差 ${color.avgDLum}：整体曝光不一致。`);
  if (rhythmSim < 0.85) issues.push(`镜头时长分布相似度 ${rhythmSim}（<0.85）：节奏结构不同。`);
  if (motionDiff > 0.03) issues.push(`平均运动量差 ${motionDiff}：运镜/抖动幅度不一致。`);

  return {
    ok: true,
    ref: { file: A.file, durationSec: round(durA, 3), shots: A.summary.shotCount, fps: fpsA },
    test: { file: B.file, durationSec: round(durB, 3), shots: B.summary.shotCount, fps: fpsB },
    duration: { diffMs: durDiffMs, diffRatio: durDiffRatio },
    cuts: {
      refCount: align.refCount, testCount: align.testCount,
      matched: align.matched, matchRate: align.matchRate,
      avgOffsetMs: align.avgOffsetMs, maxOffsetMs: align.maxOffsetMs,
      toleranceMs: align.toleranceMs,
      missingInTest: align.missingInTest, extraInTest: align.extraInTest,
      pairs: align.pairs,
    },
    color,
    rhythm: { similarity: rhythmSim, refHistogram: hA.bins, testHistogram: hB.bins },
    motion: { ref: round(motionA, 4), test: round(motionB, 4), diff: motionDiff },
    subscores: {
      duration: round(sDur, 3), cutCount: round(sCut, 3), cutAlign: round(sAlign, 3),
      color: round(sColor, 3), rhythm: round(sRhythm, 3), motion: round(sMotion, 3),
    },
    score,
    verdict,
    issues,
    notes,
  };
}

/** 图片对拍：两版设计稿/渲染图差异 */
export function matchImage(a, b, opts = {}) {
  const A = (a && a.ok) ? a : imageScan(a, { size: opts.size || 256 });
  const B = (b && b.ok) ? b : imageScan(b, { size: opts.size || 256 });
  if (!A || !A.ok || !B || !B.ok) return { ok: false, note: '两张图都要能读取。' };
  const pHashDist = hammingHex(A.hashes.pHash, B.hashes.pHash);
  const dHashDist = hammingHex(A.hashes.dHash, B.hashes.dHash);
  const aHashDist = hammingHex(A.hashes.aHash, B.hashes.aHash);
  const mA = A.metrics || {}, mB = B.metrics || {};
  const dLum = round((mB.luminance || 0) - (mA.luminance || 0), 4);
  const dSat = round((mB.saturation || 0) - (mA.saturation || 0), 4);
  const dContrast = round((mB.contrast || 0) - (mA.contrast || 0), 4);
  const dTemp = round((mB.colorTemp || 1) - (mA.colorTemp || 1), 3);
  const sizeDiff = (A.meta.width !== B.meta.width || A.meta.height !== B.meta.height)
    ? { ref: A.meta.width + '×' + A.meta.height, test: B.meta.width + '×' + B.meta.height }
    : null;

  const sHash = 1 - clamp(pHashDist / 24, 0, 1);
  const sLum = 1 - clamp(Math.abs(dLum) / 0.15, 0, 1);
  const sSat = 1 - clamp(Math.abs(dSat) / 0.2, 0, 1);
  const sContrast = 1 - clamp(Math.abs(dContrast) / 0.15, 0, 1);
  const score = round((sHash * 0.45 + sLum * 0.2 + sSat * 0.18 + sContrast * 0.17) * 100, 1);
  const verdict = score >= 90 ? '几乎一致' : score >= 75 ? '接近' : score >= 50 ? '明显不同' : '不同作品';

  const issues = [];
  if (pHashDist > 10) issues.push(`pHash 距离 ${pHashDist}（>10）：结构/构图差异明显。`);
  if (Math.abs(dLum) > 0.05) issues.push(`亮度差 ${dLum}：曝光/亮度不一致。`);
  if (Math.abs(dSat) > 0.06) issues.push(`饱和差 ${dSat}：色彩浓度不一致。`);
  if (sizeDiff) issues.push(`尺寸不同：${sizeDiff.ref} vs ${sizeDiff.test}（构图会错位）。`);

  return {
    ok: true,
    ref: { file: A.file, width: A.meta.width, height: A.meta.height, bytes: A.meta.sizeBytes },
    test: { file: B.file, width: B.meta.width, height: B.meta.height, bytes: B.meta.sizeBytes },
    hashes: { pHashDist, dHashDist, aHashDist },
    deltas: { luminance: dLum, saturation: dSat, contrast: dContrast, colorTemp: dTemp },
    subscores: { hash: round(sHash, 3), luminance: round(sLum, 3), saturation: round(sSat, 3), contrast: round(sContrast, 3) },
    score,
    verdict,
    issues,
  };
}

export function renderMatch(r) {
  if (!r || !r.ok) return `对拍未完成：${(r && r.note) || '无有效输入'}`;
  const L = [];
  if (r.hashes) {
    L.push('🎯 图片对拍');
    L.push('');
    L.push(`原图：${String(r.ref.file).split(/[\\/]/).pop()}　${r.ref.width}×${r.ref.height}　${Math.round((r.ref.bytes || 0) / 1024)}KB`);
    L.push(`成品：${String(r.test.file).split(/[\\/]/).pop()}　${r.test.width}×${r.test.height}　${Math.round((r.test.bytes || 0) / 1024)}KB`);
    L.push('');
    L.push('—— 指纹距离 ——');
    L.push(`pHash ${r.hashes.pHashDist}　dHash ${r.hashes.dHashDist}　aHash ${r.hashes.aHashDist}（0=完全一致，越大越不同）`);
    L.push('');
    L.push('—— 指标差（成品 − 原图）——');
    L.push(`亮度 ${r.deltas.luminance}　饱和 ${r.deltas.saturation}　对比 ${r.deltas.contrast}　色温 ${r.deltas.colorTemp}`);
  } else {
    L.push('🎯 视频对拍（复刻验收）');
    L.push('');
    L.push(`原片：${String(r.ref.file).split(/[\\/]/).pop()}　${r.ref.durationSec}s　${r.ref.shots} 镜　${r.ref.fps}fps`);
    L.push(`成品：${String(r.test.file).split(/[\\/]/).pop()}　${r.test.durationSec}s　${r.test.shots} 镜　${r.test.fps}fps`);
    L.push('');
    L.push('—— 结构对拍 ——');
    L.push(`时长差 ${r.duration.diffMs}ms（${round(r.duration.diffRatio * 100, 2)}%）`);
    L.push(`切点：原${r.cuts.refCount} / 成品${r.cuts.testCount} / 命中${r.cuts.matched}（${Math.round((r.cuts.matchRate || 0) * 100)}%，容差 ${r.cuts.toleranceMs}ms）`);
    if (r.cuts.avgOffsetMs != null) L.push(`切点偏移：平均 ${r.cuts.avgOffsetMs}ms　最大 ${r.cuts.maxOffsetMs}ms`);
    L.push(`节奏分布相似度 ${r.rhythm.similarity}　运动量 原${r.motion.ref} / 成品${r.motion.test}（差 ${r.motion.diff}）`);
    if (r.color) {
      L.push('');
      L.push('—— 色彩对拍 ——');
      L.push(`平均 RGB 距离 ${r.color.avgRgbDistance}（最大 ${r.color.maxRgbDistance}）　平均亮度差 ${r.color.avgDLum}　饱和差 ${r.color.avgDSat}　色温差 ${r.color.avgDTemp}`);
      const worst = (r.color.detail || []).slice().sort((a, b) => b.rgbDistance - a.rgbDistance).slice(0, 3);
      if (worst.length) L.push('差异最大段：' + worst.map((w) => `第${w.index + 1}段 ${w.refHex}→${w.testHex}（${w.rgbDistance}）`).join('　'));
    }
  }
  L.push('');
  L.push('—— 评分 ——');
  L.push(`总分 ${r.score} / 100　判定：${r.verdict}`);
  const sub = Object.entries(r.subscores || {}).map(([k, v]) => `${k} ${Math.round(v * 100)}%`).join('　');
  if (sub) L.push(`子项：${sub}`);
  if (r.issues && r.issues.length) {
    L.push('');
    L.push('—— 待修清单 ——');
    for (const x of r.issues) L.push('- ' + x);
  }
  return L.join('\n');
}

export default { matchVideo, matchImage, renderMatch };
