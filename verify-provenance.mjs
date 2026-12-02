// provenance 端到端冒烟：造音频 → enroll 建库 → trace 命中 → 子片段偏移 → 清理
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = __dirname;

// 解析 ffmpeg
function findFfmpeg() {
  const cands = ['ffmpeg', 'C:/Tools/ffmpeg/bin/ffmpeg.exe', 'C:/ffmpeg/bin/ffmpeg.exe'];
  for (const c of cands) {
    try { const r = spawnSync(c, ['-version'], { stdio: 'ignore', timeout: 8000, windowsHide: true }); if (r.status === 0) return c; } catch {}
  }
  return null;
}
const FFMPEG = findFfmpeg();

let pass = 0, fail = 0;
const ok = (name, cond, extra) => { if (cond) { pass++; console.log('  ✓ ' + name); } else { fail++; console.log('  ✗ ' + name + (extra ? '  [' + extra + ']' : '')); } };

const { enrollReference, traceFile, listRefs, deleteRef, renderTrace } = await import('./lib/provenance.js');

if (!FFMPEG) { console.log('NO_FFMPEG'); process.exit(2); }

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rr-prov-'));
const refWav = path.join(tmp, 'ref20.wav');
const clipWav = path.join(tmp, 'clip.wav');
let enrolledId = null;

try {
  // 造 20s 非平稳音频（白噪声 + 缓慢滑音）：每帧频谱各不相同，时间维度上哈希唯一，
  // 才能无歧义地测出时间偏移（恒定和弦会让相邻帧哈希重复→偏移歧义，那是测试信号问题非代码问题）
  const expr = '0.28*sin(2*PI*(300+180*t)*t)+0.22*random(0)';
  let r = spawnSync(FFMPEG, ['-y', '-v', 'error', '-f', 'lavfi', '-i', `aevalsrc=${expr}:s=44100:d=20`, '-ac', '2', refWav], { timeout: 60000, windowsHide: true });
  ok('生成参考音频', r.status === 0 && fs.existsSync(refWav) && fs.statSync(refWav).size > 1000);

  // 从 6s 起截 8s 做子片段（重编码）
  r = spawnSync(FFMPEG, ['-y', '-v', 'error', '-ss', '6', '-t', '8', '-i', refWav, '-ac', '2', clipWav], { timeout: 60000, windowsHide: true });
  ok('生成子片段(6-14s)', r.status === 0 && fs.existsSync(clipWav));

  // enroll 建库
  const en = enrollReference(refWav, { title: '测试曲目A', artist: '测试艺人', version: 'demo-1' });
  enrolledId = en.id;
  ok('enroll 成功', en.ok === true && !!en.id, en.ok ? '' : en.note);
  ok('enroll 产生音频哈希', en.ok && en.record.audio && en.record.audio.hashCount > 10, en.ok ? JSON.stringify(en.record?.audio?.hashCount) : '');

  // listRefs 含该条
  const refs = listRefs();
  ok('参考库列出该条', refs.some((x) => x.id === enrolledId && x.audioHashes > 0), 'refs=' + refs.length);

  // trace 同一文件 → 应命中，offset≈0
  const t1 = await traceFile(refWav, { maxSeconds: 200 });
  ok('trace(原文件) ok', t1.ok === true);
  ok('trace(原文件) 有判定', !!t1.identification, JSON.stringify(t1.identification));
  ok('判定标题正确', t1.identification && t1.identification.title === '测试曲目A', t1.identification && t1.identification.title);
  ok('判定版本正确', t1.identification && t1.identification.version === 'demo-1');
  ok('有片段记录', Array.isArray(t1.segments) && t1.segments.length >= 1);
  ok('原文件片段起点≈0', t1.segments[0] && Math.abs((t1.segments[0].startSec ?? 99)) <= 1.0, JSON.stringify(t1.segments[0]));

  // trace 子片段 → 应命中，offset≈6
  const t2 = await traceFile(clipWav, { maxSeconds: 200 });
  ok('trace(子片段) ok', t2.ok === true);
  ok('trace(子片段) 有判定', !!t2.identification, JSON.stringify(t2.identification));
  ok('子片段偏移≈6s(±1.5)', t2.segments[0] && Math.abs((t2.segments[0].startSec ?? -99) - 6) <= 1.5, JSON.stringify(t2.segments[0]));

  // renderTrace 文本
  const txt = renderTrace(t1);
  ok('renderTrace 含标题', typeof txt === 'string' && txt.includes('测试曲目A'), '');
  ok('renderTrace 含片段段', typeof txt === 'string' && txt.includes('片段'));

  // 无参考库命中场景：造一段不同音频 → 不命中但给可测特征
  const otherWav = path.join(tmp, 'other.wav');
  r = spawnSync(FFMPEG, ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'aevalsrc=0.3*sin(2*PI*300*t)+0.2*sin(2*PI*1200*t):s=44100:d=8', '-ac', '2', otherWav], { timeout: 60000, windowsHide: true });
  const t3 = await traceFile(otherWav, { maxSeconds: 60 });
  ok('无匹配时仍 ok 且无判定', t3.ok === true && !t3.identification);
  ok('无匹配时给可测声学特征', t3.audio && t3.audio.hashCount > 0 && t3.audio.bpm != null);

  // delete 清理
  const del = deleteRef(enrolledId);
  ok('deleteRef 成功', del.ok === true);
  ok('删除后列表不含', !listRefs().some((x) => x.id === enrolledId));
  enrolledId = null;
} catch (e) {
  fail++;
  console.log('  ✗ 异常: ' + (e && e.stack || e));
} finally {
  if (enrolledId) { try { deleteRef(enrolledId); } catch {} }
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
}

console.log('\nPROVENANCE ' + (fail === 0 ? 'PASS' : 'FAIL') + '  ' + pass + '/' + (pass + fail));
process.exit(fail === 0 ? 0 : 1);
