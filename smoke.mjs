// smoke.mjs —— 真 import 冒烟：宿主入口 + 客户端 bundle（假 window/假 React 里真跑 factory）
let pass = 0, fail = 0; const fails = [];
const ok = (c, m) => { if (c) pass++; else { fail++; fails.push(m); console.error('  ✗ ' + m); } };

// ---- 宿主半 ----
const host = await import('./index.js');
ok(typeof host.apply === 'function', 'index.js 导出 apply 函数');
const core = await import('./lib/core.js');
ok(Array.isArray(core.toolDefinitions) && core.toolDefinitions.length === 22, 'toolDefinitions 有 22 个工具');
ok(core.toolDefinitions.some((d) => d.name === 'rr_audit'), '工具存在：rr_audit');
for (const n of ['rr_audio', 'rr_shots', 'rr_match', 'rr_style', 'rr_batch']) {
  ok(core.toolDefinitions.some((d) => d.name === n), '工具存在：' + n);
}
for (const n of ['rr_deep', 'rr_identify', 'rr_edl', 'rr_delete', 'rr_image', 'rr_adobe']) {
  ok(core.toolDefinitions.some((d) => d.name === n), '工具存在：' + n);
}
ok(Array.isArray(core.sourcesStatus()) && core.sourcesStatus().length >= 6, '识别源能力表可枚举');
ok(typeof core.frameToTC === 'function', 'frameToTC 已导出');
const doctor = core.toolDefinitions.find((d) => d.name === 'rr_doctor');
ok(!!doctor, '存在 rr_doctor 工具');
ok(doctor && typeof doctor.description === 'string' && doctor.description.length > 0, 'rr_doctor 有 description');
ok(doctor && doctor.parameters && doctor.parameters.type === 'object', 'rr_doctor parameters 是 object');
ok(doctor && doctor.parameters.properties && !!doctor.parameters.properties.medium, 'rr_doctor 有 medium 参数');
const analyze = core.toolDefinitions.find((d) => d.name === 'rr_analyze');
ok(!!analyze, '存在 rr_analyze 工具');
ok(analyze && analyze.parameters && analyze.parameters.properties && !!analyze.parameters.properties.file, 'rr_analyze 有 file 参数');
ok(analyze && Array.isArray(analyze.parameters.required) && analyze.parameters.required.indexOf('file') >= 0, 'rr_analyze required 含 file');
ok(typeof (core.analyzeFile || (core.api && core.api.analyzeFile)) === 'function', 'core 暴露 analyzeFile');
for (const d of core.toolDefinitions) {
  ok(!!d.name && !!d.description, `工具 ${d.name} 有 name/description`);
  ok(d.parameters && d.parameters.type === 'object', `工具 ${d.name} parameters 是 object`);
  ok(d.output && d.output.schema && d.output.schema.type === 'string', `工具 ${d.name} output.schema 是 string`);
  ok(typeof d.output.render === 'function', `工具 ${d.name} 有 render`);
  ok(typeof d.execute === 'function', `工具 ${d.name} 有 execute`);
  // execute 返回字符串（真跑一个无副作用的：rr_schema）
}
const rs = core.toolDefinitions.find((d) => d.name === 'rr_schema');
const out = await rs.execute({});
ok(typeof out === 'string' && out.length > 0, 'rr_schema.execute 返回非空字符串');
const rendered = rs.output.render({}, out);
ok(Array.isArray(rendered) && rendered[0].type === 'text', 'rr_schema.render 产出 text 块');

// ---- 客户端半 ----
let captured = null;
const fakeReact = {
  createElement: (type, props, ...children) => ({ type, props: props || {}, children }),
  Fragment: 'Fragment',
  useState: (v) => [typeof v === 'function' ? v() : v, () => {}],
  useEffect: () => {}, useCallback: (f) => f, useMemo: (f) => f(), useRef: (v) => ({ current: v }),
  useReducer: (r, i) => [i, () => {}], useContext: () => ({}), useLayoutEffect: () => {},
};
globalThis.window = { __ModuleLoader__: { load: (entry) => { captured = entry; } } };
globalThis.document = { createElement: () => ({}), head: { appendChild: () => {} } };
await import('./client.js');
ok(!!captured, 'client.js 调用了 window.__ModuleLoader__.load');
ok(captured && captured.id === '@local/reverse-recreate', 'client 注册 id = @local/reverse-recreate');
ok(captured && typeof captured.factory === 'function', 'client 有 factory');

let clientMod = null;
try {
  clientMod = captured.factory((name) => fakeReact);
  ok(true, 'client factory 真跑不抛错');
} catch (e) {
  ok(false, 'client factory 抛错: ' + (e && e.message));
  console.error(e);
}
ok(clientMod && Array.isArray(clientMod.inject) && clientMod.inject.includes('slots'), "client inject 含 'slots'");
ok(clientMod && typeof clientMod.apply === 'function', 'client 有 apply');

// 真跑 client.apply，捕获槽位注册
const regs = [];
let localeReg = [];
const fakeCtx = {
  get: (k) => (k === 'locale' ? { register: (ns, dict) => { localeReg.push([ns, dict]); } } : undefined),
  slots: {
    inject: (slot, fn) => { fn(); },
    register: (spec) => { regs.push(spec); },
  },
};
try {
  clientMod.apply(fakeCtx);
  ok(true, 'client apply 真跑不抛错');
} catch (e) {
  ok(false, 'client apply 抛错: ' + (e && e.message));
}
const mainReg = regs.find((r) => r.name === 'main');
const sideReg = regs.find((r) => r.name === 'sidebar.panellist');
ok(!!mainReg && mainReg.key === 'reverse-recreate', '注册了 main 槽位 key=reverse-recreate');
ok(!!sideReg && sideReg.id === 'reverse-recreate', '注册了 sidebar.panellist id=reverse-recreate');
ok(!!sideReg && typeof sideReg.label === 'string' && sideReg.label.length > 0, '侧栏 label 非空');
ok(localeReg.length === 1 && localeReg[0][0] === 'reverse-recreate', '注册了 locale 命名空间');

console.log(`\n${fail === 0 ? 'SMOKE PASS' : 'SMOKE FAIL'}  ${pass}/${pass + fail}`);
if (fail) { fails.forEach((f) => console.error(' - ' + f)); process.exit(1); }
