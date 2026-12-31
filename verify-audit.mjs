/**
 * verify-audit.mjs —— rr_audit（状态库只读审计）离线自检
 * 跑法：node verify-audit.mjs
 *
 * 隔离：所有夹具建在 os.tmpdir()/rr-verify-audit-* 下，通过 RR_STATE_DIR 环境变量 / stateDir 参数注入；
 *       跑之前与跑完后各算一次插件生产 state/ 的 SHA-256 清单指纹，断言一字未改。
 * 覆盖：check 的每条 error/warn 码、scope 过滤、空状态目录、digest 确定性/变更敏感/分区/明细、
 *       tool execute（env 隔离 + stateDir 覆盖）、GET /api/audit 路由、只读性（夹具哈希前后一致、不创建 images.json）、
 *       package.json / plugin.capabilities.json / README / 源码 的版本与数量一致性。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import { auditState, renderAudit, stateDigest, DEFAULT_STATE_DIR, normalizeScope, resolveStateDir } from './lib/audit.js';
import { toolDefinitions, api } from './lib/core.js';
import { getSchema, MEDIUM_LIST } from './lib/schemas.js';
import { apply } from './index.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PROD_STATE = path.join(HERE, 'state');
const TMPROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'rr-verify-audit-'));

/* ---------- 生产状态指纹：在任何审计动作之前先量一次（只读） ---------- */
const prodBefore = stateDigest({ stateDir: PROD_STATE });

let pass = 0, fail = 0; const fails = [];
function ok(cond, name, extra) {
  if (cond) { pass += 1; console.log('  ✓ ' + name + (extra ? '  ' + extra : '')); }
  else { fail += 1; fails.push(name); console.log('  ✗ ' + name + (extra ? '  ' + extra : '')); }
}
function eq(a, b, name) { ok(a === b, name, 'got=' + JSON.stringify(a) + ' want=' + JSON.stringify(b)); }
function sha256Text(s) { return crypto.createHash('sha256').update(s, 'utf8').digest('hex'); }
function sha256Buf(b) { return crypto.createHash('sha256').update(b).digest('hex'); }

/* 独立的树指纹 oracle（不复用 audit.js 的实现）：相对路径 + 字节数 + 内容 SHA-256 */
function treeInfo(rootDir) {
  const rows = []; let files = 0; let bytes = 0;
  (function walk(d, rel) {
    let ents = [];
    try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    ents.sort((a, b) => (a.name < b.name ? -1 : 1));
    for (const e of ents) {
      const p = path.join(d, e.name);
      const r = rel ? rel + '/' + e.name : e.name;
      if (e.isDirectory()) walk(p, r);
      else if (e.isFile()) {
        const b = fs.readFileSync(p);
        files += 1; bytes += b.length;
        rows.push(r + '\t' + b.length + '\t' + sha256Buf(b));
      }
    }
  })(rootDir, '');
  rows.sort();
  return { files, bytes, digest: sha256Text(rows.join('\n')) };
}
function writeRaw(file, text) { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text, 'utf8'); }
function writeJson(file, obj) { writeRaw(file, JSON.stringify(obj, null, 2)); }
function ago(min) { const t = new Date(Date.now() - min * 60 * 1000); return t; }
function setMtime(file, d) { fs.utimesSync(file, d, d); }

const videoSchema = getSchema('video');
const DIM = videoSchema.dimensions[0].id;
const CORE = (videoSchema.dimensions.find((d) => d.core) || videoSchema.dimensions[0]).id;
const project = (id, extra) => Object.assign({
  id, name: '审计夹具-' + id, medium: 'video', reference: 'unit-test',
  intake: { [DIM]: { value: '样例值', evidence: '单测', confidence: 'stated' }, [CORE]: { value: '核心值', evidence: '单测', confidence: 'exact' } },
  levels: {}, status: 'analyzing', createdAt: '2026-12-31T00:00:00.000Z', updatedAt: '2026-12-31T00:00:00.000Z',
}, extra || {});

/* ============================================================ 0. 夹具搭建 */
const cleanDir = path.join(TMPROOT, 'clean');
writeJson(path.join(cleanDir, 'projects', 'pgood.json'), project('pgood'));
writeRaw(path.join(cleanDir, 'projects', 'pgood.spec.md'), '# spec\n');
writeJson(path.join(cleanDir, 'vindex', 'index.json'), { at: '2026-12-31T00:00:00.000Z', entries: [] });
writeRaw(path.join(cleanDir, 'images.json'), '[]');
fs.mkdirSync(path.join(cleanDir, 'refs'), { recursive: true });
fs.mkdirSync(path.join(cleanDir, 'trash'), { recursive: true });
fs.mkdirSync(path.join(cleanDir, 'logs'), { recursive: true });
writeRaw(path.join(cleanDir, 'logs', 'plugin-2026-12-31.log'), 'line1\n');
writeJson(path.join(cleanDir, 'jobs', 'jok.json'), { id: 'jok', status: 'done', type: 'analyze', file: 'x', createdAt: '2026-12-31T00:00:00.000Z' });
setMtime(path.join(cleanDir, 'jobs', 'jok.json'), new Date());

const brokenDir = path.join(TMPROOT, 'broken');
/* --- projects --- */
writeJson(path.join(brokenDir, 'projects', 'pgood.json'), project('pgood', {
  intake: {
    [DIM]: { value: '样例值', evidence: '单测', confidence: 'stated' },
    ghost_dim: { value: 'x', evidence: '', confidence: 'weird-conf' },
  },
}));
writeRaw(path.join(brokenDir, 'projects', 'pgood.spec.md'), '# spec\n');
writeRaw(path.join(brokenDir, 'projects', 'pbad.json'), '{not json');
writeJson(path.join(brokenDir, 'projects', 'pwrong.json'), project('someoneelse'));
writeJson(path.join(brokenDir, 'projects', 'podd.json'), { id: 'podd', name: '怪媒介', medium: 'zzz', intake: 'oops' });
writeJson(path.join(brokenDir, 'projects', 'porphan.framescan.json'), {});
writeRaw(path.join(brokenDir, 'projects', 'pgood.json.tmp-999'), 'x');
/* --- vindex --- */
const goodEntry = { id: 'vgood', title: '好条目', file: path.join(TMPROOT, 'no-such-source.mp4'), frames: 2, sha256: 'a'.repeat(64) };
const vidx = [
  goodEntry,
  Object.assign({}, goodEntry, { title: '重复 id' }),
  { id: 'vmiss', title: '缺明细', file: '', frames: 1, sha256: 'zz' },
  { id: 'vbad', title: '坏 JSON', file: '', frames: 1 },
  { id: 'vframe', title: '帧数对不上', file: '', frames: 1, sha256: 'b'.repeat(64) },
  { id: 'vdetmismatch', title: '内部 id 不一致', file: '', frames: 0 },
  { id: 'vshape', title: '明细形状不对', file: '', frames: 0 },
  { id: 'vframes', title: '缺 frames', file: '', frames: 0 },
  { id: 'BadId!', title: '非法 id', file: '', frames: 0 },
  null,
];
writeJson(path.join(brokenDir, 'vindex', 'index.json'), { at: '2026-12-31T00:00:00.000Z', entries: vidx });
writeJson(path.join(brokenDir, 'vindex', 'vgood.json'), { id: 'vgood', frames: [{ t: 0 }, { t: 1 }] });
writeRaw(path.join(brokenDir, 'vindex', 'vbad.json'), '{broken');
writeJson(path.join(brokenDir, 'vindex', 'vframe.json'), { id: 'vframe', frames: [{ t: 0 }, { t: 1 }] });
writeJson(path.join(brokenDir, 'vindex', 'vdetmismatch.json'), { id: 'other-id', frames: [] });
writeRaw(path.join(brokenDir, 'vindex', 'vshape.json'), '[]');
writeJson(path.join(brokenDir, 'vindex', 'vframes.json'), { id: 'vframes' });
writeJson(path.join(brokenDir, 'vindex', 'vorphan.json'), { id: 'vorphan', frames: [] });
writeRaw(path.join(brokenDir, 'vindex', 'vgood.json.tmp-1'), 'x');
/* --- images --- */
writeJson(path.join(brokenDir, 'images.json'), [
  { id: 'img1', path: path.join(TMPROOT, 'nope-1.png') },
  { id: 'img1', path: path.join(TMPROOT, 'nope-2.png') },
  'oops',
]);
/* --- refs --- */
writeJson(path.join(brokenDir, 'refs', 'r1.json'), { id: 'ref1', kind: 'audio', title: '参考 1', sourcePath: path.join(TMPROOT, 'nope.wav') });
writeJson(path.join(brokenDir, 'refs', 'rdup.json'), { id: 'ref1', kind: 'audio' });
writeJson(path.join(brokenDir, 'refs', 'rnoid.json'), { kind: 'audio' });
writeRaw(path.join(brokenDir, 'refs', 'rbad.json'), '[');
writeRaw(path.join(brokenDir, 'refs', 'rt.json.tmp-2'), 'x');
writeRaw(path.join(brokenDir, 'refs', 'note.txt'), 'hi');
/* --- jobs --- */
writeJson(path.join(brokenDir, 'jobs', 'jok.json'), { id: 'jok', status: 'done' });
writeJson(path.join(brokenDir, 'jobs', 'jerr.json'), { id: 'jerr', status: 'error' });
writeJson(path.join(brokenDir, 'jobs', 'jrunfresh.json'), { id: 'jrunfresh', status: 'running' });
writeJson(path.join(brokenDir, 'jobs', 'jstale.json'), { id: 'jstale', status: 'running' });
writeJson(path.join(brokenDir, 'jobs', 'jexpired.json'), { id: 'jexpired', status: 'done' });
writeJson(path.join(brokenDir, 'jobs', 'jmismatch.json'), { id: 'other', status: 'done' });
writeJson(path.join(brokenDir, 'jobs', 'jbadstatus.json'), { id: 'jbadstatus', status: 'weird' });
writeRaw(path.join(brokenDir, 'jobs', 'jshape.json'), '[]');
writeRaw(path.join(brokenDir, 'jobs', 'jcorrupt.json'), '{');
writeRaw(path.join(brokenDir, 'jobs', 'jtmp.json.tmp-3'), 'x');
setMtime(path.join(brokenDir, 'jobs', 'jstale.json'), ago(10));
setMtime(path.join(brokenDir, 'jobs', 'jexpired.json'), ago(25 * 60));
setMtime(path.join(brokenDir, 'jobs', 'jrunfresh.json'), new Date());
/* --- trash --- */
writeJson(path.join(brokenDir, 'trash', '20260101-000000', 'pold.json'), project('pold'));
writeRaw(path.join(brokenDir, 'trash', '20260101-000000', 'pold.spec.md'), '# old\n');
writeRaw(path.join(brokenDir, 'trash', '20260101-000000', 'x.tmp-9'), 'x');
fs.mkdirSync(path.join(brokenDir, 'trash', 'empty-batch'), { recursive: true });
writeRaw(path.join(brokenDir, 'trash', 'loose.txt'), 'x');
writeRaw(path.join(brokenDir, 'trash', 'badbatch', 'pbad.json'), '{');
writeRaw(path.join(brokenDir, 'trash', 'x.tmp-1'), 'x');
/* --- logs + 根目录散件 --- */
writeRaw(path.join(brokenDir, 'logs', 'plugin-2026-12-31.log'), 'line\n');
writeRaw(path.join(brokenDir, 'stray.dat'), 'z');

const missingDir = path.join(TMPROOT, 'does-not-exist');
const noImagesDir = path.join(TMPROOT, 'no-images');
fs.mkdirSync(path.join(noImagesDir, 'projects'), { recursive: true });
const badImagesDir = path.join(TMPROOT, 'bad-images');
writeRaw(path.join(badImagesDir, 'images.json'), '{"not":"array"}');
const noIndexDir = path.join(TMPROOT, 'vindex-no-index');
writeJson(path.join(noIndexDir, 'vindex', 'vfoo.json'), { id: 'vfoo', frames: [] });
const badIndexDir = path.join(TMPROOT, 'vindex-bad-index');
writeRaw(path.join(badIndexDir, 'vindex', 'index.json'), '{');
const shapeIndexDir = path.join(TMPROOT, 'vindex-shape-index');
writeRaw(path.join(shapeIndexDir, 'vindex', 'index.json'), '{"entries":{}}');

const cleanBefore = treeInfo(cleanDir);
const brokenBefore = treeInfo(brokenDir);
const noImagesBefore = treeInfo(noImagesDir);

/* ============================================================ 1. 干净夹具：PASS */
console.log('\n[1] 干净夹具 → PASS（零 error / 零 warn）');
{
  const r = auditState({ stateDir: cleanDir });
  eq(r.verdict, 'PASS', '干净夹具 verdict=PASS');
  ok(r.ok === true && r.errorCount === 0 && r.warnCount === 0, 'error=0 warn=0', 'error=' + r.errorCount + ' warn=' + r.warnCount);
  eq(r.counts.projects.total, 1, 'projects.total=1');
  eq(r.counts.projects.valid, 1, 'projects.valid=1');
  eq(r.counts.projects.artifacts, 1, 'projects.artifacts=1');
  eq(r.counts.projects.orphans, 0, 'projects.orphans=0');
  eq(r.counts.jobs.total, 1, 'jobs.total=1');
  eq(r.counts.jobs.done, 1, 'jobs.done=1');
  eq(r.counts.jobs.error, 0, 'jobs.error=0');
  eq(r.stats.areas.projects.files, 2, 'stats.projects.files=2');
  ok(r.readOnly === true, 'report 标记 readOnly=true');
  const text = renderAudit(r);
  ok(text.includes('结论：PASS') && text.includes('只读声明'), 'renderAudit 输出含结论与只读声明');
  const byScope = auditState({ stateDir: cleanDir, scope: 'projects' });
  ok(Object.keys(byScope.stats.areas).length === 1 && byScope.stats.areas.projects, 'scope=projects 只统计 projects 区');
  eq(byScope.counts.jobs.total, 0, 'scope=projects 不读 jobs');
}

/* ============================================================ 2. 坏夹具：逐码命中 */
console.log('\n[2] 坏夹具 → 每条 error / warn 码命中');
let brokenReport = null;
{
  const r = auditState({ stateDir: brokenDir });
  brokenReport = r;
  eq(r.verdict, 'FAIL', '坏夹具 verdict=FAIL');
  ok(r.ok === false, 'ok=false');
  const total = r.errorCount + r.warnCount;
  eq(total, Object.values(r.issueCounts).reduce((a, b) => a + b, 0), 'errorCount+warnCount = issueCounts 总和');
  ok(r.errorCount > 0 && r.warnCount > 0, '同时有 error 与 warn', 'error=' + r.errorCount + ' warn=' + r.warnCount);
  const needErr = ['invalid-json', 'project-id-mismatch', 'vindex-entry-shape', 'vindex-bad-id', 'vindex-duplicate-id', 'vindex-missing-detail', 'vindex-id-mismatch', 'vindex-detail-shape', 'vindex-frames-missing', 'job-shape'];
  for (const c of needErr) ok((r.issueCounts[c] || 0) >= 1, 'error 码命中：' + c, 'n=' + (r.issueCounts[c] || 0));
  const needWarn = ['leftover-tmp', 'project-unknown-dim', 'project-unknown-confidence', 'project-unknown-medium', 'project-intake-missing', 'project-orphan-artifact',
    'vindex-bad-sha256', 'vindex-frame-count-mismatch', 'vindex-orphan-detail', 'images-duplicate-id', 'images-record-shape',
    'ref-duplicate-id', 'ref-missing-id', 'job-id-mismatch', 'job-stale-running', 'job-bad-status', 'trash-empty-batch', 'trash-loose-entry'];
  const warnByCode = {};
  for (const it of r.issues) { if (it.level === 'warn') warnByCode[it.code] = (warnByCode[it.code] || 0) + 1; }
  for (const c of needWarn) ok((warnByCode[c] || 0) >= 1, 'warn 码命中：' + c, 'n=' + (warnByCode[c] || 0));
  // 等级与归属抽查
  const idmis = r.issues.find((it) => it.code === 'project-id-mismatch');
  ok(!!idmis && idmis.level === 'error' && idmis.area === 'projects' && idmis.file === 'pwrong.json', 'project-id-mismatch 归属 projects/pwrong.json');
  const stale = r.issues.find((it) => it.code === 'job-stale-running');
  ok(!!stale && stale.level === 'warn' && stale.area === 'jobs' && stale.file === 'jstale.json', 'job-stale-running 归属 jobs/jstale.json');
  const trashBad = r.issues.find((it) => it.code === 'invalid-json' && it.area === 'trash');
  ok(!!trashBad, '回收区坏项目档案报 invalid-json(area=trash)');
  // 计数抽查
  eq(r.counts.vindex.missingDetails, 2, 'vindex.missingDetails=2（vmiss + BadId!）');
  eq(r.counts.vindex.orphanDetails, 1, 'vindex.orphanDetails=1（vorphan）');
  eq(r.counts.vindex.details, 7, 'vindex.details=7（vgood/vbad/vframe/vdetmismatch/vshape/vframes/vorphan）');
  eq(r.counts.projects.orphans, 1, 'projects.orphans=1（porphan.framescan.json）');
  eq(r.counts.projects.valid, 3, 'projects.valid=3（pgood/pwrong/podd）');
  eq(r.counts.jobs.running, 2, 'jobs.running=2（jrunfresh + jstale）');
  eq(r.counts.jobs.runningStale, 1, 'jobs.runningStale=1（jstale）');
  eq(r.counts.jobs.expired, 1, 'jobs.expired=1（jexpired）');
  eq(r.counts.jobs.done, 3, 'jobs.done=3（jok/jexpired/jmismatch）');
  eq(r.counts.jobs.error, 1, 'jobs.error=1（jerr）');
  eq(r.counts.trash.batches, 3, 'trash.batches=3（20260101/empty-batch/badbatch）');
  eq(r.counts.images.records, 3, 'images.records=3');
  eq(r.counts.images.sourceMissing, 2, 'images.sourceMissing=2');
  ok(r.issueCounts['leftover-tmp'] === 6, 'leftover-tmp=6（projects/vindex/refs/jobs/trash 根/trash 批次）', 'n=' + r.issueCounts['leftover-tmp']);
  ok(r.notices.some((n) => n.code === 'unknown-entry' && n.file === 'stray.dat'), '根目录散件记 unknown-entry 提示（不计入判定）');
  ok(r.notices.some((n) => n.code === 'job-expired' && n.file === 'jexpired.json'), '超过 24h 的作业记 job-expired 提示（不算 warn）');
  ok(r.notices.some((n) => n.code === 'vindex-source-missing'), '不可达源片记 vindex-source-missing 提示');
  ok(!r.issuesTruncated, '发现条数未截断');
  const text = renderAudit(r);
  ok(text.includes('结论：FAIL') && text.includes('job-stale-running'), 'renderAudit 把 FAIL 与 issue 码写进文本');

  // scope 过滤：只审 jobs 时，issue 全是 jobs 区
  const jobsOnly = auditState({ stateDir: brokenDir, scope: 'jobs' });
  ok(jobsOnly.issues.every((it) => it.area === 'jobs'), 'scope=jobs 的 issues 全部属于 jobs 区');
  ok(Object.keys(jobsOnly.stats.areas).join(',') === 'jobs', 'scope=jobs 只统计 jobs 区');
  ok(!jobsOnly.issueCounts['project-unknown-dim'] && (jobsOnly.issueCounts['job-stale-running'] || 0) === 1, 'scope=jobs 不含 projects 区问题');
  ok(jobsOnly.counts.projects.total === 0 && jobsOnly.counts.vindex.entries === 0, 'scope=jobs 不读取其它区计数');
  const imgOnly = auditState({ stateDir: badImagesDir, scope: 'images' });
  ok(imgOnly.issueCounts['images-shape'] === 1 && imgOnly.verdict === 'FAIL', 'images.json 非数组 → images-shape FAIL');
}

/* ============================================================ 3. 边界夹具 */
console.log('\n[3] 边界：缺目录 / 缺索引 / 坏索引 / 不自愈写盘');
{
  const m1 = auditState({ stateDir: missingDir });
  eq(m1.verdict, 'PASS', '不存在的 state 目录 → PASS（仅提示）');
  eq(m1.exists, false, 'exists=false');
  ok(m1.notices.some((n) => n.code === 'state-missing'), '记 state-missing 提示');
  ok(!fs.existsSync(missingDir), '审计后不存在的目录仍未被创建（只读）');
  const m2 = stateDigest({ stateDir: missingDir });
  eq(m2.files, 0, '缺失目录 digest.files=0');
  eq(m2.digest, sha256Text(''), '缺失目录 digest = 空串 SHA-256');
  ok(!fs.existsSync(missingDir), 'digest 也不创建目录');

  const ni = auditState({ stateDir: noIndexDir, scope: 'vindex' });
  ok((ni.issueCounts['vindex-index-missing'] || 0) === 1 && ni.verdict === 'FAIL', '有分片缺 index.json → vindex-index-missing FAIL');
  ok(!fs.existsSync(path.join(noIndexDir, 'vindex', 'index.json')), '没有触发 listVindex 自愈写回 index.json');
  ok(auditState({ stateDir: badIndexDir, scope: 'vindex' }).issueCounts['vindex-index-invalid'] === 1, '坏 index.json → vindex-index-invalid');
  ok(auditState({ stateDir: shapeIndexDir, scope: 'vindex' }).issueCounts['vindex-index-shape'] === 1, 'entries 非数组 → vindex-index-shape');

  const ni2 = auditState({ stateDir: noImagesDir });
  ok(ni2.verdict === 'PASS' && !fs.existsSync(path.join(noImagesDir, 'images.json')), '没有 images.json 时不创建它，且判定 PASS');
  eq(ni2.stats.areas.images.exists, false, 'images 区 exists=false');
  eq(treeInfo(noImagesDir).digest, noImagesBefore.digest, 'noImagesDir 审计后内容指纹不变');

  eq(normalizeScope('nope'), 'all', 'normalizeScope 未知值回落 all');
  eq(normalizeScope('vindex'), 'vindex', 'normalizeScope 识别 vindex');
  const savedEnv = process.env.RR_STATE_DIR;
  process.env.RR_STATE_DIR = cleanDir;
  eq(resolveStateDir({}), path.resolve(cleanDir), 'resolveStateDir 读 RR_STATE_DIR');
  eq(resolveStateDir({ stateDir: brokenDir }), path.resolve(brokenDir), 'stateDir 参数优先于环境变量');
  delete process.env.RR_STATE_DIR;
  eq(resolveStateDir({}), DEFAULT_STATE_DIR, '无 env/参数时回落插件 state/');
  if (savedEnv !== undefined) process.env.RR_STATE_DIR = savedEnv; else delete process.env.RR_STATE_DIR;
}

/* ============================================================ 4. digest 指纹 */
console.log('\n[4] digest：确定性 / 覆盖全部文件 / 分区 / 明细 / 变更敏感');
{
  const d1 = stateDigest({ stateDir: brokenDir });
  const d2 = stateDigest({ stateDir: brokenDir });
  ok(/^[0-9a-f]{64}$/.test(d1.digest), 'digest 为 64 位小写 hex', d1.digest.slice(0, 16) + '…');
  eq(d1.digest, d2.digest, '同一状态目录两次指纹一致');
  eq(d1.files, brokenBefore.files, 'digest.files 与独立 oracle 统计一致');
  eq(d1.bytes, brokenBefore.bytes, 'digest.bytes 与独立 oracle 统计一致');
  ok(Object.keys(d1.areas).sort().join(',') === 'images,jobs,logs,projects,refs,root,trash,vindex', 'all 指纹覆盖 7 个区 + 根目录散件(root)', Object.keys(d1.areas).join(','));
  const cleanAreas = Object.keys(stateDigest({ stateDir: cleanDir }).areas).sort().join(',');
  ok(cleanAreas === 'images,jobs,logs,projects,refs,trash,vindex', '无根目录散件时只有 7 个区', cleanAreas);
  ok(d1.areas.root && d1.areas.root.files === 1 && d1.areas.root.digest, '根目录散件 stray.dat 被 root 分区覆盖');
  ok(d1.areas.projects.digest && d1.areas.vindex.digest && d1.areas.images.digest, '各区都有独立 digest');
  const scoped = stateDigest({ stateDir: brokenDir, scope: 'vindex' });
  eq(Object.keys(scoped.areas).join(','), 'vindex', 'scope=vindex 只覆盖 vindex 区');
  ok(scoped.files < d1.files && scoped.files === fs.readdirSync(path.join(brokenDir, 'vindex')).length, 'scope=vindex 文件数 = vindex 目录实际文件数', 'scoped=' + scoped.files + ' all=' + d1.files);
  ok(scoped.digest !== d1.digest, '分区指纹不同于整体指纹');
  const detail = stateDigest({ stateDir: brokenDir, detail: true });
  ok(Array.isArray(detail.entries) && detail.entries.length === d1.files, 'detail=true 返回逐文件明细且条数 = files');
  ok(detail.entries.every((e) => /^[0-9a-f]{64}$/.test(e.sha256) && typeof e.size === 'number' && typeof e.path === 'string'), '明细每条含 path/size/sha256');
  {
    const paths = detail.entries.map((e) => e.path);
    ok(paths.every((p, i) => i === 0 || paths[i - 1] <= p), '明细按路径排序（可复现）');
  }
  // 变更敏感：复制干净夹具 → 改一个字节 / 加一个文件 → 指纹必须变；还原 → 指纹回到原值
  const mutDir = path.join(TMPROOT, 'mutable');
  fs.cpSync(cleanDir, mutDir, { recursive: true });
  const base = stateDigest({ stateDir: mutDir }).digest;
  const spec = path.join(mutDir, 'projects', 'pgood.spec.md');
  const orig = fs.readFileSync(spec);
  fs.writeFileSync(spec, Buffer.concat([orig, Buffer.from(' ')]));
  const changed = stateDigest({ stateDir: mutDir }).digest;
  ok(changed !== base, '追加 1 字节 → 指纹变化');
  fs.writeFileSync(spec, orig);
  eq(stateDigest({ stateDir: mutDir }).digest, base, '还原内容 → 指纹回到原值');
  writeRaw(path.join(mutDir, 'logs', 'new.log'), 'new\n');
  const added = stateDigest({ stateDir: mutDir }).digest;
  ok(added !== base, '新增一个文件 → 指纹变化');
  const addedVindex = stateDigest({ stateDir: mutDir, scope: 'vindex' }).digest;
  const cleanVindex = stateDigest({ stateDir: cleanDir, scope: 'vindex' }).digest;
  eq(addedVindex, cleanVindex, '改动 logs 不影响 scope=vindex 的分区指纹');
}

/* ============================================================ 5. tool execute（env 隔离） */
console.log('\n[5] rr_audit 工具面（env 隔离 + stateDir 覆盖）');
{
  const tool = toolDefinitions.find((d) => d.name === 'rr_audit');
  ok(!!tool, 'toolDefinitions 含 rr_audit');
  ok(tool.parameters.type === 'object' && !!tool.parameters.properties.op && !!tool.parameters.properties.scope && !!tool.parameters.properties.stateDir, '参数含 op/scope/stateDir');
  ok(JSON.stringify(tool.parameters.properties.op.enum) === JSON.stringify(['check', 'digest']), 'op 枚举 = check|digest');
  ok(Array.isArray(tool.parameters.required) && tool.parameters.required.length === 0, '无必填参数（默认 check 全量）');
  ok(typeof tool.output.render === 'function' && tool.output.render({}, 'x')[0].text === 'x', 'output.render 产出 text 块');
  ok(typeof tool.execute === 'function', 'execute 是函数');

  const savedEnv = process.env.RR_STATE_DIR;
  try {
    process.env.RR_STATE_DIR = cleanDir;
    const outClean = await tool.execute({});
    ok(typeof outClean === 'string' && outClean.includes('结论：PASS') && outClean.includes('error=0 warn=0'), 'RR_STATE_DIR=clean → 工具返回 PASS');
    ok(outClean.includes('只读声明'), '工具文本带只读声明');
    ok(!outClean.includes(PROD_STATE), '工具只读 env 指向的夹具，不碰生产 state');

    process.env.RR_STATE_DIR = brokenDir;
    const outJobs = await tool.execute({ scope: 'jobs' });
    ok(outJobs.includes('结论：FAIL') && outJobs.includes('job-stale-running'), 'RR_STATE_DIR=broken + scope=jobs → FAIL 且含 job-stale-running');
    ok(!outJobs.includes('project-unknown-dim'), 'scope=jobs 不输出 projects 区问题');

    process.env.RR_STATE_DIR = cleanDir;
    const outOverride = await tool.execute({ stateDir: brokenDir });
    ok(outOverride.includes('结论：FAIL'), 'stateDir 参数覆盖 RR_STATE_DIR');

    const outDigest = await tool.execute({ op: 'digest', scope: 'projects' });
    ok(outDigest.includes('SHA-256：' + stateDigest({ stateDir: cleanDir, scope: 'projects' }).digest), 'op=digest 工具输出含正确分区指纹');
    const outDetail = await tool.execute({ op: 'digest', scope: 'projects', detail: true });
    ok(outDetail.includes('明细') && outDetail.includes('projects/pgood.json'), 'detail=true 输出逐文件明细');

    const outBad = await tool.execute({ op: 'bogus' });
    ok(outBad.includes('未知 op') && outBad.includes('check / digest'), '未知 op 给出明确用法提示');

    // api 直通
    const apiR = api.auditState({ stateDir: cleanDir });
    ok(apiR && apiR.verdict === 'PASS', 'api.auditState 已导出且可用');
    ok(typeof api.renderAudit === 'function' && typeof api.stateDigest === 'function', 'api.renderAudit / api.stateDigest 已导出');
  } finally {
    if (savedEnv !== undefined) process.env.RR_STATE_DIR = savedEnv; else delete process.env.RR_STATE_DIR;
  }
}

/* ============================================================ 6. GET /api/audit 路由 */
console.log('\n[6] GET /reverse-recreate/api/audit（假 ctx 起真 HTTP 服务）');
let server = null;
{
  let captured = null;
  const fakeCtx = {
    inject(kinds, cb) {
      const scope = {};
      if (kinds.includes('tools')) scope.tools = { register(def) { (captured ??= {}).tools ??= []; captured.tools.push(def.name); } };
      if (kinds.includes('webServer')) scope.webServer = { register(reg) { (captured ??= {}).handler = reg.handler; captured.path = reg.path; } };
      cb(scope);
    },
  };
  apply(fakeCtx);
  ok(captured && captured.tools.length === 22 && captured.tools.includes('rr_audit'), 'apply 注册 22 个工具（含 rr_audit）', 'n=' + (captured && captured.tools.length));
  ok(captured && !!captured.handler, 'apply 注册了 webServer handler');
  server = http.createServer((req, res) => captured.handler(req, res));
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  const base = 'http://127.0.0.1:' + port + captured.path;
  function hit(method, p, body, headers) {
    const opt = { method, headers: Object.assign({}, headers || {}) };
    if (body !== undefined) { opt.headers['content-type'] = 'application/json'; opt.headers['x-rr'] = '1'; opt.body = JSON.stringify(body); }
    return new Promise((resolve, reject) => {
      const req = http.request(base + p, opt, (res) => {
        let d = ''; res.on('data', (c) => d += c); res.on('end', () => { let j = null; try { j = JSON.parse(d); } catch { /* ignore */ } resolve({ status: res.statusCode, body: d, j }); });
      });
      req.on('error', reject);
      if (opt.body) req.write(opt.body);
      req.end();
    });
  }
  const savedEnv = process.env.RR_STATE_DIR;
  try {
    process.env.RR_STATE_DIR = cleanDir;
    let r = await hit('GET', '/api/audit');
    ok(r.status === 200 && r.j && r.j.ok === true && r.j.report && r.j.report.verdict === 'PASS', 'GET /api/audit → 200 + PASS', 'st=' + r.status);
    ok(r.j && typeof r.j.text === 'string' && r.j.text.includes('状态库只读审计'), '路由返回可读文本');
    r = await hit('GET', '/api/audit?scope=jobs');
    ok(r.status === 200 && r.j.report.scope === 'jobs' && Object.keys(r.j.report.stats.areas).join(',') === 'jobs', 'GET /api/audit?scope=jobs 生效');
    r = await hit('GET', '/api/audit?op=digest&scope=vindex');
    ok(r.status === 200 && r.j.report.op === 'digest' && /^[0-9a-f]{64}$/.test(r.j.report.digest), 'GET /api/audit?op=digest&scope=vindex → 64 hex');
    r = await hit('GET', '/api/audit?op=bogus');
    ok(r.status === 400 && r.j && r.j.ok === false, 'op=bogus → 400');
    process.env.RR_STATE_DIR = brokenDir;
    r = await hit('GET', '/api/audit');
    ok(r.status === 200 && r.j.report.verdict === 'FAIL' && r.j.report.errorCount > 0, 'broken 夹具 → 200 + FAIL（HTTP 仍成功）');
    r = await hit('POST', '/api/audit', {});
    ok(r.status === 404, 'POST /api/audit 不存在（只读路由只挂 GET）', 'st=' + r.status);
  } finally {
    if (savedEnv !== undefined) process.env.RR_STATE_DIR = savedEnv; else delete process.env.RR_STATE_DIR;
    await new Promise((resolve) => server.close(resolve));
  }
}

/* ============================================================ 7. 只读性：夹具指纹前后一致 */
console.log('\n[7] 只读性：夹具被读了一大圈后内容指纹不变');
{
  const cleanAfter = treeInfo(cleanDir);
  const brokenAfter = treeInfo(brokenDir);
  eq(cleanAfter.digest, cleanBefore.digest, 'clean 夹具指纹前后一致');
  eq(cleanAfter.files, cleanBefore.files, 'clean 夹具文件数前后一致');
  eq(brokenAfter.digest, brokenBefore.digest, 'broken 夹具指纹前后一致（check/digest/tool/route 全跑过）');
  eq(brokenAfter.files, brokenBefore.files, 'broken 夹具文件数前后一致');
  ok(brokenReport.errorCount + brokenReport.warnCount > 0 && brokenReport.verdict === 'FAIL', '（复述）坏夹具判定仍为 FAIL');
}

/* ============================================================ 8. 版本 / 清单 / 源码数量一致性 */
console.log('\n[8] 版本与数量一致性：package.json ↔ plugin.capabilities.json ↔ README ↔ 源码');
{
  const pkg = JSON.parse(fs.readFileSync(path.join(HERE, 'package.json'), 'utf8'));
  const cap = JSON.parse(fs.readFileSync(path.join(HERE, 'plugin.capabilities.json'), 'utf8'));
  const readme = fs.readFileSync(path.join(HERE, 'README.md'), 'utf8');
  eq(pkg.version, '1.1.0', 'package.json 版本 1.1.0');
  eq(cap.version, '1.1.0', 'plugin.capabilities.json 版本 1.1.0');
  eq(cap.id, pkg.name, 'manifest id = package name');
  ok(readme.includes('1.1.0'), 'README 写有版本 1.1.0');
  const toolNames = toolDefinitions.map((d) => d.name);
  eq(toolNames.length, 22, '真实工具数 22');
  eq(JSON.stringify(cap.provides.tools), JSON.stringify(toolNames), 'manifest tools 列表与 toolDefinitions 顺序/名称完全一致');
  const toolSet = new Set(toolNames);
  ok(cap.provides.actions.every((a) => toolSet.has(String(a).split(':')[0])), 'manifest actions 全部指向存在的工具');
  ok(cap.provides.actions.includes('rr_audit:check') && cap.provides.actions.includes('rr_audit:digest'), 'manifest actions 含 rr_audit:check / rr_audit:digest');
  eq(cap.provides.actions.length, 48, 'manifest actions 48 条');
  ok(new Set(cap.provides.actions).size === cap.provides.actions.length, 'actions 无重复');
  // 从 index.js 源码解析真实路由键（GET_ROUTES + POST_ROUTES）
  const src = fs.readFileSync(path.join(HERE, 'index.js'), 'utf8');
  const g0 = src.indexOf('const GET_ROUTES = {');
  const p0 = src.indexOf('const POST_ROUTES = {');
  const h0 = src.indexOf('async function handle(');
  ok(g0 > 0 && p0 > g0 && h0 > p0, 'index.js 路由表结构可解析');
  const routeBlock = src.slice(g0, h0);
  const found = [...routeBlock.matchAll(/^\s{2}'(\/api\/[a-z0-9-]+)':/gm)].map((m) => '/reverse-recreate' + m[1]);
  const uniqueRoutes = [...new Set(found)].sort();
  eq(uniqueRoutes.length, 30, '源码真实唯一路由数 30');
  eq(JSON.stringify(uniqueRoutes), JSON.stringify([...cap.provides.routes].sort()), 'manifest routes 与源码路由键集合完全一致');
  ok(cap.provides.routes.includes('/reverse-recreate/api/audit'), 'manifest routes 含 /api/audit');
  eq(cap.capabilities.length, 9, 'manifest capabilities 9 项');
  ok(new Set(cap.capabilities.map((c) => c.id)).size === 9, 'capability id 无重复');
  ok(cap.capabilities.every((c) => Array.isArray(c.tools) ? c.tools.every((t) => toolSet.has(t)) : true), 'capabilities[].tools 全部指向真实工具');
  const auditCap = cap.capabilities.find((c) => c.id === 'state-audit');
  ok(!!auditCap && auditCap.status === 'stable' && auditCap.tools.join(',') === 'rr_audit', 'capability state-audit 已登记且绑定 rr_audit');
  ok(readme.includes('rr_audit') && readme.includes('verify-audit.mjs') && readme.includes('/api/audit'), 'README 记载 rr_audit / verify-audit.mjs / /api/audit');
  ok(readme.includes('二十二个工具'), 'README 工具总数写成二十二个');
  ok(readme.includes('30 个同源') || readme.includes('30 个'), 'README 路由数写成 30');
  ok(Array.isArray(cap.selftest) && cap.selftest.includes('node verify-audit.mjs'), 'manifest selftest 含 node verify-audit.mjs');
}

/* ============================================================ 9. 生产 state 哈希前后一致 */
console.log('\n[9] 生产数据哈希前后一致（只读校验）');
{
  const prodAfter = stateDigest({ stateDir: PROD_STATE });
  ok(prodBefore.digest === prodAfter.digest, '生产 state 清单指纹前后一致', prodAfter.digest.slice(0, 16) + '…');
  eq(prodAfter.files, prodBefore.files, '生产 state 文件数前后一致');
  eq(prodAfter.bytes, prodBefore.bytes, '生产 state 字节数前后一致');
  if (prodAfter.files > 0) ok(true, '生产 state 非空（确实读到了生产数据）', 'files=' + prodAfter.files);
  else console.log('  [SKIP] 生产 state 为空（新机/搬运包环境）—— 跳过非空断言，前后一致已由指纹断言验证');
  const prodCheck = auditState({ stateDir: PROD_STATE });
  console.log('  · 生产 state 体检：verdict=' + prodCheck.verdict + ' error=' + prodCheck.errorCount + ' warn=' + prodCheck.warnCount + ' files=' + prodAfter.files);
  const prodAfterAudit = stateDigest({ stateDir: PROD_STATE });
  eq(prodAfterAudit.digest, prodBefore.digest, '对生产 state 跑完 check 后指纹仍一致');
  console.log('  · 生产 state before digest = ' + prodBefore.digest);
  console.log('  · 生产 state after  digest = ' + prodAfterAudit.digest);
}

/* ============================================================ 收尾 */
try { fs.rmSync(TMPROOT, { recursive: true, force: true }); } catch { /* ignore */ }
const removed = !fs.existsSync(TMPROOT);
console.log('\n临时夹具已清理: ' + removed + '（' + TMPROOT + '）');
if (!removed) { fail += 1; fails.push('临时夹具未清理'); }
console.log('\nAUDIT RESULT ' + pass + ' pass / ' + fail + ' fail（共 ' + (pass + fail) + '）');
if (fail) { console.log('FAILED: ' + fails.join(' | ')); process.exit(1); }
process.exit(0);
