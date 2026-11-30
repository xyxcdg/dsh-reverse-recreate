// 逆向复刻工坊 · 工具链声明与探测层（industry-grade）
// 设计原则：插件本体不带任何重型依赖；这里只“声明/探测/引导安装”外部真实工具。
// 用户自己安装工具，插件负责：告诉你缺什么、怎么装、缺了会退化成什么样。
//
// 纯 ESM，零第三方依赖。所有探测绝不抛异常，失败只记 warn。

import fs from 'node:fs'
import os from 'node:os'
import { spawnSync } from 'node:child_process'

// ---------------------------------------------------------------------------
// 工具注册表
// ---------------------------------------------------------------------------
// level 语义（按媒介）：
//   required   —— 缺了该媒介无法达到“1:1 复刻/工程级交付”，doctor 判 BLOCKED
//   recommended—— 缺了仍能出骨架，但质量下降，doctor 判 DEGRADED
//   optional   —— 增强项，缺了只提示
// kind：
//   exe   —— PATH 或已知路径里的可执行文件
//   pymod —— python -c "import <mod>"
//   node  —— import('<mod>')
//   app   —— 已安装的桌面应用（按平台候选路径找）

export const TOOLS = [
  // ---- 通用/媒体基础 ----
  {
    id: 'ffmpeg', name: 'FFmpeg', kind: 'exe', bins: ['ffmpeg'],
    winPaths: ['C:\\Tools\\ffmpeg\\bin\\ffmpeg.exe'],
    media: ['video', 'model3d', 'music', 'generic'], dims: [],
    level: { video: 'required', music: 'required', generic: 'recommended', model3d: 'optional' },
    provides: '抽帧/转码/切段/响度测量',
    install: 'winget install --id Gyan.FFmpeg -e   （或 scoop install ffmpeg / choco install ffmpeg）',
    docs: 'https://ffmpeg.org/download.html',
    fallback: '缺 FFmpeg：无法抽帧与转码，视频只能纯人工判读、不能批量切镜与验收',
  },
  {
    id: 'ffprobe', name: 'FFprobe', kind: 'exe', bins: ['ffprobe'],
    winPaths: ['C:\\Tools\\ffmpeg\\bin\\ffprobe.exe'],
    media: ['video', 'model3d', 'music', 'generic'], dims: [],
    level: { video: 'required', music: 'required', generic: 'required', model3d: 'recommended' },
    provides: '分辨率/帧率/时长/码率/采样率/声道 技术取数',
    install: 'winget install --id Gyan.FFmpeg -e   （随 FFmpeg 一起安装）',
    docs: 'https://ffmpeg.org/download.html',
    fallback: '缺 FFprobe：rr_probe 技术规格维度无法自动取数，只能手填',
  },
  {
    id: 'python', name: 'Python 3.10+', kind: 'exe', bins: ['python3', 'python', 'py'],
    winPaths: [
      'C:\\Users\\33848\\AppData\\Local\\Programs\\Python\\Python311\\python.exe',
      'C:\\Python311\\python.exe',
    ],
    media: ['design', 'video', 'model3d', 'document', 'music', 'generic'], dims: [],
    level: { design: 'recommended', video: 'recommended', model3d: 'optional', document: 'recommended', music: 'required', generic: 'optional' },
    provides: '下列 Python 库的运行宿主',
    install: 'winget install --id Python.Python.3.11 -e   （装完 pip install 各库）',
    docs: 'https://www.python.org/downloads/',
    fallback: '缺 Python：所有 Python 类取数库（librosa/python-docx/Pillow…）都无法用',
  },

  // ---- 设计 ----
  {
    id: 'pillow', name: 'Pillow (PIL)', kind: 'pymod', mod: 'PIL', pip: 'Pillow',
    media: ['design', 'generic'], dims: ['canvas', 'imagery'],
    level: { design: 'required', generic: 'recommended' },
    provides: '图片尺寸/色彩分布/网格取样/像素量测',
    install: 'pip install Pillow',
    docs: 'https://pypi.org/project/Pillow/',
    fallback: '缺 Pillow：设计稿尺寸/取色/网格无法自动量取，只能目测',
  },
  {
    id: 'imagemagick', name: 'ImageMagick', kind: 'exe', bins: ['magick'],
    winPaths: ['C:\\Program Files\\ImageMagick-7.1.1-Q16-HDRI\\magick.exe'],
    media: ['design'], dims: ['palette', 'imagery'],
    level: { design: 'recommended' },
    provides: '批量调色板提取、直方图、边缘/连通域分析',
    install: 'winget install --id ImageMagick.ImageMagick -e',
    docs: 'https://imagemagick.org/script/download.php',
    fallback: '缺 ImageMagick：调色板/直方图退化为 Pillow 近似',
  },
  {
    id: 'fonttools', name: 'fontTools', kind: 'pymod', mod: 'fontTools', pip: 'fonttools',
    media: ['design', 'document'], dims: ['typography', 'typegrid'],
    level: { design: 'optional', document: 'optional' },
    provides: '字体度量/字族字重枚举/字形信息',
    install: 'pip install fonttools',
    docs: 'https://pypi.org/project/fonttools/',
    fallback: '缺 fontTools：字体层级只能按渲染结果目测',
  },

  // ---- 视频 / 剪辑 ----
  {
    id: 'adobe-ae', name: 'After Effects (aerender)', kind: 'app',
    winPaths: [
      'D:\\Program Files\\Adobe\\Adobe After Effects 2025\\Support Files\\aerender.exe',
      'C:\\Program Files\\Adobe\\Adobe After Effects 2025\\Support Files\\aerender.exe',
    ],
    media: ['video'], dims: ['motion', 'titles', 'transitions'],
    level: { video: 'recommended' },
    provides: '特效合成/字幕动效/转场复刻与 aerender 批量渲染',
    install: 'Adobe Creative Cloud 安装 After Effects（本机 dsh-adobe-plugin 可直接驱动）',
    docs: 'https://www.adobe.com/products/aftereffects.html',
    fallback: '缺 AE：特效/动效只能写入规格交人工在剪辑软件里做，插件不代渲',
  },
  {
    id: 'adobe-pr', name: 'Premiere Pro', kind: 'app',
    winPaths: [
      'D:\\Program Files\\Adobe\\Adobe Premiere Pro 2026\\Adobe Premiere Pro.exe',
      'C:\\Program Files\\Adobe\\Adobe Premiere Pro 2026\\Adobe Premiere Pro.exe',
    ],
    media: ['video'], dims: ['shotlist', 'pacing', 'colorgrade'],
    level: { video: 'optional' },
    provides: '时间线复刻/剪辑点/调色（本机 dsh-adobe-plugin pymiere 驱动）',
    install: 'Adobe Creative Cloud 安装 Premiere Pro',
    docs: 'https://www.adobe.com/products/premiere.html',
    fallback: '缺 Premiere：时间线类复刻落到手工，AE/FFmpeg 仍可出片',
  },
  {
    id: 'scenedetect', name: 'PySceneDetect', kind: 'pymod', mod: 'scenedetect', pip: 'scenedetect',
    media: ['video'], dims: ['shotlist', 'pacing'],
    level: { video: 'recommended' },
    provides: '自动镜头切点检测（镜头表/镜长分布的骨架）',
    install: 'pip install scenedetect[opencv]',
    docs: 'https://pypi.org/project/scenedetect/',
    fallback: '缺 PySceneDetect：镜头切点需手工标注或用 ffmpeg 阈值近似',
  },
  {
    id: 'whisper', name: 'Whisper / faster-whisper', kind: 'pymod', mod: 'faster_whisper', pip: 'faster-whisper',
    media: ['video'], dims: ['subtitles', 'structure'],
    level: { video: 'optional' },
    provides: '语音转写/字幕时间轴抽取',
    install: 'pip install faster-whisper   （首次运行自动下载模型）',
    docs: 'https://pypi.org/project/faster-whisper/',
    fallback: '缺 Whisper：字幕/台词只能人工听打',
  },

  // ---- 建模 / 3D ----
  {
    id: 'blender', name: 'Blender 4.x/5.x', kind: 'app',
    winPaths: [
      'D:\\Blender\\blender-5.3.0-windows-x64\\blender.exe',
      'D:\\Program Files\\Blender Foundation\\Blender 5.3\\blender.exe',
      'C:\\Program Files\\Blender Foundation\\Blender 4.2\\blender.exe',
    ],
    matchRe: /blender/i, exeRe: /^blender\.exe$/i,
    media: ['model3d'], dims: ['silhouette', 'topology', 'uv', 'material', 'lighting', 'rig', 'animation', 'details', 'export'],
    level: { model3d: 'required' },
    provides: '白模/拓扑/UV/材质/灯光/绑定/导出（本机 dsh-blender-plugin 驱动）',
    install: 'winget install --id BlenderFoundation.Blender -e',
    docs: 'https://www.blender.org/download/',
    fallback: '缺 Blender：3D 复刻无法执行，只能产出规格文档',
  },
  {
    id: 'trimesh', name: 'trimesh', kind: 'pymod', mod: 'trimesh', pip: 'trimesh',
    media: ['model3d'], dims: ['topology', 'export'],
    level: { model3d: 'optional' },
    provides: '网格统计/面数顶点数/包围盒/格式转换验收',
    install: 'pip install trimesh',
    docs: 'https://pypi.org/project/trimesh/',
    fallback: '缺 trimesh：网格统计退化为 Blender bpy 内置统计',
  },

  // ---- 文档 / 排版 ----
  {
    id: 'python-docx', name: 'python-docx', kind: 'pymod', mod: 'docx', pip: 'python-docx',
    media: ['document'], dims: ['structure', 'page', 'typegrid', 'leading', 'tables', 'style', 'headerfooter'],
    level: { document: 'required' },
    provides: 'docx 读写/页面规格/字体层级/行距/表格/样式',
    install: 'pip install python-docx',
    docs: 'https://pypi.org/project/python-docx/',
    fallback: '缺 python-docx：文档规格无法自动读写，只能出文字版方案',
  },
  {
    id: 'libreoffice', name: 'LibreOffice (soffice)', kind: 'app',
    winPaths: [
      'D:\\Program Files\\LibreOffice\\program\\soffice.exe',
      'C:\\Program Files\\LibreOffice\\program\\soffice.exe',
    ],
    media: ['document'], dims: ['page', 'typegrid', 'leading'],
    level: { document: 'recommended' },
    provides: 'docx→PDF/PNG 无头渲染，做版式视觉验收',
    install: 'winget install --id TheDocumentFoundation.LibreOffice -e',
    docs: 'https://www.libreoffice.org/download/',
    fallback: '缺 LibreOffice：只能靠 python-docx 读结构量，看不到真实版式',
  },
  {
    id: 'pdfplumber', name: 'pdfplumber', kind: 'pymod', mod: 'pdfplumber', pip: 'pdfplumber',
    media: ['document'], dims: ['page', 'tables', 'citations'],
    level: { document: 'optional' },
    provides: 'PDF 版面/表格/文字坐标抽取',
    install: 'pip install pdfplumber',
    docs: 'https://pypi.org/project/pdfplumber/',
    fallback: '缺 pdfplumber：PDF 参考件只能整页看图',
  },

  // ---- 音乐 / 音频 ----
  {
    id: 'librosa', name: 'librosa', kind: 'pymod', mod: 'librosa', pip: 'librosa',
    media: ['music'], dims: ['tempo', 'rhythm', 'timbre', 'mix', 'dynamic'],
    level: { music: 'required' },
    provides: 'BPM/节拍/频谱/音色特征/能量包络分析',
    install: 'pip install librosa',
    docs: 'https://pypi.org/project/librosa/',
    fallback: '缺 librosa：速度/节拍/频谱只能靠 ffmpeg 粗测与听感',
  },
  {
    id: 'soundfile', name: 'soundfile (libsndfile)', kind: 'pymod', mod: 'soundfile', pip: 'soundfile',
    media: ['music'], dims: ['mix', 'master'],
    level: { music: 'recommended' },
    provides: '无损音频读写/采样级分析',
    install: 'pip install soundfile',
    docs: 'https://pypi.org/project/soundfile/',
    fallback: '缺 soundfile：音频读写退化为 ffmpeg 管道',
  },
  {
    id: 'basic-pitch', name: 'basic-pitch', kind: 'pymod', mod: 'basic_pitch', pip: 'basic-pitch',
    media: ['music'], dims: ['melody', 'instrumentation', 'form'],
    level: { music: 'recommended' },
    provides: '音频→MIDI（单声部/旋律可用的核心）',
    install: 'pip install basic-pitch   （首次运行下载模型）',
    docs: 'https://pypi.org/project/basic-pitch/',
    fallback: '缺 basic-pitch：无法从音频自动出 MIDI，乐谱只能纯人工扒带',
  },
  {
    id: 'music21', name: 'music21', kind: 'pymod', mod: 'music21', pip: 'music21',
    media: ['music'], dims: ['form', 'key', 'melody'],
    level: { music: 'recommended' },
    provides: '乐理分析/MIDI↔MusicXML 转换/和声与调性标注',
    install: 'pip install music21',
    docs: 'https://pypi.org/project/music21/',
    fallback: '缺 music21：MIDI 转谱与和声分析需手工工具',
  },
  {
    id: 'musescore', name: 'MuseScore (mscore)', kind: 'exe', bins: ['musescore', 'mscore'],
    winPaths: [
      'C:\\Program Files\\MuseScore 4\\bin\\MuseScore4.exe',
      'C:\\Program Files\\MuseScore 3\\bin\\MuseScore3.exe',
    ],
    media: ['music'], dims: ['melody', 'key'],
    level: { music: 'optional' },
    provides: 'MusicXML→PDF/图片 排版，出可读五线谱',
    install: 'winget install --id Musescore.Musescore -e',
    docs: 'https://musescore.org/en/download',
    fallback: '缺 MuseScore：MusicXML 无法渲染成 PDF，只能交 .musicxml 文件',
  },
  {
    id: 'demucs', name: 'Demucs', kind: 'pymod', mod: 'demucs', pip: 'demucs',
    media: ['music'], dims: ['instrumentation', 'timbre', 'mix'],
    level: { music: 'optional' },
    provides: '音源分离（人声/鼓/贝斯/其他），辅助配器听辨',
    install: 'pip install demucs   （首次运行下载模型）',
    docs: 'https://pypi.org/project/demucs/',
    fallback: '缺 Demucs：复杂混音只能整体听辨，无法拆声部',
  },
]

// 媒介顺序（与 schemas.MEDIUM_LIST 对齐，但不引依赖，避免循环）
export const MEDIA_ORDER = ['design', 'video', 'model3d', 'document', 'music', 'generic']

// ---------------------------------------------------------------------------
// 探测实现（绝不抛）
// ---------------------------------------------------------------------------

function whichSync(name) {
  try {
    const cmd = process.platform === 'win32' ? 'where' : 'which'
    const r = spawnSync(cmd, [name], { encoding: 'utf8', timeout: 4000, windowsHide: true })
    if (r && r.status === 0 && r.stdout) {
      const line = r.stdout.split(/\r?\n/).map((s) => s.trim()).filter(Boolean)[0]
      if (line) return line
    }
  } catch (_) { /* ignore */ }
  return null
}

function firstExisting(paths) {
  for (const p of paths || []) {
    try { if (p && fs.existsSync(p)) return p } catch (_) { /* ignore */ }
  }
  return null
}

function detectExe(entry) {
  const viaPath = (entry.bins || []).map(whichSync).find(Boolean)
  if (viaPath) return { ok: true, path: viaPath, via: 'PATH' }
  const viaKnown = firstExisting(entry.winPaths)
  if (viaKnown) return { ok: true, path: viaKnown, via: 'known-path' }
  return { ok: false, path: null, via: null }
}

function detectApp(entry) {
  const hit = firstExisting(entry.winPaths)
  if (hit) return { ok: true, path: hit, via: 'known-path' }
  // 兜底按常见目录名模糊找一层
  const guessDirs = ['C:\\Program Files', 'C:\\Program Files (x86)', 'D:\\Program Files', 'D:\\Program Files (x86)', 'D:\\Blender']
  for (const d of guessDirs) {
    try {
      if (!fs.existsSync(d)) continue
      for (const sub of fs.readdirSync(d)) {
        if (!entry.matchRe || !entry.matchRe.test(sub)) continue
        const dirPath = d + '\\' + sub
        try {
          const files = fs.readdirSync(dirPath)
          const exe = files.find((f) => /\.exe$/i.test(f) && (!entry.exeRe || entry.exeRe.test(f)))
          if (exe) return { ok: true, path: dirPath + '\\' + exe, via: 'scanned' }
        } catch (_) { /* ignore */ }
      }
    } catch (_) { /* ignore */ }
  }
  return { ok: false, path: null, via: null }
}

// Python 专属探测：已知安装路径优先于 PATH（PATH 里常是 Microsoft Store 的
// python.exe 空壳，--version 无输出），只在能取到真实版本号时才认它。
function detectPython(entry) {
  const cands = []
  for (const p of entry.winPaths || []) cands.push({ path: p, via: 'known-path' })
  for (const b of entry.bins || []) {
    const w = whichSync(b)
    if (w) cands.push({ path: w, via: 'PATH' })
  }
  let firstExisting = null
  for (const c of cands) {
    try { if (!fs.existsSync(c.path)) continue } catch (_) { continue }
    if (!firstExisting) firstExisting = c
    const v = pythonVersion(c.path)
    if (v) return { ok: true, path: c.path, via: c.via, version: v }
  }
  if (firstExisting) return { ok: true, path: firstExisting.path, via: firstExisting.via, version: pythonVersion(firstExisting.path) }
  return { ok: false, path: null, via: null }
}

function detectPymod(entry, pythonPath) {
  const py = pythonPath || 'python'
  try {
    const r = spawnSync(py, ['-c', `import ${entry.mod}`], { encoding: 'utf8', timeout: 8000, windowsHide: true })
    if (r && r.status === 0) return { ok: true, path: py, via: 'import' }
    return { ok: false, path: null, via: null, detail: (r && r.stderr ? String(r.stderr).split(/\r?\n/)[0] : '') }
  } catch (e) {
    return { ok: false, path: null, via: null, detail: String(e && e.message) }
  }
}

async function detectNode(entry) {
  try {
    await import(entry.mod)
    return { ok: true, path: entry.mod, via: 'import' }
  } catch (_) {
    return { ok: false, path: null, via: null }
  }
}

function pythonVersion(pythonPath) {
  try {
    const r = spawnSync(pythonPath || 'python', ['--version'], { encoding: 'utf8', timeout: 5000, windowsHide: true })
    const out = ((r && r.stdout) || '') + ((r && r.stderr) || '')
    const m = out.match(/Python\s+([0-9]+\.[0-9]+\.[0-9]+)/i)
    return m ? m[1] : null
  } catch (_) { return null }
}

// ---------------------------------------------------------------------------
// 主探测：detectAll()
// ---------------------------------------------------------------------------
export async function detectAll() {
  const tools = []
  // 先定 python，供 pymod 探测复用
  const pyEntry = TOOLS.find((t) => t.id === 'python')
  const pyDet = detectPython(pyEntry)
  const pythonPath = pyDet.ok ? pyDet.path : null

  for (const entry of TOOLS) {
    let det
    try {
      if (entry.kind === 'exe') det = entry.id === 'python' ? pyDet : detectExe(entry)
      else if (entry.kind === 'app') det = detectApp(entry)
      else if (entry.kind === 'pymod') det = detectPymod(entry, pythonPath)
      else if (entry.kind === 'node') det = await detectNode(entry)
      else det = { ok: false, path: null, via: null }
    } catch (e) {
      det = { ok: false, path: null, via: null, detail: String(e && e.message) }
    }
    const row = {
      id: entry.id,
      name: entry.name,
      kind: entry.kind,
      ok: !!det.ok,
      path: det.path || null,
      via: det.via || null,
      detail: det.detail || null,
      provides: entry.provides,
      install: entry.install,
      docs: entry.docs,
      fallback: entry.fallback,
      media: entry.media,
      level: entry.level,
    }
    if (entry.id === 'python' && det.ok) row.version = det.version || pythonVersion(pythonPath)
    tools.push(row)
  }

  const byId = Object.fromEntries(tools.map((t) => [t.id, t]))
  const media = {}
  for (const m of MEDIA_ORDER) {
    const rel = tools.filter((t) => t.media.includes(m))
    const missingRequired = rel.filter((t) => t.level[m] === 'required' && !t.ok).map((t) => t.id)
    const missingRecommended = rel.filter((t) => t.level[m] === 'recommended' && !t.ok).map((t) => t.id)
    const presentRequired = rel.filter((t) => t.level[m] === 'required' && t.ok).length
    const requiredTotal = rel.filter((t) => t.level[m] === 'required').length
    let status = 'READY'
    if (missingRequired.length) status = 'BLOCKED'
    else if (missingRecommended.length) status = 'DEGRADED'
    media[m] = {
      status,
      requiredTotal,
      presentRequired,
      missingRequired,
      missingRecommended,
      tools: rel.map((t) => ({ id: t.id, name: t.name, level: t.level[m], ok: t.ok })),
    }
  }

  return {
    ok: true,
    generatedAt: new Date().toISOString(),
    platform: process.platform,
    arch: process.arch,
    python: pythonPath ? { path: pythonPath, version: pythonVersion(pythonPath) } : null,
    toolCount: tools.length,
    tools,
    media,
  }
}

// 只针对单媒介（doctor 路由 ?medium= 用），复用 detectAll 结果
export function sliceMedium(report, medium) {
  if (!report || !report.media || !report.media[medium]) return null
  const ids = new Set(report.media[medium].tools.map((t) => t.id))
  return {
    medium,
    ...report.media[medium],
    detail: report.tools.filter((t) => ids.has(t.id)),
  }
}

// 把缺失工具的安装命令拼成可直接复制的一段
export function installScript(report, medium) {
  const m = medium ? report.media[medium] : null
  const pool = medium
    ? report.tools.filter((t) => t.media.includes(medium) && !t.ok && t.level[medium] !== 'optional')
    : report.tools.filter((t) => !t.ok)
  const seen = new Set()
  const lines = []
  for (const t of pool) {
    if (seen.has(t.id)) continue
    seen.add(t.id)
    lines.push(`# ${t.name}（${t.kind}）— ${t.provides}`)
    lines.push(t.install)
    lines.push('')
  }
  if (!lines.length) return `# ${medium || '全部媒介'}：所需工具均已就绪，无需安装`
  return lines.join('\n').trim()
}
