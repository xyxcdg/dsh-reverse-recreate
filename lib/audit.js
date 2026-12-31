/**
 * 逆向复刻工坊 · 状态库只读审计（rr_audit）
 *
 * 零依赖、纯 Node 内置模块。两条操作都严格只读：不 mkdir、不写文件、不删文件、
 * 不 spawn 外部进程、不联网。不调用 ensureImageLib / listVindex 这类会自愈写盘的老函数。
 *
 *   check（默认）: 完整性体检 —— 扫 state/{projects,vindex,images.json,refs,jobs,trash,logs}
 *                  报 error（坏档/缺件/形状不对）与 warn（孤儿/陈旧/未知维度），并给 PASS/WARN/FAIL。
 *   digest       : 可复现清单指纹 —— 对状态树（按 scope 可缩到单区）逐文件 SHA-256，
 *                  汇总出稳定的整体 digest + 分区 digest；用来证明“这次操作前后数据一字未改”。
 *
 * 隔离：stateDir 默认 = 插件 state/；可用参数 stateDir 或环境变量 RR_STATE_DIR 指到临时夹具，
 * 以便自测完全在 os.tmpdir() 里跑、不碰生产数据。
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { getSchema, MEDIUM_LIST } from './schemas.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PLUGIN_ROOT = path.resolve(__dirname, '..');
export const DEFAULT_STATE_DIR = path.join(PLUGIN_ROOT, 'state');
export const AUDIT_AREAS = ['projects', 'vindex', 'images', 'refs', 'jobs', 'trash', 'logs'];
const SCOPES = ['all', ...AUDIT_AREAS];
const MAX_WALK_FILES = 20000;
const MAX_DEPTH = 8;
const MAX_ISSUES = 400;
const JOB_STALE_MS = 5 * 60 * 1000;        // 与 index.js liveRunningCount 的僵尸判定一致
const JOB_EXPIRED_MS = 24 * 3600 * 1000;   // 与 index.js JOB_MAX_AGE_MS 一致
const ALLOWED_CONF = new Set(['stated', 'exact', 'high', 'evidence', 'medium', 'guess', 'low', '推测']);

export function normalizeScope(scope) {
  const s = String(scope == null ? 'all' : scope).trim().toLowerCase();
  return SCOPES.includes(s) ? s : 'all';
}

export function resolveStateDir(opts = {}) {
  const given = (opts && opts.stateDir != null && String(opts.stateDir).trim())
    ? String(opts.stateDir)
    : String(process.env.RR_STATE_DIR || '');
  return path.resolve(given.trim() ? given : DEFAULT_STATE_DIR);
}

function msg(e) { return String((e && e.message) || e); }
function sha256Text(s) { return crypto.createHash('sha256').update(s, 'utf8').digest('hex'); }
function sha256File(file) {
  const h = crypto.createHash('sha256');
  const fd = fs.openSync(file, 'r');
  try {
    const buf = Buffer.allocUnsafe(1024 * 1024);
    let n;
    while ((n = fs.readSync(fd, buf, 0, buf.length, null)) > 0) h.update(buf.subarray(0, n));
  } finally { fs.closeSync(fd); }
  return h.digest('hex');
}
function lstatSafe(p) { try { return fs.lstatSync(p); } catch { return null; } }
function isDir(p) { const st = lstatSafe(p); return !!st && st.isDirectory(); }
function isFile(p) { const st = lstatSafe(p); return !!st && st.isFile(); }
function listDir(dir) {
  try { return fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)); }
  catch { return []; }
}
function readJsonLoose(file) {
  // 返回 { ok, value, error, size, mtimeMs }；仅读，不写。容忍 UTF-8 BOM（只读时剥掉）。
  let st;
  try { st = fs.statSync(file); } catch (e) { return { ok: false, error: 'unreadable: ' + msg(e), size: 0, mtimeMs: 0 }; }
  let raw;
  try { raw = fs.readFileSync(file, 'utf8'); } catch (e) { return { ok: false, error: 'unreadable: ' + msg(e), size: st.size, mtimeMs: st.mtimeMs }; }
  if (raw.charCodeAt(0) === 0xFEFF) raw = raw.slice(1);
  try { return { ok: true, value: JSON.parse(raw), size: st.size, mtimeMs: st.mtimeMs }; }
  catch (e) { return { ok: false, error: 'invalid JSON: ' + msg(e), size: st.size, mtimeMs: st.mtimeMs }; }
}
function isTmpName(name) { return /\.tmp-/i.test(name) || /\.tmp$/i.test(name); }

/** 有界递归列文件（只读；跳过符号链接；深度/数量上限防病态目录）。rel 用 / 分隔。 */
function walkFiles(dir, depth0 = 0) {
  const out = [];
  let truncated = false;
  const stack = [[dir, '', depth0]];
  while (stack.length) {
    const [cur, rel, depth] = stack.pop();
    for (const e of listDir(cur)) {
      const abs = path.join(cur, e.name);
      const r = rel ? rel + '/' + e.name : e.name;
      const st = lstatSafe(abs);
      if (!st || st.isSymbolicLink()) continue;
      if (st.isDirectory()) {
        if (depth < MAX_DEPTH) stack.push([abs, r, depth + 1]);
        else truncated = true;
      } else if (st.isFile()) {
        if (out.length >= MAX_WALK_FILES) { truncated = true; continue; }
        out.push({ abs, rel: r, size: st.size, mtimeMs: st.mtimeMs });
      }
    }
  }
  out.sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0));
  return { files: out, truncated };
}

function areaStat(stateDir, area) {
  if (area === 'images') {
    const p = path.join(stateDir, 'images.json');
    const st = lstatSafe(p);
    const ok = !!st && st.isFile();
    return { exists: ok, files: ok ? 1 : 0, bytes: ok ? st.size : 0 };
  }
  const dir = path.join(stateDir, area);
  if (!isDir(dir)) return { exists: false, files: 0, bytes: 0 };
  const w = walkFiles(dir);
  let bytes = 0; for (const f of w.files) bytes += f.size;
  return { exists: true, files: w.files.length, bytes, ...(w.truncated ? { truncated: true } : {}) };
}

/* ============================================================ check 完整性体检 */

function checkState(opts = {}) {
  const stateDir = resolveStateDir(opts);
  const scope = normalizeScope(opts.scope);
  const want = (area) => scope === 'all' || scope === area;
  const issues = [];
  const notices = [];
  const issueCounts = {};
  let errorCount = 0, warnCount = 0;

  function issue(level, area, code, message, file) {
    issueCounts[code] = (issueCounts[code] || 0) + 1;
    if (level === 'error') errorCount += 1; else warnCount += 1;
    if (issues.length < MAX_ISSUES) issues.push({ level, area, code, message, ...(file ? { file } : {}) });
  }
  const err = (area, code, message, file) => issue('error', area, code, message, file);
  const warn = (area, code, message, file) => issue('warn', area, code, message, file);
  const notice = (area, code, message, file) => { notices.push({ area, code, message, ...(file ? { file } : {}) }); };

  const exists = isDir(stateDir);
  const stats = { stateDir, exists, totalFiles: 0, totalBytes: 0, areas: {} };
  for (const a of AUDIT_AREAS) {
    if (!want(a)) continue;
    const s = areaStat(stateDir, a);
    stats.areas[a] = s;
    stats.totalFiles += s.files; stats.totalBytes += s.bytes;
  }
  const counts = {
    projects: { total: 0, valid: 0, artifacts: 0, orphans: 0 },
    vindex: { entries: 0, details: 0, orphanDetails: 0, missingDetails: 0, sourceMissing: 0 },
    images: { records: 0, sourceMissing: 0 },
    refs: { total: 0, sourceMissing: 0 },
    jobs: { total: 0, running: 0, runningStale: 0, done: 0, error: 0, other: 0, expired: 0 },
    trash: { batches: 0, files: 0 },
  };

  if (!exists) {
    notice('all', 'state-missing', '状态目录尚未创建：' + stateDir);
    return buildReport();
  }

  /* ---- 顶层散件（仅 scope=all） ---- */
  if (scope === 'all') {
    const known = new Set(AUDIT_AREAS); known.add('images.json');
    for (const e of listDir(stateDir)) {
      if (known.has(e.name)) continue;
      if (isTmpName(e.name)) warn('all', 'leftover-tmp', '状态根目录残留临时文件：' + e.name, e.name);
      else notice('all', 'unknown-entry', '状态根目录有未知条目（未计入任何区，仅提示）：' + e.name, e.name);
    }
  }

  /* ---- projects ---- */
  if (want('projects')) {
    const pdir = path.join(stateDir, 'projects');
    const ents = listDir(pdir);
    const ids = new Set();
    const artifacts = [];
    // 第一遍：项目主档（<id>.json，恰一个点）
    for (const e of ents) {
      if (!e.isFile()) continue;
      if (isTmpName(e.name)) { artifacts.push(e.name); continue; } // 交给第二遍统一报 leftover-tmp
      const parts = e.name.split('.');
      if (parts.length === 2 && parts[1] === 'json') {
        const id = parts[0];
        counts.projects.total += 1;
        ids.add(id);
        if (!/^[A-Za-z0-9_-]{1,40}$/.test(id)) warn('projects', 'project-bad-filename', '项目文件名不符合 id 规则：' + e.name, e.name);
        const r = readJsonLoose(path.join(pdir, e.name));
        if (!r.ok) { err('projects', 'invalid-json', '项目档案 ' + e.name + ' 解析失败：' + r.error, e.name); continue; }
        const p = r.value;
        if (!p || typeof p !== 'object' || Array.isArray(p)) { err('projects', 'project-shape', '项目档案 ' + e.name + ' 顶层不是对象', e.name); continue; }
        counts.projects.valid += 1;
        if (String(p.id == null ? '' : p.id) !== id) err('projects', 'project-id-mismatch', '项目档案 ' + e.name + ' 内部 id=' + JSON.stringify(p.id) + ' 与文件名不一致', e.name);
        if (!MEDIUM_LIST.includes(p.medium)) warn('projects', 'project-unknown-medium', '项目 ' + id + ' 的 medium=' + JSON.stringify(p.medium) + ' 不在媒介清单内', e.name);
        const schema = getSchema(p.medium);
        const validDims = new Set(schema.dimensions.map((d) => d.id));
        const intake = (p.intake && typeof p.intake === 'object' && !Array.isArray(p.intake)) ? p.intake : null;
        if (!intake) warn('projects', 'project-intake-missing', '项目 ' + id + ' 缺 intake 对象', e.name);
        const keys = intake ? Object.keys(intake) : [];
        for (const k of keys) {
          if (!validDims.has(k)) warn('projects', 'project-unknown-dim', '项目 ' + id + ' 含 schema 里没有的维度：' + k, e.name);
          const rec = intake[k];
          if (!rec || typeof rec !== 'object') { warn('projects', 'project-record-shape', '项目 ' + id + ' 的维度 ' + k + ' 记录形状异常', e.name); continue; }
          if (rec.confidence != null && !ALLOWED_CONF.has(String(rec.confidence))) {
            warn('projects', 'project-unknown-confidence', '项目 ' + id + ' 的维度 ' + k + ' 用了未知置信度：' + JSON.stringify(rec.confidence), e.name);
          }
        }
      } else if (e.isFile()) {
        artifacts.push(e.name);
      }
    }
    // 第二遍：附属产物（.framescan.json/.spec.md/... 或 tmp）
    for (const name of artifacts) {
      if (isTmpName(name)) { warn('projects', 'leftover-tmp', 'projects 残留临时文件：' + name, name); continue; }
      counts.projects.artifacts += 1;
      const owner = name.split('.')[0];
      if (!ids.has(owner)) {
        counts.projects.orphans += 1;
        warn('projects', 'project-orphan-artifact', '孤儿产物（找不到主档 ' + owner + '.json）：' + name, name);
      }
    }
  }

  /* ---- vindex ---- */
  if (want('vindex')) {
    const vdir = path.join(stateDir, 'vindex');
    if (isDir(vdir)) {
      const names = listDir(vdir).filter((e) => e.isFile()).map((e) => e.name);
      for (const n of names) if (isTmpName(n)) warn('vindex', 'leftover-tmp', 'vindex 残留临时文件：' + n, n);
      const detailNames = names.filter((n) => n.endsWith('.json') && n !== 'index.json' && !isTmpName(n));
      counts.vindex.details = detailNames.length;
      const idxPath = path.join(vdir, 'index.json');
      if (!isFile(idxPath)) {
        if (detailNames.length) err('vindex', 'vindex-index-missing', 'vindex 有 ' + detailNames.length + ' 个明细分片但缺 index.json（下次 listVindex 会尝试自愈写盘）', 'index.json');
      } else {
        const ir = readJsonLoose(idxPath);
        if (!ir.ok) err('vindex', 'vindex-index-invalid', 'vindex/index.json 解析失败：' + ir.error, 'index.json');
        else if (!ir.value || !Array.isArray(ir.value.entries)) err('vindex', 'vindex-index-shape', 'vindex/index.json 缺 entries 数组', 'index.json');
        else {
          const seen = new Set();
          const list = ir.value.entries;
          counts.vindex.entries = list.length;
          for (let i = 0; i < list.length; i++) {
            const e = list[i];
            if (!e || typeof e !== 'object') { err('vindex', 'vindex-entry-shape', 'index.entries[' + i + '] 不是对象', 'index.json'); continue; }
            const id = String(e.id == null ? '' : e.id);
            if (!/^v[A-Za-z0-9]{1,20}$/.test(id)) err('vindex', 'vindex-bad-id', 'index.entries[' + i + '] id 非法：' + JSON.stringify(e.id), 'index.json');
            if (seen.has(id)) err('vindex', 'vindex-duplicate-id', 'index.json 里 id 重复：' + id, 'index.json');
            seen.add(id);
            if (e.sha256 != null && !/^[0-9a-f]{64}$/.test(String(e.sha256))) warn('vindex', 'vindex-bad-sha256', '索引 ' + id + ' 的 sha256 格式不对', 'index.json');
            if (e.file && typeof e.file === 'string') { try { if (!fs.existsSync(e.file)) counts.vindex.sourceMissing += 1; } catch { counts.vindex.sourceMissing += 1; } }
            if (!id) continue;
            const df = path.join(vdir, id + '.json');
            if (!isFile(df)) { counts.vindex.missingDetails += 1; err('vindex', 'vindex-missing-detail', '索引 ' + id + ' 在 index.json 里，但缺明细分片 ' + id + '.json', id + '.json'); continue; }
            const dr = readJsonLoose(df);
            if (!dr.ok) { err('vindex', 'invalid-json', 'vindex 明细 ' + id + '.json 解析失败：' + dr.error, id + '.json'); continue; }
            const d = dr.value;
            if (!d || typeof d !== 'object' || Array.isArray(d)) { err('vindex', 'vindex-detail-shape', 'vindex 明细 ' + id + '.json 顶层不是对象', id + '.json'); continue; }
            if (d.id !== id) err('vindex', 'vindex-id-mismatch', 'vindex 明细 ' + id + '.json 内部 id=' + JSON.stringify(d.id) + ' 与文件名不一致', id + '.json');
            if (!Array.isArray(d.frames)) err('vindex', 'vindex-frames-missing', 'vindex 明细 ' + id + '.json 缺 frames 数组', id + '.json');
            else if (typeof e.frames === 'number' && d.frames.length !== e.frames) warn('vindex', 'vindex-frame-count-mismatch', '索引 ' + id + ' 摘要 frames=' + e.frames + ' 但明细有 ' + d.frames.length + ' 帧', id + '.json');
          }
          for (const n of detailNames) {
            const id = n.slice(0, -5);
            if (!seen.has(id)) { counts.vindex.orphanDetails += 1; warn('vindex', 'vindex-orphan-detail', 'vindex 明细分片 ' + n + ' 不在 index.json 里（孤儿分片）', n); }
          }
        }
      }
      if (counts.vindex.sourceMissing > 0) notice('vindex', 'vindex-source-missing', counts.vindex.sourceMissing + ' 条索引的源片路径当前不可达（帧级匹配仍可用，仅文件级 SHA-256 需源片在场）');
    }
  }

  /* ---- images ---- */
  if (want('images')) {
    const f = path.join(stateDir, 'images.json');
    if (isFile(f)) {
      const r = readJsonLoose(f);
      if (!r.ok) err('images', 'invalid-json', 'images.json 解析失败：' + r.error, 'images.json');
      else if (!Array.isArray(r.value)) err('images', 'images-shape', 'images.json 顶层不是数组', 'images.json');
      else {
        const seen = new Set();
        for (let i = 0; i < r.value.length; i++) {
          const rec = r.value[i];
          counts.images.records += 1;
          if (!rec || typeof rec !== 'object') { warn('images', 'images-record-shape', 'images.json 第 ' + (i + 1) + ' 条不是对象', 'images.json'); continue; }
          if (rec.id != null) { if (seen.has(String(rec.id))) warn('images', 'images-duplicate-id', 'images.json 里 id 重复：' + rec.id, 'images.json'); seen.add(String(rec.id)); }
          if (typeof rec.path === 'string' && rec.path) { try { if (!fs.existsSync(rec.path)) counts.images.sourceMissing += 1; } catch { counts.images.sourceMissing += 1; } }
        }
        if (counts.images.sourceMissing > 0) notice('images', 'images-source-missing', counts.images.sourceMissing + ' 条图片库记录的源图当前不可达');
      }
    }
  }

  /* ---- refs ---- */
  if (want('refs')) {
    const rdir = path.join(stateDir, 'refs');
    if (isDir(rdir)) {
      const seen = new Set();
      for (const e of listDir(rdir)) {
        if (!e.isFile()) continue;
        if (isTmpName(e.name)) { warn('refs', 'leftover-tmp', 'refs 残留临时文件：' + e.name, e.name); continue; }
        if (!e.name.endsWith('.json')) { notice('refs', 'refs-non-json', 'refs 目录内有非 JSON 文件：' + e.name, e.name); continue; }
        counts.refs.total += 1;
        const r = readJsonLoose(path.join(rdir, e.name));
        if (!r.ok) { err('refs', 'invalid-json', '参考库 ' + e.name + ' 解析失败：' + r.error, e.name); continue; }
        const v = r.value;
        if (!v || typeof v !== 'object' || Array.isArray(v)) { err('refs', 'ref-shape', '参考库 ' + e.name + ' 顶层不是对象', e.name); continue; }
        if (!v.id) warn('refs', 'ref-missing-id', '参考库 ' + e.name + ' 缺 id 字段', e.name);
        else if (seen.has(String(v.id))) warn('refs', 'ref-duplicate-id', '参考库 id 重复：' + v.id, e.name);
        if (v.id) seen.add(String(v.id));
        if (typeof v.sourcePath === 'string' && v.sourcePath) { try { if (!fs.existsSync(v.sourcePath)) counts.refs.sourceMissing += 1; } catch { counts.refs.sourceMissing += 1; } }
      }
      if (counts.refs.sourceMissing > 0) notice('refs', 'refs-source-missing', counts.refs.sourceMissing + ' 条参考库记录的源文件当前不可达');
    }
  }

  /* ---- jobs ---- */
  if (want('jobs')) {
    const jdir = path.join(stateDir, 'jobs');
    if (isDir(jdir)) {
      const now = Date.now();
      for (const e of listDir(jdir)) {
        if (!e.isFile()) continue;
        if (isTmpName(e.name)) { warn('jobs', 'leftover-tmp', 'jobs 残留临时文件：' + e.name, e.name); continue; }
        if (!e.name.endsWith('.json')) { notice('jobs', 'jobs-non-json', 'jobs 目录内有非 JSON 文件：' + e.name, e.name); continue; }
        counts.jobs.total += 1;
        const r = readJsonLoose(path.join(jdir, e.name));
        if (!r.ok) { err('jobs', 'invalid-json', '作业文件 ' + e.name + ' 解析失败：' + r.error, e.name); continue; }
        const j = r.value;
        if (!j || typeof j !== 'object' || Array.isArray(j)) { err('jobs', 'job-shape', '作业文件 ' + e.name + ' 顶层不是对象', e.name); continue; }
        const fid = e.name.slice(0, -5);
        if (j.id != null && String(j.id) !== fid) warn('jobs', 'job-id-mismatch', '作业 ' + e.name + ' 内部 id=' + JSON.stringify(j.id) + ' 与文件名不一致', e.name);
        const stt = String(j.status || '');
        const age = now - r.mtimeMs;
        if (stt === 'running') {
          counts.jobs.running += 1;
          if (age > JOB_STALE_MS) {
            counts.jobs.runningStale += 1;
            warn('jobs', 'job-stale-running', '作业 ' + fid + ' 状态 running 但 ' + Math.round(age / 60000) + ' 分钟未更新（僵尸作业，会占并发名额）', e.name);
          }
        } else if (stt === 'done') counts.jobs.done += 1;
        else if (stt === 'error') counts.jobs.error += 1;
        else { counts.jobs.other += 1; warn('jobs', 'job-bad-status', '作业 ' + fid + ' 的 status=' + JSON.stringify(j.status) + ' 不在 running/done/error 内', e.name); }
        if (age > JOB_EXPIRED_MS) { counts.jobs.expired += 1; notice('jobs', 'job-expired', '作业 ' + fid + ' 已超过 24h（下次入队新作业时会被自动清理）', e.name); }
      }
    }
  }

  /* ---- trash ---- */
  if (want('trash')) {
    const tdir = path.join(stateDir, 'trash');
    if (isDir(tdir)) {
      for (const e of listDir(tdir)) {
        const p = path.join(tdir, e.name);
        const st = lstatSafe(p);
        if (!st) continue;
        if (st.isFile()) {
          if (isTmpName(e.name)) warn('trash', 'leftover-tmp', 'trash 残留临时文件：' + e.name, e.name);
          else warn('trash', 'trash-loose-entry', 'trash 根目录下有散落文件（不在任何批次目录里）：' + e.name, e.name);
          continue;
        }
        if (!st.isDirectory()) continue;
        counts.trash.batches += 1;
        const inner = listDir(p);
        if (inner.length === 0) { warn('trash', 'trash-empty-batch', '回收区批次目录为空：' + e.name, e.name); continue; }
        for (const f of inner) {
          if (!f.isFile()) continue;
          counts.trash.files += 1;
          if (isTmpName(f.name)) warn('trash', 'leftover-tmp', 'trash 批次 ' + e.name + ' 残留临时文件：' + f.name, e.name + '/' + f.name);
          else if (f.name.endsWith('.json') && f.name.split('.').length === 2) {
            // 被删的项目主档：坏了的话 restore 之后才会发现，这里提前报
            const rr = readJsonLoose(path.join(p, f.name));
            if (!rr.ok) err('trash', 'invalid-json', '回收区 ' + e.name + '/' + f.name + ' 解析失败：' + rr.error, e.name + '/' + f.name);
          }
        }
      }
    }
  }

  return buildReport();

  function buildReport() {
    const verdict = errorCount > 0 ? 'FAIL' : (warnCount > 0 ? 'WARN' : 'PASS');
    return {
      ok: errorCount === 0,
      op: 'check', scope, stateDir, exists,
      verdict,
      errorCount, warnCount,
      issueCounts,
      issues,
      issuesTruncated: Object.values(issueCounts).reduce((a, b) => a + b, 0) > issues.length,
      notices,
      counts, stats,
      readOnly: true,
    };
  }
}

/* ============================================================ digest 可复现清单指纹 */

export function stateDigest(opts = {}) {
  const stateDir = resolveStateDir(opts);
  const scope = normalizeScope(opts.scope);
  const exists = isDir(stateDir);
  const areas = {};
  const entries = [];
  let truncated = false;
  const areaNames = scope === 'all' ? [...AUDIT_AREAS] : [scope];
  for (const area of areaNames) {
    if (area === 'images') {
      const p = path.join(stateDir, 'images.json');
      const st = lstatSafe(p);
      if (st && st.isFile()) {
        let sha = null, size = st.size;
        try { sha = sha256File(p); } catch { sha = 'ERR'; }
        const e = { path: 'images.json', size, sha256: sha };
        entries.push(e);
        areas.images = { exists: true, files: 1, bytes: size, digest: sha256Text(e.path + '\t' + e.size + '\t' + e.sha256) };
      } else areas.images = { exists: false, files: 0, bytes: 0, digest: null };
      continue;
    }
    const dir = path.join(stateDir, area);
    if (!isDir(dir)) { areas[area] = { exists: false, files: 0, bytes: 0, digest: null }; continue; }
    const w = walkFiles(dir);
    if (w.truncated) truncated = true;
    let bytes = 0; const rows = [];
    for (const f of w.files) {
      let sha = 'ERR';
      try { sha = sha256File(f.abs); } catch { /* 保持 ERR，便于报告看出读失败 */ }
      bytes += f.size;
      const rel = area + '/' + f.rel;
      rows.push(rel + '\t' + f.size + '\t' + sha);
      entries.push({ path: rel, size: f.size, sha256: sha });
    }
    areas[area] = { exists: true, files: w.files.length, bytes, digest: sha256Text(rows.join('\n')), ...(w.truncated ? { truncated: true } : {}) };
  }
  if (scope === 'all') {
    // 状态根目录下的散文件（不在任何分区目录里）也纳入整体指纹
    const knownDirs = new Set(AUDIT_AREAS);
    const rootRows = []; let rootBytes = 0;
    for (const e of listDir(stateDir)) {
      if (e.name === 'images.json' || knownDirs.has(e.name) || e.isDirectory()) continue;
      const p = path.join(stateDir, e.name);
      const st = lstatSafe(p);
      if (!st || !st.isFile()) continue;
      let sha = 'ERR'; try { sha = sha256File(p); } catch { /* keep ERR */ }
      rootBytes += st.size;
      rootRows.push(e.name + '\t' + st.size + '\t' + sha);
      entries.push({ path: e.name, size: st.size, sha256: sha });
    }
    if (rootRows.length) areas.root = { exists: true, files: rootRows.length, bytes: rootBytes, digest: sha256Text(rootRows.join('\n')) };
  }
  entries.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  const lines = entries.map((e) => e.path + '\t' + e.size + '\t' + e.sha256);
  const totalBytes = entries.reduce((a, e) => a + e.size, 0);
  const out = {
    ok: true, op: 'digest', scope, stateDir, exists,
    files: entries.length, bytes: totalBytes,
    digest: sha256Text(lines.join('\n')),
    areas, truncated, readOnly: true,
  };
  if (opts && opts.detail) out.entries = entries;
  return out;
}

/* ============================================================ 统一入口 + 文本渲染 */

export function auditState(opts = {}) {
  const op = String(opts.op || opts.action || 'check').trim().toLowerCase();
  const scope = normalizeScope(opts.scope);
  if (op === 'check' || op === 'audit' || op === 'verify') return checkState({ ...opts, scope });
  if (op === 'digest' || op === 'inventory' || op === 'hash') return stateDigest({ ...opts, scope });
  return { ok: false, op, scope, verdict: 'ERROR', error: '未知 op：' + op + '（可用 check / digest）', readOnly: true };
}

function fmtBytes(n) {
  n = Number(n) || 0;
  if (n < 1024) return n + ' B';
  if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB';
  if (n < 1024 * 1024 * 1024) return (n / 1024 / 1024).toFixed(2) + ' MB';
  return (n / 1024 / 1024 / 1024).toFixed(2) + ' GB';
}

export function renderAudit(r) {
  if (!r || typeof r !== 'object') return '审计没有返回结果。';
  if (r.verdict === 'ERROR' || (r.error && !r.digest && r.stats == null)) return '状态库审计：输入有误 —— ' + (r.error || '未知错误');
  const L = [];
  if (r.op === 'digest') {
    L.push('逆向复刻工坊 · 状态库清单指纹（只读）');
    L.push('状态目录：' + r.stateDir + '（scope=' + r.scope + '）');
    if (!r.exists) L.push('状态目录不存在：按空库计，files=0 bytes=0');
    L.push('SHA-256：' + r.digest);
    L.push('文件数：' + r.files + '　总字节：' + r.bytes + '（' + fmtBytes(r.bytes) + '）' + (r.truncated ? '　⚠ 触及遍历上限，指纹只覆盖已枚举部分' : ''));
    for (const k of Object.keys(r.areas || {})) {
      const a = r.areas[k];
      L.push('  - ' + k.padEnd(8) + ' files=' + a.files + ' bytes=' + a.bytes + ' digest=' + (a.digest || '—'));
    }
    if (Array.isArray(r.entries)) {
      L.push('—— 明细（' + r.entries.length + ' 条）——');
      for (const e of r.entries) L.push('  ' + e.sha256 + '  ' + String(e.size).padStart(9) + '  ' + e.path);
    }
    L.push('只读声明：本次 digest 未创建、修改或删除任何文件。');
    return L.join('\n');
  }
  const head = r.verdict === 'PASS' ? 'PASS' : (r.verdict === 'WARN' ? 'WARN（有警告，无错误）' : 'FAIL（发现损坏/不一致）');
  L.push('逆向复刻工坊 · 状态库只读审计（scope=' + r.scope + '）');
  L.push('状态目录：' + r.stateDir);
  L.push('结论：' + head + '　error=' + r.errorCount + ' warn=' + r.warnCount);
  L.push('—— 规模 ——');
  for (const k of Object.keys(r.stats.areas || {})) {
    const a = r.stats.areas[k];
    L.push('  ' + k.padEnd(9) + ' exists=' + (a.exists ? 'yes' : 'no') + ' files=' + a.files + ' bytes=' + a.bytes + (a.truncated ? ' (truncated)' : ''));
  }
  const c = r.counts || {};
  L.push('—— 计数 ——');
  if (c.projects) L.push('  projects: total=' + c.projects.total + ' valid=' + c.projects.valid + ' artifacts=' + c.projects.artifacts + ' orphans=' + c.projects.orphans);
  if (c.vindex) L.push('  vindex: entries=' + c.vindex.entries + ' details=' + c.vindex.details + ' orphanDetails=' + c.vindex.orphanDetails + ' missingDetails=' + c.vindex.missingDetails + ' sourceMissing=' + c.vindex.sourceMissing);
  if (c.images) L.push('  images: records=' + c.images.records + ' sourceMissing=' + c.images.sourceMissing);
  if (c.refs) L.push('  refs: total=' + c.refs.total + ' sourceMissing=' + c.refs.sourceMissing);
  if (c.jobs) L.push('  jobs: total=' + c.jobs.total + ' running=' + c.jobs.running + ' runningStale=' + c.jobs.runningStale + ' done=' + c.jobs.done + ' error=' + c.jobs.error + ' other=' + c.jobs.other + ' expired=' + c.jobs.expired);
  if (c.trash) L.push('  trash: batches=' + c.trash.batches + ' files=' + c.trash.files);
  if (Array.isArray(r.issues) && r.issues.length) {
    L.push('—— 发现（error ' + r.errorCount + ' / warn ' + r.warnCount + '）——');
    for (const it of r.issues) L.push('  [' + it.level + '] (' + it.area + '/' + it.code + ') ' + it.message);
    if (r.issuesTruncated) L.push('  … 其余 ' + (r.errorCount + r.warnCount - r.issues.length) + ' 条未逐条展开（计数仍完整）');
  } else {
    L.push('—— 发现 —— 无（0 error / 0 warn）');
  }
  if (Array.isArray(r.notices) && r.notices.length) {
    L.push('—— 提示（不计入判定）——');
    for (const n of r.notices.slice(0, 40)) L.push('  · (' + n.area + '/' + n.code + ') ' + n.message);
    if (r.notices.length > 40) L.push('  … 另有 ' + (r.notices.length - 40) + ' 条提示');
  }
  L.push('只读声明：本次审计未创建、修改或删除任何文件。');
  return L.join('\n');
}
