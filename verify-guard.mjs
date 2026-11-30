// 覆盖保护 + 置信度加权完整度验证（随包发布）
import fs from 'node:fs';
import path from 'node:path';
import { newProject, recordValues, completeness, getProject, PROJECT_DIR } from './lib/core.js';
import { getSchema } from './lib/schemas.js';

const results = [];
function chk(name, cond, extra) { results.push([name, !!cond, extra]); console.log((cond ? '✓ ' : '✗ ') + name + (extra ? ' ' + extra : '')); }

const p = newProject({ name: 'guard-selftest-' + Date.now(), medium: 'video' });
const dims = getSchema('video').dimensions.filter((d) => d.core);
const idA = dims[0].id, idB = dims[1].id;

let c = completeness(p);
chk('初始完整度 0', c.score === 0, 'score=' + c.score + ' total=' + c.total);

// 人工陈述 A
let r = recordValues(p.id, { [idA]: { value: '人工值A', evidence: '人工', confidence: 'stated' } });
chk('A 写入 recorded', r.recorded.includes(idA), JSON.stringify(r.recorded));
const scoreAfterA = r.completeness.score;
chk('A 后完整度 > 0', scoreAfterA > 0, 'score=' + scoreAfterA);

// 低置信 guess 试图覆盖 A → 应跳过
r = recordValues(p.id, { [idA]: { value: '机器猜的值', evidence: 'auto', confidence: 'guess' } });
chk('guess 覆盖被跳过', r.skipped.length === 1 && r.skipped[0].id === idA, JSON.stringify(r.skipped));
let fresh = getProject(p.id);
chk('A 原值未被覆盖', fresh.intake[idA].value === '人工值A', fresh.intake[idA].value);

// medium(0.75) 也低于 stated(1.0) → 同样跳过
r = recordValues(p.id, { [idA]: { value: '中等置信', confidence: 'medium' } });
chk('medium 覆盖被跳过', r.skipped.length === 1, JSON.stringify(r.skipped));

// guess 写 B（空位）→ 应写入，但加权后分数增量小于满分增量
const fullStep = 1 / dims.length;
r = recordValues(p.id, { [idB]: { value: '机器猜B', evidence: 'auto', confidence: 'guess' } });
chk('guess 写入空位 B', r.recorded.includes(idB), JSON.stringify(r.recorded));
const deltaB = r.completeness.score - scoreAfterA;
chk('guess 增量 < 满分增量', deltaB < fullStep * 100 + 0.0001 && deltaB > 0, `delta=${deltaB} full=${(fullStep * 100).toFixed(1)}`);

// force 覆盖
r = recordValues(p.id, { [idA]: { value: '强制覆盖', confidence: 'stated' } }, { force: true });
chk('force 允许覆盖 A', r.recorded.includes(idA), JSON.stringify(r.recorded));
fresh = getProject(p.id);
chk('force 后 A 已变', fresh.intake[idA].value === '强制覆盖', fresh.intake[idA].value);

// 清理测试项目
try { fs.unlinkSync(path.join(PROJECT_DIR, p.id + '.json')); } catch (e) {}

const pass = results.filter((x) => x[1]).length;
console.log(`\nGUARD RESULT ${pass}/${results.length}`);
process.exit(pass === results.length ? 0 : 1);
