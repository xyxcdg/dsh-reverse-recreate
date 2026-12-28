// 路由契约验证（随包发布）：假 ctx 捕获 handler，起临时端口打真实 HTTP。
// 覆盖：status 自检 / schema / doctor 缓存 / 异步 analyze(202+jobId→轮询) / job 校验 /
//        POST 鉴权 / 并发上限 429 / 过期作业清理。
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { apply } from './index.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SAMPLE = process.env.RR_SAMPLE ||
  'C:\\Users\\33848\\.deepseekharness\\bili-research\\v_BV17Aa56JEsG.mp4';

let captured = null;
const fakeCtx = {
  inject(kinds, cb) {
    const scope = {};
    if (kinds.includes('tools')) {
      scope.tools = { register(def) { (captured ??= {}).tools ??= []; captured.tools.push(def.name); } };
    }
    if (kinds.includes('webServer')) {
      scope.webServer = { register(reg) { (captured ??= {}).handler = reg.handler; captured.path = reg.path; } };
    }
    cb(scope);
  },
};

apply(fakeCtx);
if (!captured || !captured.handler) { console.log('FAIL no handler'); process.exit(1); }

const server = http.createServer((req, res) => captured.handler(req, res));
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const port = server.address().port;
const base = `http://127.0.0.1:${port}${captured.path}`;

async function hit(method, p, body, headers) {
  const opt = { method, headers: Object.assign({}, headers || {}) };
  if (body !== undefined) {
    opt.headers['content-type'] = 'application/json';
    opt.headers['x-rr'] = '1';
    opt.body = JSON.stringify(body);
  }
  return new Promise((resolve) => {
    const req = http.request(base + p, opt, (res) => {
      let d = ''; res.on('data', (c) => d += c);
      res.on('end', () => resolve({ status: res.statusCode, body: d }));
    });
    if (opt.body) req.write(opt.body);
    req.end();
  });
}

async function waitJob(id, maxTry = 240, interval = 500) {
  let last = null;
  for (let i = 0; i < maxTry; i++) {
    const r = await hit('GET', '/api/job?id=' + encodeURIComponent(id));
    try { last = JSON.parse(r.body); } catch { last = null; }
    if (last && last.status && last.status !== 'running') return { http: r.status, job: last };
    await new Promise((r2) => setTimeout(r2, interval));
  }
  return { http: 0, job: last, timeout: true };
}

const results = [];
function chk(name, cond, extra) { results.push([name, !!cond, extra]); console.log((cond ? '✓ ' : '✗ ') + name + (extra ? ' ' + extra : '')); }

chk('tools 注册数为 21', captured.tools.length === 21, '=' + captured.tools.length + ' [' + captured.tools.join(',') + ']');
chk('rr_analyze 已注册', captured.tools.includes('rr_analyze'));

// 1. status 自检
let r = await hit('GET', '/api/status');
let st = null; try { st = JSON.parse(r.body); } catch {}
chk('GET /api/status 200', r.status === 200, 'st=' + r.status);
chk('status 带 version', st && typeof st.version === 'string' && st.version.length > 0, st && st.version);
chk('status 带 mount 自检', st && st.mount && st.mount.tools === 21 && st.mount.routes === true, st && JSON.stringify(st.mount));

// 2. schema
r = await hit('GET', '/api/schema');
chk('GET /api/schema 200', r.status === 200 && r.body.includes('schemas'));

// 2b. doctor 缓存：首次冷启慢，二次应命中缓存（<3s）
let t0 = Date.now();
r = await hit('GET', '/api/doctor');
const tFirst = Date.now() - t0;
let doc = null; try { doc = JSON.parse(r.body); } catch {}
chk('GET /api/doctor 200', r.status === 200, 'st=' + r.status);
chk('doctor 带 toolCount', doc && doc.report && typeof doc.report.toolCount === 'number', doc && doc.report && doc.report.toolCount);
t0 = Date.now();
r = await hit('GET', '/api/doctor');
const tSecond = Date.now() - t0;
chk('doctor 二次命中缓存(<3s)', tSecond < 3000, 'first=' + tFirst + 'ms second=' + tSecond + 'ms');

// 3. GET analyze 缺参
r = await hit('GET', '/api/analyze');
chk('GET /api/analyze 缺参 400', r.status === 400 && r.body.includes('path'), 'st=' + r.status);

// 4. GET analyze 真分析 -> 202 + jobId，再轮询
r = await hit('GET', '/api/analyze?path=' + encodeURIComponent(SAMPLE));
let j = null; try { j = JSON.parse(r.body); } catch {}
chk('GET /api/analyze 202', r.status === 202, 'st=' + r.status);
chk('GET analyze 返回 jobId', j && j.ok === true && typeof j.jobId === 'string', j && j.jobId);
if (j && j.jobId) {
  const w = await waitJob(j.jobId);
  chk('GET analyze 作业 done', !w.timeout && w.job && w.job.status === 'done', w.job && w.job.status);
  chk('GET analyze result.ok', w.job && w.job.result && w.job.result.ok === true);
  chk('GET analyze 有判定', w.job && w.job.result && w.job.result.classification && w.job.result.classification.verdict,
    w.job && w.job.result ? w.job.result.classification.verdict + ' ' + w.job.result.classification.confidence : '');
}

// 5. GET job 参数校验
r = await hit('GET', '/api/job');
chk('GET /api/job 缺 id 400', r.status === 400 && r.body.includes('id'), 'st=' + r.status);
r = await hit('GET', '/api/job?id=bad*id!');
chk('GET /api/job 非法 id 400', r.status === 400, 'st=' + r.status);
r = await hit('GET', '/api/job?id=zzzznope');
chk('GET /api/job 不存在 404', r.status === 404, 'st=' + r.status);

// 6. POST 鉴权与校验
r = await new Promise((resolve) => {
  const opt = { method: 'POST', headers: { 'content-type': 'application/json' } };
  const req = http.request(base + '/api/analyze', opt, (res) => { let d = ''; res.on('data', c => d += c); res.on('end', () => resolve({ status: res.statusCode, body: d })); });
  req.write(JSON.stringify({ file: SAMPLE })); req.end();
});
chk('POST 无 X-RR 403', r.status === 403 && r.body.includes('X-RR'), 'st=' + r.status);

r = await hit('POST', '/api/analyze', {});
chk('POST 缺 file 400', r.status === 400 && r.body.includes('file'), 'st=' + r.status);

// 7. POST 真分析 -> 202 -> 轮询
r = await hit('POST', '/api/analyze', { file: SAMPLE });
j = null; try { j = JSON.parse(r.body); } catch {}
chk('POST /api/analyze 202', r.status === 202, 'st=' + r.status);
chk('POST analyze 返回 jobId', j && j.ok === true && typeof j.jobId === 'string', j && j.jobId);
if (j && j.jobId) {
  const w = await waitJob(j.jobId);
  chk('POST analyze 作业 done', !w.timeout && w.job && w.job.status === 'done', w.job && w.job.status);
  chk('POST analyze result.ok', w.job && w.job.result && w.job.result.ok === true);
}

// 7b. POST 真溯源 -> 202 -> 轮询（trace 作业）
r = await hit('POST', '/api/trace', { file: SAMPLE });
j = null; try { j = JSON.parse(r.body); } catch {}
chk('POST /api/trace 202', r.status === 202, 'st=' + r.status);
chk('POST trace 返回 jobId', j && j.ok === true && typeof j.jobId === 'string', j && j.jobId);
if (j && j.jobId) {
  const w = await waitJob(j.jobId);
  chk('POST trace 作业 done', !w.timeout && w.job && w.job.status === 'done', w.job && w.job.status);
  chk('POST trace result.ok', w.job && w.job.result && w.job.result.ok === true);
  chk('POST trace 带 kind', w.job && w.job.result && typeof w.job.result.kind === 'string', w.job && w.job.result && w.job.result.kind);
}

// 8. 未知路由
r = await hit('GET', '/api/nope');
chk('未知 GET 404', r.status === 404, 'st=' + r.status);

// 8b. 素材溯源路由（校验路径，不依赖样本）
r = await hit('GET', '/api/refs');
let refsJ = null; try { refsJ = JSON.parse(r.body); } catch {}
chk('GET /api/refs 200', r.status === 200 && refsJ && refsJ.ok === true, 'st=' + r.status);
chk('refs 返回数组', refsJ && Array.isArray(refsJ.refs), refsJ && typeof refsJ.refs);
r = await hit('POST', '/api/trace', {});
chk('POST /api/trace 缺 file 400', r.status === 400 && r.body.includes('file'), 'st=' + r.status);
r = await hit('POST', '/api/enroll', {});
chk('POST /api/enroll 缺 file 400', r.status === 400 && r.body.includes('file'), 'st=' + r.status);
r = await hit('POST', '/api/ref-del', {});
chk('POST /api/ref-del 缺 id 400', r.status === 400 && r.body.includes('id'), 'st=' + r.status);

// 9. 并发上限 429 + 过期作业清理
const JOB_DIR = path.join(__dirname, 'state', 'jobs');
fs.mkdirSync(JOB_DIR, { recursive: true });
const seeded = [];
for (let i = 0; i < 4; i++) {
  const f = path.join(JOB_DIR, 'capfake' + i + '.json');
  fs.writeFileSync(f, JSON.stringify({ id: 'capfake' + i, status: 'running', file: 'x', createdAt: new Date().toISOString() }));
  seeded.push(f);
}
const oldFile = path.join(JOB_DIR, 'capexpired.json');
fs.writeFileSync(oldFile, JSON.stringify({ id: 'capexpired', status: 'done', file: 'x' }));
const oldT = new Date(Date.now() - 25 * 3600 * 1000);
fs.utimesSync(oldFile, oldT, oldT);
r = await hit('POST', '/api/analyze', { file: SAMPLE });
chk('并发满载 POST analyze 429', r.status === 429 && r.body.includes('上限'), 'st=' + r.status);
chk('过期作业已被清理', !fs.existsSync(oldFile));
for (const f of seeded) { try { fs.unlinkSync(f); } catch {} }

server.close();
const pass = results.filter(x => x[1]).length;
console.log(`\nROUTE RESULT ${pass}/${results.length}`);
process.exit(pass === results.length ? 0 : 1);
