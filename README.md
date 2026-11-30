# 逆向复刻工坊（@local/reverse-recreate）

把任意**创意成品**（设计稿 / 剪辑成片 / 三维模型 / 文档排版 / 音乐）从零开始**全方位逆向拆解**，产出一份 **1:1 复刻规格**与一份**工程性生产方案**——后者把「人类团队」的角色分工翻译成**单个 agent 可独立执行的拓扑任务 DAG**。

它不给「差不多像」的模糊描述，而是给**可填、可核、可验收**的维度档案：每个媒介拆成 3 个层级 × N 个维度，核心维度填满才允许出规格，缺什么一目了然。

## 一、它解决什么

| 人类团队里谁做 | 这个插件怎么替代 |
| --- | --- |
| 主设 / 美术指导（定调、定规格） | `rr_schema` 给出该媒介的**全方位逆向清单**（层级/维度/取数方式/关注点） |
| 各专项（排版、调色、拓扑、混音…） | `rr_record` 逐维度写入「值 + 依据 + 置信度」，增量合并、跨轮可续 |
| 技术把关（能不能落地） | `rr_probe` 直接 ffprobe 取真实技术参数（编码/分辨率/帧率/响度…）；`rr_analyze` 再做切点/镜长/画面/音频特征并判定成片类型 |
| 项目经理（排期、分工、验收） | `rr_plan` 生成阶段 + 任务 DAG + 单 agent 执行序 + 里程碑验收 |
| 交付规格书 | `rr_spec` 输出 1:1 复刻规格 Markdown |

## 二、八个工具

| 工具 | 作用 | 关键参数 |
| --- | --- | --- |
| `rr_schema` | 列媒介 / 看某媒介的完整拆解清单 | `medium`（省略=列全部） |
| `rr_project` | 项目管理：新建/列表/查看/更新 | `op`=new\|list\|get\|set，`name` `medium` `reference` `notes` |
| `rr_record` | 写入逆向结果（增量合并） | `project`，`values`={维度id: 内容} |
| `rr_spec` | 生成并落盘 1:1 复刻规格 | `project` |
| `rr_plan` | 生成并落盘工程性生产方案（任务 DAG） | `project` |
| `rr_probe` | ffprobe 取数（可自动写进项目） | `file`，可选 `medium` `project` |
| `rr_doctor` | 工具链体检：按媒介给 READY / DEGRADED / BLOCKED + 缺失清单 + 安装命令 | 可选 `medium` `install` |
| `rr_analyze` | 成片分析：ffprobe 元数据 + 切点/镜长 + 画面抽样 + 音频 → 类型判定+置信度+依据（可写回项目） | `file`，可选 `project` `medium` `sample` |

五种媒介：`design`（平面/UI）· `video`（剪辑/影视）· `model3d`（建模）· `document`（文档/排版）· `music`（音乐/音频）；未知媒介自动落 `generic`（万能模板）。

### 工具依赖哲学（行业级做法）

插件本体**零 npm 依赖**（纯 Node 内置模块）——它只做**编排 + 档案 + 规格 + 方案**这一层。真正吃算力的媒体活（ffmpeg 转码、Blender 建模、AE/PR 合成、LibreOffice 排版、Demucs 分轨、basic-pitch 采谱…）**委托给你自己安装的专业工具**，插件负责**声明 / 检测 / 指引 / 优雅降级**：

- `rr_doctor` 按媒介给出三档：`READY`（必需工具齐）· `DEGRADED`（能跑，但缺推荐工具，效果打折）· `BLOCKED`（缺必需工具，该媒介暂时不可复刻），并列出缺失项与**一键安装命令**。
- 依赖**永不打包、永不自动安装**：装什么、装哪版由你按机器与授权决定；插件只把「缺什么、怎么补」说清楚。
- 检测在**调用时**执行（不会拖慢插件启动），优先认本机已知安装路径（如 Python、Blender、Adobe、ffmpeg）。

## 三、四阶段流水线（所有媒介同构）

```
P1 侦察取数  →  P2 逐维建档（全方位逆向）  →  P3 逐维复刻制作  →  P4 组装验收
```

- **P1**：`rr_probe` + `rr_schema` 拿到客观事实与清单。
- **P2**：每个维度一个任务，`rr_record` 填「值/依据/置信度」；不填核心维度就不许进 P3。
- **P3**：每个维度一个复刻任务，依赖它自己的 P2 建档任务。
- **P4**：`rr_spec` → `rr_plan` 组装，再按里程碑 M1–M3 验收。

`rr_plan` 里每个任务都带 `id / phase / owner（原人类角色）/ out（交付物）/ deps`，并按**拓扑序**给出「单个 agent 从头到尾的执行顺序」，所以一个人（一个 agent）就能完整跑完，不需要真的组队。

## 四、面板（档案记录前端）

侧栏「逆向复刻工坊」→ 主面板：

1. **新建项目**：填项目名、选媒介、填参考来源（URL / 本地文件 / 一句描述）。
2. **逐维建档**：核心维度带 ★，每条显示「怎么取数 + 用哪个工具」，两个输入框填「提取值」与「依据/取证」，保存即增量落盘。
3. **完整度条**：只统计核心维度，填满 100% 才建议出规格。
4. **三个产出按钮**：生成 1:1 复刻规格 / 生成工程性生产方案 / 刷新；结果直接在面板内预览。
5. 项目列表可随时打开历史档案继续填。

## 五、数据落盘

```
<插件目录>/state/
  projects/<id>.json        项目档案（intake 增量合并）
  <id>.spec.md              1:1 复刻规格
  <id>.plan.md              工程性生产方案
  jobs/<jobId>.json         后台分析作业状态（running/done/error，24h 后自动清理）
  logs/                     运行日志
```

零外部 npm 依赖（仅 Node 内置模块）。重型媒体能力由 `rr_doctor` 检测的外部专业工具承担（用户自装，见「工具依赖哲学」）。

### 档案置信度与覆盖保护

每条维度存 `{ value, evidence, confidence }`，`confidence` 是加权完整度的依据：

| confidence | 权重 | 含义 |
| --- | --- | --- |
| `stated` / `exact` / `high` | 1.0 | 人工陈述 / 精确取数 / 高可信（**受保护**） |
| `evidence`（旧记录/未知） | 1.0 | 视为人工值 |
| `medium` | 0.75 | 中等可信 |
| `guess` / `low` / `推测` | 0.35 | 自动判类等启发式猜测 |

**覆盖保护**：`rr_record` 写入时，若目标维度已有高可信人工值（权重 1.0），低可信写入（`guess/medium`…）会被**跳过**并在返回的 `skipped[]` 里列明原因（`existing-human-value`）；只有 `newW >= prevW`（如人工纠正人工、或显式 `force:true`）才覆盖。启发式自动判类（`rr_analyze` 写回）一律标 `guess` + 证据「analyze.js 自动判类（启发式）」，因此**永远不会冲掉你手填的值**。加权完整度 = Σ权重 / N（N=核心维度数），猜测维度的分数增量只有人工值的三分之一左右。


## 六、安装与注册（desktop profile）

1. 目录放在 `C:\Users\33848\.deepseekharness\reverse-recreate-plugin`。
2. 在 `C:\Users\33848\.dsh\profiles\desktop\package.json`：
   - `dependencies` 加 `"@local/reverse-recreate": "link:C:/Users/33848/.deepseekharness/reverse-recreate-plugin"`
   - `dsh.profile.bundles` 加 `"@local/reverse-recreate"`
3. 建 junction：`node_modules\@local\reverse-recreate` → 插件目录（或 `pnpm install` 自动 link）。
4. **重启 DSH 桌面端**（工具表在进程启动时静态注册，`lib/*.js` 不热更）。

## 七、自检

```bash
node verify-core.mjs        # 纯逻辑：schema/项目管理/完整度/规格/DAG/方案/ffprobe/持久化
node smoke.mjs              # 真 import：宿主 tools 定义 + 客户端 bundle 在假 window/React 里真跑 apply
node verify-routes.mjs      # 路由契约：假 ctx 起真 HTTP 服务，走完 202+jobId→轮询、doctor 缓存、429 上限、过期作业清理
node verify-guard.mjs       # 覆盖保护：guess 不冲人工值、force 才覆盖、加权完整度增量
```

四个脚本都随包发布、可直接在插件根目录运行。必须全绿（当前 `verify-core` = ALL PASS 457/457、`smoke` = 63/63、`verify-routes` = 27/27、`verify-guard` = 10/10）。

## 八、HTTP 路由（`/reverse-recreate`）

只读（GET）：`/api/status`（含 `mountState` 挂载自检：tools 数量 / routes 是否注册）、`/api/schema`、`/api/doctor`（可带 `?medium=` 取单媒介切片与安装命令；**探测结果带 60s TTL 缓存 + 并发去重**，因为 `detectAll()` 要逐个 spawn 外部工具、耗时数秒，不能每次请求都重跑）、`/api/projects`、`/api/project?id=`、`/api/analyze?path=`（**异步**，见下）、`/api/job?id=`（轮询作业结果）。

写操作（POST，需请求头 `X-RR: 1` 防 CSRF）：`/api/project`、`/api/record`（返回 `recorded`/`unknown`/`skipped`）、`/api/set`、`/api/spec`、`/api/plan`、`/api/probe`、`/api/analyze`。

### 异步分析作业（`/api/analyze` → `/api/job`）

长活（ffprobe/ffmpeg 分析大文件可达数分钟）**绝不在 webServer 线程里同步跑**——否则一次分析会把同进程所有路由一起冻住。流程：

```
POST/GET /api/analyze  →  202 { ok:true, jobId, status:"running" }   （立即返回，不阻塞）
GET  /api/job?id=<jobId>  →  { ok, status:"running"|"done"|"error", jobId, result?, error? }
```

- 作业状态落 `state/jobs/<jobId>.json`，由 `lib/job-runner.mjs` 子进程写入（零依赖、原子写）。
- 并发上限 `MAX_LIVE_JOBS = 4`：超限返回 `429`（防 fork 炸弹）。
- 作业文件保留 24h，自动清理（`JOB_KEEP_MAX = 200` 兜底）。
