/**
 * edl.js — 1:1 复刻产物生成（零依赖 ESM）
 *
 * 从 framescan 的镜头表出发，产出三种可直接落地的复刻件：
 *  1) EDL（CMX 3600）—— 可导入 Premiere / DaVinci / FCP 的剪辑决策表
 *  2) ffmpeg 重剪配方 —— 一条能跑的 trim+concat 命令，把源片按镜头切出来重拼
 *  3) AE 构建脚本（JSX）—— 在 After Effects 里按镜头建合成、逐段裁切放置
 *
 * 另外给「调色复刻参数」（每镜头的亮度/饱和/对比/色温目标值）与「节奏复刻表」。
 */

function round(v, d) { const p = Math.pow(10, d == null ? 3 : d); return Math.round(v * p) / p; }
function pad(n, w) { return String(n).padStart(w || 2, '0'); }

/* ---------------------------------------------------------------- EDL */

export function buildEDL(scan, opts = {}) {
  const shots = (scan && scan.shots) || [];
  if (!shots.length) return { ok: false, note: '没有镜头表（先跑帧级取证）' };

  const fps = (scan.meta && scan.meta.video && scan.meta.video.fps) || 25;
  const fpsInt = Math.round(fps) || 25;
  const title = opts.title || 'RR RECREATE';
  const reel = (opts.reel || 'AX').toUpperCase().slice(0, 8);
  const srcName = String((scan.file || 'source')).split(/[\\/]/).pop();

  const tc = (frame) => {
    const f = Math.max(0, Math.round(frame));
    const totalSec = Math.floor(f / fpsInt);
    return `${pad(Math.floor(totalSec / 3600))}:${pad(Math.floor((totalSec % 3600) / 60))}:${pad(totalSec % 60)}:${pad(f % fpsInt)}`;
  };

  const L = [];
  L.push(`TITLE: ${title}`);
  L.push('FCM: NON-DROP FRAME');
  L.push('');

  // 复刻目标：把源片按镜头顺序 1:1 重排（record 时间从 0 起，累计）
  let recFrame = 0;
  for (const sh of shots) {
    const ev = pad(sh.index + 1, 3);
    const srcIn = tc(sh.startFrame);
    const srcOut = tc(sh.endFrame + 1);
    const recIn = tc(recFrame);
    recFrame += sh.durFrames;
    const recOut = tc(recFrame);
    L.push(`${ev}  ${reel.padEnd(8)} V     C        ${srcIn} ${srcOut} ${recIn} ${recOut}`);
    L.push(`* FROM CLIP NAME: ${srcName}`);
    if (sh.cutType) L.push(`* RR CUT TYPE: ${sh.cutType}`);
    if (sh.color) L.push(`* RR GRADE: hex=${sh.color.hex} bright=${sh.color.brightness} sat=${sh.color.saturation} contrast=${sh.color.contrast} temp=${sh.color.colorTemp}`);
    L.push('');
  }

  return {
    ok: true,
    edl: L.join('\n'),
    shotCount: shots.length,
    totalFrames: recFrame,
    totalSec: round(recFrame / fps, 3),
    fps,
  };
}

/* ------------------------------------------------------- ffmpeg 重剪配方 */

export function buildFfmpegRecipe(scan, opts = {}) {
  const shots = (scan && scan.shots) || [];
  if (!shots.length) return { ok: false, note: '没有镜头表' };
  const fps = (scan.meta && scan.meta.video && scan.meta.video.fps) || 25;
  const src = scan.file;
  const out = opts.out || 'recreate_out.mp4';

  // 用 filter_complex 的 trim/concat（无需中间文件，一次成片）
  const parts = [];
  const labels = [];
  shots.forEach((sh, i) => {
    const inSec = round(sh.startSec, 4);
    const outSec = round(sh.endSec, 4);
    // setpts 归零，保证 concat 对齐
    parts.push(`[0:v]trim=start=${inSec}:end=${outSec},setpts=PTS-STARTPTS[v${i}]`);
    parts.push(`[0:a]atrim=start=${inSec}:end=${outSec},asetpts=PTS-STARTPTS[a${i}]`);
    labels.push(`[v${i}][a${i}]`);
  });
  const filter = parts.join(';\n') + `;\n${labels.join('')}concat=n=${shots.length}:v=1:a=1[vc][ac]`;

  const cmd = [
    'ffmpeg -hide_banner -y',
    `-i "${String(src).replace(/"/g, '\\"')}"`,
    `-filter_complex "${filter.replace(/\n/g, ' ')}"`,
    '-map "[vc]" -map "[ac]"',
    '-c:v libx264 -preset medium -crf 16 -pix_fmt yuv420p',
    `-r ${fps}`,
    `"${out}"`,
  ].join(' ');

  // 简化版：只切不拼（按镜号单独导出，便于逐段复刻）
  const perShot = shots.slice(0, 200).map((sh) => {
    const tag = pad(sh.index + 1, 3);
    return `ffmpeg -hide_banner -y -ss ${round(sh.startSec, 3)} -to ${round(sh.endSec, 3)} -i "${src}" -c:v libx264 -crf 16 -c:a aac "shot_${tag}.mp4"`;
  });

  return {
    ok: true,
    concatCommand: cmd,
    filterGraph: filter,
    perShotCommands: perShot,
    shotCount: shots.length,
    note: '若要保留原编码、只做无损切割，把 -c:v libx264 -crf 16 换成 -c copy（仅关键帧对齐处可切）。',
  };
}

/* --------------------------------------------------------- AE 构建脚本 */

export function buildAEJSX(scan, opts = {}) {
  const shots = (scan && scan.shots) || [];
  if (!shots.length) return { ok: false, note: '没有镜头表' };
  const fps = (scan.meta && scan.meta.video && scan.meta.video.fps) || 25;
  const w = (scan.meta && scan.meta.video && scan.meta.video.width) || 1920;
  const h = (scan.meta && scan.meta.video && scan.meta.video.height) || 1080;
  const src = String(scan.file || '').replace(/\\/g, '\\\\');
  const compName = opts.compName || 'RR_Recreate';
  const totalDur = round(((shots[shots.length - 1].endFrame + 1) / fps), 3);

  const lines = [];
  lines.push('// 逆向复刻工坊 · AE 复刻构建脚本（在 AE 里 文件>脚本>运行脚本文件 执行）');
  lines.push('(function () {');
  lines.push('  app.beginUndoGroup("RR Recreate");');
  lines.push(`  var W = ${w}, H = ${h}, FPS = ${fps};`);
  lines.push(`  var comp = app.project.items.addComp(${JSON.stringify(compName)}, W, H, 1, ${totalDur}, FPS);`);
  lines.push(`  var srcFile = new File(${JSON.stringify(src)});`);
  lines.push('  if (!srcFile.exists) { alert("找不到源素材: " + srcFile.fsName); app.endUndoGroup(); return; }');
  lines.push('  var footage = app.project.importFile(new ImportOptions(srcFile));');
  lines.push('  var cursor = 0;');
  lines.push('  var shots = [');

  shots.forEach((sh, i) => {
    lines.push(`    { i: ${i}, inSec: ${round(sh.startSec, 4)}, outSec: ${round(sh.endSec, 4)}, durSec: ${round(sh.durSec, 4)}, name: ${JSON.stringify('SH' + pad(i + 1, 3))} },`);
  });

  lines.push('  ];');
  lines.push('  for (var k = 0; k < shots.length; k++) {');
  lines.push('    var s = shots[k];');
  lines.push('    var lyr = comp.layers.add(footage);');
  lines.push('    lyr.name = s.name;');
  lines.push('    lyr.startTime = cursor;');
  lines.push('    lyr.inPoint = cursor;');
  lines.push('    lyr.outPoint = cursor + s.durSec;');
  lines.push('    // 裁到该镜头的源区间');
  lines.push('    lyr.sourceRect = null;');
  lines.push('    try {');
  lines.push('      var t = lyr.property("ADBE Transform Group");');
  lines.push('      lyr.inPoint = cursor;');
  lines.push('      lyr.outPoint = cursor + s.durSec;');
  lines.push('      lyr.startTime = cursor - s.inSec;  // 让源片从 s.inSec 开始播');
  lines.push('    } catch (e) {}');
  lines.push('    cursor += s.durSec;');
  lines.push('  }');
  lines.push('  app.endUndoGroup();');
  lines.push('  alert("已建合成 " + comp.name + "，共 " + shots.length + " 个镜头图层。");');
  lines.push('})();');

  return {
    ok: true,
    jsx: lines.join('\n'),
    compName,
    shotCount: shots.length,
    durationSec: totalDur,
    note: '该脚本按镜头顺序建图层并用 startTime 偏移实现「从源片第 N 秒开始播」；如需精确到帧，执行后逐层核对 inPoint。',
  };
}

/* ------------------------------------------------------- 调色复刻参数表 */

export function buildGradeSheet(scan) {
  const shots = (scan && scan.shots) || [];
  if (!shots.length) return { ok: false, note: '没有镜头表' };
  const fps = (scan.meta && scan.meta.video && scan.meta.video.fps) || 25;
  const rows = shots.map((sh) => {
    const c = sh.color || {};
    return {
      shot: sh.index + 1,
      startSec: sh.startSec,
      endSec: sh.endSec,
      frames: sh.durFrames,
      hex: c.hex || null,
      brightness: c.brightness != null ? c.brightness : null,
      saturation: c.saturation != null ? c.saturation : null,
      contrast: c.contrast != null ? c.contrast : null,
      colorTemp: c.colorTemp != null ? c.colorTemp : null,
      tint: c.tint != null ? c.tint : null,
      sharpness: sh.sharpAvg != null ? sh.sharpAvg : null,
      motion: sh.motionAvg != null ? sh.motionAvg : null,
    };
  });

  // 全片基准（复刻时以它为 0 点做偏移）
  const avg = (k) => {
    const vals = rows.map((r) => r[k]).filter((x) => x != null);
    return vals.length ? round(vals.reduce((a, b) => a + b, 0) / vals.length, 4) : null;
  };
  const baseline = {
    brightness: avg('brightness'),
    saturation: avg('saturation'),
    contrast: avg('contrast'),
    colorTemp: avg('colorTemp'),
    fps,
  };

  // 相对基准的偏移（Lumetri 可直接按此调）
  const offsets = rows.map((r) => ({
    shot: r.shot,
    dBrightness: r.brightness != null && baseline.brightness != null ? round(r.brightness - baseline.brightness, 4) : null,
    dSaturation: r.saturation != null && baseline.saturation != null ? round(r.saturation - baseline.saturation, 4) : null,
    dContrast: r.contrast != null && baseline.contrast != null ? round(r.contrast - baseline.contrast, 4) : null,
    dColorTemp: r.colorTemp != null && baseline.colorTemp != null ? round(r.colorTemp - baseline.colorTemp, 4) : null,
  }));

  return { ok: true, baseline, rows, offsets };
}

/* ------------------------------------------------------- 节奏复刻表 */

export function buildRhythmSheet(scan) {
  const s = (scan && scan.summary) || {};
  const shots = (scan && scan.shots) || [];
  const fps = (scan.meta && scan.meta.video && scan.meta.video.fps) || 25;
  const durs = shots.map((x) => x.durFrames);

  // 时长分布直方图（按帧数分桶）
  const buckets = {};
  for (const d of durs) {
    const b = d <= 2 ? '1-2f' : d <= 6 ? '3-6f' : d <= 12 ? '7-12f' : d <= 24 ? '13-24f'
      : d <= 48 ? '25-48f' : d <= 96 ? '49-96f' : d <= 240 ? '97-240f' : '>240f';
    buckets[b] = (buckets[b] || 0) + 1;
  }

  return {
    ok: true,
    fps,
    shotCount: s.shotCount || shots.length,
    avgDurFrames: s.avgDurFrames, medianDurFrames: s.medianDurFrames,
    minDurFrames: s.minDurFrames, maxDurFrames: s.maxDurFrames,
    avgDurSec: s.avgDurSec, medianDurSec: s.medianDurSec,
    cutRatePerMin: s.cutRatePerMin,
    shortShotRatio: s.shortShotRatio,
    durationHistogram: buckets,
    // 时长差表：找出「相邻镜头时长差」最大的几处（节奏突变点）
    biggestJumps: (function () {
      const out = [];
      for (let i = 1; i < shots.length; i++) {
        const d = Math.abs(shots[i].durFrames - shots[i - 1].durFrames);
        out.push({ atShot: i + 1, atSec: shots[i].startSec, fromFrames: shots[i - 1].durFrames, toFrames: shots[i].durFrames, delta: d });
      }
      return out.sort((a, b) => b.delta - a.delta).slice(0, 10);
    })(),
  };
}

/* --------------------------------------------------------- 渲染成可读文本 */

export function renderRecipe(scan, opts = {}) {
  const edl = buildEDL(scan, opts);
  const ff = buildFfmpegRecipe(scan, opts);
  const ae = buildAEJSX(scan, opts);
  const grade = buildGradeSheet(scan);
  const rhythm = buildRhythmSheet(scan);
  const L = [];

  L.push('🎬 1:1 复刻配方');
  if (edl.ok) {
    L.push(`镜头 ${edl.shotCount} 个　复刻总长 ${edl.totalSec}s（${edl.totalFrames} 帧）　${edl.fps}fps`);
  }
  L.push('');

  if (rhythm.ok) {
    L.push('—— 节奏表 ——');
    L.push(`${rhythm.shotCount} 镜　平均 ${rhythm.avgDurFrames} 帧　中位 ${rhythm.medianDurFrames} 帧　最短 ${rhythm.minDurFrames} 帧　最长 ${rhythm.maxDurFrames} 帧`);
    L.push(`切点 ${rhythm.cutRatePerMin} 切/分　短镜占比 ${Math.round((rhythm.shortShotRatio || 0) * 100)}%`);
    L.push('时长分布：' + Object.entries(rhythm.durationHistogram).map(([k, v]) => `${k}:${v}`).join('　'));
    if (rhythm.biggestJumps.length) {
      L.push('节奏突变点（相邻镜长差最大的 5 处）：');
      for (const j of rhythm.biggestJumps.slice(0, 5)) {
        L.push(`· 第 ${j.atShot} 镜（${j.atSec}s）：${j.fromFrames}f → ${j.toFrames}f　Δ${j.delta}f`);
      }
    }
    L.push('');
  }

  if (grade.ok) {
    L.push('—— 调色基准（复刻时以此为 0 点）——');
    L.push(`亮度 ${grade.baseline.brightness}　饱和 ${grade.baseline.saturation}　对比 ${grade.baseline.contrast}　色温(R/B) ${grade.baseline.colorTemp}`);
    L.push('逐镜偏移（Lumetri 可直接按 Δ 调）：');
    for (const o of grade.offsets.slice(0, 40)) {
      L.push(`· 镜${pad(o.shot, 3)}　Δ亮度 ${o.dBrightness}　Δ饱和 ${o.dSaturation}　Δ对比 ${o.dContrast}　Δ色温 ${o.dColorTemp}`);
    }
    if (grade.offsets.length > 40) L.push(`…（其余 ${grade.offsets.length - 40} 条见 JSON）`);
    L.push('');
  }

  if (edl.ok) {
    L.push('—— EDL（CMX 3600，可导入 Premiere / DaVinci / FCP）——');
    L.push('```edl');
    L.push(edl.edl.split('\n').slice(0, 40).join('\n'));
    if (edl.edl.split('\n').length > 40) L.push('…（完整 EDL 见落盘文件）');
    L.push('```');
    L.push('');
  }

  if (ff.ok) {
    L.push('—— ffmpeg 一次成片命令 ——');
    L.push('```bash');
    L.push(ff.concatCommand);
    L.push('```');
    L.push('说明：' + ff.note);
    L.push('');
  }

  if (ae.ok) {
    L.push('—— AE 构建脚本（摘要）——');
    L.push(`合成 ${ae.compName}　${ae.shotCount} 镜　长度 ${ae.durationSec}s`);
    L.push('完整 JSX 见落盘文件（在 AE 里 文件 > 脚本 > 运行脚本文件 执行）。');
    L.push('');
  }

  return {
    text: L.join('\n'),
    edl, ffmpeg: ff, ae, grade, rhythm,
  };
}

export default { buildEDL, buildFfmpegRecipe, buildAEJSX, buildGradeSheet, buildRhythmSheet, renderRecipe };
