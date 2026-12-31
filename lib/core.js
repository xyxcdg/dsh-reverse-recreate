/**
 * 逆向复刻工坊 · 核心逻辑（纯 ESM，零依赖）
 *
 * 设计目标：给定任何「参考成品」(设计/剪辑/建模/文档/音乐…)，把它的
 *  宏观→中观→微观 三个层级、每个媒介专属的拆解维度，全部逆向成结构化档案，
 *  再据此生成 ①1:1 复刻规格  ②工程性生产方案（含团队角色→agent 任务 DAG）。
 *
 * 本文件不 import 任何 dsh 内部包，`node verify-core.mjs` 可独立跑全套断言。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { getSchema, normalizeMedium, MEDIUM_LIST, SCHEMAS } from './schemas.js';
import { detectAll, sliceMedium, installScript, MEDIA_ORDER } from './toolchain.js';
import { analyzeFile } from './analyze.js';
import { traceFile, enrollReference, listRefs, deleteRef, renderTrace } from './provenance.js';
import { frameScan, renderFrameScan, frameToTC } from './framescan.js';
import { identifyFile, renderIdentify, sourcesStatus } from './identify.js';
import { buildEDL, buildFfmpegRecipe, buildAEJSX, buildGradeSheet, buildRhythmSheet, renderRecipe } from './edl.js';
import { imageScan, renderImageScan, traceImage, renderImageTrace, enrollImage, listImages, hammingHex } from './image.js';
import { buildAEJSXFromScan, buildAESteps, buildPRRecipe, buildPSRecipe, renderAdobeRecipe } from './adobe.js';
import { audioScan, renderAudioScan } from './audio.js';
import { exportShotFrames, renderShotExport } from './shots.js';
import { matchVideo, matchImage, renderMatch } from './match.js';
import { styleProfile, renderStyleProfile, batchProbe, renderBatchProbe, kindOf } from './style.js';
import { enrollVideo as vindexEnroll, enrollDir as vindexEnrollDir, queryVideo as vindexQuery, listVindex, removeVindex, vindexStats, renderVindex, vindexDir, fileSha256 } from './vindex.js';
import { acrIdentify, acrStatus, acrConfig } from './acr.js';
import { auditState, renderAudit, stateDigest } from './audit.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(__dirname, '..');
export const STATE_DIR = path.join(ROOT, 'state');
export const PROJECT_DIR = path.join(STATE_DIR, 'projects');
export const LOG_DIR = path.join(STATE_DIR, 'logs');

function ensureDirs() {
  for (const d of [STATE_DIR, PROJECT_DIR, LOG_DIR]) {
    try { fs.mkdirSync(d, { recursive: true }); } catch { /* ignore */ }
  }
}

export function log(tag, msg) {
  try {
    ensureDirs();
    const day = new Date().toISOString().slice(0, 10);
    const line = `[${new Date().toISOString()}] [${tag}] ${msg}\n`;
    fs.appendFileSync(path.join(LOG_DIR, `plugin-${day}.log`), line);
  } catch { /* 日志失败绝不影响主流程 */ }
}

/* ---------------------------------------------------------------- 存储 */

function nowIso() { return new Date().toISOString(); }

function newId() {
  return 'p' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
}

function safeId(id) {
  const s = String(id == null ? '' : id).trim();
  if (!/^[A-Za-z0-9_-]{1,40}$/.test(s)) throw new Error('非法项目 id：' + s);
  return s;
}

function projectPath(id) { return path.join(PROJECT_DIR, safeId(id) + '.json'); }
function specPath(id) { return path.join(PROJECT_DIR, safeId(id) + '.spec.md'); }
function planPath(id) { return path.join(PROJECT_DIR, safeId(id) + '.plan.md'); }

function writeJsonAtomic(file, obj) {
  ensureDirs();
  const tmp = file + '.tmp-' + process.pid;
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2), 'utf8');
  fs.renameSync(tmp, file);
}

function writeTextAtomic(file, text) {
  ensureDirs();
  const tmp = file + '.tmp-' + process.pid;
  fs.writeFileSync(tmp, text, 'utf8');
  fs.renameSync(tmp, file);
}

function readProject(id) {
  const f = projectPath(id);
  if (!fs.existsSync(f)) throw new Error('项目不存在：' + id);
  return JSON.parse(fs.readFileSync(f, 'utf8'));
}

/* ---------------------------------------------------------------- 项目 */

export function newProject({ name, medium, reference, notes } = {}) {
  const nm = String(name || '').trim();
  if (!nm) throw new Error('缺少项目名 name');
  const med = normalizeMedium(medium);
  const schema = getSchema(med);
  const id = newId();
  const p = {
    id,
    name: nm,
    medium: med,
    mediumLabel: schema.label,
    reference: String(reference || '').trim(),
    notes: String(notes || '').trim(),
    status: 'draft',
    createdAt: nowIso(),
    updatedAt: nowIso(),
    intake: {},          // dimId -> { value, evidence, confidence, at }
    levels: {},          // levelId -> 备注
    files: { spec: null, plan: null },
  };
  writeJsonAtomic(projectPath(id), p);
  log('project-new', `${id} ${nm} (${med})`);
  return p;
}

export function listProjects() {
  ensureDirs();
  const out = [];
  for (const f of fs.readdirSync(PROJECT_DIR)) {
    if (!f.endsWith('.json')) continue;
    try {
      const p = JSON.parse(fs.readFileSync(path.join(PROJECT_DIR, f), 'utf8'));
      const c = completeness(p);
      out.push({
        id: p.id, name: p.name, medium: p.medium, mediumLabel: p.mediumLabel,
        status: p.status, completeness: c.score, filledCore: c.filled,
        totalCore: c.total, updatedAt: p.updatedAt,
        hasSpec: !!p.files.spec, hasPlan: !!p.files.plan,
      });
    } catch { /* 跳过坏文件 */ }
  }
  out.sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
  return out;
}

export function getProject(id) { return readProject(id); }

export function setProject(id, patch = {}) {
  const p = readProject(id);
  if (patch.name != null) p.name = String(patch.name);
  if (patch.notes != null) p.notes = String(patch.notes);
  if (patch.reference != null) p.reference = String(patch.reference);
  if (patch.status != null) p.status = String(patch.status);
  p.updatedAt = nowIso();
  writeJsonAtomic(projectPath(id), p);
  return p;
}

/* ---------------------------------------------------------------- 打分 */

// 置信度权重：人工实测/引用为满权，自动启发式为部分权，推测为低权。
// 这样「自动写回」不会把完整度虚报成 100%，人填与机器猜在分数上可区分。
const CONF_WEIGHT = {
  stated: 1.0, exact: 1.0, high: 1.0,
  medium: 0.75,
  guess: 0.35, low: 0.35, 推测: 0.35,
};

function confWeight(conf) {
  if (conf == null) return 1.0; // 老记录缺字段视作人工陈述
  const w = CONF_WEIGHT[String(conf).trim().toLowerCase()];
  return w == null ? 1.0 : w;
}

export function completeness(p) {
  const schema = getSchema(p.medium);
  const core = schema.dimensions.filter((d) => d.core);
  let filled = 0;
  let weightSum = 0;
  const missing = [];
  for (const d of core) {
    const rec = p.intake && p.intake[d.id];
    const val = rec && String(rec.value == null ? '' : rec.value).trim();
    if (val) {
      filled += 1;
      weightSum += confWeight(rec.confidence);
    } else {
      missing.push({ id: d.id, name: d.name });
    }
  }
  const total = core.length || 1;
  const frac = weightSum / total;
  return {
    score: Math.round(frac * 100),
    filled,
    total,
    weighted: Math.round(frac * 1000) / 1000,
    missing,
  };
}

/* ---------------------------------------------------------------- 记录 */

function coerceVal(v) {
  if (v == null) return null;
  if (typeof v === 'string') return { value: v, evidence: '', confidence: 'stated' };
  if (typeof v === 'object') {
    return {
      value: v.value == null ? '' : String(v.value),
      evidence: v.evidence == null ? '' : String(v.evidence),
      confidence: v.confidence == null ? 'stated' : String(v.confidence),
    };
  }
  return { value: String(v), evidence: '', confidence: 'stated' };
}

/**
 * 把一次逆向拆解的结构化结果写入项目档案。
 * values: { dimId: string | {value,evidence,confidence} }
 */
export function recordValues(id, values, opts = {}) {
  const p = readProject(id);
  const schema = getSchema(p.medium);
  const valid = new Set(schema.dimensions.map((d) => d.id));
  const filled = [];
  const unknown = [];
  const skipped = [];
  let n = 0;
  for (const k of Object.keys(values || {})) {
    if (!valid.has(k)) { unknown.push(k); continue; }
    const rec = coerceVal(values[k]);
    if (!rec) continue;
    if (!String(rec.value).trim() && !rec.evidence) continue;
    // 覆盖保护：已有「人工陈述/实测」值不被更低置信度的写入静默顶掉。
    const prev = p.intake && p.intake[k];
    const prevVal = prev && String(prev.value == null ? '' : prev.value).trim();
    if (prevVal && !opts.force) {
      const prevW = confWeight(prev.confidence);
      const newW = confWeight(rec.confidence);
      if (prevW >= 1.0 && newW < prevW) {
        skipped.push({ id: k, reason: 'existing-human-value', confidence: prev.confidence });
        continue;
      }
    }
    p.intake[k] = { ...rec, at: nowIso() };
    filled.push(k);
    n += 1;
  }
  // levels 备注（可选）
  if (opts && opts.levels && typeof opts.levels === 'object') {
    for (const lk of Object.keys(opts.levels)) {
      if (schema.levels.some((l) => l.id === lk)) p.levels[lk] = String(opts.levels[lk]);
    }
  }
  const c = completeness(p);
  p.status = c.score >= 100 ? 'intake-complete' : (c.score > 0 ? 'analyzing' : 'draft');
  p.updatedAt = nowIso();
  writeJsonAtomic(projectPath(id), p);
  log('record', `${id} +${n} dims -> ${c.score}%${skipped.length ? ` (跳过 ${skipped.length} 人工值)` : ''}`);
  return { project: p, completeness: c, recorded: filled, unknown, skipped };
}

/* ------------------------------------------------------------ 删除（可恢复） */

const TRASH_DIR = path.join(STATE_DIR, 'trash');

/**
 * 删除项目 → 移到 state/trash/<时间戳>/ 而不是物理删除（可恢复）。
 * 同时把该项目的规格/方案/复刻产物一起搬过去。
 */
export function deleteProject(id) {
  const p = readProject(id);
  const sid = safeId(id);
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const dest = path.join(TRASH_DIR, stamp);
  try { fs.mkdirSync(dest, { recursive: true }); } catch { /* ignore */ }
  const moved = [];
  const cands = [
    projectPath(sid),
    specPath(sid),
    planPath(sid),
    path.join(PROJECT_DIR, sid + '.edl'),
    path.join(PROJECT_DIR, sid + '.recipe.md'),
    path.join(PROJECT_DIR, sid + '.framescan.json'),
    path.join(PROJECT_DIR, sid + '.identify.json'),
  ];
  for (const f of cands) {
    if (!fs.existsSync(f)) continue;
    try {
      fs.renameSync(f, path.join(dest, path.basename(f)));
      moved.push(path.basename(f));
    } catch (e) { log('delete-project', `移动失败 ${f}: ${(e && e.message) || e}`); }
  }
  log('delete-project', `${sid} (${p.name}) -> ${dest}`);
  return { ok: true, id: sid, name: p.name, trashBatch: stamp, trashDir: dest, moved };
}

/** 列出回收区批次 */
export function listTrash() {
  let names = [];
  try { names = fs.readdirSync(TRASH_DIR); } catch { return []; }
  const out = [];
  for (const n of names) {
    const dir = path.join(TRASH_DIR, n);
    try {
      const st = fs.statSync(dir);
      if (!st.isDirectory()) continue;
      const files = fs.readdirSync(dir);
      out.push({ batch: n, at: st.mtime.toISOString(), files: files.length, names: files.slice(0, 20) });
    } catch { /* ignore */ }
  }
  return out.sort((a, b) => (a.batch < b.batch ? 1 : -1));
}

/** 从回收区恢复一个批次 */
export function restoreTrash(batch) {
  const b = String(batch || '').replace(/[^0-9A-Za-z_-]/g, '');
  if (!b) throw new Error('缺少批次名');
  const dir = path.join(TRASH_DIR, b);
  if (!fs.existsSync(dir)) throw new Error('回收批次不存在：' + b);
  const restored = [];
  for (const f of fs.readdirSync(dir)) {
    try {
      fs.renameSync(path.join(dir, f), path.join(PROJECT_DIR, f));
      restored.push(f);
    } catch (e) { log('restore', `恢复失败 ${f}: ${(e && e.message) || e}`); }
  }
  try { fs.rmdirSync(dir); } catch { /* 非空就留着 */ }
  log('restore', `${b} -> ${restored.length} files`);
  return { ok: true, batch: b, restored };
}

/** 删除单条维度记录（用户可逐条撤销自动写入） */
export function deleteRecord(id, dimId) {
  const p = readProject(id);
  const k = String(dimId || '');
  if (!k) throw new Error('缺少维度 id');
  if (!p.intake || !p.intake[k]) return { ok: false, note: '该维度没有记录：' + k, project: p, completeness: completeness(p) };
  delete p.intake[k];
  const c = completeness(p);
  p.status = c.score >= 100 ? 'intake-complete' : (c.score > 0 ? 'analyzing' : 'draft');
  p.updatedAt = nowIso();
  writeJsonAtomic(projectPath(id), p);
  log('delete-record', `${id} -${k} -> ${c.score}%`);
  return { ok: true, deleted: k, project: p, completeness: c };
}

/* ---------------------------------------------------------------- 规格生成 */

function fmtVal(rec) {
  if (!rec) return '—';
  const v = String(rec.value == null ? '' : rec.value).trim();
  const ev = rec.evidence ? `（依据：${rec.evidence}）` : '';
  const cf = rec.confidence && rec.confidence !== 'stated' ? ` [${rec.confidence}]` : '';
  return (v || '（待补）') + ev + cf;
}

export function generateSpec(id) {
  const p = readProject(id);
  const schema = getSchema(p.medium);
  const c = completeness(p);
  const L = [];
  L.push(`# ${p.name} · 1:1 复刻规格`);
  L.push('');
  L.push(`- 媒介：${schema.label}（${p.medium}）`);
  L.push(`- 参考来源：${p.reference || '（未填写）'}`);
  L.push(`- 完整度：${c.score}%（核心维度 ${c.filled}/${c.total}）`);
  L.push(`- 生成时间：${nowIso()}`);
  if (p.notes) L.push(`- 备注：${p.notes}`);
  L.push('');
  L.push('> 本规格按「宏观→中观→微观」逐维度逆向，每维给出 提取值 / 依据 / 置信度 与复刻提示。');
  L.push('');

  for (const lv of schema.levels) {
    L.push(`## ${lv.name}`);
    L.push(`_目标：${lv.goal}_`);
    if (p.levels[lv.id]) L.push(`> 本层结论：${p.levels[lv.id]}`);
    L.push('');
    // 该层相关维度：按维度出现顺序划入层级（前 1/3 macro，中 1/3 meso，后 1/3 micro）
    L.push('');
  }

  // 维度表（不强行按层拆分，逐维度列全，避免信息错配）
  L.push('## 一、全方位逆向结论（逐维度）');
  L.push('');
  L.push('| 维度 | 提取值 | 复刻提示 | 核心 |');
  L.push('|---|---|---|---|');
  for (const d of schema.dimensions) {
    const rec = p.intake[d.id];
    L.push(`| ${d.name} | ${fmtVal(rec).replace(/\|/g, '\\|')} | ${d.guide} | ${d.core ? '★' : ''} |`);
  }
  L.push('');

  L.push('## 二、1:1 复刻规格（按维度）');
  L.push('');
  for (const d of schema.dimensions) {
    const rec = p.intake[d.id];
    L.push(`### ${d.name}${d.core ? ' ★' : ''}`);
    L.push(`- 提取值：${fmtVal(rec)}`);
    L.push(`- 复刻要点：${d.guide}`);
    L.push(`- 取数/工具：${d.tool || '—'}`);
    if (rec && rec.evidence) L.push(`- 依据：${rec.evidence}`);
    L.push('');
  }

  if (c.missing.length) {
    L.push('## 三、待补项（影响 1:1 还原度）');
    L.push('');
    for (const m of c.missing) L.push(`- [ ] ${m.name}（${m.id}）`);
    L.push('');
  }

  L.push('## 四、验收判据');
  L.push('');
  L.push('1. 每个 ★ 核心维度都能在复刻成品中找到对应且数值/风格与参考一致；');
  L.push('2. 非核心维度允许合理近似，但不能与参考的整体调性冲突；');
  L.push('3. 复刻成品与参考做并排/叠加比对，逐维度打勾；');
  L.push(`4. 复刻完成后回填置信度低的项（当前 ${lowConfCount(p)} 项），消除不确定性。`);
  L.push('');

  const md = L.join('\n');
  writeTextAtomic(specPath(id), md);
  p.files.spec = specPath(id);
  if (p.status === 'intake-complete' || p.status === 'draft' || p.status === 'analyzing') p.status = 'spec-ready';
  p.updatedAt = nowIso();
  writeJsonAtomic(projectPath(id), p);
  log('spec', `${id} -> ${specPath(id)}`);
  return { project: p, path: specPath(id), markdown: md, completeness: c };
}

function lowConfCount(p) {
  let n = 0;
  for (const k of Object.keys(p.intake || {})) {
    const c = p.intake[k] && p.intake[k].confidence;
    if (c && (c === 'low' || c === 'guess' || c === '推测')) n += 1;
  }
  return n;
}

/* ---------------------------------------------------------------- 方案生成 */

function ownerOf(schema, dimId) {
  for (const r of schema.roles) {
    if (Array.isArray(r.owns) && r.owns.includes(dimId)) return r;
  }
  return null;
}

/**
 * 构建团队角色→agent 任务 DAG。
 * 阶段：P1 侦察取数 → P2 逐维建档 → P3 逐维复刻 → P4 组装验收
 * 依赖：P2 依赖 P1；P3[dim] 依赖 P2[dim]；P4 依赖全部 P3。
 */
export function buildTaskGraph(schema) {
  const dims = schema.dimensions;
  const roles = schema.roles;
  const tasks = [];
  const push = (t) => { tasks.push(t); return t.id; };

  // P1 侦察取数
  push({ id: 'P1-probe', phase: 'P1', name: '对参考成品做技术取数与整体分析', owner: roles[0] ? roles[0].name : '主理', out: '技术规格 + 整体调性结论', deps: [] });

  // P2 逐维建档
  for (const d of dims) {
    const own = ownerOf(schema, d.id);
    push({
      id: 'P2-' + d.id, phase: 'P2', name: '逆向提取：' + d.name,
      owner: own ? own.name : '执行', out: '维度档案：' + d.name + '（值+依据+置信度）',
      deps: ['P1-probe'],
    });
  }
  // P3 逐维复刻
  for (const d of dims) {
    const own = ownerOf(schema, d.id);
    push({
      id: 'P3-' + d.id, phase: 'P3', name: '复刻制作：' + d.name,
      owner: own ? own.name : '执行', out: '复刻产物：' + d.name,
      deps: ['P2-' + d.id],
    });
  }
  // P4 组装验收
  const p3ids = dims.map((d) => 'P3-' + d.id);
  push({ id: 'P4-assemble', phase: 'P4', name: '组装全部部件为成品', owner: roles[0] ? roles[0].name : '主理', out: '完整复刻成品 v1', deps: p3ids });
  push({ id: 'P4-verify', phase: 'P4', name: '逐维度比对验收并出差异报告', owner: '质检', out: '验收报告 + 差异清单', deps: ['P4-assemble'] });

  const phases = [
    { id: 'P1', title: '侦察取数' },
    { id: 'P2', title: '逐维建档（全方位逆向）' },
    { id: 'P3', title: '逐维复刻制作' },
    { id: 'P4', title: '组装验收' },
  ];
  return { tasks, phases, roles };
}

// 拓扑排序（稳定，按插入顺序）
function topoOrder(tasks) {
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const indeg = new Map(tasks.map((t) => [t.id, 0]));
  const adj = new Map(tasks.map((t) => [t.id, []]));
  for (const t of tasks) {
    for (const d of t.deps) {
      if (!byId.has(d)) continue;
      adj.get(d).push(t.id);
      indeg.set(t.id, indeg.get(t.id) + 1);
    }
  }
  const q = tasks.filter((t) => indeg.get(t.id) === 0).map((t) => t.id);
  const order = [];
  while (q.length) {
    const id = q.shift();
    order.push(id);
    for (const nx of adj.get(id) || []) {
      indeg.set(nx, indeg.get(nx) - 1);
      if (indeg.get(nx) === 0) q.push(nx);
    }
  }
  // 兜底：若存在环（不应发生），追加未排序项
  for (const t of tasks) if (!order.includes(t.id)) order.push(t.id);
  return order;
}

export function generatePlan(id) {
  const p = readProject(id);
  const schema = getSchema(p.medium);
  const c = completeness(p);
  const g = buildTaskGraph(schema);
  const order = topoOrder(g.tasks);
  const byId = new Map(g.tasks.map((t) => [t.id, t]));

  const L = [];
  L.push(`# ${p.name} · 工程性生产方案`);
  L.push('');
  L.push(`- 媒介：${schema.label}（${p.medium}）`);
  L.push(`- 参考来源：${p.reference || '（未填写）'}`);
  L.push(`- 规格完整度：${c.score}%（核心 ${c.filled}/${c.total}）`);
  L.push(`- 任务总数：${g.tasks.length}（单 agent 可按下方拓扑序独立执行）`);
  L.push(`- 生成时间：${nowIso()}`);
  L.push('');
  L.push('> 本方案把「人类团队分工」拆成 agent 可独立执行的任务 DAG：先逆向建档、再逐维复刻、最后组装验收。一个 agent 从头执行到底即可完成成品。');
  L.push('');

  // 一、交付物
  L.push('## 一、目标与交付物');
  L.push('');
  L.push(`- 目标：从零 1:1 复刻《${p.name}》并达到工程级质量，参考完整度 ${c.score}% 的规格档案；`);
  L.push(`- 交付物：复刻成品 + 逐维度验收报告 + 差异清单；`);
  L.push(`- 验收基线：见 project ${p.id} 的 1:1 复刻规格（${p.files.spec || '尚未生成'}）。`);
  L.push('');

  // 二、分工矩阵
  L.push('## 二、团队角色 → agent 任务（分工矩阵）');
  L.push('');
  L.push('| 角色 | 负责维度 | 关注点 | agent 执行任务 |');
  L.push('|---|---|---|---|');
  for (const r of schema.roles) {
    const dims = schema.dimensions.filter((d) => Array.isArray(r.owns) && r.owns.includes(d.id)).map((d) => d.name);
    L.push(`| ${r.name} | ${dims.join('、') || '—'} | ${r.watch} | ${r.agentTask} |`);
  }
  L.push('');

  // 三、工具链
  L.push('## 三、复刻工具链');
  L.push('');
  for (const t of schema.toolchain) L.push(`- **${t.name}**：${t.how}`);
  L.push('');

  // 四、任务 DAG
  L.push('## 四、阶段与任务 DAG');
  L.push('');
  for (const ph of g.phases) {
    const ts = g.tasks.filter((t) => t.phase === ph.id);
    L.push(`### ${ph.id} ${ph.title}（${ts.length} 个任务）`);
    for (const t of ts) {
      const dep = t.deps.length ? ` ⟸ 依赖：${t.deps.join(', ')}` : '';
      L.push(`- **${t.id}** ${t.name} ｜ 负责人：${t.owner} ｜ 产出：${t.out}${dep}`);
    }
    L.push('');
  }

  // 五、单 agent 执行序
  L.push('## 五、单 agent 执行序（拓扑排序，顺序执行即可）');
  L.push('');
  order.forEach((tid, i) => {
    const t = byId.get(tid);
    L.push(`${i + 1}. [${t.id}] ${t.name} → ${t.out}`);
  });
  L.push('');

  // 六、里程碑与验收
  L.push('## 六、里程碑与验收');
  L.push('');
  L.push('1. 里程碑 M1：完成 P1 技术取数 + 全部 P2 维度建档（档案完整度应达 100%）；');
  L.push('2. 里程碑 M2：完成全部 P3 逐维复刻，各维度产物与规格对齐；');
  L.push('3. 里程碑 M3：P4 组装 + 逐维比对验收，差异清单清零或标注可接受近似；');
  L.push('4. 最终验收：复刻成品与参考并排比对，★ 核心维度全部一致。');
  L.push('');
  if (c.missing.length) {
    L.push('> 注意：当前仍有待补核心维度，须先补全再进入 P3：');
    for (const m of c.missing) L.push(`> - ${m.name}（${m.id}）`);
    L.push('');
  }

  const md = L.join('\n');
  writeTextAtomic(planPath(id), md);
  p.files.plan = planPath(id);
  p.status = 'planned';
  p.updatedAt = nowIso();
  writeJsonAtomic(projectPath(id), p);
  log('plan', `${id} -> ${planPath(id)} (${g.tasks.length} tasks)`);
  return { project: p, path: planPath(id), markdown: md, taskCount: g.tasks.length, order };
}

/* ---------------------------------------------------------------- 取数 probe */

function extOf(file) {
  const m = /\.([A-Za-z0-9]+)$/.exec(String(file));
  return m ? m[1].toLowerCase() : '';
}

function whichFfprobe() {
  // 优先 PATH 上的 ffprobe；没有就尝试常见位置
  const cands = ['ffprobe', 'ffprobe.exe'];
  for (const c of cands) {
    try {
      const r = spawnSync(c, ['-version'], { timeout: 4000, windowsHide: true });
      if (r && r.status === 0) return c;
    } catch { /* next */ }
  }
  return null;
}

/**
 * 对参考文件做技术取数（ffprobe）。返回结构化 facts。
 * 不支持的类型返回 ok:false（而不是抛错）。
 */
export function probeFile(file, mediumHint) {
  const f = String(file || '').trim();
  if (!f) throw new Error('缺少 file 路径');
  if (!fs.existsSync(f)) return { ok: false, note: '文件不存在：' + f };
  const ext = extOf(f);
  const med = normalizeMedium(mediumHint || inferMedium(ext));

  const ff = whichFfprobe();
  if (!ff) {
    return { ok: false, medium: med, ext, note: '本机未找到 ffprobe（PATH/常见位置均无）。视频/音频/图片取数需要 ffmpeg 的 ffprobe。' };
  }
  try {
    const r = spawnSync(ff, ['-v', 'error', '-show_format', '-show_streams', '-of', 'json', f], {
      timeout: 20000, windowsHide: true, maxBuffer: 8 * 1024 * 1024,
    });
    if (!r || r.status !== 0) {
      return { ok: false, medium: med, ext, note: 'ffprobe 执行失败：' + String((r && r.stderr) || '').slice(0, 300) };
    }
    let j = {};
    try { j = JSON.parse(String(r.stdout || '{}')); } catch { j = {}; }
    const fmt = j.format || {};
    const v = (j.streams || []).find((s) => s.codec_type === 'video') || null;
    const a = (j.streams || []).find((s) => s.codec_type === 'audio') || null;
    const facts = {
      ok: true,
      medium: med,
      ext,
      file: f,
      sizeBytes: Number(fmt.size || 0),
      durationSec: Number(fmt.duration || (v && v.duration) || 0) || null,
      bitRate: Number(fmt.bit_rate || 0) || null,
      formatName: fmt.format_name || null,
      video: v ? {
        codec: v.codec_name, width: v.width, height: v.height,
        fps: v.avg_frame_rate || v.r_frame_rate, pixFmt: v.pix_fmt,
        aspect: (v.width && v.height) ? ratio(v.width, v.height) : null,
      } : null,
      audio: a ? {
        codec: a.codec_name, sampleRate: Number(a.sample_rate || 0),
        channels: a.channels, channelLayout: a.channel_layout,
      } : null,
    };
    if (med === 'music' && a) facts.loudnessHint = '用 ffmpeg loudnorm 进一步测 LUFS（本工具不内置）';
    return facts;
  } catch (e) {
    return { ok: false, medium: med, ext, note: String((e && e.message) || e) };
  }
}

/* ------------------------------------------------ 帧级取证 / 认源 落盘 */

export function saveFrameScan(project, scan) {
  if (!project) throw new Error('缺少 project');
  const out = path.join(PROJECT_DIR, safeId(project) + '.framescan.json');
  writeJsonAtomic(out, { at: nowIso(), scan });
  return out;
}

export function loadFrameScan(project) {
  const f = path.join(PROJECT_DIR, safeId(project) + '.framescan.json');
  if (!fs.existsSync(f)) return null;
  try { return JSON.parse(fs.readFileSync(f, 'utf8')).scan; } catch { return null; }
}

export function saveIdentify(project, identify) {
  if (!project) throw new Error('缺少 project');
  const out = path.join(PROJECT_DIR, safeId(project) + '.identify.json');
  writeJsonAtomic(out, { at: nowIso(), identify });
  return out;
}

export function loadIdentify(project) {
  const f = path.join(PROJECT_DIR, safeId(project) + '.identify.json');
  if (!fs.existsSync(f)) return null;
  try { return JSON.parse(fs.readFileSync(f, 'utf8')).identify; } catch { return null; }
}

function ratio(w, h) {
  const g = gcd(w, h);
  return `${w / g}:${h / g} (${w}×${h})`;
}
function gcd(a, b) { return b ? gcd(b, a % b) : a; }

function inferMedium(ext) {
  if (['mp4', 'mov', 'mkv', 'avi', 'webm', 'flv', 'm4v'].includes(ext)) return 'video';
  if (['mp3', 'wav', 'flac', 'aac', 'm4a', 'ogg', 'opus'].includes(ext)) return 'music';
  if (['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp', 'tif', 'tiff'].includes(ext)) return 'design';
  if (['docx', 'pdf', 'doc', 'txt', 'md'].includes(ext)) return 'document';
  if (['blend', 'glb', 'gltf', 'obj', 'fbx', 'stl'].includes(ext)) return 'model3d';
  return 'generic';
}

/* ---------------------------------------------------------------- 工具封装 */

const TEXT_OUTPUT = { schema: { type: 'string' }, render: (_a, v) => [{ type: 'text', text: String(v == null ? '' : v) }] };

function guarded(label, fn) {
  return async function (args) {
    try {
      const v = await fn(args || {});
      return String(v == null ? '' : v);
    } catch (e) {
      const msg = String((e && e.message) || e);
      log('tool-fail', `${label}: ${msg}`);
      return `【${label} 失败】${msg}`;
    }
  };
}

function truncate(s, n) {
  s = String(s || '');
  return s.length <= n ? s : s.slice(0, n) + `\n…（已截断，全文见文件）`;
}

/* ---- 工具 1: rr_schema ---- */
async function tSchema(args) {
  if (!args.medium && !args.list) {
    const lines = ['可用媒介与拆解维度数：', ''];
    for (const k of MEDIUM_LIST) {
      const s = SCHEMAS[k];
      lines.push(`- ${s.icon} ${k}（${s.label}）：${s.dimensions.length} 维 / ${s.roles.length} 角色 — ${s.summary}`);
    }
    lines.push('', '传 medium=具体媒介 查看该媒介的完整「全方位逆向清单」（层级/维度/取数方式/角色分工）。');
    return lines.join('\n');
  }
  const s = getSchema(args.medium);
  const L = [`${s.icon} ${s.label}（${s.id}）：${s.summary}`, '', '## 三个抽象层级'];
  for (const lv of s.levels) L.push(`- ${lv.name}：${lv.goal}`);
  L.push('', '## 拆解维度（★=核心，计入完整度）');
  for (const d of s.dimensions) {
    L.push(`- ${d.core ? '★' : '·'} ${d.id}｜${d.name}：${d.guide}　〔取数：${d.tool}〕`);
  }
  L.push('', '## 团队角色 → agent 任务');
  for (const r of s.roles) L.push(`- ${r.name}（关注：${r.watch}）：${r.agentTask}`);
  L.push('', '## 复刻工具链');
  for (const t of s.toolchain) L.push(`- ${t.name}：${t.how}`);
  return L.join('\n');
}

/* ---- 工具 2: rr_project ---- */
async function tProject(args) {
  const op = String(args.op || 'list').toLowerCase();
  if (op === 'new') {
    const p = newProject({ name: args.name, medium: args.medium, reference: args.reference, notes: args.notes });
    const s = getSchema(p.medium);
    const L = [`已创建项目 ${p.id}：${p.name}（${s.label}）`, '', '接下来用 rr_record 逐维度填入逆向结论，核心维度清单：'];
    for (const d of s.dimensions.filter((d) => d.core)) L.push(`- ${d.id}｜${d.name}：${d.guide}`);
    L.push('', '全部核心维度填完后用 rr_spec 生成 1:1 复刻规格，用 rr_plan 生成工程方案。');
    return L.join('\n');
  }
  if (op === 'list') {
    const list = listProjects();
    if (!list.length) return '还没有项目。用 rr_project op=new name=… medium=design|video|model3d|document|music 创建。';
    const L = [`共 ${list.length} 个项目（存储：${PROJECT_DIR}）：`, ''];
    for (const it of list) {
      L.push(`- ${it.id}｜${it.name}｜${it.mediumLabel}｜完整度 ${it.completeness}% (${it.filledCore}/${it.totalCore})｜${it.status}${it.hasSpec ? '｜有规格' : ''}${it.hasPlan ? '｜有方案' : ''}`);
    }
    return L.join('\n');
  }
  if (op === 'get') {
    const p = getProject(args.project || args.id);
    const s = getSchema(p.medium);
    const c = completeness(p);
    const L = [`项目 ${p.id}：${p.name}（${s.label}）`,
      `状态：${p.status}　完整度：${c.score}%（核心 ${c.filled}/${c.total}）`,
      `参考：${p.reference || '—'}${p.notes ? '　备注：' + p.notes : ''}`, '', '## 维度档案'];
    for (const d of s.dimensions) {
      const rec = p.intake[d.id];
      L.push(`- ${d.core ? '★' : '·'} ${d.name}：${rec ? fmtVal(rec) : '（待补）'}`);
    }
    if (c.missing.length) { L.push('', '## 待补核心维度'); for (const m of c.missing) L.push(`- ${m.name}（${m.id}）`); }
    if (p.files.spec) L.push('', `规格文件：${p.files.spec}`);
    if (p.files.plan) L.push(`方案文件：${p.files.plan}`);
    return L.join('\n');
  }
  if (op === 'set') {
    const p = setProject(args.project || args.id, { name: args.name, notes: args.notes, reference: args.reference, status: args.status });
    return `已更新项目 ${p.id}：name=${p.name} status=${p.status}`;
  }
  throw new Error('未知 op：' + op + '（可用 new/list/get/set）');
}

/* ---- 工具 3: rr_record ---- */
async function tRecord(args) {
  const values = args.values;
  if (!values || typeof values !== 'object') throw new Error('values 必须是对象：{ 维度id: 内容 }');
  const r = recordValues(args.project || args.id, values, { levels: args.levels });
  const p = r.project;
  const L = [`已写入项目 ${p.id}（${p.name}）：本次 +${r.recorded.length} 维 → 完整度 ${r.completeness.score}%（核心 ${r.completeness.filled}/${r.completeness.total}）`];
  if (r.recorded.length) L.push('本次记录：' + r.recorded.join('、'));
  if (r.unknown.length) L.push('⚠ 未知维度已忽略（不属于该媒介）：' + r.unknown.join('、'));
  if (r.completeness.missing.length) {
    L.push('', '仍缺核心维度：');
    for (const m of r.completeness.missing) L.push(`- ${m.name}（${m.id}）`);
  } else {
    L.push('', '✅ 核心维度已全部填写，可以 rr_spec 生成 1:1 复刻规格、rr_plan 生成工程方案。');
  }
  return L.join('\n');
}

/* ---- 工具 4: rr_spec ---- */
async function tSpec(args) {
  const r = generateSpec(args.project || args.id);
  return `已生成 1:1 复刻规格：${r.path}\n完整度 ${r.completeness.score}%（核心 ${r.completeness.filled}/${r.completeness.total}）\n\n----- 预览 -----\n` + truncate(r.markdown, 1800);
}

/* ---- 工具 5: rr_plan ---- */
async function tPlan(args) {
  const r = generatePlan(args.project || args.id);
  return `已生成工程性生产方案：${r.path}\n任务总数：${r.taskCount}（单 agent 可按拓扑序独立执行）\n\n----- 预览（前 35 行）-----\n` + truncate(r.markdown.split('\n').slice(0, 35).join('\n'), 2400);
}

/* ---- 工具 6: rr_probe ---- */
async function tProbe(args) {
  const facts = probeFile(args.file, args.medium);
  if (!facts.ok) return `取数未完成：${facts.note}`;
  const L = ['技术取数结果：'];
  L.push(`- 文件：${facts.file}`);
  L.push(`- 推断媒介：${facts.medium}（扩展名 .${facts.ext}）`);
  L.push(`- 大小：${facts.sizeBytes} 字节`);
  if (facts.durationSec) L.push(`- 时长：${facts.durationSec.toFixed(3)} 秒`);
  if (facts.bitRate) L.push(`- 总码率：${Math.round(facts.bitRate / 1000)} kbps`);
  if (facts.formatName) L.push(`- 封装格式：${facts.formatName}`);
  if (facts.video) L.push(`- 视频：${facts.video.codec} ${facts.video.width}×${facts.video.height} 比例 ${facts.video.aspect} fps=${facts.video.fps} pix=${facts.video.pixFmt}`);
  if (facts.audio) L.push(`- 音频：${facts.audio.codec} ${facts.audio.sampleRate}Hz ${facts.audio.channels}ch(${facts.audio.channelLayout || ''})`);
  if (args.project) {
    // 自动把技术规格写进项目对应维度
    const p = getProject(args.project || args.id);
    const s = getSchema(p.medium);
    const techDim = s.dimensions.find((d) => d.id === 'spec') || s.dimensions.find((d) => d.id === 'page') || s.dimensions.find((d) => d.core);
    if (techDim) {
      const val = [
        facts.video ? `${facts.video.codec} ${facts.video.width}x${facts.video.height} ${facts.video.fps}fps` : '',
        facts.audio ? `${facts.audio.codec} ${facts.audio.sampleRate}Hz ${facts.audio.channels}ch` : '',
        facts.durationSec ? `${facts.durationSec.toFixed(2)}s` : '',
      ].filter(Boolean).join(' / ');
      const rr = recordValues(args.project, { [techDim.id]: { value: val, evidence: 'ffprobe', confidence: 'exact' } });
      L.push('', `已自动写入维度「${techDim.name}」→ 完整度 ${rr.completeness.score}%`);
    }
  }
  return L.join('\n');
}

/* ---- 工具 7: rr_doctor ---- */
async function tDoctor(args) {
  const report = await detectAll();
  const medium = args.medium ? normalizeMedium(args.medium) : null;

  const L = [];
  const badge = { READY: '✅ 就绪', DEGRADED: '🟡 降级可用', BLOCKED: '⛔ 阻塞' };
  L.push('逆向复刻工坊 · 工具链体检');
  L.push(`平台 ${report.platform}/${report.arch}　Python ${report.python ? (report.python.version || report.python.path) : '未检测到'}　工具 ${report.toolCount} 项`);
  L.push('');

  if (medium) {
    const m = report.media[medium];
    L.push(`【${medium}】${badge[m.status]}`);
    L.push(`必需工具 ${m.presentRequired}/${m.requiredTotal} 就绪`);
    if (m.missingRequired.length) L.push(`缺必需：${m.missingRequired.join(', ')}`);
    if (m.missingRecommended.length) L.push(`缺建议：${m.missingRecommended.join(', ')}`);
    L.push('');
    L.push('--- 该媒介相关工具 ---');
    for (const t of report.tools.filter((x) => x.media.includes(medium))) {
      const lv = t.level[medium];
      const mark = t.ok ? '✅' : (lv === 'required' ? '⛔' : lv === 'recommended' ? '🟡' : '⚪');
      L.push(`${mark} ${t.name} [${lv}] — ${t.ok ? (t.path || 'ok') : '缺失：' + t.provides}`);
    }
    L.push('');
    L.push('--- 一键安装命令（缺失的非可选工具）---');
    L.push(installScript(report, medium));
  } else {
    L.push('--- 六媒介就绪度 ---');
    for (const m of MEDIA_ORDER) {
      const s = report.media[m];
      L.push(`${badge[s.status]}  ${m.padEnd(9)}  必需 ${s.presentRequired}/${s.requiredTotal}` +
        (s.missingRequired.length ? `  缺：${s.missingRequired.join(',')}` : '') +
        (s.missingRecommended.length ? `  建议缺：${s.missingRecommended.join(',')}` : ''));
    }
    L.push('');
    L.push('--- 全部工具 ---');
    for (const t of report.tools) {
      L.push(`${t.ok ? '✅' : '⚪'} ${t.name.padEnd(22)} ${t.kind.padEnd(6)} ${t.ok ? (t.path || 'ok') : '—'}  ${t.provides}`);
    }
    L.push('');
    L.push('提示：传 medium 参数可只看某一媒介的缺失与一键安装命令。');
  }
  return L.join('\n');
}

/* ---- 工具 8: rr_analyze ---- */
async function tAnalyze(args) {
  const r = analyzeFile(args.file, { sample: args.sample });
  if (!r.ok) return `分析未完成：${r.note || '无法读取该文件'}`;

  const f = r.features || {};
  const c = r.classification || { verdict: '未识别', confidence: 0, scores: [], evidence: [] };
  const pct = (n) => (Math.round((n || 0) * 1000) / 10).toFixed(1);
  const base = String(r.file).split(/[\\/]/).pop();

  const L = [];
  L.push(`🎬 分析完成：${base}`);
  L.push(`判定：${c.verdict}（置信度 ${pct(c.confidence)}%）`);
  L.push('');

  // 关键特征
  L.push('—— 关键特征 ——');
  const kv = [];
  if (f.durationSec) kv.push(`时长 ${f.durationSec.toFixed(1)}s`);
  if (f.hasVideo) kv.push(`${f.width}×${f.height}${f.aspect ? ' ' + f.aspect : ''}`);
  if (f.cutCount != null) kv.push(`${f.cpm} 切/分`);
  if (f.medianShotSec != null) kv.push(`中位镜长 ${f.medianShotSec}s`);
  if (f.shortShotRatio != null) kv.push(`短镜占比 ${Math.round(f.shortShotRatio * 100)}%`);
  if (f.bpm) kv.push(`BPM≈${f.bpm}（置信 ${f.bpmConfidence}）`);
  if (kv.length) L.push(kv.join(' ｜ '));

  const kv2 = [];
  if (f.hasVideo) kv2.push(`编码 ${r.meta && r.meta.video ? r.meta.video.codec : '?'}　${r.meta && r.meta.video ? r.meta.video.fps : '?'}fps`);
  if (f.hasAudio) kv2.push(`音频 ${r.meta && r.meta.audio ? r.meta.audio.codec : '?'}`);
  if (f.saturation != null && f.saturation > 0) kv2.push(`饱和 ${f.saturation}`);
  if (f.brightness != null) kv2.push(`亮度 ${f.brightness}`);
  if (f.subtitleLikelihood != null) kv2.push(`字幕概率 ${f.subtitleLikelihood}`);
  if (f.letterbox != null) kv2.push(`黑边 ${f.letterbox ? '有' : '无'}`);
  if (kv2.length) L.push(kv2.join(' ｜ '));
  L.push('');

  // 判定依据
  if (c.evidence && c.evidence.length) {
    L.push('—— 判定依据 ——');
    for (const e of c.evidence) L.push(`- ${e}`);
    L.push('');
  }

  // 调色板
  if (f.palette && f.palette.length) {
    L.push('—— 调色板（画面抽样主色）——');
    L.push(f.palette.map((p) => `${p.hex} ${Math.round(p.ratio * 100)}%`).join(' ｜ '));
    L.push('');
  }

  // 候选
  if (c.scores && c.scores.length) {
    L.push('—— 候选（Top5）——');
    L.push(c.scores.slice(0, 5).map((s) => `${s.label || s.genre} ${s.score}`).join(' ｜ '));
    L.push('');
  }

  // 自动写回项目
  if (args.project) {
    try {
      const p = getProject(args.project);
      const s = getSchema(p.medium);
      const has = (id) => s.dimensions.some((d) => d.id === id);
      const cur = (id) => {
        const rec = p.intake && p.intake[id];
        return rec && String(rec.value == null ? '' : rec.value).trim();
      };
      const values = {};
      // 启发式自动判类：只写「还没有人填过」的维度，且一律标 guess（低权，不虚报完整度）。
      const put = (id, value) => {
        if (!has(id)) return;
        if (cur(id)) return; // 不覆盖已有值
        values[id] = { value, evidence: 'analyze.js 自动判类（启发式）', confidence: 'guess' };
      };
      put('structure', `${c.verdict}（置信 ${pct(c.confidence)}%）；${f.cutCount != null ? f.cutCount + '切点' : ''}/${f.durationSec ? f.durationSec.toFixed(1) + 's' : ''}`);
      if (f.cpm != null) put('pacing', `${f.cpm} 切/分；中位镜长 ${f.medianShotSec}s；短镜占比 ${Math.round((f.shortShotRatio || 0) * 100)}%`);
      if (f.palette && f.palette.length) put('colorgrade', '主色 ' + f.palette.slice(0, 3).map((x) => x.hex).join(' '));
      if (f.bpm) put('audio', `BPM≈${f.bpm}（置信 ${f.bpmConfidence}）；能量弧 ${f.energyArc}`);
      if (Object.keys(values).length) {
        const rr = recordValues(args.project, values);
        const sk = rr.skipped && rr.skipped.length ? `，跳过 ${rr.skipped.length} 个人工值` : '';
        L.push(`已自动写入 ${rr.recorded.length} 个维度（启发式，低置信）${sk} → 完整度 ${rr.completeness.score}%`);
      } else {
        L.push('（目标维度均已有值，未自动覆盖）');
      }
    } catch (e) {
      L.push(`（写回项目失败：${e && e.message ? e.message : e}）`);
    }
  }

  // 降级说明
  if (r.notes && r.notes.length) {
    L.push('');
    L.push('—— 降级说明 ——');
    for (const n of r.notes) L.push(`- ${n}`);
  }

  return L.join('\n');
}

/* ---- 工具 9: rr_trace（素材溯源） ---- */
async function tTrace(args) {
  const op = (args && args.op) || 'trace';
  if (op === 'trace') {
    if (!args.file) return '溯源需要 file（要识别的音频/视频文件绝对路径）。';
    const r = await traceFile(args.file, {
      maxSeconds: args.maxSeconds,
      online: args.online === undefined ? undefined : !!args.online,
      onlineUrl: args.onlineUrl,
    });
    return renderTrace(r);
  }
  if (op === 'enroll') {
    if (!args.file) return '建档需要 file（已确认出处的参考素材绝对路径）。';
    const r = enrollReference(args.file, {
      title: args.title, artist: args.artist, work: args.work,
      version: args.version, kind: args.kind, maxSeconds: args.maxSeconds,
    });
    if (!r.ok) return `建档失败：${r.note || '无法读取文件'}`;
    const rc = r.record || {};
    const cnt = rc.audio ? `${rc.audio.hashCount} 音频哈希` : rc.video ? `${rc.video.sceneCount} 视频场景` : '?';
    return `✅ 已建档：${rc.title || rc.work || r.id}\nid：${r.id}\n内容：${cnt}\n路径：${r.path}\n之后用 rr_trace op=trace 对同源片段即可自动定位作品与时间段。`;
  }
  if (op === 'list') {
    const refs = listRefs();
    if (!refs.length) return '参考库为空。用 rr_trace op=enroll file=<已确认出处的素材> title=<曲名/作品> 建档。';
    const L = [`参考库共 ${refs.length} 条：`];
    for (const r of refs) {
      const parts = [];
      if (r.audioHashes) parts.push(`${r.audioHashes} 音频哈希`);
      if (r.videoScenes) parts.push(`${r.videoScenes} 视频场景`);
      L.push(`· ${r.title}${r.artist ? ' — ' + r.artist : ''}${r.version ? '（' + r.version + '）' : ''}  [${r.id}]  ${parts.join('，') || '空'}`);
    }
    return L.join('\n');
  }
  if (op === 'delete') {
    if (!args.id) return '删除需要 id（先用 op=list 查 id）。';
    const r = deleteRef(args.id);
    return r.ok ? `已删除参考：${r.deleted}` : `删除失败：${r.note || '未知'}`;
  }
  return `未知操作 op=${op}（可选 trace / enroll / list / delete）。`;
}

/* ---- 工具 10: rr_deep（帧级深度取证） ---- */
async function tDeep(args) {
  if (!args.file) return '帧级取证需要 file（视频文件绝对路径）。';
  const r = frameScan(args.file, {
    sensitive: !!args.sensitive,
    maxCuts: args.maxCuts,
  });
  if (!r.ok) return `帧级取证未完成：${r.note}`;

  // 可选落盘（供 rr_edl 复用，避免重复扫）
  if (args.project) {
    try {
      const out = path.join(PROJECT_DIR, safeId(args.project) + '.framescan.json');
      writeJsonAtomic(out, { at: rowsIso(), scan: r });
      r.savedTo = out;
    } catch (e) { r.notes.push('落盘失败：' + ((e && e.message) || e)); }
  }
  return renderFrameScan(r, { maxShots: args.maxShots });
}

function rowsIso() { return new Date().toISOString(); }

/* ---- 工具 11: rr_identify（认源） ---- */
async function tIdentify(args) {
  const op = String(args.op || 'trace').toLowerCase();

  if (op === 'trace') {
    if (!args.file) return '认源需要 file（视频/音频文件绝对路径）。';
    // 有项目且已跑过帧级取证时，把切点借给认源层（用于混剪段落映射）
    let cuts = null;
    if (args.project) {
      try {
        const sc = loadFrameScan(args.project);
        if (sc && Array.isArray(sc.cuts)) {
          cuts = sc.cuts.map((c, i) => ({ sec: c.sec, shot: i + 1 }));
        }
      } catch { /* ignore */ }
    }
    const r = await identifyFile(args.file, {
      samples: args.samples,
      timeoutMs: args.timeoutMs,
      maxSeconds: args.maxSeconds,
      skipTraceMoe: !!args.skipAnime,
      skipLocal: !!args.skipLocal,
      skipOnline: !!args.skipOnline,
      onlineUrl: args.onlineUrl,
      skipVindex: !!args.skipVindex,
      skipAcr: !!args.skipAcr,
      maxDist: args.maxDist,
      vindexEntry: args.vindexEntry,
      acrHost: args.acrHost, acrKey: args.acrKey, acrSecret: args.acrSecret,
      cuts,
    });
    if (args.project && r.ok) {
      try {
        writeJsonAtomic(path.join(PROJECT_DIR, safeId(args.project) + '.identify.json'), { at: rowsIso(), identify: r });
        r.savedTo = path.join(PROJECT_DIR, safeId(args.project) + '.identify.json');
      } catch (e) { r.notes.push('落盘失败：' + ((e && e.message) || e)); }
    }
    return renderIdentify(r);
  }

  if (op === 'list') {
    const refs = listRefs();
    if (!refs.length) return '参考库为空。用 rr_identify op=enroll file=<已确认出处的素材> title=<作品名> 建档。';
    const L = [`参考库共 ${refs.length} 条：`];
    for (const r of refs) {
      const parts = [];
      if (r.audioHashes) parts.push(`${r.audioHashes} 音频哈希`);
      if (r.videoScenes) parts.push(`${r.videoScenes} 视频场景`);
      L.push(`· ${r.title}${r.artist ? ' — ' + r.artist : ''}${r.version ? '（' + r.version + '）' : ''}  [${r.id}]  ${parts.join('，') || '空'}`);
    }
    return L.join('\n');
  }

  if (op === 'sources') {
    const list = sourcesStatus({
      auddToken: args.auddToken, sauceKey: args.sauceKey, onlineUrl: args.onlineUrl,
      acrHost: args.acrHost, acrKey: args.acrKey, acrSecret: args.acrSecret,
    });
    const L = ['互联网识别源能力表（✅ 可用 / ⚪ 需自备 key）：'];
    for (const s of list) {
      L.push(`· ${s.id}　${s.ready ? '✅' : '⚪'}　覆盖 ${s.covers}　— ${s.note}`);
    }
    const cfg = acrConfig({});
    L.push('', '配置方式：环境变量 RR_ACR_HOST / RR_ACR_KEY / RR_ACR_SECRET（音乐识别）、RR_AUDD_TOKEN、RR_SAUCENAO_KEY、RR_TRACE_URL（自建代理），或在参数里直接传。');
    L.push(`ACRCloud 凭据来源：${cfg.source}${cfg.ready ? '' : '（未配置：只影响音乐识别，不影响视觉检索）'}`);
    L.push(`视觉索引目录：${vindexDir()}`);
    return L.join('\n');
  }

  if (op === 'enroll') {
    if (!args.file) return '建档需要 file（已确认出处的参考素材绝对路径）。';
    const r = enrollReference(args.file, {
      title: args.title, artist: args.artist, work: args.work,
      version: args.version, kind: args.kind, maxSeconds: args.maxSeconds,
    });
    if (!r.ok) return `建档失败：${r.note || '无法读取文件'}`;
    const rc = r.record || {};
    const cnt = rc.audio ? `${rc.audio.hashCount} 音频哈希` : rc.video ? `${rc.video.sceneCount} 视频场景` : '?';
    return `✅ 已建档：${rc.title || rc.work || r.id}\nid：${r.id}\n内容：${cnt}\n路径：${r.path}\n之后同源片段用 rr_identify op=trace 即可自动定位作品与时间区间。`;
  }

  if (op === 'delete') {
    if (!args.id) return '删除需要 id（先用 op=list 查 id）。';
    const r = deleteRef(args.id);
    return r.ok ? `已删除参考：${r.deleted}` : `删除失败：${r.note || '未知'}`;
  }

  return `未知操作 op=${op}（可选 trace / enroll / list / delete）。`;
}

/* ---- 工具 12: rr_edl（1:1 复刻产物） ---- */
async function tEdl(args) {
  let scan = null;
  const notes = [];

  // 优先读之前 rr_deep 落盘的结果；否则现场扫一次
  if (args.project) {
    try {
      const f = path.join(PROJECT_DIR, safeId(args.project) + '.framescan.json');
      if (fs.existsSync(f)) scan = JSON.parse(fs.readFileSync(f, 'utf8')).scan;
    } catch { /* 读不到就现场扫 */ }
  }
  if (!scan) {
    if (!args.file) return '需要 file（视频绝对路径）或先用 rr_deep project=<id> file=<视频> 落盘一份取证结果。';
    scan = frameScan(args.file, { sensitive: !!args.sensitive });
    if (!scan.ok) return `取证失败：${scan.note}`;
    notes.push('未找到已有取证，已现场重扫一次。');
  }

  const r = renderRecipe(scan, { title: args.title, compName: args.compName, out: args.out });

  // 落盘三件套
  const saved = [];
  if (args.project) {
    try {
      const sid = safeId(args.project);
      if (r.edl && r.edl.ok) { const f = path.join(PROJECT_DIR, sid + '.edl'); writeTextAtomic(f, r.edl.edl); saved.push(f); }
      if (r.ae && r.ae.ok) { const f = path.join(PROJECT_DIR, sid + '.ae.jsx'); writeTextAtomic(f, r.ae.jsx); saved.push(f); }
      const f2 = path.join(PROJECT_DIR, sid + '.recipe.md'); writeTextAtomic(f2, r.text); saved.push(f2);
      if (r.grade && r.grade.ok) { const f3 = path.join(PROJECT_DIR, sid + '.grade.json'); writeJsonAtomic(f3, r.grade); saved.push(f3); }
      if (r.rhythm && r.rhythm.ok) { const f4 = path.join(PROJECT_DIR, sid + '.rhythm.json'); writeJsonAtomic(f4, r.rhythm); saved.push(f4); }
    } catch (e) { notes.push('落盘失败：' + ((e && e.message) || e)); }
  }

  const L = [r.text];
  if (notes.length) L.push('', '—— 说明 ——', ...notes.map((n) => '- ' + n));
  if (saved.length) L.push('', '—— 已落盘 ——', ...saved.map((s) => '- ' + s));
  return L.join('\n');
}

/* ---- 工具 13: rr_delete（删除项目/记录，可恢复） ---- */
async function tDelete(args) {
  const op = String(args.op || 'project').toLowerCase();

  if (op === 'project') {
    if (!args.project) return '删除项目需要 project（项目 id）。';
    const r = deleteProject(args.project);
    return `✅ 已删除项目「${r.name}」（${r.id}）\n回收批次：${r.trashBatch}\n回收目录：${r.trashDir}\n迁移文件：${r.moved.join('、') || '（无）'}\n恢复：rr_delete op=restore batch=${r.trashBatch}`;
  }

  if (op === 'record') {
    if (!args.project) return '删除记录需要 project（项目 id）。';
    if (!args.dim) return '删除记录需要 dim（维度 id，见 rr_schema）。';
    const r = deleteRecord(args.project, args.dim);
    if (!r.ok) return `未删除：${r.note}`;
    return `✅ 已删除维度记录「${r.deleted}」→ 完整度 ${r.completeness.score}%（核心 ${r.completeness.filled}/${r.completeness.total}）`;
  }

  if (op === 'list-trash') {
    const list = listTrash();
    if (!list.length) return '回收区为空。';
    const L = [`回收区共 ${list.length} 批：`];
    for (const b of list) L.push(`· ${b.batch}　${b.files} 个文件　${b.at}`);
    L.push('', '恢复：rr_delete op=restore batch=<批次名>');
    return L.join('\n');
  }

  if (op === 'restore') {
    if (!args.batch) return '恢复需要 batch（批次名，见 op=list-trash）。';
    const r = restoreTrash(args.batch);
    return `✅ 已从 ${r.batch} 恢复 ${r.restored.length} 个文件：${r.restored.join('、')}`;
  }

  return `未知操作 op=${op}（可选 project / record / list-trash / restore）。`;
}

/* ---- 工具 14: rr_image（图片全方位取证 / 图片库溯源） ---- */
async function tImage(args) {
  const op = String(args.op || 'scan').toLowerCase();

  if (op === 'scan') {
    if (!args.file) return '图片取证需要 file（图片绝对路径）。';
    const r = imageScan(args.file, { size: args.size });
    if (args.project && r.ok) {
      try {
        const out = path.join(PROJECT_DIR, safeId(args.project) + '.image.json');
        writeJsonAtomic(out, { at: nowIso(), scan: r });
        r.savedTo = out;
      } catch (e) { r.notes.push('落盘失败：' + ((e && e.message) || e)); }
    }
    return renderImageScan(r);
  }

  if (op === 'trace') {
    if (!args.file) return '图片溯源需要 file。';
    return renderImageTrace(traceImage(args.file, { threshold: args.threshold }));
  }

  if (op === 'enroll') {
    if (!args.file) return '建图片档需要 file。';
    const r = enrollImage(args.file, { title: args.title, work: args.work, version: args.version, note: args.note });
    if (!r.ok) return `建图片档失败：${r.note || '未知'}`;
    return `✅ 已加入图片库：${r.record.title}\nid：${r.id}\npHash：${r.record.hashes.pHash}\n库文件：${r.path}`;
  }

  if (op === 'list') {
    const lib = listImages();
    if (!lib.length) return '图片库为空。用 rr_image op=enroll file=<图片> title=<名称> 建档。';
    const L = [`图片库共 ${lib.length} 条：`];
    for (const x of lib) L.push(`· ${x.title}${x.work ? '（' + x.work + '）' : ''}  [${x.id}]  ${x.width}×${x.height}  ${x.enrolledAt}`);
    return L.join('\n');
  }

  if (op === 'delete') {
    if (!args.id) return '删除需要 id（op=list 查）。';
    const lib = listImages();
    const idx = lib.findIndex((x) => x.id === args.id);
    if (idx < 0) return `图片库里没有 id=${args.id}`;
    const gone = lib.splice(idx, 1)[0];
    const f = imageLibPath();
    try { fs.writeFileSync(f, JSON.stringify(lib, null, 2), 'utf8'); } catch (e) { return '写入失败：' + ((e && e.message) || e); }
    return `✅ 已删除图片条目：${gone.title}（${gone.id}）`;
  }

  return `未知操作 op=${op}（可选 scan / trace / enroll / list / delete）。`;
}

function imageLibPath() { return path.join(STATE_DIR, 'images.json'); }

/* ---- 工具 15: rr_adobe（把取证结果变成 AE/PR/PS 可执行配方） ---- */
async function tAdobe(args) {
  const op = String(args.op || 'from-video').toLowerCase();

  if (op === 'from-video' || op === 'steps') {
    let scan = null;
    if (args.project) { try { scan = loadFrameScan(args.project); } catch { /* ignore */ } }
    if (!scan) {
      if (!args.file) return '需要 file（视频路径）或先用 rr_deep project=<id> file=<视频> 落盘取证结果。';
      scan = frameScan(args.file, { sensitive: !!args.sensitive });
      if (!scan.ok) return `取证失败：${scan.note}`;
    }
    const aeJsx = buildAEJSXFromScan(scan, { compName: args.compName, grade: args.grade !== false });
    const bundle = { aeJsx, aeSteps: buildAESteps(scan, { compName: args.compName }), pr: buildPRRecipe(scan, { seqName: args.seqName }) };

    const saved = [];
    if (args.project) {
      try {
        const sid = safeId(args.project);
        if (aeJsx.ok) { const f = path.join(PROJECT_DIR, sid + '.ae.jsx'); writeTextAtomic(f, aeJsx.jsx); saved.push(f); }
        const f2 = path.join(PROJECT_DIR, sid + '.adobe.json');
        writeJsonAtomic(f2, { at: nowIso(), aeSteps: bundle.aeSteps, pr: bundle.pr });
        saved.push(f2);
      } catch (e) { bundle.notes = ['落盘失败：' + ((e && e.message) || e)]; }
    }

    if (op === 'steps') {
      return JSON.stringify({ ae: bundle.aeSteps.steps, pr: bundle.pr.steps }, null, 2);
    }
    const text = renderAdobeRecipe(bundle);
    return saved.length ? text + '\n\n—— 已落盘 ——\n' + saved.map((s) => '- ' + s).join('\n') : text;
  }

  if (op === 'from-image') {
    if (!args.file) return '需要 file（图片路径）。';
    const sc = imageScan(args.file, { size: 256 });
    if (!sc.ok) return `图片取证失败：${sc.note}`;
    const ps = buildPSRecipe(sc);
    const bundle = { ps };
    const L = [renderImageScan(sc), '', renderAdobeRecipe(bundle)];
    if (args.project) {
      try {
        const f = path.join(PROJECT_DIR, safeId(args.project) + '.ps.json');
        writeJsonAtomic(f, { at: nowIso(), ps });
        L.push('', '—— 已落盘 ——', '- ' + f);
      } catch (e) { L.push('落盘失败：' + ((e && e.message) || e)); }
    }
    return L.join('\n');
  }

  if (op === 'jsx') {
    let scan = null;
    if (args.project) { try { scan = loadFrameScan(args.project); } catch { /* ignore */ } }
    if (!scan) {
      if (!args.file) return '需要 file 或 project（已落盘取证）。';
      scan = frameScan(args.file, {});
      if (!scan.ok) return `取证失败：${scan.note}`;
    }
    const r = buildAEJSXFromScan(scan, { compName: args.compName, grade: args.grade !== false });
    return r.ok ? r.jsx : ('生成失败：' + r.note);
  }

  return `未知操作 op=${op}（可选 from-video / steps / from-image / jsx）。`;
}

/* ---- 工具 16: rr_audio（音频全方位取证） ---- */
async function tAudio(args) {
  if (!args.file) return '音频取证需要 file（音视频文件绝对路径）。';
  // 若给了项目且已跑过帧级取证，把切点借去做卡点对齐
  let cuts = null;
  if (args.project) {
    try {
      const sc = loadFrameScan(args.project);
      if (sc && Array.isArray(sc.cuts) && sc.cuts.length) cuts = sc.cuts.map((c) => ({ ms: c.ms != null ? c.ms : Math.round((c.sec || 0) * 1000) }));
    } catch { /* ignore */ }
  }
  const r = audioScan(args.file, { maxSeconds: args.maxSeconds, cuts });
  if (args.project && r.ok) {
    try {
      const out = path.join(PROJECT_DIR, safeId(args.project) + '.audio.json');
      writeJsonAtomic(out, { at: nowIso(), audio: r });
      r.savedTo = out;
    } catch (e) { r.notes = (r.notes || []).concat('落盘失败：' + ((e && e.message) || e)); }
  }
  const text = renderAudioScan(r);
  return r.savedTo ? text + '\n\n—— 已落盘 ——\n- ' + r.savedTo : text;
}

/* ---- 工具 17: rr_shots（镜头关键帧导出 + 联系表） ---- */
async function tShots(args) {
  let scan = null;
  if (args.project) { try { scan = loadFrameScan(args.project); } catch { /* ignore */ } }
  if (!scan) {
    if (!args.file) return '需要 file（视频路径）或 project（已落盘帧级取证）。';
    scan = frameScan(args.file, { sensitive: !!args.sensitive });
    if (!scan.ok) return `帧级取证失败：${scan.note}`;
    if (args.project) { try { saveFrameScan(args.project, scan); } catch { /* ignore */ } }
  }
  const r = exportShotFrames(scan, {
    out: args.out,
    perShot: args.perShot,
    maxShots: args.maxShots,
    cols: args.cols,
    sheet: args.sheet !== false,
    scale: args.scale,
    accurate: !!args.accurate,
  });
  return renderShotExport(r);
}

/* ---- 工具 18: rr_match（复刻对拍验收） ---- */
async function tMatch(args) {
  const op = String(args.op || 'video').toLowerCase();

  if (op === 'image') {
    if (!args.ref || !args.test) return '图片对拍需要 ref 与 test（两张图的绝对路径）。';
    const r = matchImage(args.ref, args.test, { size: args.size });
    if (args.project && r.ok) {
      try {
        const out = path.join(PROJECT_DIR, safeId(args.project) + '.match.json');
        writeJsonAtomic(out, { at: nowIso(), match: r });
      } catch { /* ignore */ }
    }
    return renderMatch(r);
  }

  if (!args.ref || !args.test) return '视频对拍需要 ref（原片）与 test（成品）两个路径。';
  // 优先复用项目里已落盘的取证结果，没有就现扫
  const pick = (fileOrProject) => {
    if (!fileOrProject) return null;
    const asProject = (() => { try { return loadFrameScan(fileOrProject); } catch { return null; } })();
    if (asProject && asProject.ok) return asProject;
    return frameScan(fileOrProject, { sensitive: !!args.sensitive, maxCuts: args.maxCuts });
  };
  const A = pick(args.ref);
  const B = pick(args.test);
  if (!A || !A.ok) return `原片取证失败：${(A && A.note) || '无法读取'}（${args.ref}）`;
  if (!B || !B.ok) return `成品取证失败：${(B && B.note) || '无法读取'}（${args.test}）`;
  const r = matchVideo(A, B, { tolSec: args.tolSec });
  if (args.project && r.ok) {
    try {
      const out = path.join(PROJECT_DIR, safeId(args.project) + '.match.json');
      writeJsonAtomic(out, { at: nowIso(), match: r });
      r.savedTo = out;
    } catch { /* ignore */ }
  }
  const text = renderMatch(r);
  return r.savedTo ? text + '\n\n—— 已落盘 ——\n- ' + r.savedTo : text;
}

/* ---- 工具 19: rr_style（风格档案） ---- */
async function tStyle(args) {
  let files = Array.isArray(args.files) ? args.files.filter(Boolean) : [];
  if (!files.length && args.dir) {
    try {
      const max = Math.max(1, Math.min(Number(args.max) || 12, 24));
      const ents = fs.readdirSync(args.dir);
      files = ents.map((x) => path.join(args.dir, x))
        .filter((f) => { try { return fs.statSync(f).isFile() && kindOf(f) !== 'other'; } catch { return false; } })
        .slice(0, max);
    } catch (e) { return '读取目录失败：' + ((e && e.message) || e); }
  }
  if (!files.length) return '需要 files（文件绝对路径数组）或 dir（目录）。';
  const r = styleProfile(files, { size: args.size, maxCuts: args.maxCuts, maxSeconds: args.maxSeconds });
  if (args.project && r.ok) {
    try {
      const out = path.join(PROJECT_DIR, safeId(args.project) + '.style.json');
      writeJsonAtomic(out, { at: nowIso(), style: r });
      r.savedTo = out;
    } catch { /* ignore */ }
  }
  const text = renderStyleProfile(r);
  return r.savedTo ? text + '\n\n—— 已落盘 ——\n- ' + r.savedTo : text;
}

/* ---- 工具 20: rr_batch（素材池批量体检） ---- */
async function tBatch(args) {
  if (!args.dir) return '批量体检需要 dir（素材目录绝对路径）。';
  const r = batchProbe(args.dir, { recursive: !!args.recursive, max: args.max, minScore: args.minScore });
  if (args.project && r.ok) {
    try {
      const out = path.join(PROJECT_DIR, safeId(args.project) + '.batch.json');
      writeJsonAtomic(out, { at: nowIso(), batch: r });
      r.savedTo = out;
    } catch { /* ignore */ }
  }
  const text = renderBatchProbe(r);
  return r.savedTo ? text + '\n\n—— 已落盘 ——\n- ' + r.savedTo : text;
}

/* ---- 工具 21: rr_vindex（本地视觉检索索引：真人影视/电视剧/游戏CG） ---- */
async function tVindex(args) {
  const op = String(args.op || 'query').toLowerCase();

  if (op === 'enroll') {
    if (!args.file) return '建档需要 file（已知出处的源片绝对路径）。';
    const r = vindexEnroll(args.file, { title: args.title, stepSec: args.stepSec, maxFrames: args.maxFrames });
    return renderVindex(r, 'enroll');
  }
  if (op === 'scan') {
    if (!args.dir) return '批量建档需要 dir（素材目录绝对路径）。';
    const r = vindexEnrollDir(args.dir, {
      recursive: args.recursive !== false,
      max: args.max, maxFrames: args.maxFrames, stepSec: args.stepSec,
      skipExisting: args.skipExisting !== false,
    });
    if (args.project && r && r.ok) {
      try {
        const out = path.join(PROJECT_DIR, safeId(args.project) + '.vindex-scan.json');
        writeJsonAtomic(out, { at: rowsIso(), scan: r });
        r.savedTo = out;
      } catch { /* ignore */ }
    }
    const text = renderVindex(r, 'scan');
    return r.savedTo ? text + '\n\n—— 已落盘 ——\n- ' + r.savedTo : text;
  }
  if (op === 'query') {
    if (!args.file) return '检索需要 file（待查视频绝对路径）。';
    const r = vindexQuery(args.file, { samples: args.samples, maxDist: args.maxDist, entryId: args.entryId, exact: args.exact !== false });
    if (args.project && r && r.ok) {
      try {
        const out = path.join(PROJECT_DIR, safeId(args.project) + '.vindex.json');
        writeJsonAtomic(out, { at: rowsIso(), vindex: r });
        r.savedTo = out;
      } catch { /* ignore */ }
    }
    const text = renderVindex(r, 'query');
    return r.savedTo ? text + '\n\n—— 已落盘 ——\n- ' + r.savedTo : text;
  }
  if (op === 'list') return renderVindex(vindexStats(), 'list');
  if (op === 'delete' || op === 'remove') {
    if (!args.id) return '删除需要 id（rr_vindex op=list 可看）。';
    return renderVindex(removeVindex(args.id), 'remove');
  }
  return `未知 op：${op}（可用 scan / enroll / query / list / delete）`;
}

/* ---- 工具 22: rr_audit（状态库只读审计：完整性体检 + 可复现清单指纹） ---- */
async function tAudit(args) {
  const op = String(args.op || 'check').toLowerCase();
  const r = auditState({ op, scope: args.scope, stateDir: args.stateDir, detail: !!args.detail });
  return renderAudit(r);
}

/* ---------------------------------------------------------------- 工具定义 */

const P = (props, required) => ({ type: 'object', properties: props, required: required || [], additionalProperties: false });

export const toolDefinitions = [
  {
    name: 'rr_schema',
    description: '逆向复刻工坊：查看某个媒介的「全方位逆向清单」——三个抽象层级、要提取/测量的拆解维度（含取数工具）、团队角色分工、复刻工具链。不传 medium 则列出五种媒介（设计/剪辑/建模/文档/音乐）+通用。做任何逆向复刻前先调它拿到该媒介的完整维度表。',
    parameters: P({
      medium: { type: 'string', description: '媒介：design|video|model3d|document|music|generic，或中文 设计/剪辑/建模/文档/音乐' },
      list: { type: 'boolean', description: 'true=只列出所有媒介一览' },
    }),
    output: TEXT_OUTPUT,
    execute: guarded('rr_schema', tSchema),
  },
  {
    name: 'rr_project',
    description: '逆向复刻工坊·项目管理。op=new 建项目（需 name，medium 建议给）；op=list 列出全部（含完整度）；op=get 看某项目全部维度档案；op=set 改状态/备注。项目档案落盘在插件 state/projects/。',
    parameters: P({
      op: { type: 'string', enum: ['new', 'list', 'get', 'set'], description: '操作' },
      name: { type: 'string', description: '项目名（new 必填）' },
      medium: { type: 'string', description: '媒介（new 用）' },
      reference: { type: 'string', description: '参考来源（文件路径/链接/BV号/描述）' },
      notes: { type: 'string', description: '备注' },
      project: { type: 'string', description: '项目 id（get/set 用）' },
      status: { type: 'string', description: 'set 时的目标状态' },
    }, ['op']),
    output: TEXT_OUTPUT,
    execute: guarded('rr_project', tProject),
  },
  {
    name: 'rr_record',
    description: '逆向复刻工坊·把一次逆向拆解的结构化结果写入项目档案。values 是 { 维度id: 内容 }，内容可为字符串或 {value,evidence,confidence}。写入后返回完整度与仍缺的核心维度。反复调用可逐步补全（增量合并）。维度 id 见 rr_schema。',
    parameters: P({
      project: { type: 'string', description: '项目 id' },
      values: { type: 'object', description: '维度id -> 字符串 或 {value,evidence,confidence}', additionalProperties: true },
      levels: { type: 'object', description: '（可选）层级结论 { macro/meso/micro: 文字 }', additionalProperties: true },
    }, ['project', 'values']),
    output: TEXT_OUTPUT,
    execute: guarded('rr_record', tRecord),
  },
  {
    name: 'rr_spec',
    description: '逆向复刻工坊·根据项目已填档案生成「1:1 复刻规格」Markdown（逐维度提取值/依据/置信度/复刻要点 + 待补项 + 验收判据），落盘并返回路径与预览。',
    parameters: P({
      project: { type: 'string', description: '项目 id' },
    }, ['project']),
    output: TEXT_OUTPUT,
    execute: guarded('rr_spec', tSpec),
  },
  {
    name: 'rr_plan',
    description: '逆向复刻工坊·生成「工程性生产方案」Markdown：团队角色→agent 任务分工矩阵、复刻工具链、阶段与任务 DAG（P1侦察→P2逐维建档→P3逐维复刻→P4组装验收）、以及单 agent 可直接顺序执行的拓扑序。落盘并返回路径与预览。',
    parameters: P({
      project: { type: 'string', description: '项目 id' },
    }, ['project']),
    output: TEXT_OUTPUT,
    execute: guarded('rr_plan', tPlan),
  },
  {
    name: 'rr_probe',
    description: '逆向复刻工坊·对参考成品文件做技术取数（ffprobe）：分辨率/帧率/时长/码率/编码/音频采样/宽高比等。给了 project 会自动把技术规格写进对应维度。视频/音频/图片适用。',
    parameters: P({
      file: { type: 'string', description: '参考文件绝对路径' },
      medium: { type: 'string', description: '（可选）媒介提示' },
      project: { type: 'string', description: '（可选）写入该项目' },
    }, ['file']),
    output: TEXT_OUTPUT,
    execute: guarded('rr_probe', tProbe),
  },
  {
    name: 'rr_doctor',
    description: '逆向复刻工坊·工具链体检：扫描本机已安装的外部工具（ffmpeg/ffprobe/Python/librosa/basic_pitch/Blender/AE/Premiere/LibreOffice/python-docx 等），按媒介给出就绪度（READY/DEGRADED/BLOCKED）、缺失清单与可直接复制的安装命令。不传 medium 看六媒介总览+全部工具；传 medium 看该媒介相关工具与一键安装命令。做任何媒介复刻前先跑它确认所需工具是否齐备。',
    parameters: P({
      medium: { type: 'string', description: '（可选）媒介：design|video|model3d|document|music|generic，或中文；不传=全媒介总览' },
      install: { type: 'boolean', description: '（可选）true=额外附带该媒介的安装命令块' },
    }),
    output: TEXT_OUTPUT,
    execute: guarded('rr_doctor', tDoctor),
  },
  {
    name: 'rr_analyze',
    description: '逆向复刻工坊·成片分析（判类+取证）：对一段视频/成片做 ffprobe 元数据 + 切点/镜长统计 + 画面抽样（分辨率/饱和/亮度/主色板/字幕概率/黑边）+ 音频（BPM/能量弧），给出「类型判定（短视频切片/广告TVC/宣传片/纪录片/晚会/音乐MV/微电影/动画番剧/游戏PV）+ 置信度 + 判定依据 + 候选榜」，可选写回项目对应维度。用于拿到参考成品后、建档案之前的第一道判类与分析。缺 ffmpeg/ffprobe 时降级只出可得的项，不报错。',
    parameters: P({
      file: { type: 'string', description: '要分析的成片/视频文件绝对路径' },
      project: { type: 'string', description: '（可选）把分析结果写回该项目对应维度' },
      medium: { type: 'string', description: '（可选）媒介提示，默认按视频处理' },
      sample: { type: 'number', description: '（可选）抽样上限秒数，默认 900' },
    }, ['file']),
    output: TEXT_OUTPUT,
    execute: guarded('rr_analyze', tAnalyze),
  },
  {
    name: 'rr_trace',
    description: '逆向复刻工坊·素材溯源（识别媒体出处）。给定一段音乐/视频，回答「是什么（曲名/影视·动漫/游戏CG）、哪个片段与时间码、哪个版本」。op=trace 识别文件（本地参考库做音频指纹/视频场景匹配，可选在线识别钩子）；op=enroll 把已确认出处的素材建档进本地参考库；op=list 列参考库；op=delete 删一条参考。纯离线时给出可测声学特征与补齐路径（建库 or 在线代理）。',
    parameters: P({
      op: { type: 'string', enum: ['trace', 'enroll', 'list', 'delete'], description: '操作：trace 识别 / enroll 建档 / list 列表 / delete 删除' },
      file: { type: 'string', description: 'trace/enroll：目标文件绝对路径' },
      title: { type: 'string', description: 'enroll：曲名/作品名' },
      artist: { type: 'string', description: 'enroll：艺术家/作者' },
      work: { type: 'string', description: 'enroll：所属作品（影视/动漫/游戏名）' },
      version: { type: 'string', description: 'enroll：版本（如 TV版/剧场版/OST）' },
      kind: { type: 'string', description: 'enroll：类型 audio|video|av（默认按文件推断）' },
      maxSeconds: { type: 'number', description: '（可选）分析/建档时长上限秒，默认 240' },
      online: { type: 'boolean', description: '（可选）true=启用在线识别钩子（需 RR_TRACE_URL 或 onlineUrl）' },
      onlineUrl: { type: 'string', description: '（可选）在线识别代理地址' },
      id: { type: 'string', description: 'delete：参考 id（op=list 查）' },
    }, ['op']),
    output: TEXT_OUTPUT,
    execute: guarded('rr_trace', tTrace),
  },
  {
    name: 'rr_deep',
    description: '逆向复刻工坊·帧级深度取证。对一段视频做「最细微变化」级拆解：精确到帧的剪辑点（帧号+时间码 HH:MM:SS:FF）、每个镜头的帧数/秒数/时长差、切点类型（硬切/软切）、每镜头的色彩档案（RGB均值/主色HEX/亮度/饱和度/对比度/色温R·B/色调G·平均/锐度/运动量/运动峰值位置）、逐帧亮度·饱和·运动曲线（100点）、按时间等分的色彩弧、调色分段预警（哪一秒开始换色）。用于「1:1 复刻」前的取证底座。给 project 会把结果落盘，供 rr_edl 复用不必重扫。',
    parameters: P({
      file: { type: 'string', description: '视频文件绝对路径' },
      project: { type: 'string', description: '（可选）关联项目 id，结果落盘 state/projects/<id>.framescan.json' },
      sensitive: { type: 'boolean', description: '（可选）true=用更低阈值抓细微切换（scene 0.06 而非 0.12）' },
      maxCuts: { type: 'number', description: '（可选）切点上限，默认 2000' },
      maxShots: { type: 'number', description: '（可选）文本输出最多列多少个镜头，默认 80' },
    }, ['file']),
    output: TEXT_OUTPUT,
    execute: guarded('rr_deep', tDeep),
  },
  {
    name: 'rr_identify',
    description: '逆向复刻工坊·认源（告诉你是哪个作品、第几集、第几分几秒、在哪个区间）。op=trace：多帧抽帧上传 trace.moe 识别动漫/番剧（返回作品名/集数/该集内起止秒数/相似度/候选榜），同时比对本地参考库（音视频指纹，覆盖真人影视/游戏CG/二创素材），并做音频结构分析（BGM 段/人声段/静音段 + 节拍点时间）。op=enroll：把已确认出处的素材（影视/动漫/游戏CG片段、BGM）建档进本地参考库；op=list 列库；op=delete 删参考。真人影视没有免费公开识别接口，靠本地库或 RR_TRACE_URL 自建代理。',
    parameters: P({
      op: { type: 'string', enum: ['trace', 'enroll', 'list', 'delete', 'sources'], description: '操作：trace 认源 / enroll 建档 / list 列表 / delete 删除 / sources 看识别源能力表' },
      file: { type: 'string', description: 'trace/enroll：目标文件绝对路径' },
      project: { type: 'string', description: '（可选）trace 结果落盘到该项目' },
      samples: { type: 'number', description: '（可选）trace.moe 采样帧数，1-8，默认 4' },
      timeoutMs: { type: 'number', description: '（可选）单次请求超时毫秒，默认 20000' },
      maxSeconds: { type: 'number', description: '（可选）音频结构/指纹分析时长上限秒，默认 1800（指纹默认 240）' },
      skipAnime: { type: 'boolean', description: '（可选）true=跳过 trace.moe' },
      skipLocal: { type: 'boolean', description: '（可选）true=跳过本地参考库' },
      skipOnline: { type: 'boolean', description: '（可选）true=跳过在线识别钩子' },
      skipVindex: { type: 'boolean', description: '（可选）true=跳过本地视觉检索库' },
      skipAcr: { type: 'boolean', description: '（可选）true=跳过 ACRCloud 音乐识别' },
      maxDist: { type: 'number', description: '（可选）视觉检索 pHash 汉明阈值，默认 12' },
      vindexEntry: { type: 'string', description: '（可选）只比某一个视觉索引 id' },
      acrHost: { type: 'string', description: '（可选）ACRCloud host（也可用 RR_ACR_HOST）' },
      acrKey: { type: 'string', description: '（可选）ACRCloud access key（也可用 RR_ACR_KEY）' },
      acrSecret: { type: 'string', description: '（可选）ACRCloud access secret（也可用 RR_ACR_SECRET）' },
      onlineUrl: { type: 'string', description: '（可选）在线识别代理地址（也可用环境变量 RR_TRACE_URL）' },
      auddToken: { type: 'string', description: '（可选）audd.io 音乐识别 token（也可用 RR_AUDD_TOKEN）' },
      sauceKey: { type: 'string', description: '（可选）SauceNAO key（也可用 RR_SAUCENAO_KEY）' },
      title: { type: 'string', description: 'enroll：作品名/曲名' },
      artist: { type: 'string', description: 'enroll：艺术家/作者' },
      work: { type: 'string', description: 'enroll：所属作品' },
      version: { type: 'string', description: 'enroll：版本（TV版/剧场版/OST）' },
      kind: { type: 'string', description: 'enroll：audio|video|av' },
      id: { type: 'string', description: 'delete：参考 id' },
    }, ['op']),
    output: TEXT_OUTPUT,
    execute: guarded('rr_identify', tIdentify),
  },
  {
    name: 'rr_edl',
    description: '逆向复刻工坊·1:1 复刻配方。基于 rr_deep 的镜头表，一次产出五件可直接落地的复刻件：①EDL（CMX 3600，可导入 Premiere / DaVinci / FCP）②ffmpeg 一次成片命令（trim+concat 滤镜链，按镜头重拼）③逐镜头单独切割命令 ④AE 构建脚本（在 AE 里按镜头建合成/图层并偏移到源片对应秒）⑤调色基准表（全片基准 + 每镜头 Δ亮度/Δ饱和/Δ对比/Δ色温，可直接按 Lumetri 调）与节奏复刻表（时长分布直方图 + 相邻镜长差最大的突变点）。给 project 会把 edl/jsx/recipe/grade/rhythm 全部落盘。',
    parameters: P({
      file: { type: 'string', description: '视频绝对路径（无 project 落盘结果时必填）' },
      project: { type: 'string', description: '（可选）项目 id；若已有 framescan.json 则复用，不重扫' },
      title: { type: 'string', description: '（可选）EDL TITLE' },
      compName: { type: 'string', description: '（可选）AE 合成名，默认 RR_Recreate' },
      out: { type: 'string', description: '（可选）ffmpeg 输出文件名，默认 recreate_out.mp4' },
      sensitive: { type: 'boolean', description: '（可选）现场重扫时用敏感阈值' },
    }),
    output: TEXT_OUTPUT,
    execute: guarded('rr_edl', tEdl),
  },
  {
    name: 'rr_delete',
    description: '逆向复刻工坊·删除与恢复（用户可自行删）。op=project 删整个项目（移到 state/trash/<批次>/，不是物理删除，可恢复）；op=record 删项目里某一条维度记录（逐条撤销自动写入）；op=list-trash 看回收区批次；op=restore 从批次恢复。',
    parameters: P({
      op: { type: 'string', enum: ['project', 'record', 'list-trash', 'restore'], description: '操作' },
      project: { type: 'string', description: 'project/record：项目 id' },
      dim: { type: 'string', description: 'record：维度 id（见 rr_schema）' },
      batch: { type: 'string', description: 'restore：回收批次名' },
    }, ['op']),
    output: TEXT_OUTPUT,
    execute: guarded('rr_delete', tDelete),
  },
  {
    name: 'rr_image',
    description: '逆向复刻工坊·图片全方位取证与图片库溯源。op=scan：对一张图给出全部可测事实——技术规格（宽高/像素格式/位深/alpha/色彩空间/文件大小）、色彩（RGB均值/主色板TOP8及其占比/16档亮度直方图/亮度/饱和/对比/色温R·B/色调G·均/纯黑纯白占比/暗角比）、质感（锐度/边缘密度/噪声/块效应比——块效应高说明是转发压缩图）、构图（九宫格亮度/水平垂直对称度）、指纹（aHash/dHash/pHash）与 EXIF。op=trace：用 pHash/dHash 与本地图片库比对找同源；op=enroll：把已知出处图片建档；op=list/delete 管理图片库。给 project 会落盘 state/projects/<id>.image.json。',
    parameters: P({
      op: { type: 'string', enum: ['scan', 'trace', 'enroll', 'list', 'delete'], description: '操作' },
      file: { type: 'string', description: 'scan/trace/enroll：图片绝对路径' },
      project: { type: 'string', description: '（可选）scan 结果落盘到该项目' },
      size: { type: 'number', description: '（可选）分析采样边长，默认 256（越大越准越慢）' },
      threshold: { type: 'number', description: '（可选）trace 的汉明距离阈值，默认 12（越小越严）' },
      title: { type: 'string', description: 'enroll：名称' },
      work: { type: 'string', description: 'enroll：所属作品' },
      version: { type: 'string', description: 'enroll：版本' },
      note: { type: 'string', description: 'enroll：备注' },
      id: { type: 'string', description: 'delete：图片库条目 id' },
    }, ['op']),
    output: TEXT_OUTPUT,
    execute: guarded('rr_image', tImage),
  },
  {
    name: 'rr_adobe',
    description: '逆向复刻工坊·Adobe 联动（与本机 dsh-adobe-plugin 配合）。op=from-video：把帧级取证的镜头表变成三份可直接执行的复刻件——①AE 独立 JSX（按镜头建合成/图层、逐段裁切、加调色调整层，AE 里 文件>脚本>运行 即可）②AE 高层动作 steps JSON（喂 adobe_ae_action，先 dryRun 校验）③PR 序列配方（pr.seq.build/place/markers，逐镜毫秒级入出点 + 切点标记）。op=steps 只出 JSON；op=jsx 只出脚本；op=from-image：图片取证 + PS 调色建议数值（曲线亮度/对比、饱和度、色彩平衡黄蓝/品绿）。给 project 会落盘 .ae.jsx 与 .adobe.json。',
    parameters: P({
      op: { type: 'string', enum: ['from-video', 'steps', 'jsx', 'from-image'], description: '操作' },
      file: { type: 'string', description: '视频/图片绝对路径（无 project 已落盘结果时必填）' },
      project: { type: 'string', description: '（可选）项目 id：优先复用 .framescan.json，产物落盘到项目' },
      compName: { type: 'string', description: '（可选）AE 合成名，默认 RR_Recreate' },
      seqName: { type: 'string', description: '（可选）PR 序列名，默认 RR_Recreate_Seq' },
      grade: { type: 'boolean', description: '（可选）false=不建调色调整层' },
      sensitive: { type: 'boolean', description: '（可选）现场重扫时用敏感阈值' },
    }, ['op']),
    output: TEXT_OUTPUT,
    execute: guarded('rr_adobe', tAdobe),
  },
  {
    name: 'rr_audio',
    description: '逆向复刻工坊·音频全方位取证。给音/视频文件，回答「这段声音的一切可测事实」：①响度 EBU R128（积分响度 LUFS / 响度范围 LRA / 真峰值 dBFS / 均值·最大电平 / 余量）并与短视频 -14、广播 -23 LUFS 基准算差值；②结构分段（50ms 窗 RMS+过零率 → 静音段/人声段/音乐段，全带毫秒起止）；③节奏（onset 峰 → 节拍点毫秒表、拍间隔中位数、BPM 估计、稳定度）；④卡点对齐：若项目已跑过 rr_deep，自动把切点与节拍点对齐，给 50/100/250ms 命中率与平均偏移。也出机械判据（过响/过轻/削波风险/动态过大/不是卡点剪法）。与 rr_deep 配合可回答「这一刀踩在拍上没有」。',
    parameters: P({
      file: { type: 'string', description: '音视频文件绝对路径' },
      project: { type: 'string', description: '（可选）项目 id：读该项目帧级取证的切点做卡点对齐，并把结果落盘' },
      maxSeconds: { type: 'number', description: '（可选）只分析前 N 秒，默认全片（上限 3600）' },
    }, ['file']),
    output: TEXT_OUTPUT,
    execute: guarded('rr_audio', tAudio),
  },
  {
    name: 'rr_shots',
    description: '逆向复刻工坊·镜头关键帧导出。把帧级取证的镜头表变成可看的图片证据：每镜抽 N 帧（默认 3：10%/50%/90%，可 1–5 帧）存成 sh003_b.jpg，并生成一张联系表 _sheet.jpg（按 cols 平铺、黑底），附 manifest.json。取证里的「主色 #c4c5d6 / 亮度 0.70」这类数字必须能对回真实画面才可验收——这个工具就是做这件事。可直接给 video file（会先扫镜头表）或给 project（复用已落盘取证，不重扫）。',
    parameters: P({
      file: { type: 'string', description: '视频绝对路径（无 project 缓存时必填）' },
      project: { type: 'string', description: '（可选）项目 id：复用 .framescan.json，不重扫' },
      out: { type: 'string', description: '（可选）输出目录，默认在源文件旁 <名字>_shots' },
      perShot: { type: 'number', description: '（可选）每镜抽几帧，1–5，默认 3' },
      maxShots: { type: 'number', description: '（可选）最多导出几个镜头，默认 40（上限 400）' },
      cols: { type: 'number', description: '（可选）联系表每行几列，默认 4' },
      sheet: { type: 'boolean', description: '（可选）false=不生成联系表' },
      scale: { type: 'string', description: '（可选）ffmpeg 缩放串，如 480:-2（默认原尺寸）' },
      accurate: { type: 'boolean', description: '（可选）true=帧级精确抽帧（慢，-ss 放 -i 后）' },
    }, []),
    output: TEXT_OUTPUT,
    execute: guarded('rr_shots', tShots),
  },
  {
    name: 'rr_match',
    description: '逆向复刻工坊·复刻对拍验收（做完了必须验）。op=video：给原片 ref 与成品 test，逐项对拍——时长差(ms)、镜头数差、切点对齐（归一时间轴贪心匹配，给命中率/平均偏移/最大偏移/缺失与多出）、10 段色彩弧差（RGB 距离/亮度/饱和/色温）、镜头时长分布余弦相似度、运动量差；输出加权机械分 0–100 与「可交付/需小修/需大修/不复刻」判定 + 待修清单。op=image：两版设计稿/渲染图的 pHash/dHash/aHash 距离 + 亮度/饱和/对比/色温差 + 评分。ref/test 可直接给文件路径，也可给项目 id（复用已落盘取证）。',
    parameters: P({
      op: { type: 'string', enum: ['video', 'image'], description: 'video=视频对拍（默认）/ image=图片对拍' },
      ref: { type: 'string', description: '原片 / 原图：文件绝对路径或项目 id' },
      test: { type: 'string', description: '成品 / 复刻图：文件绝对路径或项目 id' },
      project: { type: 'string', description: '（可选）把对拍报告落盘到该项目' },
      tolSec: { type: 'number', description: '（可选）切点匹配容差秒，默认 0.35' },
      sensitive: { type: 'boolean', description: '（可选）现扫时用敏感切点阈值' },
      maxCuts: { type: 'number', description: '（可选）现扫时切点上限，默认 2000' },
    }, ['ref', 'test']),
    output: TEXT_OUTPUT,
    execute: guarded('rr_match', tMatch),
  },
  {
    name: 'rr_style',
    description: '逆向复刻工坊·风格档案。给一组同风格素材（同作者/同系列/同账号），抽出统一风格向量：亮度/饱和/对比/色温/色调/噪声/锐度/块效应/暗角、镜头时长中位、切点密度、响度、BPM；并给出①一致性（每维 cv 与总一致性，越低越统一）②离群条目（哪一条不像这一批，按中位+MAD 判定）③可执行参数（PS 曲线/色相饱和度/色彩平衡数值、AE grade.filmic 的 vibrance+exposure、AE color.grade 的 contrast+saturation、剪辑节奏指标、音频目标 LUFS）。files 或 dir 二选一；视频会真扫，建议 ≤8 条。',
    parameters: P({
      files: { type: 'array', items: { type: 'string' }, description: '素材绝对路径数组（图片/视频/音频混排都行）' },
      dir: { type: 'string', description: '（可选）目录：自动挑其中媒体文件（与 files 二选一）' },
      max: { type: 'number', description: '（可选）dir 模式最多取几个文件，默认 12（上限 24）' },
      project: { type: 'string', description: '（可选）结果落盘到该项目' },
      size: { type: 'number', description: '（可选）图片分析采样边长，默认 256' },
      maxCuts: { type: 'number', description: '（可选）视频切点上限，默认 600' },
      maxSeconds: { type: 'number', description: '（可选）音频只分析前 N 秒' },
    }, []),
    output: TEXT_OUTPUT,
    execute: guarded('rr_style', tStyle),
  },
  {
    name: 'rr_batch',
    description: '逆向复刻工坊·素材池批量体检。扫一个目录（可选递归），逐个 ffprobe 取规格（宽高/帧率/时长/码率/编码/采样率/声道/体积），并给可解释的价值分 0–100：分辨率、码率、时长合适度、帧率、是否有音轨、编码是否已知各自加权，判定 gold(≥80)/usable(≥55)/weak(≥30)/reject。输出按分数排序的表 + 各档数量 + 总体积。用途：拿到一堆素材先判定「哪些够格用、哪些是废料」，别拿模糊低码率的去剪。',
    parameters: P({
      dir: { type: 'string', description: '素材目录绝对路径' },
      recursive: { type: 'boolean', description: '（可选）递归子目录（最多 6 层）' },
      max: { type: 'number', description: '（可选）最多扫多少个文件，默认 80（上限 500）' },
      minScore: { type: 'number', description: '（可选）只统计价值分 ≥N 的有几个' },
      project: { type: 'string', description: '（可选）结果落盘到该项目' },
    }, ['dir']),
    output: TEXT_OUTPUT,
    execute: guarded('rr_batch', tBatch),
  },
  {
    name: 'rr_vindex',
    description: '逆向复刻工坊·本地视觉检索索引 + 全级别指纹（认真人电影/电视剧/游戏CG/二创的画面出处，零 key、完全离线）。三级匹配：①文件级（整文件 SHA-256 完全一致 → 置信 1.0，直接判定同一文件）②帧级（pHash/dHash 多帧投票 → 作品 + 时间偏移 + 命中率 + 置信度，自动判混剪）③记录元数据（宽高/帧率/时长/大小/mtime 一并入库）。op=scan：批量扫目录把「全部源片」建档（大小自适应帧数、size+mtime 未变自动跳过、单文件失败不中断）；op=enroll：建单个源片；op=query：对待查视频做三级匹配；op=list 列库；op=delete 删。黑场/纯色/淡出帧自动跳过（否则会撞图）。',
    parameters: P({
      op: { type: 'string', enum: ['scan', 'enroll', 'query', 'list', 'delete'], description: '操作' },
      file: { type: 'string', description: 'enroll/query：视频绝对路径' },
      dir: { type: 'string', description: 'scan：素材目录绝对路径（递归扫全部视频）' },
      recursive: { type: 'boolean', description: '（可选）scan 是否递归子目录，默认 true' },
      max: { type: 'number', description: '（可选）scan 最多处理多少个文件，默认 200（上限 500）' },
      skipExisting: { type: 'boolean', description: '（可选）scan 时 size+mtime 未变就跳过，默认 true（幂等）' },
      title: { type: 'string', description: 'enroll：作品名（默认为文件名）' },
      stepSec: { type: 'number', description: '（可选）enroll 抽帧步长秒（默认按 maxFrames 自适应）' },
      maxFrames: { type: 'number', description: '（可选）enroll 关键帧上限，默认 600（12-4000）' },
      samples: { type: 'number', description: '（可选）query 采样帧数，默认 5（1-12）' },
      maxDist: { type: 'number', description: '（可选）query pHash 汉明阈值，默认 12（0-32，越小越严）' },
      exact: { type: 'boolean', description: '（可选）query 是否先做文件级 SHA-256 精确匹配，默认 true' },
      entryId: { type: 'string', description: '（可选）query 只比这一个索引' },
      id: { type: 'string', description: 'delete：索引 id' },
      project: { type: 'string', description: '（可选）query 结果落盘到该项目' },
    }, ['op']),
    output: TEXT_OUTPUT,
    execute: guarded('rr_vindex', tVindex),
  },
  {
    name: "rr_audit",
    description: "逆向复刻工坊·状态库只读审计（不写盘、不 spawn 外部进程、纯离线）。op=check（默认）：扫 state 下的项目档案/视觉索引/图片库/参考库/作业/回收区/日志，报损坏 JSON、id 不一致、索引缺明细分片/孤儿分片、项目孤儿产物、残留临时文件、僵尸 running 作业、未知维度/置信度等，按 error/warn 分级并给 PASS/WARN/FAIL；op=digest：对状态树逐文件 SHA-256 生成可复现清单指纹（整体 + 分区 digest，detail=true 时列明细），用来证明操作前后数据一字未改。scope 可缩到 projects|vindex|images|refs|jobs|trash|logs；stateDir 可指向临时夹具（也可用环境变量 RR_STATE_DIR 隔离）。",
    parameters: P({
      op: { type: 'string', enum: ['check', 'digest'], description: 'check=完整性体检（默认）/ digest=SHA-256 清单指纹' },
      scope: { type: 'string', enum: ['all', 'projects', 'vindex', 'images', 'refs', 'jobs', 'trash', 'logs'], description: '（可选）只审计某一区，默认 all' },
      stateDir: { type: 'string', description: '（可选）状态目录绝对路径；缺省用环境变量 RR_STATE_DIR，再缺省用插件 state/' },
      detail: { type: 'boolean', description: '（可选）digest 时附带逐文件明细' },
    }, []),
    output: TEXT_OUTPUT,
    execute: guarded('rr_audit', tAudit),
  },
];

/* 供路由/面板调用（不经过工具层） */
export const api = {
  MEDIUM_LIST, SCHEMAS, getSchema, normalizeMedium,
  newProject, listProjects, getProject, setProject, recordValues,
  completeness, generateSpec, generatePlan, buildTaskGraph, probeFile,
  detectAll, sliceMedium, installScript, MEDIA_ORDER, analyzeFile,
  traceFile, enrollReference, listRefs, deleteRef, renderTrace,
  frameScan, renderFrameScan, identifyFile, renderIdentify,
  buildEDL, buildFfmpegRecipe, buildAEJSX, buildGradeSheet, buildRhythmSheet, renderRecipe,
  deleteProject, deleteRecord, listTrash, restoreTrash,
  saveFrameScan, loadFrameScan, saveIdentify, loadIdentify,
  imageScan, renderImageScan, traceImage, renderImageTrace, enrollImage, listImages, hammingHex,
  buildAEJSXFromScan, buildAESteps, buildPRRecipe, buildPSRecipe, renderAdobeRecipe,
  sourcesStatus,
  audioScan, renderAudioScan, exportShotFrames, renderShotExport,
  matchVideo, matchImage, renderMatch,
  styleProfile, renderStyleProfile, batchProbe, renderBatchProbe, kindOf,
  enrollVideo: vindexEnroll, enrollVideoDir: vindexEnrollDir, queryVideo: vindexQuery, listVindex, removeVindex, vindexStats, renderVindex, fileSha256,
  acrIdentify, acrStatus, acrConfig,
  auditState, renderAudit, stateDigest,
};

// 便于外部/测试直接按名引入（toolDefinitions 之外的新增能力）
export { frameScan, renderFrameScan, frameToTC, identifyFile, renderIdentify };
export { buildEDL, buildFfmpegRecipe, buildAEJSX, buildGradeSheet, buildRhythmSheet, renderRecipe };
export { imageScan, renderImageScan, traceImage, renderImageTrace, enrollImage, listImages, hammingHex };
export { buildAEJSXFromScan, buildAESteps, buildPRRecipe, buildPSRecipe, renderAdobeRecipe, sourcesStatus };
export { audioScan, renderAudioScan };
export { exportShotFrames, renderShotExport };
export { matchVideo, matchImage, renderMatch };
export { styleProfile, renderStyleProfile, batchProbe, renderBatchProbe, kindOf };
export { vindexEnroll, vindexEnrollDir, vindexQuery, listVindex, removeVindex, vindexStats, renderVindex, fileSha256 };
export { acrIdentify, acrStatus, acrConfig };
export { auditState, renderAudit, stateDigest };
