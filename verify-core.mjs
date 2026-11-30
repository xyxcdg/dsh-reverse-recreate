/**
 * verify-core.mjs —— 纯逻辑自检（不启动 DSH、不连 AE）。
 * 跑法：node verify-core.mjs
 * 覆盖：schema 完整性、媒介归一、项目生命周期、完整度打分、规格/方案生成、任务 DAG 拓扑、取数容错。
 */
import fs from 'node:fs';
import path from 'node:path';
import { MEDIUM_LIST, SCHEMAS, normalizeMedium, getSchema } from './lib/schemas.js';
import {
  newProject, listProjects, getProject, setProject, completeness,
  recordValues, generateSpec, generatePlan, buildTaskGraph, probeFile,
  PROJECT_DIR,
} from './lib/core.js';
import { TOOLS, MEDIA_ORDER, sliceMedium, installScript } from './lib/toolchain.js';
import { scoreGenres } from './lib/analyze.js';

let pass = 0, fail = 0;
const fails = [];
function ok(cond, msg) {
  if (cond) { pass++; }
  else { fail++; fails.push(msg); console.error('  ✗ ' + msg); }
}
function eq(a, b, msg) { ok(a === b, `${msg} (got ${JSON.stringify(a)} want ${JSON.stringify(b)})`); }

/* ---------------------------------------------------- 1. Schema 完整性 */
eq(MEDIUM_LIST.length, 6, 'MEDIUM_LIST 有 6 个媒介');
for (const id of MEDIUM_LIST) {
  const s = SCHEMAS[id];
  ok(!!s, `SCHEMAS 含 ${id}`);
  ok(!!s.label && !!s.icon && !!s.summary, `${id} 有 label/icon/summary`);
  eq((s.levels || []).length, 3, `${id} 有 3 个层级`);
  ok((s.dimensions || []).length >= 6, `${id} 维度 >= 6`);
  ok((s.roles || []).length >= 1, `${id} 至少 1 个角色`);
  ok((s.toolchain || []).length >= 2, `${id} 工具链 >= 2 项`);
  ok(Array.isArray(s.probe) && s.probe.length >= 1, `${id} 有 probe 取数项`);
  const coreDims = s.dimensions.filter((d) => d.core);
  ok(coreDims.length >= 3, `${id} 核心维度 >= 3`);
  // 关键：role.owns 必须都能解析到真实维度 id（能抓住 imageStyle 这类笔误）
  const dimIds = new Set(s.dimensions.map((d) => d.id));
  for (const r of s.roles) {
    for (const own of (r.owns || [])) {
      ok(dimIds.has(own), `${id} 角色「${r.name}」owns 的 "${own}" 是真实维度 id`);
    }
  }
  // 每个维度 id 唯一
  eq(new Set(s.dimensions.map((d) => d.id)).size, s.dimensions.length, `${id} 维度 id 唯一`);
}

/* ---------------------------------------------------- 2. 媒介归一 */
eq(normalizeMedium('平面'), 'design', '别名 平面→design');
eq(normalizeMedium('ui'), 'design', '别名 ui→design');
eq(normalizeMedium('剪辑'), 'video', '别名 剪辑→video');
eq(normalizeMedium('影视'), 'video', '别名 影视→video');
eq(normalizeMedium('建模'), 'model3d', '别名 建模→model3d');
eq(normalizeMedium('3d'), 'model3d', '别名 3d→model3d');
eq(normalizeMedium('文档'), 'document', '别名 文档→document');
eq(normalizeMedium('排版'), 'document', '别名 排版→document');
eq(normalizeMedium('音乐'), 'music', '别名 音乐→music');
eq(normalizeMedium('歌曲'), 'music', '别名 歌曲→music');
eq(normalizeMedium('随便什么'), 'generic', '未知→generic');
eq(normalizeMedium('design'), 'design', '英文原值 design 透传');
ok(getSchema('design') === SCHEMAS.design, 'getSchema 返回同一对象');
ok(getSchema('不存在') === SCHEMAS.generic, 'getSchema 未知回落 generic');

/* ---------------------------------------------------- 3. 项目生命周期 */
const created = newProject({ name: '自检样本·海报', medium: '平面', reference: 'https://example.com/ref.png' });
ok(!!created.id, 'newProject 返回 id');
eq(created.medium, 'design', 'newProject 归一媒介');
ok(fs.existsSync(path.join(PROJECT_DIR, created.id + '.json')), '项目 json 已落盘');

const p0 = getProject(created.id);
ok(!!p0 && p0.name === '自检样本·海报', 'getProject 读回名字');
ok(p0.status === 'draft', '新建项目状态 draft');

const c0 = completeness(p0);
const schema = getSchema('design');
const coreDims = schema.dimensions.filter((d) => d.core);
eq(c0.total, coreDims.length, '完整度 total = 核心维度数');
eq(c0.score, 0, '空项目完整度 0');
eq(c0.missing.length, coreDims.length, '空项目 missing = 全部核心维度');

/* ---------------------------------------------------- 4. 记录 + 打分 */
const dim1 = coreDims[0].id;
const r1 = recordValues(created.id, { [dim1]: { value: '2000×3000', evidence: '像素实测' } });
ok(r1.recorded.includes(dim1), 'recordValues 记录第一条核心维度');
ok(r1.completeness.score > 0, '记录后完整度 > 0');
eq(r1.completeness.score, Math.round(1 / coreDims.length * 100), '完整度按 1/核心数 计');

const r2 = recordValues(created.id, { bogusDim: 'x' });
ok(r2.unknown.includes('bogusDim'), '未知维度进 unknown');

// 填满全部核心维度
const fill = {};
for (const d of coreDims) fill[d.id] = '样本值-' + d.id;
const r3 = recordValues(created.id, fill);
eq(r3.completeness.score, 100, '填满核心维度后 100%');
eq(r3.completeness.missing.length, 0, '100% 时 missing 为空');
eq(r3.project.status, 'intake-complete', '满档后状态 intake-complete');

/* ---------------------------------------------------- 5. 规格生成 */
const spec = generateSpec(created.id);
ok(!!spec.path && fs.existsSync(spec.path), '规格 md 已落盘');
ok(spec.markdown.includes('1:1 复刻规格'), '规格含标题「1:1 复刻规格」');
ok(spec.markdown.includes('自检样本·海报'), '规格含项目名');
eq(spec.completeness.score, 100, '规格完整度 100');
ok(getProject(created.id).files.spec === spec.path, '项目记录 spec 路径');
eq(getProject(created.id).status, 'spec-ready', '规格后状态 spec-ready');

/* ---------------------------------------------------- 6. 任务 DAG + 拓扑 */
const g = buildTaskGraph(schema);
eq(g.phases.length, 4, '任务图有 4 个阶段');
ok(g.tasks.some((t) => t.id === 'P1-probe'), '含 P1-probe');
for (const d of schema.dimensions) {
  const p2 = g.tasks.find((t) => t.id === 'P2-' + d.id);
  const p3 = g.tasks.find((t) => t.id === 'P3-' + d.id);
  ok(!!p2, `含 P2-${d.id}`);
  ok(!!p3, `含 P3-${d.id}`);
  ok(p2 && p2.deps.includes('P1-probe'), `P2-${d.id} 依赖 P1-probe`);
  ok(p3 && p3.deps.includes('P2-' + d.id), `P3-${d.id} 依赖 P2-${d.id}`);
}
const p4a = g.tasks.find((t) => t.id === 'P4-assemble');
const p4v = g.tasks.find((t) => t.id === 'P4-verify');
eq(p4a.deps.length, schema.dimensions.length, 'P4-assemble 依赖全部 P3');
ok(p4v.deps.includes('P4-assemble'), 'P4-verify 依赖 P4-assemble');

/* ---------------------------------------------------- 7. 方案生成 + 拓扑序合法 */
const plan = generatePlan(created.id);
ok(!!plan.path && fs.existsSync(plan.path), '方案 md 已落盘');
eq(plan.taskCount, g.tasks.length, '方案 taskCount = 任务数');
ok(plan.markdown.includes('单 agent 执行序'), '方案含「单 agent 执行序」');
eq(getProject(created.id).status, 'planned', '方案后状态 planned');

// 拓扑序：任何任务的依赖都必须排在它之前
const order = plan.order;
const idx = new Map(order.map((id, i) => [id, i]));
let topoOk = order.length === g.tasks.length;
for (const t of g.tasks) {
  for (const dep of t.deps) {
    if (!idx.has(dep)) continue;
    if (!(idx.get(dep) < idx.get(t.id))) topoOk = false;
  }
}
ok(topoOk, '拓扑序：所有依赖都排在任务之前');

/* ---------------------------------------------------- 8. 取数容错 */
const bad = probeFile('Z:\\不存在的文件_selfcheck.mp4', 'video');
ok(bad && bad.ok === false && !!bad.note, 'probeFile 不存在文件返回 ok:false + note');
let threw = false;
try { probeFile(''); } catch { threw = true; }
ok(threw, 'probeFile 空路径抛错');

/* ---------------------------------------------------- 9. 列表与状态更新 */
ok(listProjects().some((p) => p.id === created.id), 'listProjects 含新项目');
const sp = setProject(created.id, { status: 'archived', notes: '自检归档' });
eq(sp.status, 'archived', 'setProject 改状态生效');
eq(getProject(created.id).notes, '自检归档', 'setProject 改备注生效');

/* ---------------------------------------------------- 10. 工具链注册表 / 纯函数 */
eq(TOOLS.length, 21, 'TOOLS 有 21 个工具');
eq(MEDIA_ORDER.length, 6, 'MEDIA_ORDER 6 个媒介');
eq(MEDIA_ORDER.join(','), 'design,video,model3d,document,music,generic', 'MEDIA_ORDER 顺序固定');
const VALID_KIND = new Set(['exe', 'pymod', 'app', 'node']);
const VALID_LEVEL = new Set(['required', 'recommended', 'optional']);
for (const t of TOOLS) {
  ok(!!t.id && !!t.name, `tool ${t.id} 有 id/name`);
  ok(VALID_KIND.has(t.kind), `tool ${t.id} kind 合法(${t.kind})`);
  ok(Array.isArray(t.media) && t.media.length >= 1, `tool ${t.id} 有 media 数组`);
  ok(t.media.every((m) => MEDIA_ORDER.includes(m)), `tool ${t.id} media 都在 MEDIA_ORDER`);
  ok(!!t.level && typeof t.level === 'object', `tool ${t.id} 有 level 映射`);
  ok(t.media.every((m) => VALID_LEVEL.has(t.level[m])), `tool ${t.id} 每个 media 的 level 合法`);
  ok(typeof t.provides === 'string' && t.provides.length > 0, `tool ${t.id} 有 provides`);
  ok(typeof t.install === 'string', `tool ${t.id} 有 install 字段`);
}
ok(new Set(TOOLS.map((t) => t.id)).size === TOOLS.length, 'TOOLS id 唯一');
for (const m of MEDIA_ORDER) {
  ok(TOOLS.some((t) => t.media.includes(m) && t.level[m] === 'required'), `媒介 ${m} 至少一个 required 工具`);
}

// sliceMedium / installScript 是纯函数（喂假 report，不触发 detectAll）
const fakeReport = {
  media: {
    design: { status: 'READY', requiredTotal: 1, presentRequired: 1, missingRequired: [], missingRecommended: [], tools: [] },
    video: { status: 'DEGRADED', requiredTotal: 2, presentRequired: 2, missingRequired: [], missingRecommended: ['scenedetect'], tools: [{ id: 'ffmpeg' }] },
    music: { status: 'BLOCKED', requiredTotal: 4, presentRequired: 2, missingRequired: ['librosa', 'music21'], missingRecommended: [], tools: [{ id: 'librosa' }] },
  },
  tools: [
    { id: 'ffmpeg', name: 'FFmpeg', kind: 'exe', media: ['video', 'music'], level: { video: 'required', music: 'required' }, ok: true, provides: '转码', install: 'x' },
    { id: 'librosa', name: 'librosa', kind: 'pymod', media: ['music'], level: { music: 'required' }, ok: false, provides: '节拍/音高分析', install: 'pip install librosa' },
    { id: 'music21', name: 'music21', kind: 'pymod', media: ['music'], level: { music: 'recommended' }, ok: false, provides: '乐谱/MIDI', install: 'pip install music21' },
  ],
};
const slVideo = sliceMedium(fakeReport, 'video');
eq(slVideo.medium, 'video', 'sliceMedium 返回 medium');
eq(slVideo.status, 'DEGRADED', 'sliceMedium 透传 status');
ok(Array.isArray(slVideo.detail) && slVideo.detail.some((d) => d.id === 'ffmpeg'), 'sliceMedium detail 含对应工具');
const instMusic = installScript(fakeReport, 'music');
ok(typeof instMusic === 'string' && instMusic.length > 0, 'installScript(music) 非空');
ok(instMusic.includes('librosa'), 'installScript(music) 含缺失工具名 librosa');
ok(instMusic.includes('pip install librosa'), 'installScript(music) 含安装命令');
const instDesign = installScript(fakeReport, 'design');
ok(instDesign.includes('无需安装'), 'installScript(全部 ok) 提示无需安装');

/* ---------------------------------------------------- 11. analyze.scoreGenres 纯函数判定 */
{
  const cases = [
    { name: '竖屏极密切短视频', f: { durationSec: 30, aspect: 'vertical', cpm: 80, medianShotSec: 0.8, shortShotRatio: 0.7, bpm: 120, bpmConfidence: 0.6, saturation: 0.55, subtitleLikelihood: 0.2 }, expect: '短视频切片' },
    { name: '长时长低切纪录片', f: { durationSec: 1500, aspect: 'horizontal', cpm: 6, medianShotSec: 8, shortShotRatio: 0.05, saturation: 0.3, subtitleLikelihood: 0.6 }, expect: '纪录片' },
    { name: '约24min密切动画番剧', f: { durationSec: 1440, aspect: 'horizontal', cpm: 50, medianShotSec: 1.2, shortShotRatio: 0.6, saturation: 0.6, bpm: 110, bpmConfidence: 0.5, subtitleLikelihood: 0.5 }, expect: '动画番剧' },
    { name: '100s极高密切游戏PV', f: { durationSec: 100, aspect: 'horizontal', cpm: 70, medianShotSec: 0.7, shortShotRatio: 0.75, bpm: 140, bpmConfidence: 0.6, saturation: 0.65, letterbox: false }, expect: '游戏PV' },
    { name: '特征不足', f: { durationSec: 5, aspect: 'unknown', cpm: 0 }, expect: '未识别' },
  ];
  for (const c of cases) {
    const r = scoreGenres(c.f);
    eq(r.verdict, c.expect, `scoreGenres [${c.name}] 判定=${c.expect}`);
    ok(typeof r.confidence === 'number' && r.confidence >= 0 && r.confidence <= 1, `scoreGenres [${c.name}] 置信度∈[0,1]`);
    ok(Array.isArray(r.scores) && r.scores.length > 0, `scoreGenres [${c.name}] 有 scores`);
    ok(Array.isArray(r.evidence) && r.evidence.length > 0, `scoreGenres [${c.name}] 有 evidence`);
    for (let i = 1; i < r.scores.length; i++) ok(r.scores[i - 1].score >= r.scores[i].score, `scoreGenres [${c.name}] scores 降序`);
  }
}

/* ---------------------------------------------------- 12. 清理自检样本 */
for (const f of ['json', 'spec.md', 'plan.md']) {
  const fp = path.join(PROJECT_DIR, created.id + (f === 'json' ? '.json' : '.' + f));
  try { if (fs.existsSync(fp)) fs.unlinkSync(fp); } catch { /* ignore */ }
}
ok(!fs.existsSync(path.join(PROJECT_DIR, created.id + '.json')), '自检样本已清理');

/* ---------------------------------------------------- 汇总 */
console.log(`\n${fail === 0 ? 'ALL PASS' : 'FAILED'}  ${pass}/${pass + fail}`);
if (fail) { console.error('失败项：'); fails.forEach((f) => console.error(' - ' + f)); process.exit(1); }
