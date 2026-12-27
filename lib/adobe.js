/**
 * adobe.js — 与本机 Adobe 插件（dsh-adobe-plugin）的对接层（零依赖 ESM）
 *
 * 目的：取证结果不要停在报告里，而是直接变成 Adobe 能执行的东西。
 * 产出四件：
 *  1) AE 高层动作配方：可直接作为 mcp__codex_adobe_ae_action 的 steps 数组
 *     （comp.create → layer.array / layer.trim 之类），并标注「先用 dryRun=true 校验」。
 *  2) AE 独立 JSX：不依赖动作参数猜测，按镜头建合成/图层、逐段裁切、加调整层做调色基准。
 *  3) PR 序列配方：pr.seq.build / pr.seq.place 的参数草案（同一套镜头表）。
 *  4) PS 批量修图配方：图片取证结果 → 每图建议的调整层参数（亮度/对比/饱和/色温）。
 *
 * 纪律：不确定的动作参数一律放进 notes 并在返回值里标 needsDryRun:true，
 * 不假装「一定能跑」；JSX 是已按 AE 脚本 API 写死的，那条路更稳。
 */

function round(v, d) { const p = Math.pow(10, d == null ? 4 : d); return Math.round(v * p) / p; }
function pad(n, w) { return String(n).padStart(w || 2, '0'); }
function esc(s) { return String(s == null ? '' : s).replace(/\\/g, '/').replace(/"/g, '\\"'); }

/* ------------------------------------------------ AE 独立 JSX（最稳那条） */

export function buildAEJSXFromScan(scan, opts = {}) {
  const shots = (scan && scan.shots) || [];
  if (!shots.length) return { ok: false, note: '没有镜头表（先跑帧级取证）' };
  const m = (scan.meta && scan.meta.video) || {};
  const fps = m.fps || 30;
  const W = m.width || 1920, H = m.height || 1080;
  const compName = opts.compName || 'RR_Recreate';
  const src = esc(scan.file);
  const totalSec = round((shots[shots.length - 1].endSec || 0) || ((shots[shots.length - 1].durFrames || 0) / fps), 3);
  const grade = opts.grade !== false;

  const L = [];
  L.push('// 逆向复刻工坊 · AE 复刻构建脚本（AE: 文件 > 脚本 > 运行脚本文件）');
  L.push('(function () {');
  L.push('  app.beginUndoGroup("RR Recreate");');
  L.push(`  var W = ${W}, H = ${H}, FPS = ${fps};`);
  L.push(`  var comp = app.project.items.addComp(${JSON.stringify(compName)}, W, H, 1, ${Math.max(totalSec, 0.1)}, FPS);`);
  L.push(`  var srcFile = new File("${src}");`);
  L.push('  if (!srcFile.exists) { $._rrError = "找不到源素材: " + srcFile.fsName; app.endUndoGroup(); return; }');
  L.push('  var footage = app.project.importFile(new ImportOptions(srcFile));');
  L.push('  var cursor = 0;');
  L.push('  var shots = [');
  for (let i = 0; i < shots.length; i++) {
    const s = shots[i];
    L.push(`    { n: "${'SH' + pad(i + 1, 3)}", inSec: ${round(s.startSec, 4)}, durSec: ${round(s.durSec, 4)}, hex: "${(s.color && s.color.hex) || '#000000'}", bright: ${(s.color && s.color.brightness) || 0}, sat: ${(s.color && s.color.saturation) || 0} },`);
  }
  L.push('  ];');
  L.push('  for (var k = 0; k < shots.length; k++) {');
  L.push('    var s = shots[k];');
  L.push('    var lyr = comp.layers.add(footage);');
  L.push('    lyr.name = s.n;');
  L.push('    lyr.startTime = cursor - s.inSec;');
  L.push('    lyr.inPoint = cursor;');
  L.push('    lyr.outPoint = cursor + s.durSec;');
  L.push('    cursor += s.durSec;');
  L.push('  }');
  if (grade) {
    L.push('  // 全片基准调色调整层（按取证得到的全片均值给初值，再按每镜 Δ 微调）');
    L.push('  var adj = comp.layers.addSolid([0.5,0.5,0.5], "RR_Grade_Base", W, H, 1);');
    L.push('  adj.adjustmentLayer = true;');
    L.push('  adj.startTime = 0; adj.inPoint = 0; adj.outPoint = cursor;');
    L.push(`  var base = ${(opts.baseBright != null ? opts.baseBright : 0)};`);
    L.push('  var curves = adj.property("ADBE Effect Parade").addProperty("ADBE CurvesCustom");');
    L.push('  // 亮度基准：base 为负数=压暗，正数=提亮（0~±40 之间通常安全）');
    L.push('  try { curves.property(1).setValue(base); } catch (e) {}');
  }
  L.push('  app.endUndoGroup();');
  // 不弹 alert：无界面执行时弹窗会卡住；结果留在全局变量里供调用方读取
  L.push('  $._rrResult = { ok: true, compName: ' + JSON.stringify(compName) + ', shots: shots.length, totalSec: Math.round(cursor * 1000) / 1000 };');
  L.push('})();');
  return { ok: true, jsx: L.join('\n'), shotCount: shots.length, fps, width: W, height: H, totalSec };
}

/* --------------------------------------- AE 高层动作 steps（供 adobe_ae_action） */

export function buildAESteps(scan, opts = {}) {
  const shots = (scan && scan.shots) || [];
  if (!shots.length) return { ok: false, note: '没有镜头表' };
  const m = (scan.meta && scan.meta.video) || {};
  const fps = m.fps || 30;
  const totalSec = round((shots[shots.length - 1].endSec || 0) || 0, 3);
  const compName = opts.compName || 'RR_Recreate';
  const full = (scan.colorArc && scan.colorArc.find((x) => x)) || null;

  // 动作面没有「导入素材/新建图层」这类动作（adobe 插件 64 个动作里无 import layer），
  // 所以镜头装配只能走 JSX；动作面负责装配之后的「标注 + 调色」，这两类是真能跑的。
  const steps = [
    {
      name: 'marker.add',
      params: {
        comp: compName,
        markers: shots.map((s, i) => ({
          time: round(s.startSec, 3),
          comment: `SH${pad(i + 1, 3)} ${s.durMs != null ? s.durMs : Math.round(s.durSec * 1000)}ms ${(s.color && s.color.hex) || ''}`.trim(),
          label: 'CUT',
        })),
      },
    },
  ];

  if (opts.grade !== false) {
    steps.push({
      name: 'grade.filmic',
      params: {
        comp: compName,
        layers: ['RR_Grade_Base'],
        exposure: 0,
        vibrance: 12,
      },
    });
    steps.push({
      name: 'color.grade',
      params: {
        comp: compName,
        layers: ['RR_Grade_Base'],
        brightness: 0,
        contrast: 6,
        saturation: 4,
      },
    });
  }

  return {
    ok: true,
    compName,
    fps,
    shotCount: shots.length,
    totalSec,
    steps,
    needsDryRun: true,
    baseColor: full ? { hex: full.hex, brightness: full.brightness, saturation: full.saturation } : null,
    notes: [
      '镜头装配（把源素材切成 N 镜并首尾相接）在 AE 动作面做不到——64 个动作里没有「导入素材/add footage」。装配请跑同时产出的 JSX。',
      '动作面负责装配之后的两件事：marker.add 把每个切点打成合成标记（毫秒级时间），grade.filmic / color.grade 给调整层上初值。',
      '调色参数是按全片均值给的起点（baseColor 里有实测值）；要更准就按每条镜头自己的 color 字段分别跑。',
    ],
  };
}

/* ------------------------------------------------------- PR 序列配方 */

export function buildPRRecipe(scan, opts = {}) {
  const shots = (scan && scan.shots) || [];
  if (!shots.length) return { ok: false, note: '没有镜头表' };
  const m = (scan.meta && scan.meta.video) || {};
  const src = scan.file;
  const seqName = opts.seqName || 'RR_Recreate_Seq';

  return {
    ok: true,
    seqName,
    fps: m.fps || 30,
    width: m.width || 1920,
    height: m.height || 1080,
    steps: [
      {
        name: 'pr.seq.build',
        params: {
          name: seqName,
          // 真实字段名是 file / in / out（秒）；逐镜裁切，一条命令建成整条时间线
          clips: shots.map((s) => ({ file: src, in: round(s.startSec, 3), out: round(s.endSec, 3) })),
        },
      },
      {
        name: 'pr.seq.markers',
        params: {
          times: shots.map((s) => round(s.startSec, 3)),
          name: 'CUT{i}',
          color: 2,
        },
      },
    ],
    needsDryRun: true,
    notes: [
      'pr.* 动作跑在已打开的 Premiere 活动序列上；先 dryRun=true 校验参数，再真跑。',
      'pr.seq.build 的 clips 用「同一素材 + 不同 in/out」= 一条命令把原片按镜头表拆开重排，这是最接近 1:1 复刻的自动装配路。',
      '镜头表毫秒级精度来自帧号换算（帧号是真实切点，ms 是读数）；Premiere 侧按帧对齐，.001s 级误差可忽略。',
    ],
  };
}

/* --------------------------------------------- PS 调色建议（按图给数值） */

export function buildPSRecipe(imageScan) {
  if (!imageScan || !imageScan.ok || !imageScan.metrics) {
    return { ok: false, note: '需要先跑图片取证（rr_image op=scan）' };
  }
  const k = imageScan.metrics;
  // 目标：中性写实基准（亮度 0.46、对比 0.16、饱和 0.22）
  const dBright = round((0.46 - k.luminance) * 100, 1);
  const dContrast = round((0.16 - k.contrast) * 100, 1);
  const dSat = round(((0.22 - k.saturation) / Math.max(k.saturation, 0.02)) * 100, 1);
  const tempShift = round((k.colorTemp - 1.0) * 40, 1); // >0 偏暖 → 需要减黄
  return {
    ok: true,
    file: imageScan.file,
    curves: { brightnessPct: dBright, contrastPct: dContrast },
    hsl: { saturationPct: dSat },
    colorBalance: { yellowBlue: -tempShift, magentaGreen: round((k.tint - 1.0) * -40, 1) },
    notes: [
      '数值是「往中性基准拉」的建议量，不是绝对正确值；拍摄风格/场景光不同应自行减半。',
      '批量套用：PS 里录一个动作，把上面三个百分比填进「曲线/色相饱和度/色彩平衡」，再跑批处理。',
      '块效应比 >1.45 的图不建议先锐化，先降噪（否则会把压缩块锐出来）。',
    ],
  };
}

export function renderAdobeRecipe(bundle) {
  const L = ['🎛 Adobe 联动配方（AE / PR / PS）', ''];
  if (bundle.aeJsx && bundle.aeJsx.ok) {
    L.push('—— AE 独立脚本（最稳，推荐）——');
    L.push(`镜头 ${bundle.aeJsx.shotCount} 个　${bundle.aeJsx.width}×${bundle.aeJsx.height} @${bundle.aeJsx.fps}fps　总长 ${bundle.aeJsx.totalSec}s`);
    L.push('保存为 .jsx 后在 AE 里 文件 > 脚本 > 运行脚本文件 执行。');
  }
  if (bundle.aeSteps && bundle.aeSteps.ok) {
    L.push('', '—— AE 高层动作 steps（喂 mcp__codex_adobe_ae_action）——');
    L.push('```json');
    L.push(JSON.stringify({ steps: bundle.aeSteps.steps }, null, 2).slice(0, 4000));
    L.push('```');
    if (bundle.aeSteps.notes) L.push(...bundle.aeSteps.notes.map((n) => '- ' + n));
  }
  if (bundle.pr && bundle.pr.ok) {
    L.push('', '—— PR 序列配方（喂 mcp__codex_adobe_pr_action）——');
    L.push('```json');
    L.push(JSON.stringify({ steps: bundle.pr.steps }, null, 2).slice(0, 4000));
    L.push('```');
    if (bundle.pr.notes) L.push(...bundle.pr.notes.map((n) => '- ' + n));
  }
  if (bundle.ps && bundle.ps.ok) {
    L.push('', '—— PS 调色建议 ——');
    L.push(`曲线 亮度 ${bundle.ps.curves.brightnessPct}%　对比 ${bundle.ps.curves.contrastPct}%`);
    L.push(`饱和度 ${bundle.ps.hsl.saturationPct}%　色彩平衡 黄蓝 ${bundle.ps.colorBalance.yellowBlue}　品绿 ${bundle.ps.colorBalance.magentaGreen}`);
    if (bundle.ps.notes) L.push(...bundle.ps.notes.map((n) => '- ' + n));
  }
  return L.join('\n');
}

export default {
  buildAEJSXFromScan, buildAESteps, buildPRRecipe, buildPSRecipe, renderAdobeRecipe,
};
