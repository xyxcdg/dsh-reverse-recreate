/**
 * verify-v2.mjs — 新能力自检（帧级取证 / 认源源表 / 1:1复刻配方 / 删除恢复 / 图片取证 / Adobe 配方）
 *
 * 纯逻辑断言为主，不依赖网络，不写真实项目数据（删除恢复用临时项目并清理）。
 * 需要 ffmpeg/ffprobe 的段落：找不到就跳过并标注 SKIP（不算失败）。
 *
 * 用法：node verify-v2.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const u = (rel) => pathToFileURL(path.join(__dirname, rel)).href;
let pass = 0, fail = 0, skip = 0;
function ok(cond, label, extra) {
  if (cond) { pass++; console.log('  ✓ ' + label + (extra ? '  ' + extra : '')); }
  else { fail++; console.log('  ✗ ' + label + (extra ? '  ' + extra : '')); }
}
function skipA(label) { skip++; console.log('  – SKIP ' + label); }
function has(bin) {
  const r = spawnSync(bin, ['-version'], { encoding: 'utf8', windowsHide: true });
  return !!(r && r.status === 0);
}

const core = await import(u('lib/core.js'));
const fsmod = await import(u('lib/framescan.js'));
const idmod = await import(u('lib/identify.js'));
const edlmod = await import(u('lib/edl.js'));
const imgmod = await import(u('lib/image.js'));
const admod = await import(u('lib/adobe.js'));

console.log('\n[1] 工具与导出');
ok(core.toolDefinitions.length === 15, 'toolDefinitions = 15', 'got ' + core.toolDefinitions.length);
for (const n of ['rr_deep', 'rr_identify', 'rr_edl', 'rr_delete', 'rr_image', 'rr_adobe']) {
  ok(core.toolDefinitions.some((t) => t.name === n), '工具存在 ' + n);
}
ok(typeof fsmod.frameToTC === 'function', 'framescan.frameToTC');
ok(typeof idmod.sourcesStatus === 'function', 'identify.sourcesStatus');
ok(typeof edlmod.buildEDL === 'function' && typeof admod.buildAESteps === 'function', 'edl/adobe 导出');

console.log('\n[2] 识别源能力表（诚实标 needKey）');
const src = idmod.sourcesStatus({});
ok(Array.isArray(src) && src.length >= 6, '至少有 6 个源', 'n=' + src.length);
ok(src.find((s) => s.id === 'trace.moe') && src.find((s) => s.id === 'trace.moe').ready === true, 'trace.moe 标 available');
ok(src.find((s) => s.id === 'audd').needKey === true, 'audd 标 needKey');
ok(src.find((s) => s.id === 'saucenao').needKey === true, 'saucenao 标 needKey');

console.log('\n[3] 帧级取证（真实视频）');
const FF = has('ffmpeg') || has('C:/Tools/ffmpeg/bin/ffmpeg.exe');
const sampleVideo = [
  'C:/Users/33848/Videos/素材/蔡徐坤梗素材/03_只因你太美_原版_4K60_1080p.mp4',
  'C:/Users/33848/Videos/素材/蔡徐坤梗素材/07_你干嘛哎哟_原版_1080p.mp4',
].find((p) => fs.existsSync(p));
if (!FF || !sampleVideo) {
  skipA('帧级取证（缺 ffmpeg 或样本视频）');
} else {
  const r = fsmod.frameScan(sampleVideo, {});
  ok(r.ok === true, 'frameScan ok');
  ok(r.shots && r.shots.length >= 1, '至少 1 个镜头', 'shots=' + (r.shots || []).length);
  const sh = r.shots[0];
  ok(sh.startMs != null && sh.durMs != null, '镜头带毫秒字段', sh.startMs + 'ms / ' + sh.durMs + 'ms');
  ok(sh.startTC && /^\d\d:\d\d:\d\d:\d\d$/.test(sh.startTC), '时间码格式 HH:MM:SS:FF', sh.startTC);
  ok(sh.color && typeof sh.color.hex === 'string' && /^#[0-9a-f]{6}$/.test(sh.color.hex), '每镜有主色 hex', sh.color && sh.color.hex);
  ok(r.summary.minDurMs != null && r.summary.medianDurMs != null, '摘要带毫秒级最短/中位', r.summary.minDurMs + ' / ' + r.summary.medianDurMs);
  ok(Array.isArray(r.cuts) && (r.cuts.length === 0 || r.cuts[0].ms != null), '切点带 ms');

  // 1:1 复刻配方
  const edl = edlmod.buildEDL(r, { title: 'VERIFY' });
  ok(edl.ok && /^TITLE: VERIFY/m.test(edl.edl) && /FCM: NON-DROP FRAME/.test(edl.edl), 'EDL 头部正确');
  ok((edl.edl.match(/^\d{3}\s+/gm) || []).length === r.shots.length, 'EDL 事件数 = 镜头数', String(r.shots.length));
  const ff = edlmod.buildFfmpegRecipe(r, {});
  ok(ff.ok && /trim=start=/.test(ff.concatCommand) && /concat=n=/.test(ff.concatCommand), 'ffmpeg 配方含 trim+concat');
  ok(ff.perShotCommands.length === Math.min(r.shots.length, 200), '逐镜切割命令数', String(ff.perShotCommands.length));
  const ae = edlmod.buildAEJSX(r, {});
  ok(ae.ok && /addComp/.test(ae.jsx) && /importFile/.test(ae.jsx), 'AE JSX 结构');
  const g = edlmod.buildGradeSheet(r);
  ok(g.ok && g.baseline && g.baseline.brightness != null, '调色基准表', 'brightness=' + (g.baseline && g.baseline.brightness));
  const rh = edlmod.buildRhythmSheet(r);
  ok(rh.ok && rh.durationHistogram && Object.keys(rh.durationHistogram).length > 0, '节奏表直方图');

  // Adobe 联动
  const steps = admod.buildAESteps(r, { compName: 'V2_AE' });
  ok(steps.ok && steps.steps[0].name === 'marker.add' && steps.steps[0].params.markers.length === r.shots.length, 'AE steps：marker.add 每镜一个标记');
  ok(steps.steps.some((s) => s.name === 'grade.filmic') && steps.steps.some((s) => s.name === 'color.grade'), 'AE steps：含 grade.filmic + color.grade');
  const pr = admod.buildPRRecipe(r, { seqName: 'V2_PR' });
  ok(pr.ok && pr.steps[0].name === 'pr.seq.build' && pr.steps[0].params.clips[0].file === sampleVideo, 'PR 配方：pr.seq.build 的 clips[].file 用真实字段');
  ok(pr.steps[0].params.clips[0].in === 0, 'PR clips[].in 存在');
  ok(pr.steps[1].name === 'pr.seq.markers' && Array.isArray(pr.steps[1].params.times), 'PR markers 用 times 数组');
  const aeJsx = admod.buildAEJSXFromScan(r, { compName: 'V2_AE' });
  ok(aeJsx.ok && /_\$rrResult|_\$rrError|_rrResult|_rrError/.test(aeJsx.jsx) || /_rrResult/.test(aeJsx.jsx), 'AE JSX 带无弹窗结果回传');
  ok(!/alert\(/.test(aeJsx.jsx), 'AE JSX 不含 alert（无界面不卡）');
}

console.log('\n[4] 图片取证（真实图）');
const sampleImg = [
  'C:/Users/33848/Pictures/傻鱼生图/ab_krea2_A_lightnovel.png',
  'C:/Users/33848/Pictures/傻鱼生图/iris_moonlit_puppet_v4_preview.jpg',
].find((p) => fs.existsSync(p));
if (!FF || !sampleImg) {
  skipA('图片取证（缺 ffmpeg 或样本图）');
} else {
  const r = imgmod.imageScan(sampleImg, { size: 256 });
  ok(r.ok === true, 'imageScan ok');
  ok(r.meta.width > 0 && r.meta.height > 0, '拿到宽高', r.meta.width + '×' + r.meta.height);
  ok(r.metrics && r.metrics.palette.length > 0, '主色板非空', 'n=' + (r.metrics && r.metrics.palette.length));
  ok(r.metrics && r.metrics.histogram.length === 16, '直方图 16 档');
  ok(r.metrics && r.metrics.grid.length === 3 && r.metrics.grid[0].length === 3, '九宫格 3×3');
  ok(r.metrics && typeof r.metrics.blockiness === 'number', '块效应比有值', String(r.metrics && r.metrics.blockiness));
  ok(r.hashes && r.hashes.pHash.length === 16, 'pHash 16 hex', r.hashes && r.hashes.pHash);
  ok(r.hashes && r.hashes.aHash.length === 16, 'aHash 16 hex');
  ok(r.hashes && r.hashes.dHash.length === 14, 'dHash 56bit = 14 hex');
  // pHash 应与自己的克隆 0 距离
  const same = imgmod.hammingHex(r.hashes.pHash, r.hashes.pHash);
  ok(same === 0, 'hammingHex 自身距离 0');
  const ps = admod.buildPSRecipe(r);
  ok(ps.ok && typeof ps.curves.brightnessPct === 'number' && typeof ps.colorBalance.yellowBlue === 'number', 'PS 调色建议含数值');
  const txt = imgmod.renderImageScan(r);
  ok(txt.includes('主色板') && txt.includes('pHash'), '图片取证文本含主色板与 pHash');
}

console.log('\n[5] 删除与恢复（临时项目）');
try {
  const p = core.newProject({ name: '__verify_v2_tmp__', medium: 'video', reference: 'tmp' });
  const r1 = core.deleteProject(p.id);
  ok(r1.ok === true && r1.trashBatch, 'deleteProject 返回回收批次', r1.trashBatch);
  ok(!fs.existsSync(path.join(core.PROJECT_DIR, p.id + '.json')), '项目文件已从 projects 移走');
  const list = core.listTrash();
  ok(list.some((b) => b.batch === r1.trashBatch), 'listTrash 能看到该批次');
  const r2 = core.restoreTrash(r1.trashBatch);
  ok(r2.ok === true && r2.restored.length > 0, 'restoreTrash 恢复成功', 'n=' + r2.restored.length);
  ok(fs.existsSync(path.join(core.PROJECT_DIR, p.id + '.json')), '项目文件回到 projects');
  // 清掉临时文件
  try { fs.unlinkSync(path.join(core.PROJECT_DIR, p.id + '.json')); } catch { /* ignore */ }
} catch (e) {
  ok(false, '删除恢复异常：' + ((e && e.message) || e));
}

console.log(`\nV2 RESULT  ${pass} pass / ${fail} fail / ${skip} skip`);
process.exitCode = fail ? 1 : 0;
