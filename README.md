# 逆向复刻工坊（@local/reverse-recreate）

> 当前版本 **1.1.0**（LPCF 第四轮增量：新增 `rr_audit` 状态库只读审计 + `GET /api/audit`；22 工具 / 30 路由 / 9 能力）。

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

## 二、二十二个工具（v2 新增 6 个，v3 新增 5 个，v4 新增 1 个，v1.1.0 新增 1 个）

### 原有 9 个（v1）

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
| `rr_trace` | 素材溯源（本地参考库 + 在线钩子） | `op`, `file`, `maxSeconds`, `online` |

### v2 新增 6 个

| 工具 | 作用 | 关键参数 |
| --- | --- | --- |
| `rr_deep` | **帧级深度取证**：精确到帧的切点（TC `HH:MM:SS:FF` + 帧号 + 毫秒）、每镜帧数/毫秒/切点类型、每镜色彩档案（主色HEX/亮度/饱和/对比/色温/色调/锐度/运动量/运动峰值）、逐帧亮度·饱和·运动曲线、色彩弧、调色分段预警 | `file`，可选 `project` `sensitive` `maxCuts` `maxShots` |
| `rr_identify` | **认源**：哪个作品/第几集/集内秒数区间/毫秒。`trace.moe` 多帧投票（动漫）+ AniList 元数据（集数/年份/评分/工作室/封面）+ 本地参考库（真人影视/游戏CG/二创）+ 音频结构（BGM/人声/静音段 + 节拍点）+ 需 key 的 audd（音乐）/ SauceNAO（插画）；**混剪判定**（多帧命中不同作品） | `op`=trace\|enroll\|list\|delete\|sources，`file`，`samples`，`auddToken` `sauceKey` `onlineUrl` |
| `rr_edl` | **1:1 复刻配方**：EDL（CMX 3600）、ffmpeg trim+concat 一次成片命令、逐镜切割命令、AE JSX、调色基准表（±Δ亮度/饱和/对比/色温）、节奏表（时长直方图 + 突变点） | `file`/`project`，`title` `compName` `out` |
| `rr_delete` | **删除与恢复**：删整个项目（移到 `state/trash/<批次>/` 可恢复）、删单条维度记录、列回收区、从批次恢复 | `op`=project\|record\|list-trash\|restore，`project` `dim` `batch` |
| `rr_image` | **图片全方位取证**：技术规格/色彩（主色板 TOP8·直方图·色温·暗角）/质感（锐度·噪声·块效应）/构图（九宫格·对称度）/指纹（aHash·dHash·pHash）/EXIF；图片库 scope=scan\|trace\|enroll\|list\|delete | `op`，`file`，`project` `size` `threshold` |
| `rr_adobe` | **Adobe 联动**：AE 独立 JSX（按镜头建合成/图层、调色调整层，无 alert 不卡无界面）、AE 高层动作 steps（`marker.add` 切点标记 + `grade.filmic`/`color.grade`）、PR 序列配方（`pr.seq.build` 逐镜 in/out + `pr.seq.markers`）、PS 调色建议数值 | `op`=from-video\|steps\|jsx\|from-image，`file`/`project`，`compName` `seqName` |

### v3 新增 5 个

| 工具 | 作用 | 关键参数 |
| --- | --- | --- |
| `rr_audio` | **音频全方位取证**：①响度 EBU R128（积分 LUFS / 响度范围 LRA / 真峰值 dBFS / 均值·最大电平 / 余量）并与短视频 -14、广播 -23 LUFS 基准算差；②结构分段（50ms 窗 RMS + 过零率 → 静音段 / 人声段 / 音乐段，全部带毫秒起止）；③节奏（onset 峰 → 节拍点毫秒表、拍间隔中位数、BPM、稳定度）；④**卡点对齐**：项目已跑过 `rr_deep` 时自动把切点与节拍点对齐，给 50/100/250ms 命中率与平均偏移；⑤机械判据（过响/过轻/削波风险/动态过大/不是卡点剪法） | `file`，可选 `project`（借切点做卡点）`maxSeconds` |
| `rr_shots` | **镜头关键帧导出**：把帧级取证的镜头表变成可看的图片证据——每镜抽 N 帧（默认 3：10%/50%/90%，可 1–5）存 `sh003_b.jpg`，并生成联系表 `_sheet.jpg`（平铺黑底）+ `manifest.json`。取证里的「主色 #c4c5d6 / 亮度 0.70」必须能对回真实画面才可验收 | `file` 或 `project`，`out` `perShot` `maxShots` `cols` `sheet` `scale` `accurate` |
| `rr_match` | **复刻对拍验收（做完了必须验）**：op=video 逐项对拍原片与成品——时长差(ms)、镜头数差、切点对齐（归一时间轴贪心匹配 → 命中率/平均偏移/最大偏移/缺失与多出）、10 段色彩弧差（RGB 距离/亮度/饱和/色温）、镜头时长分布余弦相似度、运动量差 → 加权机械分 0–100 + 判定（可交付/需小修/需大修/不复刻）+ 待修清单；op=image 两版图的 pHash·dHash·aHash 距离 + 亮度饱和对比色温差 | `op`=video\|image，`ref` `test`（路径或项目 id），`project` `tolSec` |
| `rr_style` | **风格档案**：一组同风格素材（同作者/同系列/同账号）→ 统一风格向量（亮度/饱和/对比/色温/色调/噪声/锐度/块效应/暗角/镜长中位/切点密度/响度/BPM）+ ①一致性（每维 cv 与总一致性）②离群条目（中位+MAD 判定，哪一条不像这一批）③可执行参数（PS 曲线/色相饱和/色彩平衡数值、AE grade.filmic 的 vibrance+exposure、剪辑节奏指标、音频目标 LUFS） | `files[]` 或 `dir`，`max` `project` `size` |
| `rr_batch` | **素材池批量体检**：扫目录（可递归）逐个取规格（宽高/帧率/时长/码率/编码/采样率/声道/体积），给可解释价值分 0–100（分辨率、码率、时长合适度、帧率、是否有音轨、编码各加权），判定 gold(≥80)/usable(≥55)/weak(≥30)/reject，输出按分排序表 + 四档数量 + 总体积。用途：一堆素材先判「哪些够格用、哪些是废料」 | `dir`，`recursive` `max` `minScore` `project` |

### v4 新增 1 个（v5 起扩成「全级别指纹」）

| 工具 | 作用 | 关键参数 |
| --- | --- | --- |
| `rr_vindex` | **本地视觉检索索引 + 全级别指纹**（认真人电影/电视剧/游戏CG/二创的画面出处，**零 key、完全离线**）。三级匹配：①**文件级**——整文件 SHA-256（分块读，单文件上限 20GB）完全一致直接判「同一文件」，置信度 1.0；②**帧级**——每帧 pHash/dHash/aHash，抽帧步长按体积分档（>1GB 2s / >200MB 1s / 其余 0.5s，长片再按 600 帧上限自动放宽），查询时全库汉明近邻 + 多帧投票得出「作品 + 时间偏移 + 命中率 + 置信度」，偏移只用强命中（汉明 ≤10）计算、自动判混剪；③**元数据级**——宽高/帧率/时长/字节数/mtime 一并入库。`op=scan` 一次扫整个素材目录把**全部源片**建档（size+mtime 与指纹版本都未变才跳过、只缺文件级指纹时只补哈希不重抽帧、单文件失败不中断）；`op=enroll` 建单个；`op=query` 三级匹配；`op=list`/`op=delete` 管理。黑场/纯色/淡出帧自动跳过（否则撞图） | `op`=scan\|enroll\|query\|list\|delete，`dir` `file` `title` `samples` `maxDist` `exact` `recursive` `max` `skipExisting` `project` |

### v1.1.0 新增 1 个（状态库只读审计）

| 工具 | 作用 | 关键参数 |
| --- | --- | --- |
| `rr_audit` | **状态库只读审计**（零写盘、零 spawn、纯离线）：`op=check`（默认）扫 `state/` 下项目档案/视觉索引/图片库/参考库/作业/回收区/日志，报损坏 JSON、id 不一致、索引缺明细/孤儿分片、项目孤儿产物、残留 `.tmp-*`、僵尸 running 作业、未知维度/置信度等，按 error/warn 分级并给 `PASS/WARN/FAIL`；`op=digest` 对状态树逐文件 SHA-256 生成可复现清单指纹（整体 + 分区 digest，`detail=true` 列明细），用来证明操作前后数据一字未改。`scope` 可缩到 projects\|vindex\|images\|refs\|jobs\|trash\|logs；`stateDir`（或环境变量 `RR_STATE_DIR`）可指向临时夹具做隔离自测；对应 `GET /api/audit` | `op`=check\|digest，`scope`，`stateDir`，`detail` |

- 只读保证：不 mkdir、不写文件、不删文件、不 spawn 外部进程、不联网；不调用会自愈写盘的 `listVindex` / `ensureImageLib` 之类老函数（缺 `index.json` 只报 `vindex-index-missing`，缺 `images.json` 按空库计、不创建）。
- 发现码：error —— `invalid-json` `project-shape` `project-id-mismatch` `vindex-index-missing` `vindex-index-invalid` `vindex-index-shape` `vindex-entry-shape` `vindex-bad-id` `vindex-duplicate-id` `vindex-missing-detail` `vindex-detail-shape` `vindex-id-mismatch` `vindex-frames-missing` `images-shape` `ref-shape` `job-shape`；warn —— `leftover-tmp` `project-bad-filename` `project-unknown-medium` `project-intake-missing` `project-unknown-dim` `project-record-shape` `project-unknown-confidence` `project-orphan-artifact` `vindex-bad-sha256` `vindex-frame-count-mismatch` `vindex-orphan-detail` `images-record-shape` `images-duplicate-id` `ref-missing-id` `ref-duplicate-id` `job-id-mismatch` `job-bad-status` `job-stale-running` `trash-empty-batch` `trash-loose-entry`；提示（不计入判定）—— `state-missing` `unknown-entry` `job-expired` `vindex-source-missing` `images-source-missing` `refs-source-missing` 等。

### 常用配合链路

| 目标 | 工具顺序 |
| --- | --- |
| 把一个视频彻底摸清 | `rr_deep`（帧级）→ `rr_audio`（声音+卡点）→ `rr_shots`（抽帧看图）→ `rr_identify`（是什么） |
| 复刻并验收 | `rr_deep` → `rr_edl`（EDL/ffmpeg/AE）→ 做出成品 → `rr_match`（对拍打分） |
| 做同风格的一批 | `rr_style`（抽统一向量+离群）→ `rr_batch`（筛够格素材）→ `rr_adobe`（AE/PR 落地） |
| 设计稿/封面 | `rr_image`（取证）→ `rr_match op=image`（与参考图对拍）→ `rr_adobe op=from-image`（PS 数值） |

### 认源覆盖范围与边界（诚实说明）

- **动漫/番剧**：`trace.moe` 公开接口，免 key，已实测可用（多帧投票 + AniList 元数据补全）。
- **真人影视 / 游戏CG / 二创**：没有免费公开的通用帧识别接口 —— 三条可自持的路：①`rr_identify op=enroll` 音视频指纹库；②**`rr_vindex` 本地视觉索引**（v5 起含文件级 SHA-256 + 帧级 pHash，画面 → 作品 + 时间偏移，零 key）；③`RR_TRACE_URL` 自建代理（仓库自带 `acr-proxy.mjs`，一条命令起服务：`node acr-proxy.mjs --port 8771`，设 `RR_TRACE_URL=http://127.0.0.1:8771/identify`）。
- **ACRCloud 音乐识别**（v4，需 key）：`RR_ACR_HOST` / `RR_ACR_KEY` / `RR_ACR_SECRET`（或写进 `state/acr.json`，插件只读不写）。**它只认音乐/BGM（曲名·艺术家·专辑·曲内偏移），不认影视画面** —— 那是 `rr_vindex` 的活；没配 key 时如实标 needKey，不影响视觉检索。签名器已用 RFC 2202 向量与长度断言验过，但真实联网识别需你的 key 才能实测。
- **音乐/BGM**：本地指纹（spectral peak 星座图，见 provenance.js）或 audd（需 `RR_AUDD_TOKEN`）。
- **插画/漫画/游戏立绘**：SauceNAO（需 `RR_SAUCENAO_KEY`）。
- `rr_identify op=sources` 随时列出「哪些源现在可用、哪些需要 key」——不编造能力。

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
6. **取证区（v2/v3）**：帧级深度取证 / 生成复刻配方 / 认源 / 音频取证 / 关键帧导出+联系表 / 复刻对拍验收 / 风格档案 / 素材池批量体检——每张卡都直接出可核数字与落盘路径。
7. **回收区**：被删项目列在这里，一键恢复。

## 五、数据落盘

```
<插件目录>/state/
  projects/<id>.json        项目档案（intake 增量合并）
  <id>.spec.md              1:1 复刻规格
  <id>.plan.md              工程性生产方案
  <id>.framescan.json       帧级取证结果（rr_deep 落盘，供 rr_edl / rr_adobe 复用不重扫）
  <id>.identify.json        认源结果
  <id>.image.json           图片取证结果
  <id>.edl / .ae.jsx / .recipe.md / .grade.json / .rhythm.json   1:1 复刻产物
  <id>.adobe.json           AE steps + PR 配方
  <id>.audio.json           音频取证结果（rr_audio 落盘）
  <id>.shots.json           关键帧导出清单（含联系表路径与每帧时间/主色）
  <id>.match.json           对拍验收报告（分数/判定/逐项差）
  <id>.style.json           风格档案（统一向量/一致性/离群/可执行参数）
  <id>.batch.json           素材池体检结果（逐文件价值分）
  trash/<批次>/             被删项目（移入此处，可恢复；不会物理删除）
  images.json               图片库（pHash/dHash 索引）
  refs/                     音视频参考库（provenance 指纹）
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

v2 / v3 各补一个自检：

```bash
node verify-v2.mjs          # 帧级取证/认源源表/1:1复刻配方/删除恢复/图片取证/Adobe配方
node verify-v3.mjs          # 音频取证/关键帧导出/对拍验收/风格档案/素材池体检（全部真文件真跑）
node verify-v5.mjs          # 全级别指纹：文件级 SHA-256 / 同字节不同路径 / 裁剪重编码帧级定位 / 批量建档幂等
node verify-audit.mjs       # rr_audit 状态库只读审计：check 全码命中 / digest / tool+路由 / 夹具与生产 state 哈希前后一致 / 版本与数量一致（os.tmpdir + RR_STATE_DIR 隔离）
```

八套全绿（当前 `verify-core` 457/457、`smoke` 141/141、`verify-routes` 37/37、`verify-guard` 10/10、`verify-v2` 52/52、`verify-v3` 54/54、`verify-v4` 42/42、`verify-v5` 29/29）。`verify-v3` 里的 ffmpeg 段落缺工具时按 SKIP 计、不判失败，但仍会打印缺什么；`verify-v4`/`verify-v5` 用真实样本视频实测（自带自清理，不污染 state）。

## 八、HTTP 路由（`/reverse-recreate`，30 个唯一端点：GET 10 + POST 23，其中 3 条路径 GET/POST 同名）

只读（GET）：`/api/status`（含 `mountState` 挂载自检：tools 数量 / routes 是否注册）、`/api/schema`、`/api/doctor`（可带 `?medium=` 取单媒介切片与安装命令；**探测结果带 60s TTL 缓存 + 并发去重**，因为 `detectAll()` 要逐个 spawn 外部工具、耗时数秒，不能每次请求都重跑）、`/api/projects`、`/api/project?id=`、`/api/analyze?path=`（**异步**，见下）、`/api/job?id=`（轮询作业结果）、`/api/audit`（v1.1.0：状态库只读审计，`?op=check|digest&scope=all|projects|vindex|images|refs|jobs|trash|logs&detail=1`，返回 `{ok, report, text}`）。

写操作（POST，需请求头 `X-RR: 1` 防 CSRF）：`/api/project`、`/api/record`（返回 `recorded`/`unknown`/`skipped`）、`/api/set`、`/api/spec`、`/api/plan`、`/api/probe`、`/api/analyze`。

新增路由（v2）：`POST /api/deep`、`POST /api/identify`、`POST /api/edl`（均为异步作业 202+jobId，轮询 `/api/job`）；`POST /api/image`（同步单图取证）；`POST /api/project-del`、`POST /api/record-del`、`POST /api/trash`（`{restore:batch}` 恢复，不带则列回收区）；`GET /api/trash`。

新增路由（v3）：`POST /api/audio`、`POST /api/shots`、`POST /api/match`、`POST /api/style`、`POST /api/batch`（除 `match op=image` 同步返回外都是异步作业 202+jobId）；带 `project` 时结果自动落盘到 `state/projects/<id>.<kind>.json`。

新增路由（v4）：`POST /api/vindex`（`{op:'enroll'|'query'|'list'|'delete', file, title, id}`，同步返回——建库几十帧、查询几帧）；`POST /api/identify` 额外接受 `skipVindex` / `skipAcr` / `maxDist` / `onlineUrl`。自建识别服务 `acr-proxy.mjs` 自带 `GET /health`、`GET /index`、`POST /identify|enroll|query`（契约与 `RR_TRACE_URL` 钩子一致）。

v5 起 `/api/vindex` 增加 `op:'scan'`（`{dir, recursive, max, skipExisting}`，批量扫目录建档，同步返回汇总）。

### 异步分析作业（`/api/analyze` → `/api/job`）

长活（ffprobe/ffmpeg 分析大文件可达数分钟）**绝不在 webServer 线程里同步跑**——否则一次分析会把同进程所有路由一起冻住。流程：

```
POST/GET /api/analyze  →  202 { ok:true, jobId, status:"running" }   （立即返回，不阻塞）
GET  /api/job?id=<jobId>  →  { ok, status:"running"|"done"|"error", jobId, result?, error? }
```

- 作业状态落 `state/jobs/<jobId>.json`，由 `lib/job-runner.mjs` 子进程写入（零依赖、原子写）。
- 并发上限 `MAX_LIVE_JOBS = 4`：超限返回 `429`（防 fork 炸弹）。
- 作业文件保留 24h，自动清理（`JOB_KEEP_MAX = 200` 兜底）。
