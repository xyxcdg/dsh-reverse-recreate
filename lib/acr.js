/**
 * acr.js — ACRCloud 音频识别（认「这段声音是什么曲」）＋ 签名器（零依赖）
 *
 * 诚实边界（别把这条去掉）：
 *  ACRCloud 的 audio 桶只认**音乐/BGM**（曲名、艺术家、专辑、曲内偏移），它**不认影视画面**。
 *  所以「这是哪部剧第几集」这类问题 ACRCloud 答不了 —— 那条路是 vindex.js（本地视觉索引）。
 *  二者是互补的：vindex 给「画面出自哪部作品第几秒」，acr 给「这段 BGM 是哪首」。
 *
 * 凭据来源（按优先级，只读不写回）：
 *  1) 调用参数 acrHost / acrKey / acrSecret
 *  2) 环境变量 RR_ACR_HOST / RR_ACR_KEY / RR_ACR_SECRET
 *  3) state/acr.json（{ "host": "...", "key": "...", "secret": "..." }，自己手写，插件绝不回写）
 *
 * 签名规则（ACRCloud 官方 identify 接口）：
 *  stringToSign = POST \n /v1/identify \n <access_key> \n <data_type> \n <signature_version> \n <timestamp>
 *  signature    = base64( HMAC-SHA1(access_secret, stringToSign) )
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { bins } from './framescan.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CFG_FILE = path.join(ROOT, 'state', 'acr.json');

const API_URI = '/v1/identify';
const DATA_TYPE = 'audio';
const SIG_VERSION = '1';
const SAMPLE_SEC = 12;

function round(v, d = 3) { const p = Math.pow(10, d); return Math.round(v * p) / p; }

/* ------------------------------------------------------------------ 签名 */

export function hmacSha1Base64(secret, str) {
  return crypto.createHmac('sha1', String(secret)).update(String(str), 'utf8').digest('base64');
}

export function buildStringToSign(o) {
  const method = (o && o.method) || 'POST';
  const uri = (o && o.uri) || API_URI;
  const dataType = (o && o.dataType) || DATA_TYPE;
  const sigVersion = (o && o.signatureVersion) || SIG_VERSION;
  const ts = o && o.timestamp != null ? o.timestamp : Math.floor(Date.now() / 1000);
  return [method, uri, o.accessKey, dataType, sigVersion, String(ts)].join('\n');
}

/**
 * 生成一次 identify 请求的完整签名参数。
 * 返回 { stringToSign, signature, timestamp }
 */
export function signRequest(o) {
  const timestamp = o && o.timestamp != null ? o.timestamp : Math.floor(Date.now() / 1000);
  const stringToSign = buildStringToSign({ ...o, timestamp });
  return { stringToSign, signature: hmacSha1Base64(o.accessSecret, stringToSign), timestamp };
}

/* ------------------------------------------------------------------ 配置 */

function readCfgFile() {
  try {
    const j = JSON.parse(fs.readFileSync(CFG_FILE, 'utf8'));
    return j && typeof j === 'object' ? j : {};
  } catch { return {}; }
}

/** 凭据只从「参数 → 环境变量 → state/acr.json」读取，绝不回写任何文件 */
export function acrConfig(opts = {}) {
  const env = process.env || {};
  const file = readCfgFile();
  const host = String(opts.acrHost || env.RR_ACR_HOST || file.host || '').trim();
  const key = String(opts.acrKey || env.RR_ACR_KEY || file.key || '').trim();
  const secret = String(opts.acrSecret || env.RR_ACR_SECRET || file.secret || '').trim();
  const source = opts.acrKey ? 'param' : (env.RR_ACR_KEY ? 'env' : (file.key ? 'state/acr.json' : 'none'));
  return { host, key, secret, ready: !!(host && key && secret), source, cfgFile: CFG_FILE };
}

export function acrStatus(opts = {}) {
  const c = acrConfig(opts);
  return {
    id: 'acrcloud',
    kind: 'audio',
    covers: '音乐 / BGM（曲名·艺术家·专辑·曲内偏移）',
    ready: c.ready,
    needKey: true,
    note: c.ready
      ? `已配置（host ${c.host}，来源 ${c.source}）`
      : '需 RR_ACR_HOST / RR_ACR_KEY / RR_ACR_SECRET（或 state/acr.json）。注意它只认音乐，不认影视画面。',
  };
}

/* ------------------------------------------------------------------ 取音频 */

function grabWav(ffmpeg, file, atSec, durSec) {
  const r = spawnSync(ffmpeg, [
    '-hide_banner', '-nostats', '-ss', String(Math.max(0, atSec)), '-t', String(durSec || SAMPLE_SEC),
    '-i', file, '-vn', '-ac', '1', '-ar', '16000', '-f', 'wav', '-acodec', 'pcm_s16le', '-',
  ], { maxBuffer: 32 * 1024 * 1024, timeout: 90000, windowsHide: true });
  const b = r && r.stdout;
  if (!b || b.length < 4096) return null;
  return b;
}

export function probeHasAudio(file) {
  const { ffprobe } = bins();
  if (!ffprobe) return null;
  const r = spawnSync(ffprobe, [
    '-v', 'error', '-print_format', 'json', '-show_streams', '-show_format', file,
  ], { maxBuffer: 8 * 1024 * 1024, timeout: 60000, windowsHide: true });
  if (!r || r.status !== 0) return null;
  try {
    const j = JSON.parse(r.stdout.toString('utf8'));
    const a = (j.streams || []).some((s) => s.codec_type === 'audio');
    const dur = Number((j.format && j.format.duration) || 0);
    return { hasAudio: a, durationSec: dur };
  } catch { return null; }
}

/* ------------------------------------------------------------------ 识别 */

/**
 * ACRCloud 识别（需 key）。
 * opts: acrHost/acrKey/acrSecret, atSec（采样起点秒，默认片长 1/3 处）, durSec（默认 12）, timeoutMs
 */
export async function acrIdentify(file, opts = {}) {
  const cfg = acrConfig(opts);
  if (!cfg.ready) {
    return { ok: false, needKey: true, note: acrStatus(opts).note };
  }
  const { ffmpeg } = bins();
  if (!ffmpeg) return { ok: false, note: '需要 ffmpeg 才能截取音频样本。' };
  if (!file) return { ok: false, note: '需要 file。' };

  const info = probeHasAudio(file);
  if (info && !info.hasAudio) return { ok: false, note: '该文件没有音频流，无法做音乐识别。' };

  const dur = (info && info.durationSec) || 0;
  const atSec = opts.atSec != null ? Number(opts.atSec) : Math.max(0, Math.min(dur * 0.34, Math.max(0, dur - SAMPLE_SEC)));
  const wav = grabWav(ffmpeg, file, atSec, Number(opts.durSec) || SAMPLE_SEC);
  if (!wav) return { ok: false, note: '截取音频样本失败（该处可能是静音或编码不支持）。' };

  const { signature, timestamp, stringToSign } = signRequest({
    accessKey: cfg.key, accessSecret: cfg.secret, timestamp: opts.timestamp,
  });

  const fd = new FormData();
  fd.append('sample', new Blob([wav], { type: 'audio/wav' }), 'sample.wav');
  fd.append('sample_bytes', String(wav.length));
  fd.append('access_key', cfg.key);
  fd.append('data_type', DATA_TYPE);
  fd.append('signature_version', SIG_VERSION);
  fd.append('signature', signature);
  fd.append('timestamp', String(timestamp));

  const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => ctrl.abort(), Number(opts.timeoutMs) || 25000) : null;
  let res, j;
  try {
    res = await fetch(`https://${cfg.host}${API_URI}`, { method: 'POST', body: fd, signal: ctrl ? ctrl.signal : undefined });
    if (timer) clearTimeout(timer);
    j = await res.json().catch(() => ({}));
  } catch (e) {
    if (timer) clearTimeout(timer);
    return { ok: false, note: 'ACRCloud 请求失败：' + ((e && e.message) || e), queryAtSec: round(atSec, 2), signed: { timestamp, stringToSign } };
  }

  const code = j && j.status ? j.status.code : null;
  const music = (j && j.metadata && j.metadata.music) || [];
  if (code === 0 && music.length) {
    const m = music[0];
    const artists = (m.artists || []).map((x) => x && x.name).filter(Boolean);
    return {
      ok: true,
      source: 'acrcloud',
      title: m.title || null,
      artist: artists.join(' / ') || null,
      album: m.album || null,
      score: m.score != null ? Number(m.score) : null,
      playOffsetMs: m.play_offset_ms != null ? Number(m.play_offset_ms) : null,
      durationMs: m.duration_ms != null ? Number(m.duration_ms) : null,
      releaseDate: m.release_date || null,
      acrid: m.acrid || null,
      queryAtSec: round(atSec, 2),
      music: music.slice(0, 5).map((x) => ({
        title: x.title, album: x.album,
        artists: ((x.artists || []).map((a) => a && a.name).filter(Boolean)).join(' / '),
        score: x.score, playOffsetMs: x.play_offset_ms,
      })),
      host: cfg.host,
    };
  }
  return {
    ok: false,
    source: 'acrcloud',
    code,
    msg: (j && j.status && j.status.msg) || 'no result',
    note: code === 0 ? 'ACRCloud 未匹配到曲目（曲库未收录或该段是纯对白/环境声）。' : `ACRCloud 返回 code ${code}：${(j && j.status && j.status.msg) || '未知'}`,
    queryAtSec: round(atSec, 2),
    host: cfg.host,
  };
}

export default { acrIdentify, acrStatus, acrConfig, signRequest, buildStringToSign, hmacSha1Base64 };
