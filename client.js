/**
 * Client half of @local/reverse-recreate —— 「逆向复刻工坊」档案面板。
 *
 * 侧栏一项 + 对应 main 面板：
 *  - 项目列表 / 新建项目（选媒介）
 *  - 打开项目后按媒介的「全方位逆向维度表」逐维填写（值 + 依据）
 *  - 完整度进度条；一键生成 1:1 复刻规格 / 工程性生产方案，面板内预览
 *
 * 数据与动作全部走宿主半同源路由 /reverse-recreate/api/*（写操作带 X-RR:1）。
 * 文案 key 直接用中文原文，缺翻译时回退 key，中文环境永不白屏。
 */
window.__ModuleLoader__.load({
  id: '@local/reverse-recreate',
  factory(require) {
    const React = require('react');
    const h = React.createElement;

    const NS = 'reverse-recreate';
    const PANEL_ID = 'reverse-recreate';
    const API = '/reverse-recreate/api/';

    const EN = {
      $locale: 'en',
      '逆向复刻工坊': 'Reverse-Recreate Studio',
      '从参考成品逆向出 1:1 复刻规格与工程方案': 'Reverse a reference into a 1:1 spec and production plan',
      '刷新': 'Refresh',
      '新建项目': 'New project',
      '项目名': 'Project name',
      '媒介': 'Medium',
      '参考来源': 'Reference',
      '创建': 'Create',
      '项目列表': 'Projects',
      '还没有项目': 'No projects yet',
      '打开': 'Open',
      '完整度': 'Completeness',
      '核心维度': 'Core dimensions',
      '状态': 'Status',
      '返回列表': 'Back',
      '全方位逆向维度（逐维填写：值 + 依据）': 'Reverse-engineering dimensions',
      '维度': 'Dimension',
      '提取值': 'Extracted value',
      '依据/取证': 'Evidence',
      '待补': 'todo',
      '核心': 'core',
      '保存档案': 'Save',
      '生成 1:1 复刻规格': 'Generate spec',
      '生成工程性生产方案': 'Generate plan',
      '规格预览': 'Spec preview',
      '方案预览': 'Plan preview',
      '已保存': 'Saved',
      '未填写任何维度': 'Nothing filled yet',
      '处理中…': 'Working…',
      '角色分工': 'Roles',
      '复刻工具链': 'Toolchain',
      '工具链体检': 'Toolchain check',
      '检查依赖': 'Check',
      '就绪': 'READY',
      '降级可用': 'DEGRADED',
      '阻断': 'BLOCKED',
      '缺失': 'missing',
      '一键安装命令': 'Install command',
      '外部专业工具为用户自装依赖，插件只检测与指引': 'External pro tools are user-installed; the plugin only detects and guides',
      '全部就绪': 'All ready',
      '成片分析（判类 + 取证）': 'Footage analysis (classify + evidence)',
      '视频文件绝对路径': 'Absolute video path',
      '分析': 'Analyze',
      'ffprobe 元数据 + 切点/镜长 + 画面抽样 + 音频 → 类型判定与置信度': 'ffprobe metadata + cuts/shot-len + frame sampling + audio → genre & confidence',
      '置信度': 'confidence',
      '降级': 'degraded',
      '请填视频文件路径': 'Enter a video path',
      '素材溯源（识别来源）': 'Provenance (identify source)',
      '音频或视频文件绝对路径': 'Absolute audio/video path',
      '溯源': 'Trace',
      '音频频谱指纹 / 视频画面指纹 → 识别作品、版本与所在时间段': 'Audio spectral fingerprint / video frame fingerprint → title, version and time range',
      '识别结果': 'Identification',
      '作品': 'Work',
      '版本': 'Version',
      '片段/时间码': 'Segments / timecode',
      '命中参考库': 'matched reference',
      '在线识别': 'online',
      '本地指纹': 'local fingerprint',
      '未命中参考库（给出可测特征；建库或接在线代理可给出身份）': 'No library hit (measurable features given; enroll or online proxy yields identity)',
      '参考库（用于比对的已知素材）': 'Reference library (known media for matching)',
      '参考库为空': 'Reference library empty',
      '登记参考': 'Enroll reference',
      '删除': 'Delete',
      '请填文件路径': 'Enter a file path',
      '溯源中…（后台作业）': 'Tracing… (background job)',
      '已登记': 'Enrolled',
      '已删除': 'Deleted',
    };

    /* ------------------------------------------------------------ styles */
    const page = {
      height: '100%', overflowY: 'auto', boxSizing: 'border-box',
      padding: '20px 24px 40px', background: 'var(--dsw-alias-bg-base)',
      color: 'var(--dsw-alias-label-primary)', fontSize: 13, lineHeight: 1.55,
    };
    const head = { display: 'flex', alignItems: 'baseline', gap: 12, flexWrap: 'wrap', marginBottom: 4 };
    const h1 = { fontSize: 16, fontWeight: 600, margin: 0 };
    const sub = { color: 'var(--dsw-alias-label-secondary)', fontSize: 12 };
    const card = {
      border: '1px solid var(--dsw-alias-border-l1)', borderRadius: 10,
      padding: '12px 14px', marginTop: 14, background: 'var(--dsw-alias-bg-l1)',
    };
    const cardTitle = { fontSize: 13, fontWeight: 600, margin: '0 0 8px' };
    const row = { display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' };
    const btn = {
      height: 28, padding: '0 12px', borderRadius: 6, cursor: 'pointer',
      border: '1px solid var(--dsw-alias-border-l2)', background: 'var(--dsw-alias-bg-base)',
      color: 'var(--dsw-alias-label-primary)', fontSize: 12,
    };
    const btnPrimary = { ...btn, background: 'var(--dsw-alias-brand-primary)', color: '#fff', borderColor: 'transparent' };
    const btnSmall = { ...btn, height: 24, padding: '0 8px', fontSize: 11 };
    const input = {
      boxSizing: 'border-box', width: '100%', padding: '6px 8px', borderRadius: 6, fontSize: 12,
      border: '1px solid var(--dsw-alias-border-l2)', background: 'var(--dsw-alias-bg-base)',
      color: 'var(--dsw-alias-label-primary)', fontFamily: 'inherit',
    };
    const mono = { ...input, fontFamily: 'ui-monospace, Consolas, monospace' };
    const chip = (color) => ({
      display: 'inline-flex', alignItems: 'center', gap: 4, padding: '1px 8px',
      borderRadius: 999, fontSize: 11, border: '1px solid ' + color, color: color,
    });
    const GREEN = '#2f9e44';
    const AMBER = '#e08b00';
    const BLUE = '#2b6cb0';
    const pre = {
      margin: '6px 0 0', padding: '8px 10px', borderRadius: 6, maxHeight: 340, overflow: 'auto',
      background: 'var(--dsw-alias-bg-base)', border: '1px solid var(--dsw-alias-border-l1)',
      fontFamily: 'ui-monospace, Consolas, monospace', fontSize: 11.5, whiteSpace: 'pre-wrap', wordBreak: 'break-word',
    };
    const bar = (pct) => {
      const p = Math.max(0, Math.min(100, pct || 0));
      const color = p >= 100 ? GREEN : (p >= 50 ? AMBER : BLUE);
      return h('div', { style: { height: 8, borderRadius: 5, background: 'var(--dsw-alias-border-l1)', overflow: 'hidden', minWidth: 120, flex: 1 } },
        h('div', { style: { width: p + '%', height: '100%', background: color } }));
    };

    /* ------------------------------------------------------------ helpers */
    function post(path, body) {
      return fetch(API + path, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'X-RR': '1' },
        body: JSON.stringify(body || {}),
      }).then(function (r) { return r.json(); });
    }
    function get(path) {
      return fetch(API + path).then(function (r) { return r.json(); });
    }

    /* ------------------------------------------------------------ panel */
    function Panel(props) {
      const t = (props && props.t) || function (k) { return k; };
      const [boot, setBoot] = React.useState(false);
      const [projects, setProjects] = React.useState([]);
      const [media, setMedia] = React.useState([]);
      const [busy, setBusy] = React.useState(false);
      const [msg, setMsg] = React.useState('');

      // 新建表单
      const [form, setForm] = React.useState({ name: '', medium: 'design', reference: '' });

      // 当前项目
      const [cur, setCur] = React.useState(null);          // project json
      const [schema, setSchema] = React.useState(null);    // 该媒介 schema
      const [comp, setComp] = React.useState({ score: 0, filled: 0, total: 0, missing: [] });
      const [vals, setVals] = React.useState({});          // dimId -> {value,evidence}
      const [preview, setPreview] = React.useState({ kind: '', md: '', path: '' });

      // 工具链体检
      const [doctor, setDoctor] = React.useState(null);    // {report,slice,install} | null

      // 成片分析
      const [anaPath, setAnaPath] = React.useState('');
      const [ana, setAna] = React.useState(null);          // analyzeFile 结果 | null

      // 素材溯源
      const [tracePath, setTracePath] = React.useState('');
      const [trace, setTrace] = React.useState(null);      // traceFile 结果 | null
      const [refs, setRefs] = React.useState([]);          // 参考库列表
      const [enroll, setEnroll] = React.useState({ file: '', title: '', artist: '', work: '', version: '', kind: '' });

      // 帧级深度取证 / 认源 / 复刻配方
      const [deepPath, setDeepPath] = React.useState('');
      const [deepRes, setDeepRes] = React.useState(null);
      const [identPath, setIdentPath] = React.useState('');
      const [identRes, setIdentRes] = React.useState(null);
      const [identSamples, setIdentSamples] = React.useState(4);
      const [edlText, setEdlText] = React.useState('');
      const [trash, setTrash] = React.useState([]);

      // v3：音频取证 / 关键帧导出 / 对拍验收 / 风格档案 / 素材池体检
      const [audioPath, setAudioPath] = React.useState('');
      const [audioRes, setAudioRes] = React.useState(null);
      const [shotsRes, setShotsRes] = React.useState(null);
      const [shotPerShot, setShotPerShot] = React.useState(3);
      const [matchRef, setMatchRef] = React.useState('');
      const [matchTest, setMatchTest] = React.useState('');
      const [matchRes, setMatchRes] = React.useState(null);
      const [matchIsImage, setMatchIsImage] = React.useState(false);
      const [styleDir, setStyleDir] = React.useState('');
      const [styleRes, setStyleRes] = React.useState(null);
      const [batchDir, setBatchDir] = React.useState('');
      const [batchRes, setBatchRes] = React.useState(null);

      function pollJob(jobId, onOk, onErr) {
        var tries = 0;
        var MAX = 600;
        function poll() {
          get('job?id=' + encodeURIComponent(jobId)).then(function (j) {
            if (j && j.status === 'running') {
              if (tries++ < MAX) { setTimeout(poll, 700); return; }
              onErr('作业超时（仍在后台运行，可稍后重查）'); return;
            }
            if (j && j.status === 'error') { onErr(j.error || (j.result && j.result.error) || '作业失败'); return; }
            if (j && j.result && j.result.ok !== false) { onOk(j.result); return; }
            if (j && j.result) { onErr((j.result.error || j.result.note) || '溯源失败'); return; }
            if (tries++ < MAX) { setTimeout(poll, 700); return; }
            onErr((j && j.error) || '作业失败');
          }).catch(function (e) {
            if (tries++ < MAX) { setTimeout(poll, 700); return; }
            onErr(String(e));
          });
        }
        poll();
      }

      function runTrace() {
        if (!tracePath.trim()) { setMsg(t('请填文件路径')); return; }
        setBusy(true); setMsg(t('溯源中…（后台作业）'));
        post('trace', { file: tracePath.trim() }).then(function (r) {
          if (!r || !r.ok || !r.jobId) {
            setMsg((r && (r.error || (r.result && r.result.note))) || '溯源失败'); setBusy(false); return;
          }
          pollJob(r.jobId, function (res) { setTrace(res); setMsg(''); setBusy(false); },
            function (e) { setMsg(e); setBusy(false); });
        }).catch(function (e) { setMsg(String(e)); setBusy(false); });
      }

      function loadRefs() {
        get('refs').then(function (r) { if (r && r.ok) setRefs(r.refs || []); })
          .catch(function () {});
      }

      function loadTrash() {
        get('trash').then(function (r) { if (r && r.ok) setTrash(r.list || []); }).catch(function () {});
      }

      // 帧级深度取证（后台作业）
      function runDeep() {
        if (!deepPath.trim()) { setMsg('请填写视频文件路径'); return; }
        setBusy(true); setMsg('帧级取证中…（后台作业）');
        post('deep', { file: deepPath.trim(), project: cur ? cur.id : undefined }).then(function (r) {
          if (!r || !r.ok || !r.jobId) { setMsg((r && r.error) || '取证失败'); setBusy(false); return; }
          pollJob(r.jobId, function (res) { setDeepRes(res); setMsg(''); setBusy(false); },
            function (e) { setMsg(e); setBusy(false); });
        }).catch(function (e) { setMsg(String(e)); setBusy(false); });
      }

      // 认源（后台作业）
      function runIdentify() {
        if (!identPath.trim()) { setMsg('请填写视频文件路径'); return; }
        setBusy(true); setMsg('认源中…（后台作业）');
        post('identify', { file: identPath.trim(), samples: identSamples, project: cur ? cur.id : undefined }).then(function (r) {
          if (!r || !r.ok || !r.jobId) { setMsg((r && r.error) || '认源失败'); setBusy(false); return; }
          pollJob(r.jobId, function (res) { setIdentRes(res); setMsg(''); setBusy(false); },
            function (e) { setMsg(e); setBusy(false); });
        }).catch(function (e) { setMsg(String(e)); setBusy(false); });
      }

      // 生成 1:1 复刻配方
      function runEdl() {
        if (!deepPath.trim()) { setMsg('请先填视频路径并跑帧级取证'); return; }
        setBusy(true); setMsg('生成复刻配方…');
        post('edl', { file: deepPath.trim(), project: cur ? cur.id : undefined }).then(function (r) {
          if (!r || !r.ok || !r.jobId) { setMsg((r && r.error) || '生成失败'); setBusy(false); return; }
          pollJob(r.jobId, function (res) { setEdlText((res && res.text) || ''); setMsg(''); setBusy(false); },
            function (e) { setMsg(e); setBusy(false); });
        }).catch(function (e) { setMsg(String(e)); setBusy(false); });
      }

      // 音频取证（响度/结构/节拍/卡点，后台作业）
      function runAudio() {
        if (!audioPath.trim()) { setMsg('请填写音视频文件路径'); return; }
        setBusy(true); setMsg('音频取证中…（后台作业）');
        post('audio', { file: audioPath.trim(), project: cur ? cur.id : undefined }).then(function (r) {
          if (!r || !r.ok || !r.jobId) { setMsg((r && r.error) || '取证失败'); setBusy(false); return; }
          pollJob(r.jobId, function (res) { setAudioRes(res); setMsg(''); setBusy(false); },
            function (e) { setMsg(e); setBusy(false); });
        }).catch(function (e) { setMsg(String(e)); setBusy(false); });
      }

      // 镜头关键帧导出 + 联系表（用帧级取证那张卡的视频路径）
      function runShots() {
        if (!deepPath.trim()) { setMsg('请先在帧级取证卡填视频路径'); return; }
        setBusy(true); setMsg('抽帧中…（后台作业）');
        post('shots', {
          file: deepPath.trim(), perShot: shotPerShot,
          project: cur ? cur.id : undefined,
        }).then(function (r) {
          if (!r || !r.ok || !r.jobId) { setMsg((r && r.error) || '抽帧失败'); setBusy(false); return; }
          pollJob(r.jobId, function (res) { setShotsRes(res); setMsg(''); setBusy(false); },
            function (e) { setMsg(e); setBusy(false); });
        }).catch(function (e) { setMsg(String(e)); setBusy(false); });
      }

      // 复刻对拍验收
      function runMatch() {
        if (!matchRef.trim() || !matchTest.trim()) { setMsg('请填原片与成品两个路径'); return; }
        setBusy(true); setMsg('对拍中…（后台作业）');
        post('match', {
          op: matchIsImage ? 'image' : 'video',
          ref: matchRef.trim(), test: matchTest.trim(),
          project: cur ? cur.id : undefined,
        }).then(function (r) {
          if (!r || !r.ok) { setMsg((r && r.error) || '对拍失败'); setBusy(false); return; }
          if (r.jobId) {
            pollJob(r.jobId, function (res) { setMatchRes(res); setMsg(''); setBusy(false); },
              function (e) { setMsg(e); setBusy(false); });
          } else { setMatchRes(r); setMsg(''); setBusy(false); }
        }).catch(function (e) { setMsg(String(e)); setBusy(false); });
      }

      // 风格档案（目录里挑素材抽统一向量）
      function runStyle() {
        if (!styleDir.trim()) { setMsg('请填写素材目录'); return; }
        setBusy(true); setMsg('抽风格向量中…（后台作业）');
        post('style', { dir: styleDir.trim(), max: 8, project: cur ? cur.id : undefined }).then(function (r) {
          if (!r || !r.ok || !r.jobId) { setMsg((r && r.error) || '生成失败'); setBusy(false); return; }
          pollJob(r.jobId, function (res) { setStyleRes(res); setMsg(''); setBusy(false); },
            function (e) { setMsg(e); setBusy(false); });
        }).catch(function (e) { setMsg(String(e)); setBusy(false); });
      }

      // 素材池批量体检
      function runBatch() {
        if (!batchDir.trim()) { setMsg('请填写素材目录'); return; }
        setBusy(true); setMsg('体检素材池中…（后台作业）');
        post('batch', { dir: batchDir.trim(), recursive: true, project: cur ? cur.id : undefined }).then(function (r) {
          if (!r || !r.ok || !r.jobId) { setMsg((r && r.error) || '体检失败'); setBusy(false); return; }
          pollJob(r.jobId, function (res) { setBatchRes(res); setMsg(''); setBusy(false); },
            function (e) { setMsg(e); setBusy(false); });
        }).catch(function (e) { setMsg(String(e)); setBusy(false); });
      }

      function delProject(id) {
        if (typeof confirm === 'function' && !confirm('删除项目 ' + id + '？（会移到回收区，可恢复）')) return;
        setBusy(true);
        post('project-del', { project: id }).then(function (r) {
          if (!r || !r.ok) { setMsg((r && r.error) || '删除失败'); return; }
          setMsg('已移到回收区：' + (r.trashBatch || ''));
          loadList(); loadTrash();
        }).catch(function (e) { setMsg(String(e)); }).finally(function () { setBusy(false); });
      }

      function restoreBatch(batch) {
        setBusy(true);
        post('trash', { restore: batch }).then(function (r) {
          if (!r || !r.ok) { setMsg((r && r.error) || '恢复失败'); return; }
          setMsg('已恢复 ' + ((r.restored || []).length) + ' 个文件');
          loadList(); loadTrash();
        }).catch(function (e) { setMsg(String(e)); }).finally(function () { setBusy(false); });
      }

      function delRecord(dim) {
        if (!cur) return;
        if (typeof confirm === 'function' && !confirm('删除维度「' + dim + '」的记录？')) return;
        setBusy(true); setMsg('');
        post('record-del', { project: cur.id, dim: dim }).then(function (r) {
          if (!r || !r.ok) { setMsg((r && r.error) || '删除失败'); return; }
          setCur(r.project); setComp(r.completeness || comp);
          var buf = {};
          var intake = (r.project && r.project.intake) || {};
          for (const k of Object.keys(intake)) buf[k] = { value: intake[k].value || '', evidence: intake[k].evidence || '' };
          setVals(buf);
          setMsg('已删除记录：' + dim);
        }).catch(function (e) { setMsg(String(e)); }).finally(function () { setBusy(false); });
      }

      function doEnroll() {
        if (!enroll.file.trim() || !enroll.title.trim()) { setMsg('登记需填文件路径与作品名'); return; }
        setBusy(true); setMsg('');
        post('enroll', {
          file: enroll.file.trim(), title: enroll.title.trim(),
          artist: enroll.artist.trim(), work: enroll.work.trim(),
          version: enroll.version.trim(), kind: enroll.kind.trim(),
        }).then(function (r) {
          if (!r || !r.ok) { setMsg((r && (r.error || (r.result && r.result.error))) || '登记失败'); return; }
          setMsg(t('已登记') + '：' + (r.record && r.record.title || enroll.title));
          setEnroll({ file: '', title: '', artist: '', work: '', version: '', kind: '' });
          loadRefs();
        }).catch(function (e) { setMsg(String(e)); }).finally(function () { setBusy(false); });
      }

      function delRef(id) {
        setBusy(true); setMsg('');
        post('ref-del', { id: id }).then(function (r) {
          if (!r || !r.ok) { setMsg((r && r.error) || '删除失败'); return; }
          setMsg(t('已删除')); loadRefs();
        }).catch(function (e) { setMsg(String(e)); }).finally(function () { setBusy(false); });
      }

      function runAnalyze() {
        if (!anaPath.trim()) { setMsg(t('请填视频文件路径')); return; }
        setBusy(true); setMsg('分析中…（后台作业）');
        post('analyze', { file: anaPath.trim() }).then(function (r) {
          if (!r || !r.ok || !r.jobId) {
            setMsg((r && r.result && r.result.note) || (r && r.error) || '分析失败');
            setBusy(false);
            return;
          }
          var jobId = r.jobId;
          var tries = 0;
          var MAX = 600; // ~700ms * 600 ≈ 7 分钟上限
          function finish(ok, text) { if (ok) setAna(text); else setMsg(text); setBusy(false); }
          function poll() {
            get('job?id=' + encodeURIComponent(jobId)).then(function (j) {
              if (j && j.status === 'running') {
                if (tries++ < MAX) { setTimeout(poll, 700); return; }
                setMsg('分析超时（作业仍在后台运行，可稍后重新查询）'); setBusy(false); return;
              }
              if (j && j.result) { finish(true, j.result); return; }
              if (j && j.status === 'error') { finish(false, j.error || '分析失败'); return; }
              // 尚未落盘 / 读取异常：有限次重试
              if (tries++ < MAX) { setTimeout(poll, 700); return; }
              finish(false, (j && j.error) || '分析失败');
            }).catch(function (e) {
              if (tries++ < MAX) { setTimeout(poll, 700); return; }
              finish(false, String(e));
            });
          }
          poll();
        }).catch(function (e) { setMsg(String(e)); setBusy(false); });
      }

      function runDoctor(medium) {
        setBusy(true); setMsg('');
        get('doctor' + (medium ? ('?medium=' + encodeURIComponent(medium)) : ''))
          .then(function (r) {
            if (r && r.ok) setDoctor(r);
            else setMsg((r && r.error) || '体检失败');
          }).catch(function (e) { setMsg(String(e)); }).finally(function () { setBusy(false); });
      }

      function loadList() {
        setBusy(true);
        get('projects').then(function (r) {
          if (r && r.ok) setProjects(r.projects || []);
          else setMsg((r && r.error) || '加载失败');
        }).catch(function (e) { setMsg(String(e)); }).finally(function () { setBusy(false); });
      }

      React.useEffect(function () {
        if (boot) return;
        setBoot(true);
        get('status').then(function (r) {
          if (r && r.ok) setMedia(r.media || []);
        }).catch(function () {});
        loadList();
        loadRefs();
        loadTrash();
      }, [boot]);

      function createProject() {
        if (!form.name.trim()) { setMsg('请填项目名'); return; }
        setBusy(true); setMsg('');
        post('project', { name: form.name, medium: form.medium, reference: form.reference })
          .then(function (r) {
            if (!r || !r.ok) { setMsg((r && r.error) || '创建失败'); return; }
            setForm({ name: '', medium: form.medium, reference: '' });
            openProject(r.project.id);
            loadList();
          }).catch(function (e) { setMsg(String(e)); }).finally(function () { setBusy(false); });
      }

      function openProject(id) {
        setBusy(true); setMsg('');
        Promise.all([get('project?id=' + encodeURIComponent(id))])
          .then(function (arr) {
            const r = arr[0];
            if (!r || !r.ok) { setMsg((r && r.error) || '打不开项目'); return; }
            setCur(r.project);
            setComp(r.completeness || { score: 0, filled: 0, total: 0, missing: [] });
            setPreview({ kind: '', md: '', path: '' });
            // 取 schema
            return get('schema?medium=' + encodeURIComponent(r.project.medium)).then(function (s) {
              if (s && s.ok) setSchema(s.schema);
              // 初始化编辑缓冲
              const buf = {};
              const intake = r.project.intake || {};
              for (const k of Object.keys(intake)) buf[k] = { value: intake[k].value || '', evidence: intake[k].evidence || '' };
              setVals(buf);
            });
          }).catch(function (e) { setMsg(String(e)); }).finally(function () { setBusy(false); });
      }

      function setVal(dimId, field, v) {
        setVals(function (prev) {
          const n = Object.assign({}, prev);
          n[dimId] = Object.assign({ value: '', evidence: '' }, n[dimId] || {});
          n[dimId][field] = v;
          return n;
        });
      }

      function saveRecords() {
        if (!cur) return;
        // 只提交非空项
        const out = {};
        for (const k of Object.keys(vals)) {
          const o = vals[k] || {};
          const v = (o.value || '').trim();
          const ev = (o.evidence || '').trim();
          if (v || ev) out[k] = { value: v, evidence: ev, confidence: ev ? 'evidence' : 'stated' };
        }
        if (!Object.keys(out).length) { setMsg(t('未填写任何维度')); return; }
        setBusy(true); setMsg('');
        post('record', { project: cur.id, values: out })
          .then(function (r) {
            if (!r || !r.ok) { setMsg((r && r.error) || '保存失败'); return; }
            setCur(r.project); setComp(r.completeness || comp);
            var skip = (r.skipped && r.skipped.length) || 0;
            setMsg(t('已保存') + ' · ' + t('完整度') + ' ' + ((r.completeness && r.completeness.score) || 0) + '%'
              + (skip ? (' · 跳过 ' + skip + ' 个已有人工值') : ''));
            loadList();
          }).catch(function (e) { setMsg(String(e)); }).finally(function () { setBusy(false); });
      }

      function gen(kind) {
        if (!cur) return;
        setBusy(true); setMsg('');
        post(kind === 'spec' ? 'spec' : 'plan', { project: cur.id })
          .then(function (r) {
            if (!r || !r.ok) { setMsg((r && r.error) || '生成失败'); return; }
            setPreview({ kind: kind, md: r.markdown || '', path: r.path || '' });
            if (kind === 'plan' && r.project) setCur(r.project);
            loadList();
          }).catch(function (e) { setMsg(String(e)); }).finally(function () { setBusy(false); });
      }

      /* -------- 列表视图 -------- */
      if (!cur) {
        return h('div', { style: page },
          h('div', { style: head },
            h('h1', { style: h1 }, t('逆向复刻工坊')),
            h('span', { style: sub }, t('从参考成品逆向出 1:1 复刻规格与工程方案')),
            busy ? h('span', { style: chip(AMBER) }, t('处理中…')) : null,
          ),
          msg ? h('div', { style: { ...sub, marginTop: 6 } }, msg) : null,

          h('div', { style: card },
            h('div', { style: cardTitle }, t('新建项目')),
            h('div', { style: row },
              h('input', {
                style: { ...input, flex: '2 1 180px' }, placeholder: t('项目名'),
                value: form.name, onChange: function (e) { setForm({ ...form, name: e.target.value }); },
              }),
              h('select', {
                style: { ...input, flex: '1 1 120px' }, value: form.medium,
                onChange: function (e) { setForm({ ...form, medium: e.target.value }); },
              }, (media.length ? media : ['design']).map(function (m) {
                const id = typeof m === 'string' ? m : m.id;
                const label = typeof m === 'string' ? m : (m.icon ? m.icon + ' ' : '') + m.label;
                return h('option', { key: id, value: id }, label);
              })),
              h('input', {
                style: { ...input, flex: '2 1 180px' }, placeholder: t('参考来源'),
                value: form.reference, onChange: function (e) { setForm({ ...form, reference: e.target.value }); },
              }),
              h('button', { style: btnPrimary, onClick: createProject, disabled: busy }, t('创建')),
              h('button', { style: btn, onClick: loadList, disabled: busy }, t('刷新')),
            ),
          ),

          h('div', { style: card },
            h('div', { style: { ...row, justifyContent: 'space-between' } },
              h('div', { style: cardTitle }, t('工具链体检')),
              h('button', { style: btnSmall, onClick: function () { runDoctor(''); }, disabled: busy }, t('检查依赖')),
            ),
            h('div', { style: { ...sub, marginBottom: 6 } }, t('外部专业工具为用户自装依赖，插件只检测与指引')),
            !doctor
              ? h('div', { style: sub }, '—')
              : h('div', {},
                  Object.keys(doctor.report.media || {}).map(function (mid) {
                    const info = doctor.report.media[mid];
                    const found = (media || []).filter(function (x) { return x && x.id === mid; })[0];
                    const mlabel = found ? ((found.icon ? found.icon + ' ' : '') + found.label) : mid;
                    const st = info.status;
                    const col = st === 'READY' ? GREEN : (st === 'DEGRADED' ? AMBER : '#c92a2a');
                    const stName = st === 'READY' ? t('就绪') : (st === 'DEGRADED' ? t('降级可用') : t('阻断'));
                    const miss = [].concat(info.missingRequired || [], info.missingRecommended || []);
                    return h('div', { key: mid, style: { ...row, padding: '6px 0', borderTop: '1px solid var(--dsw-alias-border-l1)' } },
                      h('span', { style: { minWidth: 120, fontWeight: 600 } }, mlabel),
                      h('span', { style: chip(col) }, stName),
                      h('span', { style: { ...sub, flex: 1 } }, miss.length ? (t('缺失') + '：' + miss.join(', ')) : t('全部就绪')),
                      h('button', { style: btnSmall, onClick: function () { runDoctor(mid); } }, t('一键安装命令')),
                    );
                  }),
                  (doctor.install && typeof doctor.install === 'string') ? h('pre', { style: pre }, doctor.install) : null,
                ),
          ),

          h('div', { style: card },
            h('div', { style: cardTitle }, t('成片分析（判类 + 取证）')),
            h('div', { style: row },
              h('input', {
                style: { ...input, flex: '1 1 320px' }, placeholder: t('视频文件绝对路径'),
                value: anaPath, onChange: function (e) { setAnaPath(e.target.value); },
              }),
              h('button', { style: btnPrimary, onClick: runAnalyze, disabled: busy || !anaPath.trim() }, t('分析')),
            ),
            h('div', { style: { ...sub, marginBottom: 6 } }, t('ffprobe 元数据 + 切点/镜长 + 画面抽样 + 音频 → 类型判定与置信度')),
            !ana
              ? h('div', { style: sub }, '—')
              : (function () {
                  const c = ana.classification || { verdict: '未识别', confidence: 0, scores: [], evidence: [] };
                  const f = ana.features || {};
                  const cfpct = Math.round((c.confidence || 0) * 1000) / 10;
                  const bits = [
                    f.durationSec ? ('时长 ' + f.durationSec.toFixed(1) + 's') : null,
                    f.width ? (f.width + '×' + f.height) : null,
                    f.cpm != null ? (f.cpm + ' 切/分') : null,
                    f.medianShotSec != null ? ('中位镜长 ' + f.medianShotSec + 's') : null,
                    f.bpm ? ('BPM≈' + f.bpm) : null,
                  ].filter(Boolean).join(' ｜ ');
                  return h('div', {},
                    h('div', { style: row },
                      h('span', { style: chip(BLUE) }, c.verdict),
                      h('span', { style: sub }, t('置信度') + ' ' + cfpct + '%'),
                      h('div', { style: { width: 140 } }, bar(Math.round(cfpct))),
                    ),
                    bits ? h('div', { style: { ...sub, marginTop: 4 } }, bits) : null,
                    (c.evidence && c.evidence.length)
                      ? h('ul', { style: { margin: '6px 0', paddingLeft: 18 } }, c.evidence.map(function (e, i) { return h('li', { key: i, style: sub }, e); }))
                      : null,
                    (f.palette && f.palette.length)
                      ? h('div', { style: { ...row, marginTop: 4 } }, f.palette.map(function (p, i) {
                          return h('span', { key: i, title: p.hex, style: { display: 'inline-block', width: 22, height: 22, borderRadius: 4, background: p.hex, border: '1px solid var(--dsw-alias-border-l2)' } });
                        }))
                      : null,
                    (ana.notes && ana.notes.length)
                      ? h('div', { style: { ...sub, marginTop: 4 } }, t('降级') + '：' + ana.notes.join('；'))
                      : null,
                  );
                })(),
          ),

          h('div', { style: card },
            h('div', { style: cardTitle }, t('素材溯源（识别来源）')),
            h('div', { style: row },
              h('input', {
                style: { ...input, flex: '1 1 320px' }, placeholder: t('音频或视频文件绝对路径'),
                value: tracePath, onChange: function (e) { setTracePath(e.target.value); },
              }),
              h('button', { style: btnPrimary, onClick: runTrace, disabled: busy || !tracePath.trim() }, t('溯源')),
            ),
            h('div', { style: { ...sub, marginBottom: 6 } }, t('音频频谱指纹 / 视频画面指纹 → 识别作品、版本与所在时间段')),
            !trace
              ? h('div', { style: sub }, '—')
              : (function () {
                  const idn = trace.identification || {};
                  const conf = Math.round((idn.confidence || 0) * 1000) / 10;
                  function fmt(s) {
                    if (s == null) return '—';
                    const m = Math.floor(s / 60), ss = Math.round((s % 60) * 10) / 10;
                    return (m > 0 ? (m + ':' + (ss < 10 ? '0' : '')) : '') + ss + 's';
                  }
                  const segs = trace.segments || [];
                  return h('div', {},
                    h('div', { style: row },
                      h('span', { style: chip(idn.title ? GREEN : AMBER) },
                        idn.title ? ((idn.title || '') + (idn.artist ? (' · ' + idn.artist) : '')) : t('未命中参考库（给出可测特征；建库或接在线代理可给出身份）')),
                      idn.version ? h('span', { style: chip(BLUE) }, t('版本') + '：' + idn.version) : null,
                      h('span', { style: sub }, t('置信度') + ' ' + conf + '%'),
                      h('span', { style: sub }, '· ' + (idn.method === 'online' ? t('在线识别') : t('本地指纹'))),
                      trace.kind ? h('span', { style: sub }, '· ' + trace.kind) : null,
                    ),
                    segs.length
                      ? h('div', { style: { marginTop: 6 } },
                          h('div', { style: sub }, t('片段/时间码') + '：'),
                          h('ul', { style: { margin: '2px 0', paddingLeft: 18 } }, segs.map(function (sg, i) {
                            const txt = (sg.startSec != null)
                              ? (fmt(sg.startSec) + ' – ' + fmt(sg.endSec) + '　' + t('命中参考库') + ' ' + fmt(sg.refStartSec != null ? sg.refStartSec : sg.startSec)
                                + (sg.matchConfidence != null ? ('　conf ' + (Math.round(sg.matchConfidence * 1000) / 10) + '%') : ''))
                              : (fmt(sg.queryStartSec) + ' – ' + fmt(sg.queryEndSec) + '　' + t('命中参考库')
                                + ' ' + fmt(sg.refStartSec) + ' – ' + fmt(sg.refEndSec));
                            return h('li', { key: i, style: sub }, txt);
                          })))
                      : null,
                    (function () {
                      const a = trace.audio || {}, v = trace.video || {};
                      const bits = [
                        a.hashCount != null ? ('指纹点 ' + a.hashCount) : null,
                        a.bpm != null ? ('BPM≈' + a.bpm) : null,
                        v.scenes != null ? ('场景 ' + v.scenes) : null,
                        (trace.meta && trace.meta.durationSec) ? ('时长 ' + Math.round(trace.meta.durationSec) + 's') : null,
                      ].filter(Boolean).join('　');
                      return bits ? h('div', { style: { ...sub, marginTop: 4 } }, bits) : null;
                    })(),
                    (trace.notes && trace.notes.length)
                      ? h('div', { style: { ...sub, marginTop: 4 } }, t('降级') + '：' + trace.notes.join('；'))
                      : null,
                  );
                })(),
          ),

          // ---------- 帧级深度取证 ----------
          h('div', { style: card },
            h('div', { style: row, justifyContent: 'space-between' },
              h('div', { style: cardTitle }, '帧级深度取证（毫秒 / 帧 / 调色 / 运动）'),
              h('button', { style: btnSmall, onClick: function () { setEdlText(''); setDeepRes(null); }, disabled: busy }, '清空结果'),
            ),
            h('div', { style: row },
              h('input', {
                style: { ...input, flex: '1 1 320px' }, placeholder: '视频文件绝对路径',
                value: deepPath, onChange: function (e) { setDeepPath(e.target.value); },
              }),
              h('button', { style: btnPrimary, onClick: runDeep, disabled: busy || !deepPath.trim() }, '深度取证'),
              h('button', { style: btn, onClick: runEdl, disabled: busy || !deepPath.trim() }, '生成复刻配方'),
            ),
            h('div', { style: { ...sub, marginBottom: 6 } }, '精确到帧的切点 / 每镜时长(ms) / 每镜调色档案 / 亮度·运动曲线 / 调色分段预警'),
            !deepRes ? h('div', { style: sub }, '—') : (function () {
              const s = deepRes.summary || {};
              const v = (deepRes.meta && deepRes.meta.video) || {};
              const bits = [
                '镜头 ' + (s.shotCount != null ? s.shotCount : '?'),
                '平均 ' + s.avgDurFrames + 'f　中位 ' + s.medianDurFrames + 'f',
                '最短 ' + s.minDurFrames + 'f　最长 ' + s.maxDurFrames + 'f',
                '切点密度 ' + s.cutRatePerMin + ' 切/分',
                '总帧 ' + s.totalFrames,
                v.fps != null ? v.fps + 'fps' : null,
                s.minDurMs != null ? ('毫秒 最短' + s.minDurMs + ' / 中位' + s.medianDurMs + ' / 最长' + s.maxDurMs) : null,
              ].filter(Boolean).join(' ｜ ');
              const shots = (deepRes.shots || []).slice(0, 30);
              return h('div', {},
                h('div', { style: { ...sub, marginTop: 4 } }, bits),
                shots.length ? h('div', { style: { marginTop: 6, overflowX: 'auto' } },
                  h('table', { style: { borderCollapse: 'collapse', fontSize: 11, width: '100%' } },
                    h('thead', {}, h('tr', {}, ['镜', '起止TC', '帧', 'ms', '类型', '主色', '亮度', '饱和'].map(function (x, i) {
                      return h('th', { key: i, style: { textAlign: 'left', padding: '2px 6px', color: 'var(--dsw-alias-label-secondary)', fontWeight: 500 } }, x);
                    }))),
                    h('tbody', {}, shots.map(function (sh, i) {
                      const c = sh.color || {};
                      return h('tr', { key: i },
                        h('td', { style: { padding: '2px 6px' } }, String(sh.index + 1).padStart(2, '0')),
                        h('td', { style: { padding: '2px 6px', fontFamily: 'ui-monospace,Consolas,monospace' } }, sh.startTC + '→' + sh.endTC),
                        h('td', { style: { padding: '2px 6px' } }, sh.durFrames + 'f'),
                        h('td', { style: { padding: '2px 6px' } }, String(sh.durMs != null ? sh.durMs : Math.round(sh.durSec * 1000))),
                        h('td', { style: { padding: '2px 6px' } }, sh.cutType || '—'),
                        h('td', { style: { padding: '2px 6px' } }, h('span', { style: { display: 'inline-block', width: 12, height: 12, borderRadius: 3, background: c.hex || '#888', border: '1px solid var(--dsw-alias-border-l2)', verticalAlign: 'middle', marginRight: 4 } }), c.hex || '—'),
                        h('td', { style: { padding: '2px 6px' } }, c.brightness != null ? c.brightness : '—'),
                        h('td', { style: { padding: '2px 6px' } }, c.saturation != null ? c.saturation : '—'),
                      );
                    })),
                  )
                ) : null,
                (deepRes.issues && deepRes.issues.length) ? h('div', { style: { ...sub, marginTop: 4 } }, '提示：' + deepRes.issues.join('；')) : null,
              );
            })(),
            edlText ? h('div', { style: { marginTop: 8 } },
              h('div', { style: sub }, '复刻配方（EDL / ffmpeg / AE / 调色基准 / 节奏表）：'),
              h('pre', { style: pre }, edlText),
            ) : null,
          ),

          // ---------- 认源 ----------
          h('div', { style: card },
            h('div', { style: cardTitle }, '认源（作品 / 集数 / 集内时间码 / 混剪判定）'),
            h('div', { style: row },
              h('input', {
                style: { ...input, flex: '1 1 300px' }, placeholder: '视频文件绝对路径',
                value: identPath, onChange: function (e) { setIdentPath(e.target.value); },
              }),
              h('input', {
                style: { ...input, width: 70 }, type: 'number', min: 1, max: 8, title: '采样帧数',
                value: identSamples, onChange: function (e) { setIdentSamples(Number(e.target.value) || 4); },
              }),
              h('button', { style: btnPrimary, onClick: runIdentify, disabled: busy || !identPath.trim() }, '认源'),
            ),
            h('div', { style: { ...sub, marginBottom: 6 } }, 'trace.moe 多帧投票（动漫）+ AniList 元数据 + 本地库（影视/游戏）+ 音频结构（BGM 区间/节拍）+ 需 key 的 audd/SauceNAO'),
            !identRes ? h('div', { style: sub }, '—') : (function () {
              const b = identRes.best || null;
              const an = identRes.anime || {};
              const rows = [];
              if (b) rows.push(['判定', (b.title || '?') + (b.episode != null ? (' 第 ' + b.episode + ' 集') : '') + (b.fromMs != null ? ('　' + b.fromMs + 'ms' + (b.toMs != null ? '–' + b.toMs + 'ms' : '')) : '')]);
              if (b) rows.push(['置信度', Math.round((b.confidence || 0) * 1000) / 10 + '%　· ' + b.source]);
              if (identRes.sources) rows.push(['识别源', identRes.sources.filter(function (x) { return x.ready; }).map(function (x) { return x.id; }).join(' / ') + '（可用）']);
              if (an.montage) rows.push(['混剪', '命中 ' + an.distinctTitles + ' 个不同作品']);
              (an.byTitle || []).slice(0, 6).forEach(function (t) {
                rows.push(['· ' + (t.title || '?') + (t.episode != null ? (' 第' + t.episode + '集') : ''), Math.round((t.share || 0) * 100) + '%　该集 ' + t.fromSec + 's–' + t.toSec + 's']);
              });
              return h('div', {},
                rows.map(function (r, i) { return h('div', { key: i, style: { ...sub, padding: '2px 0' } }, h('b', {}, r[0] + '：'), r[1]); }),
                (identRes.notes && identRes.notes.length) ? h('div', { style: { ...sub, marginTop: 4 } }, '说明：' + identRes.notes.join('；')) : null,
              );
            })(),
          ),

          // ---------- 音频取证 ----------
          h('div', { style: card },
            h('div', { style: cardTitle }, '音频取证（响度 EBU R128 / 结构分段 / 节拍 / 卡点命中）'),
            h('div', { style: row },
              h('input', {
                style: { ...input, flex: '1 1 320px' }, placeholder: '音视频文件绝对路径',
                value: audioPath, onChange: function (e) { setAudioPath(e.target.value); },
              }),
              h('button', { style: btnPrimary, onClick: runAudio, disabled: busy || !audioPath.trim() }, '音频取证'),
            ),
            h('div', { style: { ...sub, marginBottom: 6 } }, '积分响度 LUFS / 响度范围 LRA / 真峰值 dBFS、静音·人声·音乐分段（50ms 窗）、节拍点毫秒表与 BPM、切点与节拍 50/100/250ms 命中率'),
            !audioRes ? h('div', { style: sub }, '—') : (function () {
              const lo = audioRes.loudness || {};
              const st = audioRes.structure || {};
              const cs = audioRes.cutSync || null;
              const rows = [
                ['积分响度', (lo.integratedLufs != null ? lo.integratedLufs + ' LUFS' : '—') + (lo.vsShortVideoLufs != null ? '　（短视频基准 -14 差 ' + (lo.vsShortVideoLufs > 0 ? '+' : '') + lo.vsShortVideoLufs + ' LU）' : '')],
                ['真峰值 / 响度范围', (lo.truePeakDb != null ? lo.truePeakDb + ' dBFS' : '—') + '　' + (lo.loudnessRangeLu != null ? lo.loudnessRangeLu + ' LU' : '—')],
                ['结构分段', '静音 ' + ((st.silenceSegments || []).length) + ' 段　人声 ' + ((st.speechSegments || []).length) + ' 段　音乐 ' + ((st.musicSegments || []).length) + ' 段'],
                ['节奏', (st.bpm != null ? 'BPM ' + st.bpm : '—') + '　拍间隔 ' + (st.beatIntervalMs != null ? st.beatIntervalMs + 'ms' : '—') + '　节拍点 ' + (st.beatCount || 0) + ' 个'],
              ];
              if (cs) rows.push(['卡点命中', '可比 ' + cs.compared + ' 个切点　50ms ' + Math.round(cs.hitRate50 * 100) + '%　100ms ' + Math.round(cs.hitRate100 * 100) + '%　250ms ' + Math.round(cs.hitRate250 * 100) + '%']);
              return h('div', {},
                rows.map(function (r, i) { return h('div', { key: i, style: { ...sub, padding: '2px 0' } }, h('b', {}, r[0] + '：'), r[1]); }),
                (audioRes.issues && audioRes.issues.length) ? h('div', { style: { ...sub, marginTop: 4 } }, '判据：' + audioRes.issues.join('；')) : null,
              );
            })(),
          ),

          // ---------- 关键帧导出 ----------
          h('div', { style: card },
            h('div', { style: row, justifyContent: 'space-between' },
              h('div', { style: cardTitle }, '镜头关键帧导出（每镜抽帧 + 联系表）'),
              h('button', { style: btnSmall, onClick: function () { setShotsRes(null); }, disabled: busy }, '清空'),
            ),
            h('div', { style: row },
              h('span', { style: { ...sub, flex: '1 1 220px' } }, '用上面「帧级深度取证」那张卡的视频路径：' + (deepPath.trim() ? deepPath.trim().split(/[\\/]/).pop() : '（未填写）')),
              h('input', {
                style: { ...input, width: 90 }, type: 'number', min: 1, max: 5, title: '每镜抽几帧',
                value: shotPerShot, onChange: function (e) { setShotPerShot(Number(e.target.value) || 3); },
              }),
              h('button', { style: btnPrimary, onClick: runShots, disabled: busy || !deepPath.trim() }, '抽帧 + 联系表'),
            ),
            !shotsRes ? h('div', { style: sub }, '—') : (function () {
              const s = shotsRes;
              return h('div', {},
                h('div', { style: { ...sub, padding: '2px 0' } },
                  h('b', {}, '结果：'), '镜头 ' + s.shotCount + ' 个　每镜 ' + s.perShot + ' 帧　成功 ' + s.frameCount + ' 张　失败 ' + s.failed),
                h('div', { style: { ...sub, padding: '2px 0' } }, h('b', {}, '输出目录：'), s.outDir),
                s.sheet ? h('div', { style: { ...sub, padding: '2px 0' } }, h('b', {}, '联系表：'), s.sheet) : null,
                (s.frames && s.frames.length) ? h('div', { style: { marginTop: 6, overflowX: 'auto' } },
                  h('table', { style: { borderCollapse: 'collapse', fontSize: 11, width: '100%' } },
                    h('thead', {}, h('tr', {}, ['镜', '时间', '位置', '主色', '文件'].map(function (x, i) {
                      return h('th', { key: i, style: { textAlign: 'left', padding: '2px 6px', color: 'var(--dsw-alias-label-secondary)', fontWeight: 500 } }, x);
                    }))),
                    h('tbody', {}, s.frames.slice(0, 24).map(function (f, i) {
                      return h('tr', { key: i },
                        h('td', { style: { padding: '2px 6px' } }, String(f.shot).padStart(2, '0')),
                        h('td', { style: { padding: '2px 6px', fontFamily: 'ui-monospace,Consolas,monospace' } }, f.atMs + 'ms'),
                        h('td', { style: { padding: '2px 6px' } }, Math.round((f.relPos || 0) * 100) + '%'),
                        h('td', { style: { padding: '2px 6px' } }, h('span', { style: { display: 'inline-block', width: 12, height: 12, borderRadius: 3, background: f.hex || '#888', border: '1px solid var(--dsw-alias-border-l2)', verticalAlign: 'middle', marginRight: 4 } }), f.hex || '—'),
                        h('td', { style: { padding: '2px 6px', fontFamily: 'ui-monospace,Consolas,monospace' } }, String(f.path).split(/[\\/]/).pop()),
                      );
                    })),
                  )
                ) : null,
              );
            })(),
          ),

          // ---------- 复刻对拍验收 ----------
          h('div', { style: card },
            h('div', { style: { ...row, justifyContent: 'space-between' } },
              h('div', { style: cardTitle }, '复刻对拍验收（原片 vs 成品）'),
              h('label', { style: { ...sub, display: 'inline-flex', alignItems: 'center', gap: 4 } },
                h('input', { type: 'checkbox', checked: matchIsImage, onChange: function (e) { setMatchIsImage(e.target.checked); } }),
                '图片对拍',
              ),
            ),
            h('div', { style: row },
              h('input', {
                style: { ...input, flex: '1 1 220px' }, placeholder: matchIsImage ? '原图绝对路径' : '原片绝对路径',
                value: matchRef, onChange: function (e) { setMatchRef(e.target.value); },
              }),
              h('input', {
                style: { ...input, flex: '1 1 220px' }, placeholder: matchIsImage ? '复刻图绝对路径' : '成品绝对路径',
                value: matchTest, onChange: function (e) { setMatchTest(e.target.value); },
              }),
              h('button', { style: btnPrimary, onClick: runMatch, disabled: busy || !matchRef.trim() || !matchTest.trim() }, '对拍'),
            ),
            h('div', { style: { ...sub, marginBottom: 6 } }, '视频：时长差(ms) / 切点对齐命中率与平均偏移 / 10段色彩弧差 / 节奏分布余弦相似度；图片：pHash·dHash·aHash 距离 + 亮度饱和对比色温差'),
            !matchRes ? h('div', { style: sub }, '—') : (function () {
              const r = matchRes;
              const sc = r.score != null ? r.score : 0;
              const color = sc >= 85 ? GREEN : (sc >= 60 ? AMBER : '#c92a2a');
              return h('div', {},
                h('div', { style: { ...row, marginTop: 4, gap: 8 } },
                  h('span', { style: { ...chip(color), fontWeight: 600, fontSize: 13 } }, sc + ' / 100'),
                  h('span', { style: sub }, r.verdict || ''),
                  r.duration ? h('span', { style: sub }, '时长差 ' + r.duration.diffMs + 'ms（' + Math.round((r.duration.diffRatio || 0) * 1000) / 10 + '%）') : null,
                ),
                r.cuts ? h('div', { style: { ...sub, padding: '2px 0' } }, h('b', {}, '切点：'), '原 ' + r.cuts.refCount + ' / 成品 ' + r.cuts.testCount + '　命中 ' + r.cuts.matched + '（' + Math.round((r.cuts.matchRate || 0) * 100) + '%）　平均偏移 ' + (r.cuts.avgOffsetMs != null ? r.cuts.avgOffsetMs + 'ms' : '—') + '　容差 ' + r.cuts.toleranceMs + 'ms　缺 ' + r.cuts.missingInTest + ' 多 ' + r.cuts.extraInTest) : null,
                r.color ? h('div', { style: { ...sub, padding: '2px 0' } }, h('b', {}, '色彩：'), 'RGB 距离 ' + r.color.avgRgbDistance + '（最大 ' + r.color.maxRgbDistance + '）　Δ亮度 ' + r.color.avgDLum + '　Δ饱和 ' + r.color.avgDSat + '　Δ色温 ' + r.color.avgDTemp) : null,
                r.rhythm ? h('div', { style: { ...sub, padding: '2px 0' } }, h('b', {}, '节奏：'), '时长分布相似度 ' + Math.round((r.rhythm.similarity || 0) * 100) + '%') : null,
                r.subscores ? h('div', { style: { ...sub, padding: '2px 0' } }, h('b', {}, '子分：'), Object.keys(r.subscores).map(function (k) { return k + ' ' + Math.round(r.subscores[k] * 100) + '%'; }).join('　')) : null,
                (r.issues && r.issues.length) ? h('div', { style: { ...sub, marginTop: 4 } }, '待修：' + r.issues.join('；')) : null,
              );
            })(),
          ),

          // ---------- 风格档案 ----------
          h('div', { style: card },
            h('div', { style: cardTitle }, '风格档案（一组同风格素材 → 统一向量 + 可执行参数）'),
            h('div', { style: row },
              h('input', {
                style: { ...input, flex: '1 1 320px' }, placeholder: '素材目录绝对路径（图片/视频/音频混排都行）',
                value: styleDir, onChange: function (e) { setStyleDir(e.target.value); },
              }),
              h('button', { style: btnPrimary, onClick: runStyle, disabled: busy || !styleDir.trim() }, '抽风格'),
            ),
            h('div', { style: { ...sub, marginBottom: 6 } }, '亮度/饱和/对比/色温/色调/噪声/锐度/块效应/暗角/镜长中位/切点密度/响度/BPM → 一致性 + 离群条目 + PS·AE 可执行数值'),
            !styleRes ? h('div', { style: sub }, '—') : (function () {
              const r = styleRes;
              const st = r.stats || {};
              const keys = [['亮度', 'luminance'], ['饱和', 'saturation'], ['对比', 'contrast'], ['色温', 'colorTemp'], ['锐度', 'sharpness'], ['镜长中位', 'medianShotSec'], ['切点密度', 'cutRatePerMin'], ['响度', 'integratedLufs'], ['BPM', 'bpm']];
              return h('div', {},
                h('div', { style: { ...sub, padding: '2px 0' } }, h('b', {}, '有效 ' + r.okCount + '/' + r.count + ' 条') +
                  (r.consistency && r.consistency.overall != null ? '　一致性 ' + Math.round(r.consistency.overall * 100) + '%' : '')),
                h('div', { style: { ...sub, padding: '2px 0', fontFamily: 'ui-monospace,Consolas,monospace', fontSize: 11 } },
                  keys.filter(function (k) { return st[k[1]]; }).map(function (k) {
                    const s = st[k[1]];
                    return k[0] + ' ' + s.median + '（' + s.min + '~' + s.max + '）';
                  }).join('　')),
                (r.recipe && r.recipe.ps) ? h('div', { style: { ...sub, padding: '2px 0' } }, h('b', {}, 'PS：'), JSON.stringify(r.recipe.ps)) : null,
                (r.recipe && r.recipe.ae) ? h('div', { style: { ...sub, padding: '2px 0' } }, h('b', {}, 'AE：'), JSON.stringify(r.recipe.ae)) : null,
                (r.outliers && r.outliers.length) ? h('div', { style: { ...sub, padding: '2px 0' } }, h('b', {}, '离群：'), r.outliers.slice(0, 4).map(function (o) { return String(o.file).split(/[\\/]/).pop() + '（' + o.key + '=' + o.value + '）'; }).join('　')) : null,
              );
            })(),
          ),

          // ---------- 素材池批量体检 ----------
          h('div', { style: card },
            h('div', { style: cardTitle }, '素材池批量体检（规格 + 价值分：哪些够格用）'),
            h('div', { style: row },
              h('input', {
                style: { ...input, flex: '1 1 320px' }, placeholder: '素材目录绝对路径（递归）',
                value: batchDir, onChange: function (e) { setBatchDir(e.target.value); },
              }),
              h('button', { style: btnPrimary, onClick: runBatch, disabled: busy || !batchDir.trim() }, '体检'),
            ),
            h('div', { style: { ...sub, marginBottom: 6 } }, '分辨率/码率/时长/帧率/音轨/编码加权 → gold(≥80) / usable(≥55) / weak(≥30) / reject'),
            !batchRes ? h('div', { style: sub }, '—') : (function () {
              const r = batchRes;
              const tot = r.totals || {};
              return h('div', {},
                h('div', { style: { ...sub, padding: '2px 0' } }, h('b', {}, '扫描 ' + r.scanned + ' 个：'),
                  'gold ' + (tot.gold || 0) + '　usable ' + (tot.usable || 0) + '　weak ' + (tot.weak || 0) + '　reject ' + (tot.reject || 0) + '　合计 ' + (tot.gb || 0) + ' GB'),
                h('div', { style: { marginTop: 6, overflowX: 'auto' } },
                  h('table', { style: { borderCollapse: 'collapse', fontSize: 11, width: '100%' } },
                    h('thead', {}, h('tr', {}, ['分', '判定', '文件', '规格'].map(function (x, i) {
                      return h('th', { key: i, style: { textAlign: 'left', padding: '2px 6px', color: 'var(--dsw-alias-label-secondary)', fontWeight: 500 } }, x);
                    }))),
                    h('tbody', {}, (r.rows || []).slice(0, 20).map(function (x, i) {
                      const bits = [
                        x.width ? x.width + '×' + x.height : null,
                        x.fps ? x.fps + 'fps' : null,
                        x.durationSec ? Math.round(x.durationSec) + 's' : null,
                        x.bitRate ? Math.round(x.bitRate / 1000) + 'kbps' : null,
                        Math.round((x.sizeBytes || 0) / 1024 / 1024) + 'MB',
                      ].filter(Boolean).join(' ');
                      return h('tr', { key: i },
                        h('td', { style: { padding: '2px 6px' } }, String(x.score)),
                        h('td', { style: { padding: '2px 6px' } }, x.ok ? (x.verdict || '—') : '读取失败'),
                        h('td', { style: { padding: '2px 6px', fontFamily: 'ui-monospace,Consolas,monospace' } }, String(x.file).split(/[\\/]/).pop()),
                        h('td', { style: { padding: '2px 6px' } }, bits),
                      );
                    })),
                  )
                ),
              );
            })(),
          ),

          // ---------- 回收区 ----------
          h('div', { style: card },
            h('div', { style: row, justifyContent: 'space-between' },
              h('div', { style: cardTitle }, '回收区（删除的项目可恢复）'),
              h('button', { style: btnSmall, onClick: loadTrash, disabled: busy }, '刷新'),
            ),
            !trash.length ? h('div', { style: sub }, '回收区为空') : h('div', {}, trash.map(function (b) {
              return h('div', { key: b.batch, style: { ...row, padding: '4px 0', borderTop: '1px solid var(--dsw-alias-border-l1)' } },
                h('span', { style: { ...sub, flex: 1 } }, b.batch + '　' + b.files + ' 个文件'),
                h('button', { style: btnSmall, onClick: function () { restoreBatch(b.batch); }, disabled: busy }, '恢复'),
              );
            })),
          ),

          h('div', { style: card },
            h('div', { style: { ...row, justifyContent: 'space-between' } },
              h('div', { style: cardTitle }, t('参考库（用于比对的已知素材）') + '（' + refs.length + '）'),
              h('button', { style: btnSmall, onClick: loadRefs, disabled: busy }, t('刷新')),
            ),
            h('div', { style: row },
              h('input', { style: { ...input, flex: '2 1 220px' }, placeholder: t('音频或视频文件绝对路径'),
                value: enroll.file, onChange: function (e) { setEnroll({ ...enroll, file: e.target.value }); } }),
              h('input', { style: { ...input, flex: '1 1 120px' }, placeholder: t('作品'),
                value: enroll.title, onChange: function (e) { setEnroll({ ...enroll, title: e.target.value }); } }),
              h('input', { style: { ...input, flex: '1 1 100px' }, placeholder: t('艺术家'),
                value: enroll.artist, onChange: function (e) { setEnroll({ ...enroll, artist: e.target.value }); } }),
              h('button', { style: btnPrimary, onClick: doEnroll, disabled: busy || !enroll.file.trim() || !enroll.title.trim() }, t('登记参考')),
            ),
            refs.length === 0
              ? h('div', { style: { ...sub, marginTop: 6 } }, t('参考库为空'))
              : h('div', {}, refs.map(function (rf) {
                  return h('div', { key: rf.id, style: { ...row, padding: '6px 0', borderTop: '1px solid var(--dsw-alias-border-l1)' } },
                    h('div', { style: { flex: '1 1 220px' } },
                      h('div', { style: { fontWeight: 600 } }, (rf.title || rf.id) + (rf.artist ? (' · ' + rf.artist) : '')),
                      h('div', { style: sub }, [rf.id, rf.kind, rf.version, (rf.durationSec ? (Math.round(rf.durationSec) + 's') : null)].filter(Boolean).join(' · ')),
                    ),
                    h('button', { style: btnSmall, onClick: function () { delRef(rf.id); }, disabled: busy }, t('删除')),
                  );
                })),
          ),

          h('div', { style: card },
            h('div', { style: cardTitle }, t('项目列表') + '（' + projects.length + '）'),
            projects.length === 0
              ? h('div', { style: sub }, t('还没有项目'))
              : h('div', {}, projects.map(function (p) {
                  return h('div', {
                    key: p.id, style: { ...row, padding: '8px 0', borderTop: '1px solid var(--dsw-alias-border-l1)' },
                  },
                    h('div', { style: { minWidth: 180, flex: '1 1 200px' } },
                      h('div', { style: { fontWeight: 600 } }, p.name),
                      h('div', { style: sub }, p.id + ' · ' + (p.mediumLabel || p.medium) + ' · ' + p.status),
                    ),
                    h('div', { style: { width: 160 } }, bar(p.completeness)),
                    h('span', { style: sub }, (p.completeness || 0) + '%'),
                    h('button', { style: btnSmall, onClick: function () { openProject(p.id); } }, t('打开')),
                  );
                })),
          ),
        );
      }

      /* -------- 详情视图 -------- */
      const dims = (schema && schema.dimensions) || [];
      const missingSet = {};
      (comp.missing || []).forEach(function (m) { missingSet[m.id] = true; });

      return h('div', { style: page },
        h('div', { style: head },
          h('button', { style: btnSmall, onClick: function () { setCur(null); setSchema(null); setPreview({ kind: '', md: '', path: '' }); loadList(); } }, '← ' + t('返回列表')),
          h('h1', { style: h1 }, cur.name),
          h('span', { style: chip(BLUE) }, (cur.mediumLabel || cur.medium)),
          h('span', { style: sub }, cur.status),
          busy ? h('span', { style: chip(AMBER) }, t('处理中…')) : null,
        ),
        msg ? h('div', { style: { ...sub, marginTop: 6 } }, msg) : null,

        h('div', { style: { ...card, ...row } },
          h('span', { style: cardTitle }, t('完整度')),
          bar(comp.score),
          h('span', { style: sub }, (comp.score || 0) + '% · ' + t('核心维度') + ' ' + (comp.filled || 0) + '/' + (comp.total || 0)),
        ),

        schema ? h('div', { style: card },
          h('div', { style: cardTitle }, t('全方位逆向维度（逐维填写：值 + 依据）')),
          h('div', {}, dims.map(function (d) {
            const v = vals[d.id] || { value: '', evidence: '' };
            const missing = missingSet[d.id];
            return h('div', { key: d.id, style: { padding: '8px 0', borderTop: '1px solid var(--dsw-alias-border-l1)' } },
              h('div', { style: { ...row, marginBottom: 4 } },
                h('span', { style: { fontWeight: 600 } }, d.name),
                d.core ? h('span', { style: chip(BLUE) }, '★ ' + t('核心')) : null,
                missing ? h('span', { style: chip(AMBER) }, t('待补')) : null,
                h('span', { style: sub }, d.id),
              ),
              h('div', { style: sub, marginBottom: 4 }, d.guide + (d.tool ? '　〔' + d.tool + '〕' : '')),
              h('div', { style: row },
                h('input', {
                  style: { ...input, flex: '2 1 220px' }, placeholder: t('提取值'),
                  value: v.value, onChange: function (e) { setVal(d.id, 'value', e.target.value); },
                }),
                h('input', {
                  style: { ...input, flex: '1 1 160px' }, placeholder: t('依据/取证'),
                  value: v.evidence, onChange: function (e) { setVal(d.id, 'evidence', e.target.value); },
                }),
              ),
            );
          })),
          h('div', { style: { ...row, marginTop: 12 } },
            h('button', { style: btnPrimary, onClick: saveRecords, disabled: busy }, t('保存档案')),
            h('button', { style: btn, onClick: function () { gen('spec'); }, disabled: busy }, t('生成 1:1 复刻规格')),
            h('button', { style: btn, onClick: function () { gen('plan'); }, disabled: busy }, t('生成工程性生产方案')),
          ),
          comp.missing && comp.missing.length
            ? h('div', { style: { ...sub, marginTop: 8 } }, '仍缺核心维度：' + comp.missing.map(function (m) { return m.name; }).join('、'))
            : null,
        ) : h('div', { style: sub }, '…'),

        preview.md ? h('div', { style: card },
          h('div', { style: cardTitle },
            (preview.kind === 'spec' ? t('规格预览') : t('方案预览')) +
            (preview.path ? ' · ' + preview.path : '')),
          h('pre', { style: pre }, preview.md),
        ) : null,
      );
    }

    /* ------------------------------------------------------------ icon */
    function Icon() {
      return h('svg', { viewBox: '0 0 64 64', width: 20, height: 20, 'aria-hidden': true, style: { display: 'block' } },
        h('rect', { x: 4, y: 4, width: 56, height: 56, rx: 16, fill: '#7048e8' }),
        h('path', {
          d: 'M42 16l6 6-18 18-8 2 2-8z', fill: 'none', stroke: '#fff', strokeWidth: 3.2,
          strokeLinecap: 'round', strokeLinejoin: 'round',
        }),
        h('path', { d: 'M20 44h24', stroke: '#fff', strokeWidth: 3.2, strokeLinecap: 'round' }));
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        const locale = typeof ctx.get === 'function' ? ctx.get('locale') : undefined;
        if (locale && typeof locale.register === 'function') {
          try { locale.register(NS, { zh: {}, en: EN }); } catch (e) { /* 字典缺失不影响面板 */ }
        }
        ctx.slots.inject('main', function () {
          return ctx.slots.register({ name: 'main', key: PANEL_ID, locale: NS }, Panel);
        });
        ctx.slots.inject('sidebar.panellist', function () {
          return ctx.slots.register({
            name: 'sidebar.panellist', id: PANEL_ID, order: 41, label: '逆向复刻工坊', locale: NS,
          }, Icon);
        });
      },
    };
  },
});
