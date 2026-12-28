#!/usr/bin/env node
/**
 * acr-proxy.mjs — 自建识别服务（零依赖，一条命令起一个本地 HTTP 识别接口）
 *
 * 它干什么：
 *   把「本地视觉索引（vindex，零 key）」+「ACRCloud 音频识别（需 key）」合成一个统一的在线识别接口，
 *   让 reverse-recreate 插件通过 RR_TRACE_URL 指过来就能覆盖**真人电影 / 电视剧 / 游戏CG / 二创**。
 *
 * 契约（与插件 lib/identify.js 的在线钩子一致，v1）：
 *   POST /identify   { path, durationSec?, hasAudio?, hasVideo? }
 *     → 200 { ok, title|work, episode, fromSec, toSec, confidence, source, detail }
 *     （fromSec/toSec 单位秒；给不出就给 null，绝不编造）
 *   POST /enroll     { path, title }        → 建视觉索引（等价 rr_vindex op=enroll）
 *   POST /query      { path, samples?, maxDist? } → 只跑视觉检索，返回原始结果
 *   GET  /health                            → 各引擎就绪状态（诚实：没 key 就 ready:false）
 *   GET  /index                             → 视觉索引清单
 *
 * 用法：
 *   node acr-proxy.mjs                       # 默认 127.0.0.1:8771
 *   node acr-proxy.mjs --port 8899 --bind 0.0.0.0
 *   set RR_TRACE_URL=http://127.0.0.1:8771/identify      （Windows: $env:RR_TRACE_URL=...）
 *
 * ACRCloud 凭据（可缺省，缺省时只有视觉引擎）：
 *   RR_ACR_HOST / RR_ACR_KEY / RR_ACR_SECRET，或 state/acr.json
 */
import http from 'node:http';
import { enrollVideo, queryVideo, listVindex } from './lib/vindex.js';
import { acrIdentify, acrStatus } from './lib/acr.js';

const args = process.argv.slice(2);
function argVal(name, dflt) {
  const i = args.indexOf('--' + name);
  return i >= 0 && args[i + 1] ? args[i + 1] : dflt;
}
const PORT = Number(argVal('port', process.env.RR_PROXY_PORT || 8771));
const BIND = argVal('bind', process.env.RR_PROXY_BIND || '127.0.0.1');
const MAX_BODY = 1024 * 1024;

function json(res, code, obj) {
  const body = JSON.stringify(obj, null, 2);
  res.writeHead(code, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    'access-control-allow-origin': '*',
  });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let n = 0;
    const chunks = [];
    req.on('data', (c) => {
      n += c.length;
      if (n > MAX_BODY) { reject(new Error('请求体过大')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      if (!raw) return resolve({});
      try { resolve(JSON.parse(raw)); } catch (e) { reject(new Error('不是合法 JSON：' + e.message)); }
    });
    req.on('error', reject);
  });
}

/** 统一识别：先问画面（vindex），再问声音（acr），各按置信度取舍 */
async function identify(payload) {
  const file = payload && payload.path;
  if (!file) return { ok: false, error: '缺少 path（服务端本地文件绝对路径）' };

  const out = { ok: false, title: null, work: null, episode: null, fromSec: null, toSec: null, confidence: 0, source: null, detail: {} };

  const vx = queryVideo(file, { samples: payload.samples, maxDist: payload.maxDist });
  out.detail.vindex = vx && vx.ok
    ? { ok: true, best: vx.best, candidates: (vx.candidates || []).slice(0, 3), montage: !!vx.montage }
    : { ok: false, note: (vx && vx.note) || '未知', empty: !!(vx && vx.empty) };

  if (vx && vx.ok && vx.best) {
    const b = vx.best;
    out.title = b.title;
    out.work = b.title;
    out.fromSec = Math.max(0, Math.round(b.offsetMs / 100) / 10);
    out.toSec = Math.round((Math.max(0, b.offsetMs) + (payload.durationSec || 0) * 1000) / 100) / 10;
    out.confidence = b.confidence;
    out.source = 'vindex';
  }

  if (payload.skipAudio !== true) {
    const ar = await acrIdentify(file, { durSec: payload.audioSec }).catch((e) => ({ ok: false, note: String((e && e.message) || e) }));
    out.detail.acr = ar && ar.ok
      ? { ok: true, title: ar.title, artist: ar.artist, album: ar.album, score: ar.score, playOffsetMs: ar.playOffsetMs }
      : { ok: false, needKey: !!(ar && ar.needKey), note: (ar && ar.note) || '未知' };
    // 声音只补 BGM 信息，不抢「作品」判定（ACRCloud 认的是曲，不是剧集）
    if (ar && ar.ok && ar.title) {
      out.detail.bgm = { title: ar.title, artist: ar.artist, album: ar.album, score: ar.score };
      if (!out.title) {
        out.title = ar.title;
        out.confidence = Math.max(out.confidence, Math.min(0.9, (Number(ar.score) || 60) / 100));
        out.source = 'acrcloud';
      }
    }
  }

  out.ok = !!(out.title || (out.detail.vindex && out.detail.vindex.ok));
  if (!out.ok) out.note = '未识别：视觉库没命中，音频也没结果（可先 enroll 源片再查）。';
  return out;
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || '/', 'http://' + (req.headers.host || 'localhost'));
  const route = url.pathname.replace(/\/+$/, '') || '/';

  try {
    if (req.method === 'GET' && (route === '/health' || route === '/')) {
      const vi = listVindex();
      return json(res, 200, {
        ok: true,
        service: 'rr-acr-proxy',
        contract: 'rr-trace-v1',
        engines: {
          vindex: { ready: true, covers: '画面 → 作品/时间偏移（本地视觉索引，零 key）', entries: vi.entries.length, frames: vi.entries.reduce((a, x) => a + (x.frames || 0), 0) },
          acrcloud: acrStatus(),
        },
        hint: '设置 RR_TRACE_URL=' + `http://${BIND}:${PORT}/identify`,
      });
    }

    if (req.method === 'GET' && route === '/index') {
      const vi = listVindex();
      return json(res, 200, { ok: true, ...vi, dir: undefined });
    }

    if (req.method === 'POST' && route === '/identify') {
      const body = await readBody(req);
      const r = await identify(body);
      return json(res, r.ok ? 200 : 200, r);
    }

    if (req.method === 'POST' && route === '/enroll') {
      const body = await readBody(req);
      if (!body.path) return json(res, 400, { ok: false, error: '缺少 path' });
      const r = enrollVideo(body.path, { title: body.title, stepSec: body.stepSec, maxFrames: body.maxFrames });
      return json(res, r.ok ? 200 : 400, r);
    }

    if (req.method === 'POST' && route === '/query') {
      const body = await readBody(req);
      if (!body.path) return json(res, 400, { ok: false, error: '缺少 path' });
      const r = queryVideo(body.path, { samples: body.samples, maxDist: body.maxDist, entryId: body.entryId });
      return json(res, 200, r);
    }

    return json(res, 404, { ok: false, error: '未知路由 ' + req.method + ' ' + route });
  } catch (e) {
    return json(res, 500, { ok: false, error: String((e && e.message) || e) });
  }
});

server.listen(PORT, BIND, () => {
  const vi = listVindex();
  const acr = acrStatus();
  process.stdout.write([
    `rr-acr-proxy 已启动：http://${BIND}:${PORT}`,
    `  视觉引擎 vindex：${vi.entries.length} 个源片 / ${vi.entries.reduce((a, x) => a + (x.frames || 0), 0)} 帧`,
    `  音频引擎 acrcloud：${acr.ready ? '就绪' : '未配置（缺 key，只跑视觉）'}`,
    `  插件侧：设置 RR_TRACE_URL=http://${BIND}:${PORT}/identify`,
    '',
  ].join('\n'));
});
