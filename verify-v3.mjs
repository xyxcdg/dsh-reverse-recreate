/**
 * verify-v3.mjs — v3 新能力自检（音频取证 / 关键帧导出 / 对拍验收 / 风格档案 / 素材池体检）
 *
 * 全部用真文件真跑（ffmpeg/ffprobe 必须在）；找不到样本就 SKIP 不判失败。
 * 用法：node verify-v3.mjs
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
const audmod = await import(u('lib/audio.js'));
const shotmod = await import(u('lib/shots.js'));
const matchmod = await import(u('lib/match.js'));
const stylemod = await import(u('lib/style.js'));

const FF = has('ffmpeg') && has('ffprobe');
const V1 = 'C:/Users/33848/Videos/素材/漩涡长门怪物之歌/漩涡长门_崩溃式_怪物之歌_1080p30.mp4';
const V2 = 'C:/Users/33848/Videos/素材/宇智波带土怪物之歌/宇智波带土_怪物之歌_崩溃式_v1.mp4';
const IMG_DIR = 'C:/Users/33848/Pictures/傻鱼生图';

console.log('\n[1] 工具与导出（v3）');
ok(core.toolDefinitions.length >= 20, 'toolDefinitions ≥ 20', 'got ' + core.toolDefinitions.length);
for (const n of ['rr_audio', 'rr_shots', 'rr_match', 'rr_style', 'rr_batch']) {
  ok(core.toolDefinitions.some((t) => t.name === n), '工具存在 ' + n);
}
ok(typeof audmod.audioScan === 'function' && typeof audmod.renderAudioScan === 'function', 'audio 导出');
ok(typeof shotmod.exportShotFrames === 'function' && typeof shotmod.renderShotExport === 'function', 'shots 导出');
ok(typeof matchmod.matchVideo === 'function' && typeof matchmod.matchImage === 'function' && typeof matchmod.renderMatch === 'function', 'match 导出');
ok(typeof stylemod.styleProfile === 'function' && typeof stylemod.batchProbe === 'function' && typeof stylemod.kindOf === 'function', 'style 导出');
ok(stylemod.kindOf('a.mp4') === 'video' && stylemod.kindOf('a.png') === 'image' && stylemod.kindOf('a.mp3') === 'audio' && stylemod.kindOf('a.txt') === 'other', 'kindOf 分类正确');

if (!FF) {
  skipA('音频/抽帧/对拍/体检（缺 ffmpeg/ffprobe）');
} else {
  console.log('\n[2] 音频取证（真视频）');
  const A = audmod.audioScan(V1, { maxSeconds: 60 });
  ok(A.ok === true, 'audioScan ok');
  ok(A.meta && A.meta.sampleRate > 0 && A.meta.channels > 0, '技术规格', A.meta && (A.meta.sampleRate + 'Hz ' + A.meta.channels + 'ch'));
  ok(A.loudness && typeof A.loudness.integratedLufs === 'number', '积分响度有值', A.loudness && (A.loudness.integratedLufs + ' LUFS'));
  ok(A.loudness && typeof A.loudness.truePeakDb === 'number', '真峰值有值', A.loudness && (A.loudness.truePeakDb + ' dBFS'));
  ok(A.structure && Array.isArray(A.structure.beats) && A.structure.beats.length > 0, '节拍点非空', A.structure && ('beats=' + A.structure.beatCount));
  ok(A.structure && A.structure.beatIntervalMs > 0, '拍间隔毫秒', A.structure && (A.structure.beatIntervalMs + 'ms / BPM ' + A.structure.bpm));
  ok(A.structure && Array.isArray(A.structure.silenceSegments) && Array.isArray(A.structure.musicSegments) && Array.isArray(A.structure.speechSegments), '三类分段数组都在', A.structure && ('静音' + A.structure.silenceSegments.length + ' 人声' + A.structure.speechSegments.length + ' 音乐' + A.structure.musicSegments.length));
  ok(Array.isArray(A.issues), '机械判据可枚举', 'issues=' + (A.issues || []).length);
  ok(/音频取证/.test(audmod.renderAudioScan(A)), '渲染文本有标题');

  // 卡点对齐：拿帧级切点喂进去
  const scanA = core.frameScan(V1, {});
  if (scanA.ok && scanA.cuts.length) {
    const cuts = scanA.cuts.map((c) => ({ ms: c.ms != null ? c.ms : Math.round((c.sec || 0) * 1000) }));
    const B = audmod.audioScan(V1, { maxSeconds: 60, cuts });
    ok(B.cutSync && B.cutSync.compared > 0, '卡点对齐有可比切点', B.cutSync && ('compared=' + B.cutSync.compared + ' 100ms命中=' + Math.round(B.cutSync.hitRate100 * 100) + '%'));
    ok(B.cutSync && typeof B.cutSync.hitRate250 === 'number', '250ms 命中率有值', B.cutSync && (Math.round(B.cutSync.hitRate250 * 100) + '%'));
  } else {
    skipA('卡点对齐（该片没检到切点）');
  }

  console.log('\n[3] 关键帧导出 + 联系表');
  const outDir = path.join(process.env.TEMP || '.', 'rr_verify_v3_shots');
  const S = shotmod.exportShotFrames(scanA, { out: outDir, perShot: 2, maxShots: 3, cols: 3, scale: '480:-2' });
  ok(S.ok === true, 'exportShotFrames ok');
  ok(S.frameCount === 6, '抽到 6 张（3镜×2帧）', 'got ' + S.frameCount);
  ok(S.failed === 0, '没有抽帧失败', 'failed=' + S.failed);
  ok(!!S.sheet && fs.existsSync(S.sheet), '联系表已生成', S.sheet ? (path.basename(S.sheet) + ' ' + Math.round(fs.statSync(S.sheet).size / 1024) + 'KB') : 'none');
  ok(fs.existsSync(path.join(outDir, 'manifest.json')), 'manifest.json 已落盘');
  ok(/关键帧导出/.test(shotmod.renderShotExport(S)), '渲染文本有标题');
  // 抽出来的帧是真图（不是 0 字节）
  const anyShot = S.frames && S.frames[0];
  ok(!!anyShot && fs.existsSync(anyShot.path) && fs.statSync(anyShot.path).size > 1024, '单帧文件有效', anyShot && (anyShot.path.split(/[\\/]/).pop() + ' ' + Math.round(anyShot.fileBytes || fs.statSync(anyShot.path).size) + 'B'));

  console.log('\n[4] 对拍验收');
  // 自己 vs 自己：应接近满分
  const self = matchmod.matchVideo(scanA, scanA, {});
  ok(self.ok === true, 'matchVideo ok');
  ok(self.score >= 95, '自比对接近满分', 'score=' + self.score);
  ok(self.cuts.matchRate === 1, '自比对切点命中率 100%', String(self.cuts.matchRate));
  ok(self.verdict === '可交付', '判定可交付', self.verdict);
  ok(self.subscores && typeof self.subscores.cutAlign === 'number', '六项子分齐全', Object.keys(self.subscores || {}).join(','));

  // 不同片：分数必须明显低
  if (fs.existsSync(V2)) {
    const scanB = core.frameScan(V2, {});
    if (scanB.ok) {
      const diff = matchmod.matchVideo(scanA, scanB, {});
      ok(diff.ok === true, '跨片对拍 ok');
      ok(diff.score < self.score, '跨片分数低于自比对', self.score + ' → ' + diff.score + '（' + diff.verdict + '）');
      ok(diff.duration.diffMs >= 0, '时长差是毫秒数', diff.duration.diffMs + 'ms');
      ok(diff.cuts.matchRate <= 1 && diff.cuts.matchRate >= 0, '切点命中率在 0~1', String(diff.cuts.matchRate));
    } else { skipA('跨片对拍（第二支视频取证失败）'); }
  } else { skipA('跨片对拍（样本视频不存在）'); }
  ok(/对拍/.test(matchmod.renderMatch(self)), '渲染文本有标题');

  console.log('\n[5] 图片对拍');
  const imgs = (() => { try { return fs.readdirSync(IMG_DIR).filter((f) => /\.(png|jpe?g|webp)$/i.test(f)).slice(0, 2).map((f) => path.join(IMG_DIR, f)); } catch { return []; } })();
  if (imgs.length >= 2) {
    const same = matchmod.matchImage(imgs[0], imgs[0], {});
    ok(same.ok === true && same.score >= 99, '同图对拍满分', 'score=' + same.score);
    const other = matchmod.matchImage(imgs[0], imgs[1], {});
    ok(other.ok === true, '异图对拍 ok', 'score=' + other.score + '（' + other.verdict + '）');
    ok(typeof other.subscores.hash === 'number', '哈希子分有值');
  } else { skipA('图片对拍（样本图不足 2 张）'); }

  console.log('\n[6] 风格档案');
  const styleImgs = (() => { try { return fs.readdirSync(IMG_DIR).filter((f) => /\.(png|jpe?g|webp)$/i.test(f)).slice(0, 4).map((f) => path.join(IMG_DIR, f)); } catch { return []; } })();
  if (styleImgs.length >= 2) {
    const sp = stylemod.styleProfile(styleImgs, { size: 192 });
    ok(sp.ok === true, 'styleProfile ok');
    ok(sp.okCount >= 2, '有效条目数', 'okCount=' + sp.okCount);
    ok(sp.consistency && typeof sp.consistency.overall === 'number', '总体一致性有值', sp.consistency && (Math.round(sp.consistency.overall * 100) + '%'));
    ok(sp.recipe && Object.keys(sp.recipe || {}).length > 0, '可执行参数非空', Object.keys(sp.recipe || {}).join(','));
    ok(/风格档案/.test(stylemod.renderStyleProfile(sp)), '渲染文本有标题');
  } else { skipA('风格档案（样本图不足）'); }

  console.log('\n[7] 素材池批量体检');
  const BP = stylemod.batchProbe('C:/Users/33848/Videos/素材', { recursive: true, max: 12 });
  ok(BP.ok === true, 'batchProbe ok');
  ok(BP.scanned > 0, '扫到文件', 'scanned=' + BP.scanned);
  const scored = (BP.rows || []).filter((r) => r.ok && typeof r.score === 'number');
  ok(scored.length > 0, '有带价值分的条目', 'n=' + scored.length);
  ok(scored.every((r) => r.score >= 0 && r.score <= 100), '价值分都在 0~100');
  ok(scored.every((r) => ['gold', 'usable', 'weak', 'reject'].includes(r.verdict)), '判定分四档');
  ok(BP.totals && typeof BP.totals.gb === 'number' && BP.totals.gb >= 0, '总体积有值', BP.totals && (BP.totals.gb + ' GB'));
  ok(/素材池体检/.test(stylemod.renderBatchProbe(BP)), '渲染文本有标题');
}

console.log('\n' + (fail === 0 ? '✅' : '❌') + ` V3 RESULT  ${pass} pass / ${fail} fail / ${skip} skip\n`);
process.exitCode = fail === 0 ? 0 : 1;
