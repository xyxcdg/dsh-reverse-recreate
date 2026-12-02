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
];

/* 供路由/面板调用（不经过工具层） */
export const api = {
  MEDIUM_LIST, SCHEMAS, getSchema, normalizeMedium,
  newProject, listProjects, getProject, setProject, recordValues,
  completeness, generateSpec, generatePlan, buildTaskGraph, probeFile,
  detectAll, sliceMedium, installScript, MEDIA_ORDER, analyzeFile,
  traceFile, enrollReference, listRefs, deleteRef, renderTrace,
};
