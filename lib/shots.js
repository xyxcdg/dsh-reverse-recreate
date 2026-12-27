/**
 * shots.js — 镜头关键帧导出 + 联系表（零依赖 ESM）
 *
 * 用途：把一次帧级取证的「镜头表」变成可以直接看的图片证据——
 *  - 每个镜头抽 N 帧（默认 3：10% / 50% / 90%），命名 sh003_b.jpg
 *  - 可选生成一张联系表（contact sheet，按行平铺，带黑底）
 *  - 同时导出「表格用」的连续编号序列 frame_001.jpg…（ffmpeg image2 要求连续号）
 *
 * 为什么需要它：取证结果里的「主色 #c4c5d6 / 亮度 0.70」这类数字，
 * 必须能对回真实画面才能验收；只给数字的复刻规格是不可核的。
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { bins } from './framescan.js';

function round(v, d) { const p = Math.pow(10, d == null ? 3 : d); return Math.round(v * p) / p; }
function pad(n, w) { return String(n).padStart(w || 3, '0'); }
function safeName(s) { return String(s || 'out').replace(/[\\/:*?"<>|]+/g, '_').slice(0, 80); }

/** 抽单帧（-ss 放 -i 前是快速定位，精度到关键帧级；要帧级准确就传 accurate） */
function grabFrame(ffmpeg, file, atSec, outPath, opts = {}) {
  const scale = opts.scale ? ['-vf', `scale=${opts.scale}`] : [];
  const pre = opts.accurate ? [] : ['-ss', String(Math.max(0, atSec))];
  const post = opts.accurate ? ['-ss', String(Math.max(0, atSec))] : [];
  const args = [
    '-hide_banner', '-loglevel', 'error', ...pre,
    '-i', file, ...post,
    '-frames:v', '1', ...scale, '-q:v', opts.q != null ? String(opts.q) : '3', '-y', outPath,
  ];
  const r = spawnSync(ffmpeg, args, { timeout: 120000, maxBuffer: 16 * 1024 * 1024, windowsHide: true, encoding: 'utf8' });
  const ok = !!(r && r.status === 0 && fs.existsSync(outPath) && fs.statSync(outPath).size > 512);
  return { ok, path: outPath, bytes: ok ? fs.statSync(outPath).size : 0, err: ok ? null : String((r && r.stderr) || '').slice(-200) };
}

/** 联系表：把连续编号的 jpg 平铺成一张 */
function contactSheet(ffmpeg, dir, count, cols, outPath) {
  if (!count) return { ok: false, note: '没有可平铺的帧' };
  const c = Math.max(1, cols | 0);
  const rows = Math.max(1, Math.ceil(count / c));
  const need = c * rows;
  // 不足补足：复制最后一帧（避免 tile 输出残缺）
  const last = path.join(dir, `frame_${pad(count)}.jpg`);
  for (let i = count + 1; i <= need; i++) {
    try { fs.copyFileSync(last, path.join(dir, `frame_${pad(i)}.jpg`)); } catch { /* ignore */ }
  }
  const r = spawnSync(ffmpeg, [
    '-hide_banner', '-loglevel', 'error',
    '-framerate', '1', '-start_number', '1', '-i', path.join(dir, 'frame_%03d.jpg'),
    '-vf', `tile=${c}x${rows}:padding=4:margin=4:color=0x111111`,
    '-frames:v', '1', '-q:v', '3', '-y', outPath,
  ], { timeout: 180000, maxBuffer: 32 * 1024 * 1024, windowsHide: true, encoding: 'utf8' });
  // 清掉补足的占位帧，保持目录语义干净
  for (let i = count + 1; i <= need; i++) {
    try { fs.unlinkSync(path.join(dir, `frame_${pad(i)}.jpg`)); } catch { /* ignore */ }
  }
  const ok = !!(r && r.status === 0 && fs.existsSync(outPath) && fs.statSync(outPath).size > 1024);
  return {
    ok,
    path: outPath,
    cols: c,
    rows,
    cells: need,
    bytes: ok ? fs.statSync(outPath).size : 0,
    note: ok ? null : String((r && r.stderr) || '').slice(-300),
  };
}

/**
 * exportShotFrames(scanOrFile, opts)
 *  - scan: 已跑过的 frameScan 结果（推荐，避免重扫）；也可直接给 file 让它自己扫
 *  - opts: { out, perShot=3, maxShots=40, cols=4, scale, accurate, sheet=true }
 */
export function exportShotFrames(scan, opts = {}) {
  const { ffmpeg } = bins();
  const notes = [];
  if (!ffmpeg) return { ok: false, note: '未找到 ffmpeg：无法抽帧。' };
  if (!scan || !scan.ok || !Array.isArray(scan.shots) || !scan.shots.length) {
    return { ok: false, note: '需要帧级取证结果（先跑 rr_deep）或有效镜头表。' };
  }
  const file = scan.file;
  if (!fs.existsSync(file)) return { ok: false, note: '源文件不存在：' + file };

  const perShot = Math.max(1, Math.min(Number(opts.perShot) || 3, 5));
  const maxShots = Math.max(1, Math.min(Number(opts.maxShots) || 40, 400));
  const shots = scan.shots.slice(0, maxShots);
  const base = safeName(path.basename(file).replace(/\.[^.]+$/, ''));
  const outDir = opts.out
    ? String(opts.out)
    : path.join(path.dirname(file), `${base}_shots`);

  try { fs.mkdirSync(outDir, { recursive: true }); } catch (e) {
    return { ok: false, note: '无法创建输出目录：' + ((e && e.message) || e) };
  }

  const positions = perShot === 1 ? [0.5]
    : perShot === 2 ? [0.25, 0.75]
    : perShot === 3 ? [0.1, 0.5, 0.9]
    : perShot === 4 ? [0.1, 0.4, 0.65, 0.9]
    : [0.06, 0.28, 0.5, 0.72, 0.94];

  const frames = [];
  let seq = 0;
  let failed = 0;
  for (let i = 0; i < shots.length; i++) {
    const sh = shots[i];
    const span = Math.max(sh.durSec, 1 / (scan.meta && scan.meta.video && scan.meta.video.fps ? scan.meta.video.fps : 25));
    const tags = ['a', 'b', 'c', 'd', 'e'];
    for (let k = 0; k < positions.length; k++) {
      // 末镜末帧容易抽不到（超出结尾），夹到 durSec - 1 帧
      const t = Math.min(sh.startSec + span * positions[k], Math.max(sh.endSec - span * 0.02, sh.startSec));
      const name = `sh${pad(sh.index + 1)}_${tags[k]}.jpg`;
      const full = path.join(outDir, name);
      const g = grabFrame(ffmpeg, file, t, full, opts);
      if (!g.ok) { failed++; notes.push(`镜 ${sh.index + 1} @ ${round(t, 3)}s 抽帧失败`); continue; }
      frames.push({
        shot: sh.index + 1,
        atSec: round(t, 3),
        atMs: Math.round(t * 1000),
        relPos: positions[k],
        path: full,
        bytes: g.bytes,
        hex: (sh.color && sh.color.hex) || null,
      });
      // 连续编号副本（给联系表用）
      seq++;
      try { fs.copyFileSync(full, path.join(outDir, `frame_${pad(seq)}.jpg`)); } catch { /* ignore */ }
    }
  }

  let sheet = null;
  if (opts.sheet !== false && seq > 1) {
    sheet = contactSheet(ffmpeg, outDir, seq, Number(opts.cols) || 4, path.join(outDir, '_sheet.jpg'));
    if (!sheet.ok) notes.push('联系表生成失败：' + (sheet.note || '未知'));
  }

  const manifest = {
    at: new Date().toISOString(),
    source: file,
    outDir,
    shotCount: shots.length,
    perShot,
    frameCount: frames.length,
    failed,
    sheet: sheet && sheet.ok ? sheet.path : null,
    frames,
  };
  try { fs.writeFileSync(path.join(outDir, 'manifest.json'), JSON.stringify(manifest, null, 2), 'utf8'); }
  catch (e) { notes.push('manifest 写入失败：' + ((e && e.message) || e)); }

  return { ok: frames.length > 0, ...manifest, notes };
}

export function renderShotExport(r) {
  if (!r || !r.ok) return `关键帧导出未完成：${(r && r.note) || '无可用镜头表'}`;
  const L = [];
  L.push(`🖼 关键帧导出：${String(r.source).split(/[\\/]/).pop()}`);
  L.push('');
  L.push(`镜头 ${r.shotCount} 个　每镜 ${r.perShot} 帧　成功 ${r.frameCount} 张${r.failed ? `　失败 ${r.failed}` : ''}`);
  L.push(`输出目录：${r.outDir}`);
  if (r.sheet) L.push(`联系表：${r.sheet}`);
  L.push('');
  L.push('—— 帧清单（前 30）——');
  for (const f of (r.frames || []).slice(0, 30)) {
    L.push(`· 镜${pad(f.shot, 2)} ${f.atMs}ms（${Math.round(f.relPos * 100)}%）${f.hex ? ' ' + f.hex : ''}　${path.basename(f.path)}　${Math.round(f.bytes / 1024)}KB`);
  }
  if ((r.frames || []).length > 30) L.push(`…（其余 ${r.frames.length - 30} 张见 manifest.json）`);
  if (r.notes && r.notes.length) {
    L.push('', '—— 说明 ——');
    for (const n of r.notes) L.push('- ' + n);
  }
  return L.join('\n');
}

export default { exportShotFrames, renderShotExport };
