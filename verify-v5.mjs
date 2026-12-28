/**
 * verify-v5.mjs — v5 全级别指纹自检（文件级 SHA-256 / 帧级 pHash / 批量建档 / 幂等）
 * 跑法：node verify-v5.mjs
 *
 * 验的是四件事，每件都给出真实数字而不是「跑通了」：
 *  1) 文件级指纹本身对不对（同一份字节两次哈希相同，改一个字节必须不同）；
 *  2) 同一个文件放在不同路径 → 仍判「同一文件」（证明按内容不按路径）；
 *  3) 从源片裁一段重编码 → 帧级仍能定位回源片并给出接近真实裁剪点的偏移；
 *  4) 批量建档能一次吃下一个目录，且重跑幂等（size+mtime 未变就跳过）。
 * 测试全部落在 tmp/verify-v5/，收尾把临时索引与文件一起清掉，不污染 state。
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import {
  enrollVideo, enrollDir, queryVideo, listVindex, removeVindex, vindexStats, renderVindex, fileSha256,
} from './lib/vindex.js';
import { bins } from './lib/framescan.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const TMP = path.join(HERE, 'tmp', 'verify-v5');
const SRC = 'C:/Users/33848/Videos/素材/蔡徐坤梗素材/11_鸡你太美_绿幕版_480p.mp4';
const SRC2 = 'C:/Users/33848/Videos/素材/漩涡长门怪物之歌/video/C_漩涡长门静止系素材.mp4';
const CUT_FROM = 40;      // 从源片第 40s 裁 8s
const CUT_LEN = 8;

let pass = 0, fail = 0, skip = 0;
function ok(cond, name, extra) {
  if (cond) { pass += 1; console.log(`  ✓ ${name}${extra ? '  ' + extra : ''}`); }
  else { fail += 1; console.log(`  ✗ ${name}${extra ? '  ' + extra : ''}`); }
}
function sk(name, why) { skip += 1; console.log(`  - SKIP ${name}${why ? '  ' + why : ''}`); }

const madeIds = [];
function cleanupFiles() { try { fs.rmSync(TMP, { recursive: true, force: true }); } catch { /* ignore */ } }

if (!fs.existsSync(SRC)) {
  console.log(`缺样本 ${SRC}，v5 指纹自检无法在本机执行。`);
  process.exit(0);
}
cleanupFiles();
fs.mkdirSync(path.join(TMP, 'dir'), { recursive: true });

/* ------------------------------------------------------- 1. 文件级 SHA-256 */
console.log('\n[1] 文件级指纹（SHA-256）');
{
  const p1 = path.join(TMP, 'f1.bin');
  const buf = crypto.randomBytes(3 * 1024 * 1024);
  fs.writeFileSync(p1, buf);
  const a = fileSha256(p1);
  const b = fileSha256(p1);
  ok(/^[0-9a-f]{64}$/.test(a), '输出为 64 位十六进制', a.slice(0, 16) + '…');
  ok(a === b, '同一文件两次哈希稳定一致');
  const independent = crypto.createHash('sha256').update(fs.readFileSync(p1)).digest('hex');
  ok(a === independent, '与一次性读全量哈希结果一致（分块读没有算错）');
  const p2 = path.join(TMP, 'f2.bin');
  fs.writeFileSync(p2, Buffer.concat([buf, Buffer.from([0])]));
  ok(fileSha256(p2) !== a, '多一个字节 → 指纹必须不同');
}

/* ------------------------------------------------------------ 2. 单源建档 */
console.log('\n[2] 单源建档（含文件级指纹）');
let srcCopy = path.join(TMP, 'src.mp4');
let idSrc = null;
{
  fs.copyFileSync(SRC, srcCopy);
  // 不指定 maxFrames：让步长按文件体积自适应（小文件 0.5s）。这里若强行压到 30 帧，
  // 步长会被顶到 2s，短片段查询就只剩 1/6 命中 —— 那验的是错配置，不是指纹能力。
  const r = enrollVideo(srcCopy, { title: 'v5-源片' });
  ok(r.ok === true, '建档成功', r.note || '');
  ok(r.frameCount >= 100, '抽到足够帧（自适应密采样）', `${r.frameCount} 帧 / 步长 ${r.stepSec}s`);
  ok(/^[0-9a-f]{16}$/.test(r.sha256 || ''), '返回文件级指纹前缀', r.sha256 || '—');
  idSrc = r.id;
  if (r.ok) madeIds.push(r.id);
  const idx = listVindex();
  const row = idx.entries.find((x) => x && x.id === r.id);
  ok(!!row && /^[0-9a-f]{64}$/.test(row.sha256 || ''), 'index.json 里存了完整 sha256');
  ok(!!row && row.sizeBytes === fs.statSync(srcCopy).size, 'index.json 里存了 sizeBytes（元数据级指纹）');
}

/* ------------------------------------------- 3. 同一文件不同路径 → 精确命中 */
console.log('\n[3] 文件级精确命中（同字节、不同路径）');
{
  const q = queryVideo(srcCopy, { entryId: idSrc });
  ok(q.ok === true && q.exact === true, '原路径查询 → 文件级命中', 'level=' + q.matchLevel);
  ok(q.best && q.best.confidence === 1, '置信度 1.0', String(q.best && q.best.confidence));

  const other = path.join(TMP, 'same-bytes-other-name.mp4');
  fs.copyFileSync(srcCopy, other);
  const q2 = queryVideo(other, { entryId: idSrc });
  ok(q2.ok === true && q2.exact === true, '复制到别的文件名/路径 → 仍判同一文件', 'level=' + q2.matchLevel);
  ok(q2.best && q2.best.entryId === idSrc, '命中同一条索引', q2.best && q2.best.entryId);
}

/* ---------------------------------------------------- 4. 裁剪重编码 → 帧级 */
console.log('\n[4] 裁剪重编码 → 帧级定位');
{
  const { ffmpeg } = bins();
  const cutPath = path.join(TMP, 'cut.mp4');
  if (!ffmpeg) {
    sk('裁剪段帧级定位', '没有 ffmpeg');
  } else {
    const r = spawnSync(ffmpeg, [
      '-hide_banner', '-nostats', '-y', '-ss', String(CUT_FROM), '-t', String(CUT_LEN), '-i', srcCopy,
      '-an', '-c:v', 'libx264', '-crf', '26', '-preset', 'veryfast', cutPath,
    ], { windowsHide: true, timeout: 120000 });
    const okCut = fs.existsSync(cutPath) && fs.statSync(cutPath).size > 10000;
    if (!okCut) {
      sk('裁剪段帧级定位', 'ffmpeg 裁切失败 exit=' + (r && r.status));
    } else {
      const q = queryVideo(cutPath, { entryId: idSrc, samples: 6 });
      ok(q.ok === true && q.matchLevel === 'frame-phash', '判定为帧级匹配', 'level=' + q.matchLevel);
      ok(q.best && q.best.entryId === idSrc, '定位回同一源片', q.best && q.best.entryId);
      const wantMs = CUT_FROM * 1000;
      const off = q.best ? q.best.offsetMs : NaN;
      ok(Math.abs(off - wantMs) <= 1500, '偏移接近真实裁剪点', `偏移 ${off}ms vs 真值 ${wantMs}ms`);
      ok(q.best && q.best.matchedFrames >= Math.ceil(q.best.totalFrames / 2), '过半查询帧命中', q.best && `${q.best.matchedFrames}/${q.best.totalFrames} 帧，平均汉明距离 ${q.best.meanDist}`);
      ok(q.exact !== true, '不同字节不会被误判成文件级命中');
    }
  }
}

/* ------------------------------------------------------------ 5. 批量建档 */
console.log('\n[5] 批量建档 enrollDir（含幂等）');
{
  const dir = path.join(TMP, 'dir');
  fs.copyFileSync(SRC, path.join(dir, 'one.mp4'));
  if (fs.existsSync(SRC2)) fs.copyFileSync(SRC2, path.join(dir, 'two.mp4'));
  const r1 = enrollDir(dir, { recursive: true });
  ok(r1.ok === true, '批量建档成功', r1.note || '');
  ok(r1.scanned === (fs.existsSync(SRC2) ? 2 : 1), '扫到目录里的全部视频', 'scanned=' + r1.scanned);
  ok(r1.enrolledCount === r1.scanned, '首次全部新建', `新建 ${r1.enrolledCount}`);
  ok(r1.enrolled.every((e) => e.sha256 && e.frames > 0), '每一条都带文件级 + 帧级指纹');
  for (const e of r1.enrolled) madeIds.push(e.id);

  const r2 = enrollDir(dir, { recursive: true });
  ok(r2.ok === true && r2.enrolledCount === 0, '重跑不重复建库', `新建 ${r2.enrolledCount}`);
  ok(r2.skippedCount === r1.enrolledCount, '未变的文件被跳过', `跳过 ${r2.skippedCount}`);

  const txt = renderVindex(r1, 'scan');
  ok(/批量建档/.test(txt) && /新建/.test(txt), '渲染文本可读', txt.split('\n')[0]);
}

/* ------------------------------------------------------- 6. 库状态与清理 */
console.log('\n[6] 库状态 / 清理');
{
  const st = vindexStats();
  ok(st.count >= madeIds.length, '库内条目数包含测试条目', `全库 ${st.count} 个源片 / ${st.totalFrames} 帧`);
  ok(st.entries.filter((x) => madeIds.includes(x.id)).every((x) => x.sha256 && x.sizeBytes), '列表行带指纹与体积');
  let removed = 0;
  for (const id of madeIds) { const d = removeVindex(id); if (d.ok) removed += 1; }
  ok(removed === madeIds.length, '测试索引已全部删除', `删除 ${removed} 条，剩余 ${vindexStats().count} 条`);
  cleanupFiles();
  ok(!fs.existsSync(TMP), '临时文件已清理');
}

console.log(`\n==== verify-v5: ${pass} 通过 / ${fail} 失败 / ${skip} 跳过（共 ${pass + fail + skip}）====`);
process.exit(fail ? 1 : 0);
