/**
 * verify-v4.mjs — v4 认源补强自检（视觉索引 / ACRCloud 适配 / 自建代理合约）
 * 跑法：node verify-v4.mjs
 * 断言之外还打印真实数字（抽帧数、置信度、汉明距离），便于人眼复核。
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import crypto from 'node:crypto';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const V1 = 'C:/Users/33848/Videos/素材/漩涡长门怪物之歌/漩涡长门_崩溃式_怪物之歌_1080p30.mp4';
const V2 = 'C:/Users/33848/Videos/素材/蔡徐坤梗素材/03_只因你太美_原版_4K60_1080p.mp4';

let pass = 0, fail = 0;
function ok(cond, name, extra) {
  if (cond) { pass += 1; console.log(`  ✓ ${name}${extra ? '  ' + extra : ''}`); }
  else { fail += 1; console.log(`  ✗ ${name}${extra ? '  ' + extra : ''}`); }
}

import { enrollVideo, queryVideo, listVindex, removeVindex } from './lib/vindex.js';
import { acrIdentify, acrStatus, signRequest, buildStringToSign, hmacSha1Base64 } from './lib/acr.js';
import * as core from './lib/core.js';

/* ---------------------------------------------------------------- 1. 签名器 */
console.log('\n[1] ACRCloud 签名');
{
  const s = buildStringToSign({ accessKey: 'KEY', timestamp: 1700000000 });
  ok(s === 'POST\n/v1/identify\nKEY\naudio\n1\n1700000000', 'stringToSign 六行格式正确', JSON.stringify(s));
  // RFC 2202 HMAC-SHA1 官方测试向量 #2
  const hex = crypto.createHmac('sha1', 'Jefe').update('what do ya want for nothing?').digest('hex');
  ok(hex === 'effcdf6ae5eb2fa2d27416d5f184df9c259a7c79', 'RFC2202 測試向量自洽', hex.slice(0, 16) + '…');
  const sig = hmacSha1Base64('Jefe', 'what do ya want for nothing?');
  ok(/^[A-Za-z0-9+/]+=*$/.test(sig), 'HMAC-SHA1 输出为合法 base64', sig);
  const sr = signRequest({ accessKey: 'K', accessSecret: 'S', timestamp: 1700000000 });
  ok(typeof sr.signature === 'string' && sr.signature.length === 28, 'signature 长度 28（SHA1 base64）', 'len=' + sr.signature.length);
  ok(sr.stringToSign.includes('\nK\n'), 'signRequest 把 accessKey 嵌进待签串');
}

/* ---------------------------------------------------------------- 2. 工具面 */
console.log('\n[2] 工具面与源状态');
{
  ok(core.toolDefinitions.length === 22, 'toolDefinitions = 22', 'got ' + core.toolDefinitions.length);
  ok(core.toolDefinitions.some((x) => x.name === 'rr_audit'), 'rr_audit 已注册');
  const t = core.toolDefinitions.find((x) => x.name === 'rr_vindex');
  ok(!!t, 'rr_vindex 已注册');
  ok(!!t && t.parameters && !!t.parameters.properties && /enroll/.test(JSON.stringify(t.parameters.properties.op)), 'rr_vindex 参数含 enroll/query/list/delete');
  const src = core.sourcesStatus({});
  ok(src.some((s) => s.id === 'vindex' && s.ready === true), 'sourcesStatus 含 vindex(ready)');
  ok(src.some((s) => s.id === 'acrcloud'), 'sourcesStatus 含 acrcloud');
  const acr = src.find((s) => s.id === 'acrcloud');
  ok(!!acr && acr.needKey === true && typeof acr.ready === 'boolean', 'acrcloud 标了 needKey 与真实 ready', 'ready=' + (acr && acr.ready));
}

/* ---------------------------------------------------------------- 3. 视觉索引 */
console.log('\n[3] 本地视觉索引（离线、零 key）');
let enrolledId = null;
if (!fs.existsSync(V1)) {
  ok(false, '样本视频存在', V1);
} else {
  const e = enrollVideo(V1, { title: '漩涡长门_怪物之歌_测试' });
  enrolledId = e && e.ok ? e.id : null;
  ok(e.ok === true, 'enroll 成功', e.ok ? `${e.frameCount} 帧 / 步长 ${e.stepSec}s / ${e.durationSec}s` : e.note);
  ok(e.ok && e.frameCount >= 20, '关键帧数 ≥ 20', 'got ' + (e.frameCount || 0));
  // v5.1 起步长下限按文件体积分档（>1GB 2s / >200MB 1s / 其余 0.5s）：
  // 密采样是为了让短片段能定位回源片，所以这里验「落在分档区间内」而不是「≥2s」。
  ok(e.ok && e.stepSec > 0 && e.stepSec <= 2, '步长按体积分档（0.5–2s 区间内）', 'step=' + (e.stepSec || '?'));

  const q = queryVideo(V1, { samples: 5 });
  ok(q.ok === true, 'query 对自身命中', q.ok ? `best=${q.best && q.best.title} 置信 ${q.best && q.best.confidence} 命中 ${q.best && q.best.matchedFrames}/${q.best && q.best.totalFrames} 距离 ${q.best && q.best.meanDist}` : q.note);
  ok(q.ok && q.best && q.best.entryId === enrolledId, '最佳候选就是自己刚建的索引');
  ok(q.ok && q.best && q.best.matchedFrames >= Math.ceil(q.best.totalFrames * 0.6), '同源多帧命中（≥60% 可用查询帧）', q.best && `${q.best.matchedFrames}/${q.best.totalFrames}`);
  ok(q.ok && q.best && q.best.confidence >= 0.7, '同源置信度 ≥ 0.7', q.best && String(q.best.confidence));
  ok(q.ok && q.best && q.best.meanDist <= 6, '同源平均汉明距离 ≤ 6', q.best && String(q.best.meanDist));
  ok(q.ok && q.best && Math.abs(q.best.offsetSpreadMs) <= 2500, '时间偏移收敛', q.best && `offset ${q.best.offsetMs}ms ±${q.best.offsetSpreadMs}`);

  if (fs.existsSync(V2)) {
    // 只比 V1 这一条：真实库里 V2 自己也可能已建档，那不叫「误命中」而是合法的文件级命中，
    // 会让这条断言失去意义。限定 entryId 后，命中与否只反映帧级指纹的区分力。
    const q2 = queryVideo(V2, { samples: 5, entryId: enrolledId });
    ok(q2.ok === true, '另一支视频 query 正常返回', q2.ok ? 'best=' + (q2.best ? q2.best.title + ' conf=' + q2.best.confidence : '无命中') : q2.note);
    const wrongHit = q2.ok && q2.best && q2.best.matchedFrames >= Math.ceil(q2.best.totalFrames * 0.6) && q2.best.offsetSpreadMs <= 4000;
    ok(!wrongHit, '不同视频不产生「可靠误命中」', q2.ok ? (q2.best ? `命中 ${q2.best.matchedFrames}/${q2.best.totalFrames} 离散±${q2.best.offsetSpreadMs}ms` : '无候选') : '');
  }

  const st = core.vindexStats();
  ok(st.count >= 1 && st.totalFrames >= 20, '清单统计正确', `${st.count} 个源片 / ${st.totalFrames} 帧`);
  const renderedList = core.renderVindex(st, 'list');
  ok(/漩涡长门_怪物之歌_测试/.test(renderedList), 'renderVindex(list) 含条目名');
  const renderedQ = core.renderVindex(q, 'query');
  ok(/置信度/.test(renderedQ) && /时间偏移/.test(renderedQ), 'renderVindex(query) 含置信度/时间偏移');
}

/* ---------------------------------------------------------------- 4. 无 key 降级 */
console.log('\n[4] ACRCloud 无 key 优雅降级');
{
  delete process.env.RR_ACR_KEY; delete process.env.RR_ACR_SECRET; delete process.env.RR_ACR_HOST;
  const r = await acrIdentify(V1, { acrKey: '', acrSecret: '', acrHost: '' });
  ok(r.ok === false && r.needKey === true, '无 key 返回 needKey 而非抛错', r.note && r.note.slice(0, 40));
  const s = acrStatus({});
  ok(s.ready === false, 'acrStatus 如实 ready=false');
}

/* ---------------------------------------------------------------- 5. 自建代理合约 */
console.log('\n[5] 自建识别代理（acr-proxy.mjs）合约');
{
  const port = 8871;
  const child = spawn(process.execPath, [path.join(HERE, 'acr-proxy.mjs'), '--port', String(port)], { stdio: 'ignore', windowsHide: true });
  try {
    let up = false;
    for (let i = 0; i < 40; i++) {
      try { const r = await fetch(`http://127.0.0.1:${port}/health`); if (r.ok) { up = true; break; } } catch { /* retry */ }
      await new Promise((r) => setTimeout(r, 200));
    }
    ok(up, '代理启动并响应 /health');
    if (up) {
      const h = await (await fetch(`http://127.0.0.1:${port}/health`)).json();
      ok(h.ok === true && h.service === 'rr-acr-proxy' && h.contract === 'rr-trace-v1', 'health 带合约标识', h.contract);
      ok(h.engines && h.engines.vindex && h.engines.acrcloud, 'health 列出两个引擎');
      ok(h.engines.acrcloud.ready === false || h.engines.acrcloud.ready === true, 'acrclub ready 为布尔');

      const idx = await (await fetch(`http://127.0.0.1:${port}/index`)).json();
      ok(Array.isArray(idx.entries), '/index 返回清单', 'entries=' + (idx.entries ? idx.entries.length : '?'));

      const bad = await (await fetch(`http://127.0.0.1:${port}/identify`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({}) })).json();
      ok(bad.ok === false && /path/.test(bad.error || ''), '缺 path 返回明确错误');

      if (enrolledId) {
        const id = await (await fetch(`http://127.0.0.1:${port}/identify`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ path: V1, durationSec: 92 }) })).json();
        ok(id.ok === true && id.source === 'vindex' && id.title === '漩涡长门_怪物之歌_测试', '/identify 走视觉命中并给出作品', `title=${id.title} conf=${id.confidence} from=${id.fromSec}`);
        ok(typeof id.fromSec === 'number' && id.fromSec >= 0, '/identify 给出 fromSec');
        ok(id.detail && id.detail.acr && id.detail.acr.ok === false, 'acr 无 key 时 detail.acr 如实 ok=false');
      }
    }
  } finally {
    try { child.kill(); } catch { /* ignore */ }
  }
}

/* ---------------------------------------------------------------- 6. identifyFile 接线 */
console.log('\n[6] identifyFile 接入 vindex / acr');
{
  const r = await core.identifyFile(V1, { skipTraceMoe: true, skipLocal: true, skipMusic: true, skipArt: true, skipOnline: true, skipAcr: true });
  ok(r.ok === true, 'identifyFile 正常返回');
  ok(r.vindex && r.vindex.ok === true, 'out.vindex 已填', r.vindex && r.vindex.best && r.vindex.best.title);
  ok(r.acr === null || typeof r.acr === 'object', 'out.acr 字段存在（skipAcr 时为 null）');
  const r2 = await core.identifyFile(V1, { skipTraceMoe: true, skipLocal: true, skipMusic: true, skipArt: true, skipOnline: true, skipVindex: true });
  ok(r2.ok === true && r2.acr && r2.acr.needKey === true, '无 key 时 out.acr.needKey=true');
  const srcs = r.sources || [];
  ok(srcs.some((s) => s.id === 'vindex'), '结果里带 vindex 源状态');
}

/* ---------------------------------------------------------------- 收尾 */
console.log('\n[7] 清理测试索引入口');
{
  if (enrolledId) {
    const d = removeVindex(enrolledId);
    ok(d.ok === true, '测试索引已删除', `${d.title} → 剩余 ${d.entriesAfter}`);
  } else {
    ok(true, '无测试索引需要清理');
  }
}

console.log(`\n==== verify-v4: ${pass} 通过 / ${fail} 失败（共 ${pass + fail}）====`);
process.exit(fail ? 1 : 0);
