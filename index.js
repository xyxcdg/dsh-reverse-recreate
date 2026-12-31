/**
 * 逆向复刻工坊 · 宿主入口（DSH 插件 host 半）
 *
 * - 向工具表注册 core.js 的 22 个工具（rr_schema … rr_vindex / rr_audit）
 * - 向 webServer 注册 /reverse-recreate 前缀路由，供前端档案面板读写
 *
 * 设计纪律：
 *  - 零依赖（只 import 自己的 lib/*.js 与 Node 内置模块），不 import 任何 dsh 内部包 → profile 解析不到也不炸。
 *  - resilientMount：任一挂载失败只吞掉自己，绝不抛出去让宿主记 "1 required plugin did not activate"。
 *  - 写操作必须带自定义头 X-RR: 1（挡掉任意网页 CSRF）。
 *  - 长活（ffprobe/ffmpeg 分析）不在 webServer 线程里跑：路由落 job 文件 + spawn 子进程，立即返回 202 + jobId，
 *    前端轮询 GET /api/job?id= 取结果。否则一次分析会把同进程所有路由一起冻住数分钟。
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { toolDefinitions, api, ROOT } from './lib/core.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PREFIX = '/reverse-recreate';
const JOB_DIR = path.join(ROOT, 'state', 'jobs');
const PROJ_DIR = path.join(ROOT, 'state', 'projects');
const JOB_RUNNER = path.join(__dirname, 'lib', 'job-runner.mjs');
const MAX_LIVE_JOBS = 4;        // 同时运行的子进程作业上限（防 fork 炸弹）
const JOB_MAX_AGE_MS = 24 * 3600 * 1000; // 作业文件保留 24h
const JOB_KEEP_MAX = 200;        // 无论如何最多保留 200 个作业文件

// 挂载自检状态（/api/status 回读，方便确认 tools/routes 真挂上了）
const mountState = { tools: 0, routes: false };

// 环境探测缓存：detectAll 会对 21 个工具逐个 spawnSync 探版本（冷启可达数十秒），
// 直接在 webServer 线程里跑会冻住同进程所有路由。这里做 TTL 缓存 + 并发去重，
// 让面板反复刷新只在真正过期时付一次代价。
const DOCTOR_TTL_MS = 60 * 1000;
let doctorCache = null;   // { at, report }
let doctorInflight = null;
async function getDoctorReport() {
  if (doctorCache && Date.now() - doctorCache.at < DOCTOR_TTL_MS) return doctorCache.report;
  if (doctorInflight) return doctorInflight;
  doctorInflight = (async () => {
    try {
      const report = await api.detectAll();
      doctorCache = { at: Date.now(), report };
      return report;
    } finally {
      doctorInflight = null;
    }
  })();
  return doctorInflight;
}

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
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) { reject(new Error('请求体过大')); try { req.destroy(); } catch { /* ignore */ } return; }
      chunks.push(c);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) return resolve({});
      try { resolve(JSON.parse(raw)); } catch (e) { reject(new Error('JSON 解析失败: ' + e.message)); }
    });
    req.on('error', (e) => reject(e));
  });
}

function qs(url) {
  const out = {};
  try {
    const i = url.indexOf('?');
    if (i < 0) return out;
    const sp = new URLSearchParams(url.slice(i + 1));
    for (const [k, v] of sp.entries()) out[k] = v;
  } catch { /* ignore */ }
  return out;
}

function stripPrefix(url) {
  const u = (url || '').split('?')[0] || '';
  if (u.startsWith(PREFIX)) return u.slice(PREFIX.length) || '/';
  return u || '/';
}

function nowIso() { return new Date().toISOString(); }

function pluginVersion() {
  try { return JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version || '0.0.0'; }
  catch { return '0.0.0'; }
}

/* ------------------------------ 后台分析作业 ------------------------------ */

function ensureJobDir() {
  try { fs.mkdirSync(JOB_DIR, { recursive: true }); } catch { /* ignore */ }
}

function jobPath(id) { return path.join(JOB_DIR, id + '.json'); }

// 列表化作业文件（带 mtime），供清理与并发计数复用
function listJobFiles() {
  let names = [];
  try { names = fs.readdirSync(JOB_DIR).filter((n) => n.endsWith('.json')); } catch { return []; }
  const out = [];
  for (const n of names) {
    try { out.push({ name: n, mtimeMs: fs.statSync(path.join(JOB_DIR, n)).mtimeMs }); }
    catch { /* 已消失 */ }
  }
  return out;
}

// 保留策略：删超过 24h 的；仍超量则按最旧删到 JOB_KEEP_MAX
function pruneJobs() {
  const now = Date.now();
  const files = listJobFiles();
  for (const f of files) {
    if (now - f.mtimeMs > JOB_MAX_AGE_MS) { try { fs.unlinkSync(path.join(JOB_DIR, f.name)); } catch { /* ignore */ } }
  }
  const kept = files.filter((f) => now - f.mtimeMs <= JOB_MAX_AGE_MS).sort((a, b) => a.mtimeMs - b.mtimeMs);
  if (kept.length > JOB_KEEP_MAX) {
    for (const f of kept.slice(0, kept.length - JOB_KEEP_MAX)) {
      try { fs.unlinkSync(path.join(JOB_DIR, f.name)); } catch { /* ignore */ }
    }
  }
}

// 统计「仍在跑」的作业：status=running 且 mtime 在 5 分钟内（更老的视为僵尸，不计入、由 prune 回收）
function liveRunningCount() {
  const now = Date.now();
  let n = 0;
  for (const f of listJobFiles()) {
    if (now - f.mtimeMs > 5 * 60 * 1000) continue;
    try {
      const j = JSON.parse(fs.readFileSync(path.join(JOB_DIR, f.name), 'utf8'));
      if (j && j.status === 'running') n += 1;
    } catch { /* ignore */ }
  }
  return n;
}

function newJobId() {
  return 'j' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
}

function writeJobFile(id, obj) {
  const f = jobPath(id);
  const tmp = f + '.tmp-' + process.pid;
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2), 'utf8');
  fs.renameSync(tmp, f);
}

/**
 * 落 job 文件并 spawn 子进程去跑；返回 { jobId } 或 { limited }。
 * type: 'analyze'（默认，通用分析）| 'trace'（素材溯源）
 * 子进程起不来或异常退出（且尚未写结果）时，退回同步/直接跑一次，保证有结果。
 */
function startJob({ type = 'analyze', file, sample = null, opts = null, project = null }) {
  ensureJobDir();
  pruneJobs();
  if (liveRunningCount() >= MAX_LIVE_JOBS) {
    return { limited: true, max: MAX_LIVE_JOBS };
  }
  const id = newJobId();
  const base = { id, status: 'running', type, file, sample: sample == null ? null : sample, opts: opts || undefined, project: project || undefined, createdAt: nowIso() };
  writeJobFile(id, base);

  let settled = false;
  const fallback = () => {
    if (settled) return;
    settled = true;
    // 子进程已经写过终态就不再覆盖
    try {
      const cur = JSON.parse(fs.readFileSync(jobPath(id), 'utf8'));
      if (cur && cur.status && cur.status !== 'running') return;
    } catch { /* 读不到就继续兜底 */ }

    const finish = (r) => {
      try {
        writeJobFile(id, {
          ...base,
          status: r && r.ok ? 'done' : 'error',
          result: r,
          error: r && !r.ok ? (r.note || r.error || '作业失败') : undefined,
          startedAt: nowIso(),
          finishedAt: nowIso(),
        });
      } catch (e) {
        try { writeJobFile(id, { ...base, status: 'error', error: String((e && e.message) || e), finishedAt: nowIso() }); } catch { /* ignore */ }
      }
    };
    const fail = (e) => {
      try { writeJobFile(id, { ...base, status: 'error', error: String((e && e.message) || e), finishedAt: nowIso() }); } catch { /* ignore */ }
    };

    try {
      if (type === 'trace') {
        Promise.resolve(api.traceFile(file, opts || {})).then(finish).catch(fail);
      } else if (type === 'deep') {
        const r = api.frameScan(file, opts || {});
        if (r && r.ok && project) { try { api.saveFrameScan(project, r); } catch { /* ignore */ } }
        finish(r);
      } else if (type === 'identify') {
        Promise.resolve(api.identifyFile(file, opts || {})).then((r) => {
          if (r && r.ok && project) { try { api.saveIdentify(project, r); } catch { /* ignore */ } }
          finish(r);
        }).catch(fail);
      } else if (type === 'edl') {
        const scan = api.frameScan(file, opts || {});
        finish(scan && scan.ok ? api.renderRecipe(scan, opts || {}) : { ok: false, note: (scan && scan.note) || '取证失败' });
      } else if (type === 'image') {
        finish(api.imageScan(file, opts || {}));
      } else if (type === 'audio') {
        const r = api.audioScan(file, opts || {});
        if (r && r.ok && project) {
          try {
            const out = path.join(PROJ_DIR, project + '.audio.json');
            fs.writeFileSync(out, JSON.stringify({ at: nowIso(), audio: r }, null, 2), 'utf8');
          } catch { /* ignore */ }
        }
        finish(r);
      } else if (type === 'shots') {
        const o = opts || {};
        const sc = o.scan && o.scan.ok ? o.scan : api.frameScan(file, o);
        finish(sc && sc.ok ? api.exportShotFrames(sc, o) : { ok: false, note: (sc && sc.note) || '取证失败' });
      } else if (type === 'match') {
        const o = opts || {};
        const A = api.frameScan(file, o);
        const B = o.test ? api.frameScan(o.test, o) : null;
        finish((A && A.ok && B && B.ok) ? api.matchVideo(A, B, o) : { ok: false, note: '对拍失败：' + ((A && A.note) || (B && B.note) || '无法读取') });
      } else if (type === 'style') {
        const o = opts || {};
        const files = Array.isArray(o.files) ? o.files.filter(Boolean) : [];
        finish(files.length ? api.styleProfile(files, o) : { ok: false, note: '没有可用素材文件。' });
      } else if (type === 'batch') {
        finish(api.batchProbe(file, opts || {}));
      } else {
        finish(api.analyzeFile(file, { sample }));
      }
    } catch (e) { fail(e); }
  };

  try {
    const child = spawn(process.execPath, [JOB_RUNNER, jobPath(id)], {
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
      stdio: 'ignore',
      detached: true,
      windowsHide: true,
    });
    child.on('error', fallback);
    child.on('exit', (code) => { if (code !== 0) fallback(); });
    child.unref();
  } catch (e) {
    fallback();
  }
  return { jobId: id };
}

function startAnalyzeJob(file, sample) {
  return startJob({ type: 'analyze', file, sample });
}

function startTraceJob(file, opts) {
  return startJob({ type: 'trace', file, opts });
}

function startDeepJob(file, opts, project) {
  return startJob({ type: 'deep', file, opts, project });
}
function startIdentifyJob(file, opts, project) {
  return startJob({ type: 'identify', file, opts, project });
}
function startEdlJob(file, opts) {
  return startJob({ type: 'edl', file, opts });
}

function startAudioJob(file, opts, project) {
  return startJob({ type: 'audio', file, opts, project });
}
function startShotsJob(file, opts, project) {
  return startJob({ type: 'shots', file, opts, project });
}
function startMatchJob(file, opts, project) {
  return startJob({ type: 'match', file, opts, project });
}
function startStyleJob(file, opts, project) {
  return startJob({ type: 'style', file, opts, project });
}
function startBatchJob(dir, opts, project) {
  return startJob({ type: 'batch', file: dir, opts, project });
}

function readJobOutcome(id) {
  if (!id || !/^[A-Za-z0-9_-]{1,40}$/.test(id)) {
    return { status: 400, payload: { ok: false, error: '缺少或非法 id' } };
  }
  let job;
  try { job = JSON.parse(fs.readFileSync(jobPath(id), 'utf8')); }
  catch { return { status: 404, payload: { ok: false, error: '作业不存在' } }; }
  const out = { ok: job.status !== 'error', status: job.status || 'running', jobId: id };
  if (job.result !== undefined) out.result = job.result;
  if (job.error) out.error = job.error;
  if (job.createdAt) out.createdAt = job.createdAt;
  if (job.startedAt) out.startedAt = job.startedAt;
  if (job.finishedAt) out.finishedAt = job.finishedAt;
  return { status: 200, payload: out };
}

/* ------------------------------ 路由表 ------------------------------ */
// 每个 handler 返回 { status, payload }；async 亦可。

const GET_ROUTES = {
  '/api/status': () => ({
    status: 200,
    payload: {
      ok: true,
      plugin: 'reverse-recreate',
      version: pluginVersion(),
      media: api.MEDIUM_LIST,
      mount: { tools: mountState.tools, routes: mountState.routes },
    },
  }),

  '/api/schema': (q) => {
    if (!q.medium) return { status: 200, payload: { ok: true, list: api.MEDIUM_LIST, schemas: pickList() } };
    return { status: 200, payload: { ok: true, schema: api.getSchema(q.medium) } };
  },

  '/api/doctor': async (q) => {
    const report = await getDoctorReport();
    if (q.medium) {
      const slice = api.sliceMedium(report, q.medium);
      return { status: 200, payload: { ok: true, report, slice, install: api.installScript(report, q.medium) } };
    }
    return { status: 200, payload: { ok: true, report } };
  },

  '/api/projects': () => ({ status: 200, payload: { ok: true, projects: api.listProjects() } }),

  // 素材溯源：本地参考库列表
  '/api/refs': () => ({ status: 200, payload: { ok: true, refs: api.listRefs() } }),

  '/api/project': (q) => {
    if (!q.id) return { status: 400, payload: { ok: false, error: '缺少 id' } };
    const p = api.getProject(q.id);
    return { status: 200, payload: { ok: true, project: p, completeness: api.completeness(p) } };
  },

  // 分析入队（异步作业），立即回 jobId；前端轮询 /api/job
  '/api/analyze': (q) => {
  if (!q.path) return { status: 400, payload: { ok: false, error: '缺少 path' } };
    const r = startAnalyzeJob(q.path, q.sample ? Number(q.sample) : undefined);
    if (r.limited) {
      return { status: 429, payload: { ok: false, error: `同时运行的分析作业已达上限（${r.max}），请等前一个跑完再试` } };
    }
    return { status: 202, payload: { ok: true, jobId: r.jobId, status: 'running' } };
  },

  '/api/job': (q) => readJobOutcome(q.id),

  '/api/trash': () => ({ status: 200, payload: { ok: true, list: api.listTrash() } }),

  // 状态库只读审计（完整性体检 / SHA-256 清单指纹）：不写盘，不 spawn 外部进程
  '/api/audit': (q) => {
    const r = api.auditState({ op: q.op || 'check', scope: q.scope || 'all', detail: q.detail === '1' || q.detail === 'true' });
    if (r && r.verdict === 'ERROR') return { status: 400, payload: { ok: false, error: r.error || 'audit 参数有误', report: r } };
    return { status: 200, payload: { ok: true, report: r, text: api.renderAudit(r) } };
  },
};

const POST_ROUTES = {
  '/api/project': (b) => {
    const p = api.newProject({ name: b.name, medium: b.medium, reference: b.reference, notes: b.notes });
    return { status: 200, payload: { ok: true, project: p, schema: api.getSchema(p.medium), completeness: api.completeness(p) } };
  },

  '/api/record': (b) => {
    const r = api.recordValues(b.project, b.values || {}, { levels: b.levels, force: !!b.force });
    return { status: 200, payload: { ok: true, project: r.project, completeness: r.completeness, recorded: r.recorded, unknown: r.unknown, skipped: r.skipped || [] } };
  },

  '/api/set': (b) => {
    const p = api.setProject(b.project, { name: b.name, notes: b.notes, reference: b.reference, status: b.status });
    return { status: 200, payload: { ok: true, project: p } };
  },

  '/api/spec': (b) => {
    const r = api.generateSpec(b.project);
    return { status: 200, payload: { ok: true, path: r.path, markdown: r.markdown, completeness: r.completeness } };
  },

  '/api/plan': (b) => {
    const r = api.generatePlan(b.project);
    return { status: 200, payload: { ok: true, path: r.path, markdown: r.markdown, taskCount: r.taskCount, order: r.order } };
  },

  '/api/probe': (b) => {
    const facts = api.probeFile(b.file, b.medium);
    return { status: 200, payload: { ok: true, facts } };
  },

  // 分析入队（异步作业）
  '/api/analyze': (b) => {
    if (!b.file) return { status: 400, payload: { ok: false, error: '缺少 file' } };
    const r = startAnalyzeJob(b.file, b.sample);
    if (r.limited) {
      return { status: 429, payload: { ok: false, error: `同时运行的分析作业已达上限（${r.max}），请等前一个跑完再试` } };
    }
    return { status: 202, payload: { ok: true, jobId: r.jobId, status: 'running' } };
  },

  // 素材溯源入队（异步作业）：给媒体文件 → 判定是什么/哪段/哪版
  '/api/trace': (b) => {
    if (!b.file) return { status: 400, payload: { ok: false, error: '缺少 file' } };
    const opts = {};
    if (b.maxSeconds != null) opts.maxSeconds = Number(b.maxSeconds);
    if (b.online != null) opts.online = !!b.online;
    const r = startTraceJob(b.file, opts);
    if (r.limited) {
      return { status: 429, payload: { ok: false, error: `同时运行的作业已达上限（${r.max}），请等前一个跑完再试` } };
    }
    return { status: 202, payload: { ok: true, jobId: r.jobId, status: 'running' } };
  },

  // 素材溯源：把已确认出处的素材登记进本地参考库（建库，供后续 trace 命中）
  '/api/enroll': (b) => {
    if (!b.file) return { status: 400, payload: { ok: false, error: '缺少 file' } };
    try {
      const r = api.enrollReference(b.file, {
        title: b.title || null, artist: b.artist || null, work: b.work || null,
        version: b.version || null, kind: b.kind || null,
      });
      return { status: 200, payload: Object.assign({ ok: true }, r) };
    } catch (e) {
      return { status: 500, payload: { ok: false, error: String(e && e.message || e) } };
    }
  },

  // 素材溯源：从参考库删除
  '/api/ref-del': (b) => {
    if (!b.id) return { status: 400, payload: { ok: false, error: '缺少 id' } };
    try {
      return { status: 200, payload: { ok: true, deleted: api.deleteRef(b.id) } };
    } catch (e) {
      return { status: 500, payload: { ok: false, error: String(e && e.message || e) } };
    }
  },

  // 帧级深度取证：193 入队（异步作业）
  '/api/deep': (b) => {
    if (!b.file) return { status: 400, payload: { ok: false, error: '缺少 file' } };
    const opts = {};
    if (b.sensitive != null) opts.sensitive = !!b.sensitive;
    const r = startDeepJob(b.file, opts, b.project || null);
    if (r.limited) return { status: 429, payload: { ok: false, error: `同时运行的分析作业已达上限（${r.max}），请等前一个跑完再试` } };
    return { status: 202, payload: { ok: true, jobId: r.jobId, status: 'running' } };
  },

  // 认源（作品识别）：入队
  '/api/identify': (b) => {
    if (!b.file) return { status: 400, payload: { ok: false, error: '缺少 file' } };
    const opts = {};
    if (b.samples != null) opts.samples = Number(b.samples);
    if (b.maxSeconds != null) opts.maxSeconds = Number(b.maxSeconds);
    if (b.skipAnime != null) opts.skipTraceMoe = !!b.skipAnime;
    if (b.skipLocal != null) opts.skipLocal = !!b.skipLocal;
    if (b.skipOnline != null) opts.skipOnline = !!b.skipOnline;
    if (b.skipVindex != null) opts.skipVindex = !!b.skipVindex;
    if (b.skipAcr != null) opts.skipAcr = !!b.skipAcr;
    if (b.maxDist != null) opts.maxDist = Number(b.maxDist);
    if (b.onlineUrl) opts.onlineUrl = String(b.onlineUrl);
    if (b.project) {
      try {
        const sc = api.loadFrameScan(b.project);
        if (sc && Array.isArray(sc.cuts)) opts.cuts = sc.cuts.map((c, i) => ({ sec: c.sec, shot: i + 1 }));
      } catch { /* ignore */ }
    }
    const r = startIdentifyJob(b.file, opts, b.project || null);
    if (r.limited) return { status: 429, payload: { ok: false, error: `同时运行的分析作业已达上限（${r.max}），请等前一个跑完再试` } };
    return { status: 202, payload: { ok: true, jobId: r.jobId, status: 'running' } };
  },

  // 1:1 复刻配方（EDL / ffmpeg / AE / 调色 / 节奏）
  '/api/edl': (b) => {
    const opts = { title: b.title, compName: b.compName, out: b.out };
    const r = startEdlJob(b.file || null, opts);
    if (r.limited) return { status: 429, payload: { ok: false, error: `同时运行的分析作业已达上限（${r.max}），请等前一个跑完再试` } };
    return { status: 202, payload: { ok: true, jobId: r.jobId, status: 'running' } };
  },

  // 图片取证（同步，单图百毫秒级）
  '/api/image': (b) => {
    if (!b.file) return { status: 400, payload: { ok: false, error: '缺少 file' } };
    try {
      const r = api.imageScan(b.file, { size: b.size });
      return { status: 200, payload: Object.assign({ ok: true }, r) };
    } catch (e) {
      return { status: 500, payload: { ok: false, error: String((e && e.message) || e) } };
    }
  },

  // 音频取证（响度/结构/节拍/卡点）：异步作业
  '/api/audio': (b) => {
    if (!b.file) return { status: 400, payload: { ok: false, error: '缺少 file' } };
    const opts = {};
    if (b.maxSeconds != null) opts.maxSeconds = Number(b.maxSeconds);
    // 项目里已有帧级取证时，把切点借去做卡点对齐
    if (b.project) {
      try {
        const sc = api.loadFrameScan(b.project);
        if (sc && Array.isArray(sc.cuts) && sc.cuts.length) {
          opts.cuts = sc.cuts.map((c) => ({ ms: c.ms != null ? c.ms : Math.round((c.sec || 0) * 1000) }));
        }
      } catch { /* ignore */ }
    }
    const r = startAudioJob(b.file, opts, b.project || null);
    if (r.limited) return { status: 429, payload: { ok: false, error: `同时运行的分析作业已达上限（${r.max}），请等前一个跑完再试` } };
    return { status: 202, payload: { ok: true, jobId: r.jobId, status: 'running' } };
  },

  // 镜头关键帧导出 + 联系表：异步作业
  '/api/shots': (b) => {
    if (!b.file && !b.project) return { status: 400, payload: { ok: false, error: '需要 file 或 project' } };
    const opts = {
      out: b.out, perShot: b.perShot, maxShots: b.maxShots,
      cols: b.cols, sheet: b.sheet !== false, scale: b.scale, accurate: !!b.accurate,
    };
    const r = startShotsJob(b.file || null, opts, b.project || null);
    if (r.limited) return { status: 429, payload: { ok: false, error: `同时运行的分析作业已达上限（${r.max}），请等前一个跑完再试` } };
    return { status: 202, payload: { ok: true, jobId: r.jobId, status: 'running' } };
  },

  // 复刻对拍验收：异步作业
  '/api/match': (b) => {
    if (!b.ref || !b.test) return { status: 400, payload: { ok: false, error: '缺少 ref 或 test' } };
    if (b.op === 'image') {
      try {
        const r = api.matchImage(b.ref, b.test, { size: b.size });
        return { status: 200, payload: Object.assign({ ok: true }, r) };
      } catch (e) {
        return { status: 500, payload: { ok: false, error: String((e && e.message) || e) } };
      }
    }
    const opts = { test: b.test, tolSec: b.tolSec, sensitive: !!b.sensitive, maxCuts: b.maxCuts };
    const r = startMatchJob(b.ref, opts, b.project || null);
    if (r.limited) return { status: 429, payload: { ok: false, error: `同时运行的分析作业已达上限（${r.max}），请等前一个跑完再试` } };
    return { status: 202, payload: { ok: true, jobId: r.jobId, status: 'running' } };
  },

  // 风格档案：异步作业
  '/api/style': (b) => {
    const files = Array.isArray(b.files) ? b.files.filter(Boolean) : [];
    if (!files.length && !b.dir) return { status: 400, payload: { ok: false, error: '需要 files 或 dir' } };
    const opts = { files, dir: b.dir, max: b.max, size: b.size, maxCuts: b.maxCuts, maxSeconds: b.maxSeconds };
    const r = startStyleJob(null, opts, b.project || null);
    if (r.limited) return { status: 429, payload: { ok: false, error: `同时运行的分析作业已达上限（${r.max}），请等前一个跑完再试` } };
    return { status: 202, payload: { ok: true, jobId: r.jobId, status: 'running' } };
  },

  // 素材池批量体检：异步作业
  '/api/batch': (b) => {
    if (!b.dir) return { status: 400, payload: { ok: false, error: '缺少 dir' } };
    const opts = { recursive: !!b.recursive, max: b.max, minScore: b.minScore };
    const r = startBatchJob(b.dir, opts, b.project || null);
    if (r.limited) return { status: 429, payload: { ok: false, error: `同时运行的分析作业已达上限（${r.max}），请等前一个跑完再试` } };
    return { status: 202, payload: { ok: true, jobId: r.jobId, status: 'running' } };
  },

  // 删除项目（移到回收区）
  '/api/project-del': (b) => {
    if (!b.project && !b.id) return { status: 400, payload: { ok: false, error: '缺少 project' } };
    try {
      return { status: 200, payload: Object.assign({ ok: true }, api.deleteProject(b.project || b.id)) };
    } catch (e) {
      return { status: 500, payload: { ok: false, error: String((e && e.message) || e) } };
    }
  },

  // 本地视觉检索索引（认真人影视/游戏CG画面）：同步（建库几十帧、查询几帧）
  '/api/vindex': (b) => {
    const op = String(b.op || 'list').toLowerCase();
    try {
      if (op === 'scan') {
        if (!b.dir) return { status: 400, payload: { ok: false, error: '缺少 dir' } };
        return { status: 200, payload: Object.assign({ ok: true }, api.enrollVideoDir(b.dir, { recursive: b.recursive !== false, max: b.max, maxFrames: b.maxFrames, skipExisting: b.skipExisting !== false })) };
      }
      if (op === 'enroll') {
        if (!b.file) return { status: 400, payload: { ok: false, error: '缺少 file' } };
        return { status: 200, payload: Object.assign({ ok: true }, api.enrollVideo(b.file, { title: b.title, stepSec: b.stepSec, maxFrames: b.maxFrames })) };
      }
      if (op === 'query') {
        if (!b.file) return { status: 400, payload: { ok: false, error: '缺少 file' } };
        return { status: 200, payload: Object.assign({ ok: true }, api.queryVideo(b.file, { samples: b.samples, maxDist: b.maxDist, entryId: b.entryId, exact: b.exact !== false })) };
      }
      if (op === 'list' || op === '') {
        return { status: 200, payload: Object.assign({ ok: true }, api.vindexStats()) };
      }
      if (op === 'delete') {
        if (!b.id) return { status: 400, payload: { ok: false, error: '缺少 id' } };
        return { status: 200, payload: Object.assign({ ok: true }, api.removeVindex(b.id)) };
      }
      return { status: 400, payload: { ok: false, error: '未知 op：' + op } };
    } catch (e) {
      return { status: 500, payload: { ok: false, error: String((e && e.message) || e) } };
    }
  },

  // 删除单条维度记录
  '/api/record-del': (b) => {
    if (!b.project || !b.dim) return { status: 400, payload: { ok: false, error: '缺少 project 或 dim' } };
    try {
      const r = api.deleteRecord(b.project, b.dim);
      return { status: 200, payload: Object.assign({ ok: true }, r) };
    } catch (e) {
      return { status: 500, payload: { ok: false, error: String((e && e.message) || e) } };
    }
  },

  // 回收区：列表 / 恢复
  '/api/trash': (b) => {
    if (b.restore) {
      try { return { status: 200, payload: Object.assign({ ok: true }, api.restoreTrash(b.restore)) }; }
      catch (e) { return { status: 500, payload: { ok: false, error: String((e && e.message) || e) } }; }
    }
    return { status: 200, payload: { ok: true, list: api.listTrash() } };
  },
};

async function handle(req, res) {
  const route = stripPrefix(req.url || '');
  const query = qs(req.url || '');
  const method = (req.method || 'GET').toUpperCase();

  try {
    if (method === 'GET') {
      const h = GET_ROUTES[route];
      if (!h) return sendJson(res, 404, { ok: false, error: '未知路由 ' + route });
      const out = await h(query);
      return sendJson(res, out.status, out.payload);
    }

    if (method === 'POST') {
      // 写操作：必须带 X-RR: 1（挡掉任意网页 CSRF）
      if (req.headers['x-rr'] !== '1') {
        return sendJson(res, 403, { ok: false, error: '写操作需要请求头 X-RR: 1' });
      }
      const body = await readBody(req);
      const h = POST_ROUTES[route];
      if (!h) return sendJson(res, 404, { ok: false, error: '未知写路由 ' + route });
      const out = await h(body, query);
      return sendJson(res, out.status, out.payload);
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
    let n = 0;
    for (const def of toolDefinitions) { reg.register(def); n += 1; }
    mountState.tools = n;
    try { console.error('[reverse-recreate] tools-registered ' + n); } catch { /* ignore */ }
  });

  resilientMount(ctx, 'webServer', (scope) => {
    const ws = scope.webServer;
    if (!ws || typeof ws.register !== 'function') return;
    ws.register({ kind: 'prefix', path: PREFIX, handler: handle });
    mountState.routes = true;
    try { console.error('[reverse-recreate] routes-registered ' + PREFIX); } catch { /* ignore */ }
  });
}
