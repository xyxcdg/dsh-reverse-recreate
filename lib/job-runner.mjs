/**
 * 逆向复刻工坊 · 后台分析作业执行器（子进程）
 *
 * 为什么单独成进程：ffprobe/ffmpeg 是同步外部调用，若跑在 webServer 的
 * 事件循环线程里，会把同进程所有其它路由一起冻住数分钟。所以 analyze
 * 路由只落一个 job 文件、spawn 本进程去跑，路由立即返回 202 + jobId。
 *
 * 用法：node job-runner.mjs <jobFile>
 *   - 读 jobFile（{ id, file, sample }）
 *   - 跑 analyzeFile
 *   - 原子写回 { status:'done'|'error', result|error, finishedAt }
 *
 * 零依赖，只 import 同目录 analyze.js（纯 Node 内置模块）。
 * 在 Electron 宿主里由 index.js 以 ELECTRON_RUN_AS_NODE=1 启动，等同 node。
 */
import fs from 'node:fs';
import path from 'node:path';
import { analyzeFile } from './analyze.js';
import { traceFile } from './provenance.js';
import { frameScan } from './framescan.js';
import { identifyFile } from './identify.js';
import { renderRecipe } from './edl.js';
import { imageScan } from './image.js';

function writeJsonAtomic(file, obj) {
  const tmp = file + '.tmp-' + process.pid;
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2), 'utf8');
  fs.renameSync(tmp, file);
}

function nowIso() {
  return new Date().toISOString();
}

async function main() {
  const jobFile = process.argv[2];
  if (!jobFile) {
    process.exitCode = 2;
    return;
  }
  let job = {};
  try {
    job = JSON.parse(fs.readFileSync(jobFile, 'utf8'));
  } catch (e) {
    try {
      writeJsonAtomic(jobFile, { status: 'error', error: '读取作业文件失败：' + (e && e.message || e), finishedAt: nowIso() });
    } catch { /* ignore */ }
    process.exitCode = 1;
    return;
  }

  const startedAt = nowIso();
  try {
    // 按 job.type 分派：trace=素材溯源，其余=通用分析
    let result;
    if (job.type === 'trace') {
      result = await traceFile(job.file, job.opts || {});
    } else if (job.type === 'deep') {
      result = frameScan(job.file, job.opts || {});
    } else if (job.type === 'identify') {
      result = await identifyFile(job.file, job.opts || {});
    } else if (job.type === 'edl') {
      const scan = frameScan(job.file, job.opts || {});
      result = scan && scan.ok ? renderRecipe(scan, job.opts || {}) : { ok: false, note: (scan && scan.note) || '取证失败' };
    } else if (job.type === 'image') {
      result = imageScan(job.file, job.opts || {});
    } else {
      result = analyzeFile(job.file, { sample: job.sample });
    }
    writeJsonAtomic(jobFile, {
      ...job,
      status: result && result.ok ? 'done' : 'error',
      result,
      error: result && !result.ok ? (result.note || '分析失败') : undefined,
      startedAt,
      finishedAt: nowIso(),
    });
  } catch (e) {
    writeJsonAtomic(jobFile, {
      ...job,
      status: 'error',
      error: String((e && e.message) || e),
      startedAt,
      finishedAt: nowIso(),
    });
    process.exitCode = 1;
  }
}

main();
