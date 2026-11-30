/**
 * 逆向复刻工坊 · 宿主入口（DSH 插件 host 半）
 *
 * - 向工具表注册 8 个工具（rr_schema / rr_project / rr_record / rr_spec / rr_plan / rr_probe / rr_doctor / rr_analyze）
 * - 向 webServer 注册 /reverse-recreate 前缀路由，供前端档案面板读写
 *
 * 设计纪律：
 *  - 零依赖（只 import 自己的 lib/core.js），不 import 任何 dsh 内部包 → profile 解析不到也不炸。
 *  - resilientMount：任一挂载失败只吞掉自己，绝不抛出去让宿主记 "1 required plugin did not activate"。
 *  - 写操作必须带自定义头 X-RR: 1（挡掉任意网页 CSRF）。
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { toolDefinitions, api } from './lib/core.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PREFIX = '/reverse-recreate';

function sendJson(res, status, payload) {
  try {
    const body = JSON.stringify(payload);
    res.statusCode = status;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    res.end(body);
  } catch (e) {
    try { res.statusCode = 500; res.end('json encode error'); } catch { /* ignore */ }
  }
}

function readBody(req, limit = 2 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let total = 0;
    const chunks = [];
    req.on('data', (c) => {
      total += c.length;
      if (total > limit) { reject(new Error('请求体过大')); try { req.destroy(); } catch { /* ignore */ } return; }
      chunks.push(c);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      if (!raw) return resolve({});
      try { resolve(JSON.parse(raw)); } catch (e) { reject(new Error('JSON 解析失败: ' + e.message)); }
    });
    req.on('error', reject);
  });
}

function qs(url) {
  const i = url.indexOf('?');
  const out = {};
  if (i < 0) return out;
  const sp = new URLSearchParams(url.slice(i + 1));
  for (const [k, v] of sp.entries()) out[k] = v;
  return out;
}

function stripPrefix(url) {
  const u = url.split('?')[0];
  if (u.startsWith(PREFIX)) return u.slice(PREFIX.length) || '/';
  return u;
}

async function handle(req, res) {
  const route = stripPrefix(req.url || '');
  const query = qs(req.url || '');
  const method = (req.method || 'GET').toUpperCase();

  try {
    // —— 只读 GET ——
    if (method === 'GET') {
      if (route === '/api/status') {
        return sendJson(res, 200, {
          ok: true,
          plugin: 'reverse-recreate',
          media: api.MEDIUM_LIST,
          version: 1,
        });
      }
      if (route === '/api/schema') {
        if (!query.medium) {
          return sendJson(res, 200, { ok: true, list: api.MEDIUM_LIST, schemas: pickList() });
        }
        return sendJson(res, 200, { ok: true, schema: api.getSchema(query.medium) });
      }
      if (route === '/api/doctor') {
        const report = await api.detectAll();
        if (query.medium) {
          const slice = api.sliceMedium(report, query.medium);
          return sendJson(res, 200, { ok: true, report, slice, install: api.installScript(report, query.medium) });
        }
        return sendJson(res, 200, { ok: true, report });
      }
      if (route === '/api/projects') {
        return sendJson(res, 200, { ok: true, projects: api.listProjects() });
      }
      if (route === '/api/project') {
        if (!query.id) return sendJson(res, 400, { ok: false, error: '缺少 id' });
        const p = api.getProject(query.id);
        return sendJson(res, 200, { ok: true, project: p, completeness: api.completeness(p) });
      }
      if (route === '/api/analyze') {
        if (!query.path) return sendJson(res, 400, { ok: false, error: '缺少 path' });
        const result = await api.analyzeFile(query.path, { sample: query.sample ? Number(query.sample) : undefined });
        return sendJson(res, 200, { ok: result.ok, result });
      }
      return sendJson(res, 404, { ok: false, error: '未知路由 ' + route });
    }

    // —— 写操作：必须带 X-RR: 1 ——
    if (method === 'POST') {
      if (req.headers['x-rr'] !== '1') {
        return sendJson(res, 403, { ok: false, error: '写操作需要请求头 X-RR: 1' });
      }
      const body = await readBody(req);
      if (route === '/api/project') {
        const p = api.newProject({ name: body.name, medium: body.medium, reference: body.reference, notes: body.notes });
        return sendJson(res, 200, { ok: true, project: p, schema: api.getSchema(p.medium), completeness: api.completeness(p) });
      }
      if (route === '/api/record') {
        const r = api.recordValues(body.project, body.values || {}, { levels: body.levels });
        return sendJson(res, 200, { ok: true, project: r.project, completeness: r.completeness, recorded: r.recorded, unknown: r.unknown });
      }
      if (route === '/api/set') {
        const p = api.setProject(body.project, { name: body.name, notes: body.notes, reference: body.reference, status: body.status });
        return sendJson(res, 200, { ok: true, project: p });
      }
      if (route === '/api/spec') {
        const r = api.generateSpec(body.project);
        return sendJson(res, 200, { ok: true, path: r.path, markdown: r.markdown, completeness: r.completeness });
      }
      if (route === '/api/plan') {
        const r = api.generatePlan(body.project);
        return sendJson(res, 200, { ok: true, path: r.path, markdown: r.markdown, taskCount: r.taskCount, order: r.order });
      }
      if (route === '/api/probe') {
        const facts = api.probeFile(body.file, body.medium);
        return sendJson(res, 200, { ok: true, facts });
      }
      if (route === '/api/analyze') {
        if (!body.file) return sendJson(res, 400, { ok: false, error: '缺少 file' });
        const result = await api.analyzeFile(body.file, { sample: body.sample });
        return sendJson(res, 200, { ok: result.ok, result });
      }
      return sendJson(res, 404, { ok: false, error: '未知写路由 ' + route });
    }

    return sendJson(res, 405, { ok: false, error: '不支持的方法 ' + method });
  } catch (e) {
    return sendJson(res, 500, { ok: false, error: String((e && e.message) || e) });
  }
}

function pickList() {
  const out = [];
  for (const k of api.MEDIUM_LIST) {
    const s = api.SCHEMAS[k];
    out.push({ id: s.id, label: s.label, icon: s.icon, summary: s.summary, dims: s.dimensions.length, roles: s.roles.length });
  }
  return out;
}

function resilientMount(ctx, kind, build) {
  try {
    if (!ctx || typeof ctx.inject !== 'function') return;
    ctx.inject([kind], (scope) => {
      try {
        if (!scope || typeof scope.effect !== 'function') {
          try { build(scope); } catch (e) { logSafe(kind, e); }
          return;
        }
        scope.effect(() => {
          try { build(scope); } catch (e) { logSafe(kind, e); }
        });
      } catch (e) { logSafe(kind, e); }
    });
  } catch (e) { logSafe(kind, e); }
}

function logSafe(kind, e) {
  try { console.error('[reverse-recreate] mount ' + kind + ' failed: ' + ((e && e.message) || e)); } catch { /* ignore */ }
}

export function apply(ctx) {
  resilientMount(ctx, 'tools', (scope) => {
    const reg = scope.tools;
    if (!reg || typeof reg.register !== 'function') return;
    for (const def of toolDefinitions) reg.register(def);
    try { console.error('[reverse-recreate] tools-registered ' + toolDefinitions.length); } catch { /* ignore */ }
  });

  resilientMount(ctx, 'webServer', (scope) => {
    const ws = scope.webServer;
    if (!ws || typeof ws.register !== 'function') return;
    ws.register({ kind: 'prefix', path: PREFIX, handler: handle });
    try { console.error('[reverse-recreate] routes-registered ' + PREFIX); } catch { /* ignore */ }
  });
}
