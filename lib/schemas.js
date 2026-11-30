/**
 * 逆向复刻工坊 · 多媒介「全方位逆向」拆解schema
 *
 * 每个媒介 = 三个抽象层级(levels) + 一组拆解维度(dimensions) + 团队角色(roles)。
 *  - levels：宏观(整体/调性) → 中观(结构/组件) → 微观(细节/参数)，对应「全方位」
 *  - dimensions：要提取/测量的具体字段；core=true 计入完整度打分
 *  - roles：把人类团队分工映射成 agent 可执行任务；owns 指向它负责的维度
 *  - toolchain：本机可用的复刻工具链（真实工具，非虚构）
 *  - probe：对参考文件做技术取数的提示（ffprobe / PIL 等）
 *
 * 全部纯数据，零依赖，可被 node 直接 import 做校验。
 */

export const MEDIA = 'design|video|model3d|document|music|generic';

// 通用三级抽象（所有媒介共享的骨架说明）
const LEVELS_3 = (macro, meso, micro) => ([
  { id: 'macro', name: '宏观 · 整体', goal: macro },
  { id: 'meso', name: '中观 · 结构', goal: meso },
  { id: 'micro', name: '微观 · 细节', goal: micro },
]);

export const SCHEMAS = {
  design: {
    id: 'design',
    label: '设计 / 平面·UI',
    icon: '🎨',
    summary: '视觉系统、版式、组件与像素级细节的 1:1 复刻',
    levels: LEVELS_3('定调性与视觉系统：风格、色彩气质、品牌感', '拆版式与组件：栅格、板块、可复用组件', '抠像素级：字号行高、圆角、阴影、动效曲线'),
    dimensions: [
      { id: 'canvas', name: '画布规格', core: true, guide: '尺寸/分辨率/宽高比/出血/安全区/单位(px@1x,dp)/栅格系统', tool: '浏览器DevTools量版式 / PIL读像素' },
      { id: 'palette', name: '色板', core: true, guide: '主色/辅色/中性色/语义色：HEX值 + 使用占比% + 使用场景', tool: 'PIL取主色 kmeans / 取色器' },
      { id: 'typography', name: '字体系统', core: true, guide: '字族/字重/字号阶梯(rem px)/行高/字距/中英混排规则', tool: 'DevTools computed style' },
      { id: 'grid', name: '网格布局', core: true, guide: '列数/栏宽/gutter/边距/基线网格/断点', tool: 'DevTools / 截图量距' },
      { id: 'spacing', name: '间距系统', core: false, guide: '间距刻度(4/8基数)/节奏/亲密性原则', tool: 'DevTools' },
      { id: 'components', name: '组件', core: true, guide: '按钮/卡片/输入/图标：尺寸/状态(hover/active/disabled)/圆角', tool: '截图+DevTools' },
      { id: 'iconography', name: '图标风格', core: false, guide: '线性/填充/圆角半径/描边宽/图标栅格(24px)', tool: '截图量测' },
      { id: 'imagery', name: '图像风格', core: false, guide: '摄影/插画/纹理/滤镜/构图比例/主题色', tool: 'ComfyUI生成备选 / PIL分析' },
      { id: 'motion', name: '动效', core: false, guide: '缓动曲线(cubic-bezier)/时长(ms)/位移/交互反馈', tool: '录屏逐帧 / DevTools Animations' },
      { id: 'depth', name: '光影与材质', core: false, guide: '阴影(x,y,blur,spread,color)/圆角/描边/层级阴影', tool: 'DevTools box-shadow' },
      { id: 'a11y', name: '可访问性', core: false, guide: '对比度(AA≥4.5:1)/最小字号/焦点态/触达区≥44px', tool: '对比度计算' },
      { id: 'brand', name: '品牌元素', core: false, guide: 'logo用法/留白比例(clear space)/禁用变形', tool: '截图量测' },
    ],
    roles: [
      { id: 'art-director', name: '美术指导', owns: ['palette', 'imagery'], watch: '整体调性与品牌一致性', agentTask: '定色板/字体/整体风格，产出视觉方向说明' },
      { id: 'designer', name: '平面/UI 设计', owns: ['canvas', 'grid', 'spacing', 'components', 'iconography', 'depth'], watch: '版式与组件规格精确', agentTask: '产出像素级版式与组件规格表' },
      { id: 'motion', name: '动效设计', owns: ['motion'], watch: '曲线与时长', agentTask: '复刻动效参数与交互反馈' },
      { id: 'copy', name: '文案', owns: ['typography'], watch: '中英混排与层级', agentTask: '对齐字体层级与文案排版规则' },
      { id: 'frontend', name: '前端实现', owns: ['a11y', 'brand'], watch: '可落地性', agentTask: '把规格转成 CSS/组件代码并验收对比度' },
      { id: 'qa', name: '质检', owns: [], watch: '与参考图逐项比对', agentTask: '逐维度核对复刻结果与参考的差异' },
    ],
    toolchain: [
      { name: '像素/取色取数', how: 'PIL 读尺寸与主色，截图逐区量距' },
      { name: '视觉比对', how: '复刻图与参考图并排/叠加差异，逐维核对' },
      { name: '素材生成', how: 'ComfyUI 生成图标/配图备选' },
      { name: '实现', how: 'HTML/CSS/组件代码，DevTools 回读 computed style' },
    ],
    probe: ['image'],
  },

  video: {
    id: 'video',
    label: '剪辑 / 影视',
    icon: '🎬',
    summary: '分镜、节奏、调色、声音的 1:1 复刻',
    levels: LEVELS_3('叙事结构与整体风格：主题、情绪、观看预期', '段落与节奏：分镜流、剪辑点、段落功能', '帧级与调色：精确时间码、转场、色彩参数'),
    dimensions: [
      { id: 'spec', name: '技术规格', core: true, guide: '分辨率/帧率/时长/码率/编码/宽高比/色彩空间/音频采样', tool: 'ffprobe -show_streams -show_format' },
      { id: 'shotlist', name: '分镜表', core: true, guide: '镜号/景别(远全中近特)/机位/运镜/时长(帧)/画面内容', tool: '逐帧抽帧 + 时间码' },
      { id: 'structure', name: '结构', core: true, guide: '片头/起/承/转/合/高潮/片尾 的时间点与功能', tool: '时间轴标注' },
      { id: 'pacing', name: '节奏', core: true, guide: '剪辑点密度/平均镜头时长(s)/卡点BPM/呼吸感', tool: '数剪辑点 ÷ 时长' },
      { id: 'transitions', name: '转场', core: false, guide: '类型(硬切/叠化/划像/缩放)/时长/使用位置', tool: '逐切点看' },
      { id: 'colorgrade', name: '调色', core: true, guide: '风格(LUT名)/对比/饱和/色温/阴影高光倾向', tool: 'PR Lumetri / 抽帧取色' },
      { id: 'audio', name: '声音', core: true, guide: 'BGM曲目/卡点/音效清单/人声/混音电平(LUFS)', tool: 'ffprobe + 听感标注' },
      { id: 'subtitles', name: '字幕', core: false, guide: '字体/字号/描边/位置/入出方式/时长', tool: '抽帧看字幕样式' },
      { id: 'titles', name: '花字包装', core: false, guide: '片头/角标/转场页/信息图 的样式与出现时机', tool: '抽帧' },
      { id: 'camerawork', name: '镜头语言', core: false, guide: '构图/焦段/景深/运动方向/主观视角', tool: '逐镜标注' },
      { id: 'versions', name: '多版本', core: false, guide: '横版/竖版/方版适配与重构图', tool: '分版本导出' },
    ],
    roles: [
      { id: 'director', name: '编导/导演', owns: ['structure', 'camerawork'], watch: '叙事与镜头意图', agentTask: '定结构与镜头语言，产出脚本与分镜意图' },
      { id: 'editor', name: '剪辑', owns: ['spec', 'shotlist', 'pacing', 'transitions'], watch: '时间码与切点', agentTask: '产出分镜表与精确剪辑点表' },
      { id: 'colorist', name: '调色', owns: ['colorgrade'], watch: '色彩风格一致', agentTask: '复刻调色参数(LUT/对比/色温)' },
      { id: 'sound', name: '声音', owns: ['audio'], watch: '卡点与电平', agentTask: '产出BGM/音效清单与混音电平原' },
      { id: 'mograph', name: '包装', owns: ['titles', 'subtitles'], watch: '字效与时机', agentTask: '复刻花字/字幕样式与出现时机' },
      { id: 'ops', name: '运营', owns: ['versions'], watch: '多平台适配', agentTask: '产出多版本适配规格' },
    ],
    toolchain: [
      { name: '技术取数', how: 'ffprobe 读分辨率/帧率/时长/码率/编码/音频' },
      { name: '剪辑/调色', how: 'Premiere Pro 2026 (D:\\Program Files\\Adobe) / After Effects 2025' },
      { name: '抽帧分析', how: 'ffmpeg 按秒/按切点抽帧逐镜标注' },
      { name: '对比验收', how: '复刻片与参考逐段并排/差异帧' },
    ],
    probe: ['video', 'audio'],
  },

  model3d: {
    id: 'model3d',
    label: '建模 / 3D',
    icon: '🧊',
    summary: '形体、拓扑、材质、光照的 1:1 复刻',
    levels: LEVELS_3('形体与比例：三视图、体块关系、整体轮廓', '拓扑与UV：面数预算、布线、UV 展开', '材质与细节：PBR、光照、倒角磨损'),
    dimensions: [
      { id: 'silhouette', name: '轮廓与比例', core: true, guide: '三视图/关键尺寸/体块比例关系/对称轴', tool: '参考图量测(blender_rt img_measure)' },
      { id: 'topology', name: '拓扑', core: true, guide: '面数预算/布线走向/四边面密度/镜像对称', tool: 'Blender stats (bpy 面/点/边)' },
      { id: 'uv', name: 'UV 展开', core: false, guide: 'UV利用率/接缝位置/纹素密度(px per unit)', tool: 'Blender UV' },
      { id: 'material', name: 'PBR 材质', core: true, guide: '基础色/金属度/粗糙度/法线/高度/透射', tool: 'Blender 材质节点' },
      { id: 'lighting', name: '光照', core: true, guide: 'HDRI/主辅轮廓光/色温/强度/三点光比例', tool: 'Blender 灯光' },
      { id: 'rig', name: '绑定', core: false, guide: '骨骼层级/权重/控制器/IK', tool: 'Blender Armature' },
      { id: 'animation', name: '动画', core: false, guide: '关键帧/循环/时长/FPS/缓动', tool: 'Blender NLA' },
      { id: 'details', name: '细节', core: false, guide: '倒角/磨损/贴花/纹理/Normal细节', tool: 'Blender 修改器' },
      { id: 'export', name: '导出', core: false, guide: '格式(FBX/GLB)/单位/朝向(-Y forward)/减面LOD', tool: 'Blender export' },
    ],
    roles: [
      { id: 'modeler', name: '建模', owns: ['silhouette', 'topology'], watch: '比例与布线', agentTask: '按三视图建白模并控面数与布线' },
      { id: 'texture', name: '材质/贴图', owns: ['uv', 'material'], watch: 'PBR 一致', agentTask: '展开 UV 并复刻 PBR 材质参数' },
      { id: 'lighting', name: '灯光', owns: ['lighting'], watch: '光比与色温', agentTask: '复刻三点光/HDRI 光照' },
      { id: 'rigger', name: '绑定动画', owns: ['rig', 'animation'], watch: '形变自然', agentTask: '绑定骨骼并复刻动画关键帧' },
      { id: 'render', name: '渲染/导出', owns: ['details', 'export'], watch: '细节与交付规格', agentTask: '补细节、控 LOD、按规格导出' },
    ],
    toolchain: [
      { name: '取数/量比', how: 'Blender addon img_digest/img_measure 量参考图比例' },
      { name: '建模', how: 'Blender 5.3 (dsh-blender-plugin / blender_rt 工具链)' },
      { name: '多视验收', how: '同机位 QC 渲染(visualreport) + 参考图并排' },
      { name: '导出', how: 'GLB/FBX，bpy 统计面数/顶点数验收' },
    ],
    probe: ['blend', 'glb', 'obj', 'fbx'],
  },

  document: {
    id: 'document',
    label: '文档 / 排版',
    icon: '📄',
    summary: '结构、版式网格、字体层级的 1:1 复刻',
    levels: LEVELS_3('文档结构与规范：章节体系、目录、编码', '版式网格：页面、页边距、分栏', '字符与段落：字号、行距、缩进、图表'),
    dimensions: [
      { id: 'structure', name: '结构', core: true, guide: '章节层级(1/2/3级)/目录/编号体系/编码规范', tool: '读原文层级' },
      { id: 'page', name: '页面规格', core: true, guide: '纸张(A4/Letter)/页边距(上下左右)/分栏/装订线/页眉页脚区', tool: 'python-docx section' },
      { id: 'typegrid', name: '字体层级', core: true, guide: '标题/正文/注释 的字族/字号/字重/颜色', tool: 'python-docx style' },
      { id: 'leading', name: '行距与段距', core: true, guide: '行距(固定值磅/倍数)/段前段后/首行缩进/对齐', tool: 'python-docx paragraph_format' },
      { id: 'color', name: '用色', core: false, guide: '主色/强调色/图表配色 HEX', tool: '读样式' },
      { id: 'tables', name: '表格样式', core: false, guide: '线框/填充/表头/对齐/单元格边距', tool: 'python-docx table' },
      { id: 'charts', name: '图表规范', core: false, guide: '类型/配色/标注/数据来源/编号(图1-1)', tool: '读图表' },
      { id: 'images', name: '图片', core: false, guide: '尺寸/环绕方式/题注/裁切比例', tool: 'python-docx inline_shapes' },
      { id: 'citations', name: '引用与参考文献', core: false, guide: '引用格式(GB/T 7714 / IEEE)/参考文献列表', tool: '读参考文献' },
      { id: 'headerfooter', name: '页眉页脚', core: false, guide: '内容/位置/页码格式/奇偶页', tool: 'python-docx header/footer' },
      { id: 'style', name: '样式规范', core: false, guide: 'Word样式/母版/一键套用配置', tool: 'python-docx styles' },
    ],
    roles: [
      { id: 'editor', name: '主编', owns: ['structure', 'citations'], watch: '结构与规范', agentTask: '定章节结构与引用规范' },
      { id: 'typesetter', name: '排版', owns: ['page', 'typegrid', 'leading', 'style'], watch: '版式网格与字号', agentTask: '产出页面/字体/行距规格并落样式' },
      { id: 'chart', name: '图表', owns: ['tables', 'charts', 'images'], watch: '图表一致性', agentTask: '复刻表格/图表/图片规范' },
      { id: 'proof', name: '校对', owns: ['color', 'headerfooter'], watch: '细节与页码', agentTask: '核对用色/页眉页脚/页码' },
    ],
    toolchain: [
      { name: '生成/读取', how: 'python-docx 读写，逐段核对字号/字体/行距' },
      { name: '视觉验收', how: 'LibreOffice soffice --headless 转 PDF/PNG 看版式' },
      { name: '规格回读', how: '解析 section/paragraph_format/style 数值与参考对齐' },
    ],
    probe: ['docx', 'pdf'],
  },

  music: {
    id: 'music',
    label: '音乐 / 音频',
    icon: '🎵',
    summary: '曲式、和声、配器、混音的 1:1 复刻',
    levels: LEVELS_3('曲式与情绪：段落结构、能量曲线、情绪走向', '和声与配器：调性、和弦进行、乐器编制', '音色与混音：音色预设、频段、动态、母带'),
    dimensions: [
      { id: 'form', name: '曲式结构', core: true, guide: 'intro/verse/chorus/bridge/outro 的时间与段落功能', tool: '听感 + 时间标注' },
      { id: 'tempo', name: '速度与拍号', core: true, guide: 'BPM/拍号(4/4,3/4)/律动groove/swing', tool: '数拍/节拍器对齐' },
      { id: 'key', name: '调性与和声', core: true, guide: '调式(大/小调)/和弦进行(I-V-vi-IV...)/离调转调', tool: '扒带/和声分析' },
      { id: 'melody', name: '旋律动机', core: false, guide: '主题动机/重复/变奏/音域', tool: '扒旋律' },
      { id: 'instrumentation', name: '配器', core: true, guide: '乐器编制/声部/音域分布', tool: '听辨编制' },
      { id: 'rhythm', name: '节奏型', core: false, guide: '鼓组pattern/切分/syncopation/律动', tool: '听辨' },
      { id: 'timbre', name: '音色', core: false, guide: '合成器预设/采样/效果器链', tool: '听辨/频谱' },
      { id: 'mix', name: '混音', core: true, guide: '声场(pan)/频段分布/动态/总线处理', tool: 'ffprobe + 频谱分析' },
      { id: 'master', name: '母带', core: false, guide: '响度(LUFS)/峰值(dBTP)/立体声宽度', tool: 'ffmpeg loudnorm 测' },
      { id: 'dynamic', name: '情绪曲线', core: false, guide: '能量起伏/张力/高潮点时间', tool: '波形包络分析' },
    ],
    roles: [
      { id: 'composer', name: '作曲', owns: ['form', 'melody', 'key'], watch: '曲式与和声', agentTask: '定曲式与和声进行，产出动机' },
      { id: 'arranger', name: '编曲', owns: ['tempo', 'instrumentation', 'rhythm', 'timbre'], watch: '编制与律动', agentTask: '编排乐器与节奏型、音色设计' },
      { id: 'mixing', name: '混音', owns: ['mix'], watch: '声场与频段', agentTask: '复刻声场/频段/动态' },
      { id: 'mastering', name: '母带', owns: ['master', 'dynamic'], watch: '响度与情绪曲线', agentTask: '对齐响度与能量曲线' },
    ],
    toolchain: [
      { name: '技术取数', how: 'ffprobe 读采样率/声道/时长；ffmpeg loudnorm 测响度' },
      { name: '频段分析', how: '频谱图看频段分布与声场' },
      { name: '制作', how: 'DAW(按本机可用) / 采样与合成' },
    ],
    probe: ['audio'],
  },

  generic: {
    id: 'generic',
    label: '通用（任意成品）',
    icon: '🧩',
    summary: '当成品不属于上述五类时的通用逆向骨架',
    levels: LEVELS_3('目标与整体印象：这是什么、给谁、要达到什么', '结构与组成：由哪些部分构成、如何组织', '细节与规格：精确参数、风格、交付要求'),
    dimensions: [
      { id: 'goal', name: '目标与定位', core: true, guide: '成品目的/受众/使用场景/成功判据', tool: '分析' },
      { id: 'spec', name: '技术规格', core: true, guide: '尺寸/格式/时长/分辨率/文件规格', tool: 'ffprobe/PIL 等取数' },
      { id: 'structure', name: '结构组成', core: true, guide: '由哪些部分构成/顺序/层级/模块', tool: '拆解' },
      { id: 'style', name: '风格调性', core: true, guide: '视觉/听觉/文字风格，参考锚点', tool: '分析' },
      { id: 'details', name: '关键细节', core: false, guide: '决定像不像的细节清单', tool: '逐项比对' },
      { id: 'deliver', name: '交付要求', core: false, guide: '格式/命名/平台/验收标准', tool: '定义' },
    ],
    roles: [
      { id: 'lead', name: '主理', owns: ['goal', 'structure'], watch: '目标与结构', agentTask: '定目标、拆结构' },
      { id: 'maker', name: '制作', owns: ['spec', 'style', 'details'], watch: '规格与风格', agentTask: '按规格与风格复刻' },
      { id: 'qa', name: '质检', owns: ['deliver'], watch: '交付合规', agentTask: '按交付要求验收' },
    ],
    toolchain: [
      { name: '取数', how: '按文件类型选 ffprobe/PIL/python-docx' },
      { name: '比对', how: '复刻与参考逐项对照' },
    ],
    probe: ['video', 'audio', 'image', 'docx', 'pdf', 'glb'],
  },
};

export const MEDIUM_LIST = Object.keys(SCHEMAS);

export function normalizeMedium(m) {
  const s = String(m == null ? '' : m).trim().toLowerCase();
  if (!s) return 'generic';
  if (SCHEMAS[s]) return s;
  // 常见中文/别名
  const alias = {
    '平面': 'design', 'ui': 'design', '设计': 'design', '平面设计': 'design', 'ui设计': 'design',
    '剪辑': 'video', '影视': 'video', '视频': 'video', '影片': 'video',
    '建模': 'model3d', '3d': 'model3d', '模型': 'model3d', '三维': 'model3d',
    '文档': 'document', '排版': 'document', 'doc': 'document', 'word': 'document',
    '音乐': 'music', '音频': 'music', 'audio': 'music', '歌曲': 'music', '配乐': 'music',
    '通用': 'generic', '其他': 'generic', 'other': 'generic',
  };
  return alias[s] || 'generic';
}

export function getSchema(medium) {
  return SCHEMAS[normalizeMedium(medium)] || SCHEMAS.generic;
}
