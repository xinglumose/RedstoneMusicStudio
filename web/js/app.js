// Main UI Controller for Redstone Blueprint Studio (with Persistent Import History & Image-Blueprint Mode)

(() => {
  const { INSTRUMENTS, pitchToNoteName } = window.MCData;
  const { parseMidi, parseNbs, parseAudioFile, buildDemoSong } = window.MusicParsers;
  const { autoAssignLanes, buildBlueprint } = window.LayoutEngine;
  const { renderStartPage, renderMeasurePage } = window.BlueprintRenderer;
  const AudioEng = window.AudioEngine;
  const Exporters = window.BlueprintExporters;
  const History = window.HistoryStore;

  // Application state
  const state = {
    modeKind: 'song',         // 'song' | 'image_blueprint'
    activeRecordId: null,     // ID in HistoryStore (if loaded from history or preset)
    historyRecords: [],
    song: null,
    bp: null,
    imageBp: null,            // Preset/imported multi-page image-blueprint object
    imageZoomPct: 100,
    settings: {
      stepsPerMeasure: 8,
      delayMode: 'auto',
      speedMultiplier: 1.0,
      transpose: 0,
      minVelocity: 0.05,
    },
    customEdits: {},          // "step:lane:slot" -> null | { instId, pitch }
    pageIndex: 0,             // -1 = start page, 0..measureCount-1 = measure pages
    viewMode: 'blueprint',    // 'blueprint' | 'overview' | 'bom'
    cellSize: 34,
    activeStep: -1,
    hoveredCell: null,
    selectedCell: null,
    hitBoxes: [],
    donePages: new Set(),
    lastAudioBuffer: null,
    lastAudioName: '',
  };

  const $ = (id) => document.getElementById(id);
  const canvas = $('blueprintCanvas');
  const dropzone = $('dropzone');
  const fileInput = $('fileInput');
  const trackListEl = $('trackList');
  const pageIndicator = $('pageIndicator');
  const hoverInfo = $('hoverInfo');
  const editCountInfo = $('editCountInfo');
  const editPopover = $('editPopover');
  const toastEl = $('toast');

  let toastTimer = null;
  function showToast(msg, ms = 2600) {
    toastEl.textContent = msg;
    toastEl.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toastEl.classList.remove('show'), ms);
  }

  function formatTime(sec) {
    const s = Math.max(0, Math.floor(sec));
    const m = Math.floor(s / 60);
    const r = s % 60;
    return `${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`;
  }

  function formatStacks(count) {
    if (count <= 64) return `${count} 个`;
    const st = Math.floor(count / 64);
    const rem = count % 64;
    return rem > 0 ? `${st} 组 + ${rem} 个` : `${st} 组`;
  }

  function currentTitle() {
    if (state.modeKind === 'image_blueprint' && state.imageBp) return state.imageBp.title;
    return state.song ? state.song.title : 'default';
  }

  function doneStoreKey() {
    if (state.modeKind === 'image_blueprint' && state.imageBp?.id) {
      return `rms_imgbp_done_${state.imageBp.id}`;
    }
    return `rbs_done_${currentTitle()}`;
  }

  function loadDonePages() {
    try {
      const raw = localStorage.getItem(doneStoreKey());
      state.donePages = new Set(raw ? JSON.parse(raw) : []);
    } catch {
      state.donePages = new Set();
    }
  }

  function saveDonePages() {
    try {
      localStorage.setItem(doneStoreKey(), JSON.stringify([...state.donePages]));
    } catch {}
  }

  function getPageCount() {
    if (state.modeKind === 'image_blueprint' && state.imageBp) return state.imageBp.measureCount;
    return state.bp ? state.bp.measureCount : 0;
  }

  function initPopoverOptions() {
    $('popInstSel').innerHTML = INSTRUMENTS.map(inst =>
      `<option value="${inst.id}">${inst.blockName} — ${inst.name}</option>`
    ).join('');
  }

  // =========================================================================
  // History Management & Persistence
  // =========================================================================
  let persistTimer = null;
  function schedulePersistActive() {
    if (state.modeKind !== 'song' || !state.activeRecordId || state.activeRecordId.startsWith('preset_')) return;
    clearTimeout(persistTimer);
    persistTimer = setTimeout(async () => {
      if (!state.bp || !state.song) return;
      await History.updateRecordState(state.activeRecordId, {
        song: state.song,
        settings: { ...state.settings },
        customEdits: { ...state.customEdits },
        measureCount: state.bp.measureCount,
        noteCount: state.bp.bom.totalNoteBlocks,
        summary: `${state.bp.measureCount} 小节 · ${state.bp.bom.totalNoteBlocks} 音符盒 · ${Math.round(state.song.bpm || 120)} BPM`,
      });
      await refreshHistoryUI();
    }, 500);
  }

  function badgeClass(rec) {
    if (rec.kind === 'image_blueprint') return 'hist-badge img-bp';
    if (rec.sourceType === '全乐队融合') return 'hist-badge fullband';
    return 'hist-badge';
  }

  async function refreshHistoryUI() {
    state.historyRecords = await History.listAll();
    $('historyCountBadge').textContent = String(state.historyRecords.length);

    // Sidebar compact list (show up to 8 most relevant)
    const sb = $('sidebarHistoryList');
    if (state.historyRecords.length === 0) {
      sb.innerHTML = '<div style="font-size:11.5px;color:#64748b;padding:4px">暂无导入记录，拖入音乐文件会自动保存</div>';
    } else {
      sb.innerHTML = state.historyRecords.slice(0, 8).map(rec => `
        <div class="hist-item ${rec.id === state.activeRecordId ? 'active' : ''}" data-hid="${rec.id}">
          <div class="hist-top">
            <span class="hist-title" title="${rec.title}">${rec.kind === 'image_blueprint' ? '🖼 ' : '🎵 '}${rec.title}</span>
            <span class="${badgeClass(rec)}">${rec.sourceType}</span>
          </div>
          <div class="hist-meta">
            <span>${rec.summary || ''}</span>
            <span style="display:flex;align-items:center;gap:4px">
              <span>${rec.isPreset ? '已导入' : (rec.savedAt || '').slice(5)}</span>
              ${rec.isPreset ? '' : `<button class="hist-del" data-del="${rec.id}" title="删除该记录">✕</button>`}
            </span>
          </div>
        </div>
      `).join('');

      sb.querySelectorAll('.hist-item').forEach(el => {
        el.onclick = (e) => {
          if (e.target.closest('.hist-del')) return;
          openHistoryRecord(el.dataset.hid);
        };
      });
      sb.querySelectorAll('.hist-del').forEach(btn => {
        btn.onclick = async (e) => {
          e.stopPropagation();
          await History.removeUserRecord(btn.dataset.del);
          await refreshHistoryUI();
          showToast('已删除该历史导入记录');
        };
      });
    }

    renderHistoryModalList();
  }

  function renderHistoryModalList() {
    const q = ($('historySearchIn')?.value || '').trim().toLowerCase();
    const list = state.historyRecords.filter(r =>
      !q || (r.title || '').toLowerCase().includes(q) || (r.sourceType || '').toLowerCase().includes(q) || (r.fileName || '').toLowerCase().includes(q)
    );
    const wrap = $('historyModalList');
    if (!wrap) return;
    if (list.length === 0) {
      wrap.innerHTML = '<div style="color:#64748b;text-align:center;padding:24px">没有匹配的历史记录</div>';
      return;
    }
    wrap.innerHTML = list.map(rec => `
      <div class="hist-item ${rec.id === state.activeRecordId ? 'active' : ''}" data-hid="${rec.id}" style="padding:10px 12px">
        <div class="hist-top">
          <span class="hist-title" style="font-size:13px">${rec.kind === 'image_blueprint' ? '🖼 ' : '🎵 '}${rec.title}</span>
          <span class="${badgeClass(rec)}">${rec.sourceType}</span>
        </div>
        <div class="hist-meta" style="margin-top:3px">
          <span>${rec.summary || ''}${rec.fileName ? ` · 文件：${rec.fileName}` : ''}</span>
          <span style="display:flex;align-items:center;gap:8px">
            <span>${rec.savedAt || ''}</span>
            ${rec.isPreset ? '<span style="color:#86efac">内置图纸</span>' : `<button class="mini-btn danger hist-del-m" data-del="${rec.id}">删除</button>`}
          </span>
        </div>
      </div>
    `).join('');

    wrap.querySelectorAll('.hist-item').forEach(el => {
      el.onclick = (e) => {
        if (e.target.closest('.hist-del-m')) return;
        openHistoryRecord(el.dataset.hid);
        $('historyModal').classList.remove('open');
      };
    });
    wrap.querySelectorAll('.hist-del-m').forEach(btn => {
      btn.onclick = async (e) => {
        e.stopPropagation();
        await History.removeUserRecord(btn.dataset.del);
        await refreshHistoryUI();
        showToast('已删除该历史记录');
      };
    });
  }

  function openHistoryRecord(id) {
    const rec = state.historyRecords.find(r => r.id === id);
    if (!rec) return;
    if (rec.kind === 'image_blueprint') {
      loadImageBlueprint(rec);
    } else if (rec.song) {
      // Deep clone so editing doesn't mutate the preset object in memory
      const clonedSong = JSON.parse(JSON.stringify(rec.song));
      loadSong(clonedSong, {
        isAudio: rec.sourceType === '音频扒谱',
        recordId: rec.id,
        savedSettings: rec.settings || rec.song.recommendedSettings || null,
        savedEdits: rec.customEdits || {},
        skipAutoSave: true,
      });
    }
  }

  // =========================================================================
  // Load Image Blueprint Mode (for multi-page image blueprint packs)
  // =========================================================================
  function loadImageBlueprint(preset) {
    AudioEng.stopPlayback();
    closePopover();
    state.modeKind = 'image_blueprint';
    state.activeRecordId = preset.id;
    state.imageBp = preset;
    state.song = null;
    state.bp = null;
    state.activeStep = -1;
    state.pageIndex = 0;
    state.imageZoomPct = 100;
    loadDonePages();

    // Update sidebar visibility for Image Blueprint mode
    $('quantPanel').style.display = 'none';
    $('tracksPanel').style.display = 'none';
    $('imageBpInfoPanel').style.display = 'block';
    $('audioReanalyzeTip').classList.remove('show');
    $('sourceBadge').textContent = preset.sourceType || '实景图纸';
    $('songTitleMini').textContent = preset.title;

    $('statMeasures').textContent = `${preset.measureCount} 节 · ${preset.durationText || '-'}`;
    $('statBpm').textContent = '150 BPM (2档)';
    $('statCounts').textContent = `${preset.pageCount} 页实景图`;
    $('statDim').textContent = `${preset.width} × ${preset.height} px`;
    $('timeDisplay').textContent = '实景图纸模式';

    $('imageBpInfoBody').innerHTML = `
      <div style="margin-bottom:8px;color:#93c5fd"><b>来源：</b>当前图片图册共包含 <b>${preset.pageCount}</b> 页高清无粒子图纸（起点 + 000–151 小节）。</div>
      <div style="margin-bottom:6px"><b>5 条平行红石轨道分工：</b></div>
      ${(preset.tracksDesc || []).map(d => `<div>• ${d}</div>`).join('')}
      <div style="margin-top:8px;color:#86efac">提示：点上方段落标签直达前奏/主歌/副歌/间奏，按 ←/→ 翻页，按 C 打卡保存进度！</div>
    `;

    // Disable audio playback buttons in image-only mode (show clear tooltip)
    $('playBtn').disabled = true;
    $('playAllBtn').disabled = true;
    $('stopBtn').disabled = true;

    renderSectionBar(preset.sections || []);
    renderCurrentView();
    refreshHistoryUI();
    showToast(`已打开《${preset.title}》（共 ${preset.pageCount} 页）`);
  }

  // =========================================================================
  // Load Editable / Playable Song Mode (MIDI / NBS / Audio / Preset Full-Band)
  // =========================================================================
  async function loadSong(song, opts = {}) {
    AudioEng.stopPlayback();
    closePopover();
    state.modeKind = 'song';
    state.imageBp = null;
    state.activeStep = -1;
    state.song = song;
    state.customEdits = opts.savedEdits ? { ...opts.savedEdits } : {};
    state.selectedCell = null;

    $('quantPanel').style.display = 'block';
    $('tracksPanel').style.display = 'block';
    $('imageBpInfoPanel').style.display = 'none';
    $('playBtn').disabled = false;
    $('playAllBtn').disabled = false;
    $('stopBtn').disabled = false;

    if (!opts.savedSettings && !song.recommendedSettings) {
      autoAssignLanes(song, 5);
    }
    loadDonePages();

    $('sourceBadge').textContent = song.sourceType || '已导入';
    $('songTitleMini').textContent = song.title;
    $('audioReanalyzeTip').classList.toggle('show', !!opts.isAudio);
    hoverInfo.textContent = `已载入《${song.title}》：悬停任意音符盒查看垫块与右键次数；点击音符盒可试听微调；←/→ 翻页，Space 试听，C 打卡。`;

    if (opts.savedSettings) {
      state.settings = { ...state.settings, ...opts.savedSettings };
    } else if (song.recommendedSettings) {
      state.settings = { ...state.settings, ...song.recommendedSettings };
    } else if (song.title.includes('流行五轨')) {
      state.settings.delayMode = '2';
      state.settings.stepsPerMeasure = 8;
      state.settings.speedMultiplier = 1.0;
      state.settings.transpose = 0;
    } else {
      state.settings.delayMode = 'auto';
      state.settings.stepsPerMeasure = (song.bpm && song.bpm < 95) ? 16 : 8;
      state.settings.speedMultiplier = 1.0;
      state.settings.transpose = 0;
    }

    $('delayModeSel').value = state.settings.delayMode;
    $('speedMultSel').value = String(state.settings.speedMultiplier);
    $('stepsPerMeasureSel').value = String(state.settings.stepsPerMeasure);
    $('transposeIn').value = String(state.settings.transpose);
    $('minVelRange').value = String(Math.round((state.settings.minVelocity ?? 0.05) * 100));
    $('minVelVal').textContent = `${Math.round((state.settings.minVelocity ?? 0.05) * 100)}%`;

    state.pageIndex = 0;
    state.activeRecordId = opts.recordId || null;

    renderSectionBar(song.sections || []);
    rebuildBlueprint();
    renderTrackList();

    // Auto-save user-imported files to persistent IndexedDB history!
    if (!opts.skipAutoSave && opts.saveToHistory) {
      const savedRec = await History.saveImportedSong({
        song,
        fileName: opts.fileName || '',
        settings: state.settings,
        customEdits: state.customEdits,
        measureCount: state.bp.measureCount,
        noteCount: state.bp.bom.totalNoteBlocks,
      });
      state.activeRecordId = savedRec.id;
    }
    await refreshHistoryUI();
    showToast(`已载入《${song.title}》(${state.bp.measureCount} 小节，${state.bp.bom.totalNoteBlocks} 个音符盒)`);
  }

  function renderSectionBar(sections) {
    const bar = $('sectionBar');
    if (!sections || sections.length === 0) {
      bar.classList.remove('show');
      bar.innerHTML = '';
      return;
    }
    bar.classList.add('show');
    bar.innerHTML = '<span style="font-size:11px;color:#93a2bd;margin-right:3px">段落直达：</span>' +
      sections.map(s => `<button class="sec-chip" data-sp="${s.pageIndex}">${s.label}</button>`).join('');
    bar.querySelectorAll('.sec-chip').forEach(btn => {
      btn.onclick = () => goPage(parseInt(btn.dataset.sp, 10));
    });
  }

  function rebuildBlueprint() {
    if (state.modeKind !== 'song' || !state.song) return;
    state.bp = buildBlueprint(state.song, state.settings, state.customEdits);
    if (state.pageIndex >= state.bp.measureCount) {
      state.pageIndex = Math.max(0, state.bp.measureCount - 1);
    }
    updateStatsUI();
    renderCurrentView();
    schedulePersistActive();
  }

  function updateStatsUI() {
    if (state.modeKind === 'image_blueprint') {
      updateNavUI();
      return;
    }
    const bp = state.bp;
    if (!bp) return;
    $('statMeasures').textContent = `${bp.measureCount} 节 · ${formatTime(bp.totalDurationSec)}`;
    $('statBpm').textContent = `${bp.achievedBpm} BPM (均${bp.avgRepeaterDelay}档)`;
    $('statCounts').textContent = `${bp.bom.totalNoteBlocks} / ${bp.bom.totalRepeaters}`;
    $('statDim').textContent = `${bp.bom.widthBlocks} × ${bp.bom.lengthBlocks} 格`;
    $('timeDisplay').textContent = `${formatTime(state.activeStep >= 0 ? (bp.steps[state.activeStep]?.timeSec || 0) : 0)} / ${formatTime(bp.totalDurationSec)}`;
    $('exportSummary').textContent = `当前曲目：《${bp.title}》 · ${bp.measureCount} 小节 · ${bp.lanes.length} 条红石轨 · ${bp.bom.totalNoteBlocks} 个音符盒`;

    const editCount = Object.keys(state.customEdits).length;
    editCountInfo.textContent = editCount > 0 ? `已手动微调 ${editCount} 处音符` : `占地 ${bp.bom.widthBlocks}×${bp.bom.lengthBlocks} 方块`;
    updateNavUI();
  }

  function updateNavUI() {
    const pKey = state.pageIndex < 0 ? 'start' : String(state.pageIndex).padStart(3, '0');
    const totalMeasures = getPageCount();

    if (state.modeKind === 'image_blueprint' && state.imageBp) {
      const pageObj = state.imageBp.pages.find(p => p.index === state.pageIndex) || state.imageBp.pages[0];
      pageIndicator.textContent = pageObj ? (pageObj.index < 0 ? '⚡ 起点启动电路' : `第 ${pageObj.label} 小节 · ${pageObj.section}`) : '起点';
      $('zoomLabel').textContent = `${state.imageZoomPct}%`;
      editCountInfo.textContent = `实景图纸 ${state.imageBp.pageCount} 页 · ${pageObj?.section || ''}`;
    } else {
      if (state.pageIndex < 0) {
        pageIndicator.textContent = '⚡ 起点启动电路';
      } else {
        const next = String(state.pageIndex + 1).padStart(3, '0');
        pageIndicator.textContent = `第 ${pKey} 小节 (${pKey}→${next})`;
      }
      $('zoomLabel').textContent = `${Math.round((state.cellSize / 34) * 100)}%`;
    }

    const isDone = state.donePages.has(pKey);
    const btn = $('markDoneBtn');
    btn.className = isDone ? 'success' : '';
    btn.textContent = isDone ? '✓ 本节已打卡 (C)' : '○ 打卡本节 (C)';

    const totalPages = totalMeasures + 1;
    $('doneProgress').textContent = `已建 ${state.donePages.size}/${totalPages}`;

    // Highlight active section chip
    $('sectionBar').querySelectorAll('.sec-chip').forEach(ch => {
      const sp = parseInt(ch.dataset.sp, 10);
      ch.classList.toggle('active', sp === state.pageIndex);
    });
  }

  function renderTrackList() {
    if (state.modeKind !== 'song' || !state.song) return;
    const instOpts = INSTRUMENTS.map(i => `<option value="${i.id}">${i.blockName} (${i.name})</option>`).join('');
    const laneOpts = [0,1,2,3,4,5,6,7].map(i => `<option value="${i}">第 ${i + 1} 轨</option>`).join('');

    trackListEl.innerHTML = state.song.tracks.map((t, idx) => {
      const inst = INSTRUMENTS[t.instId] || INSTRUMENTS[0];
      return `
        <div class="track-item ${t.enabled ? '' : 'disabled'}" data-idx="${idx}">
          <div class="track-top">
            <div class="track-name-wrap">
              <input type="checkbox" class="trk-en" ${t.enabled ? 'checked' : ''} title="启用/禁用轨道" />
              <span class="inst-swatch" style="background:${inst.color}"></span>
              <span class="track-name" title="${t.name}">${t.name}</span>
              <span style="font-size:10.5px;color:#64748b">(${t.notes.length})</span>
            </div>
            <div class="track-controls">
              <button class="mini-btn trk-m ${t.muted ? 'on-m' : ''}" title="静音">M</button>
              <button class="mini-btn trk-s ${t.solo ? 'on-s' : ''}" title="独奏">S</button>
            </div>
          </div>
          <div class="track-bottom">
            <select class="trk-inst" ${t.isDrum ? 'disabled title="鼓组按打击乐自动匹配圆石/沙子/玻璃"' : ''}>${instOpts}</select>
            <select class="trk-lane">${laneOpts}</select>
          </div>
        </div>
      `;
    }).join('');

    trackListEl.querySelectorAll('.track-item').forEach((el) => {
      const idx = parseInt(el.dataset.idx, 10);
      const t = state.song.tracks[idx];
      const instSel = el.querySelector('.trk-inst');
      const laneSel = el.querySelector('.trk-lane');
      instSel.value = String(t.instId);
      laneSel.value = String(t.laneIndex || 0);

      el.querySelector('.trk-en').onchange = (e) => {
        t.enabled = e.target.checked;
        el.classList.toggle('disabled', !t.enabled);
        rebuildBlueprint();
      };
      el.querySelector('.trk-m').onclick = () => {
        t.muted = !t.muted;
        renderTrackList();
        rebuildBlueprint();
      };
      el.querySelector('.trk-s').onclick = () => {
        t.solo = !t.solo;
        renderTrackList();
        rebuildBlueprint();
      };
      instSel.onchange = (e) => {
        t.instId = parseInt(e.target.value, 10);
        t.overrideInst = true;
        t.isDrum = INSTRUMENTS[t.instId].isDrum;
        el.querySelector('.inst-swatch').style.background = INSTRUMENTS[t.instId].color;
        rebuildBlueprint();
      };
      laneSel.onchange = (e) => {
        t.laneIndex = parseInt(e.target.value, 10);
        rebuildBlueprint();
      };
    });
  }

  function renderCurrentView() {
    $('blueprintView').style.display = state.viewMode === 'blueprint' ? 'block' : 'none';
    $('overviewView').style.display = state.viewMode === 'overview' ? 'grid' : 'none';
    $('bomView').style.display = state.viewMode === 'bom' ? 'flex' : 'none';

    $('tabBlueprint').classList.toggle('active-tab', state.viewMode === 'blueprint');
    $('tabOverview').classList.toggle('active-tab', state.viewMode === 'overview');
    $('tabBom').classList.toggle('active-tab', state.viewMode === 'bom');

    if (state.viewMode === 'blueprint') {
      if (state.modeKind === 'image_blueprint') {
        canvas.style.display = 'none';
        $('imageBlueprintWrap').style.display = 'flex';
        renderImageBlueprintPage();
      } else {
        canvas.style.display = 'block';
        $('imageBlueprintWrap').style.display = 'none';
        renderCanvas();
      }
    } else if (state.viewMode === 'overview') {
      renderOverview();
    } else if (state.viewMode === 'bom') {
      renderBomView();
    }
    updateNavUI();
  }

  function renderImageBlueprintPage() {
    const ib = state.imageBp;
    if (!ib) return;
    const pageObj = ib.pages.find(p => p.index === state.pageIndex) || ib.pages[0];
    const img = $('imageBlueprintImg');
    img.src = pageObj.src;
    if (state.imageZoomPct === 100) {
      img.style.width = '';
      img.style.maxWidth = '100%';
    } else {
      img.style.maxWidth = 'none';
      img.style.width = `${Math.round(ib.width * state.imageZoomPct / 100)}px`;
    }
    $('imageBpGuide').innerHTML = `
      <span><b>${pageObj.title}</b> · 段落：${pageObj.section}</span>
      <span style="color:#93c5fd">↑ 由下往上建造 · 5 轨：主旋律 / 羊毛吉他 / 木板贝斯 / 打击乐1 / 打击乐2</span>
    `;
    hoverInfo.textContent = `正在查看《${ib.title}》${pageObj.title}（←/→ 翻页，C 打卡进度，G 切换全部 153 页缩略图总览）`;
  }

  function renderCanvas() {
    const bp = state.bp;
    if (!bp) return;
    let res;
    if (state.pageIndex < 0) {
      res = renderStartPage(canvas, bp, {
        cellSize: state.cellSize,
        showHeaders: true,
        activeStep: state.activeStep,
      });
    } else {
      res = renderMeasurePage(canvas, bp, state.pageIndex, {
        cellSize: state.cellSize,
        showHeaders: true,
        activeStep: state.activeStep,
        selectedCell: state.selectedCell,
        hoveredCell: state.hoveredCell,
      });
    }
    state.hitBoxes = res.hitBoxes;
  }

  function renderOverview() {
    const container = $('overviewView');
    container.innerHTML = '';

    if (state.modeKind === 'image_blueprint' && state.imageBp) {
      const frag = document.createDocumentFragment();
      for (const p of state.imageBp.pages) {
        const card = document.createElement('div');
        card.className = 'ov-card' +
          (state.donePages.has(p.id) ? ' is-done' : '') +
          (state.pageIndex === p.index ? ' is-current' : '');
        card.innerHTML = `
          <img src="${p.src}" loading="lazy" alt="${p.label}" />
          <div class="ov-cap">
            <b>${p.index < 0 ? '⚡ 起点' : '第 ' + p.label + ' 小节'}</b>
            <span style="color:${state.donePages.has(p.id) ? '#4ade80' : '#94a3b8'}">${state.donePages.has(p.id) ? '✓ 已建' : p.section}</span>
          </div>
        `;
        card.onclick = () => {
          state.pageIndex = p.index;
          state.viewMode = 'blueprint';
          renderCurrentView();
        };
        frag.appendChild(card);
      }
      container.appendChild(frag);
      return;
    }

    const bp = state.bp;
    if (!bp) return;
    const pages = [{ idx: -1, id: 'start', label: '⚡ 起点启动电路' }];
    for (let m = 0; m < bp.measureCount; m++) {
      const id = String(m).padStart(3, '0');
      pages.push({ idx: m, id, label: `第 ${id} 小节` });
    }

    const frag = document.createDocumentFragment();
    for (const p of pages) {
      const card = document.createElement('div');
      card.className = 'ov-card' +
        (state.donePages.has(p.id) ? ' is-done' : '') +
        (state.pageIndex === p.idx ? ' is-current' : '');

      const mini = document.createElement('canvas');
      if (p.idx < 0) renderStartPage(mini, bp, { cellSize: 11, showHeaders: false });
      else renderMeasurePage(mini, bp, p.idx, { cellSize: 11, showHeaders: false });

      const cap = document.createElement('div');
      cap.className = 'ov-cap';
      cap.innerHTML = `<b>${p.label}</b><span style="color:${state.donePages.has(p.id) ? '#4ade80' : '#64748b'}">${state.donePages.has(p.id) ? '✓ 已建' : '点击精建'}</span>`;

      card.appendChild(mini);
      card.appendChild(cap);
      card.onclick = () => {
        state.pageIndex = p.idx;
        state.viewMode = 'blueprint';
        renderCurrentView();
      };
      frag.appendChild(card);
    }
    container.appendChild(frag);
  }

  function renderBomView() {
    const container = $('bomView');

    if (state.modeKind === 'image_blueprint' && state.imageBp) {
      const ib = state.imageBp;
      const rows = (ib.legend || []).map(l => `
        <tr>
          <td><span class="inst-swatch" style="background:${l.color};display:inline-block;vertical-align:middle;margin-right:8px"></span><b>${l.block}</b></td>
          <td>${l.name}</td>
        </tr>
      `).join('');
      container.innerHTML = `
        <div class="panel-card">
          <h3>🎹 《${ib.title}》乐器方块与红石元件速查图例</h3>
          <table class="bom-table">
            <thead><tr><th>方块 / 元件</th><th>对应音色 / 作用</th></tr></thead>
            <tbody>${rows}</tbody>
          </table>
        </div>
        <div class="panel-card">
          <h3>🛤️ 五条平行红石轨道编曲分工</h3>
          <div style="color:#cbd5e1;line-height:1.8;font-size:13px">
            ${(ib.tracksDesc || []).map(d => `<div>• ${d}</div>`).join('')}
          </div>
        </div>
      `;
      return;
    }

    const bp = state.bp;
    if (!bp) return;
    const bom = bp.bom;
    const baseRows = [
      ['音符盒 (Note Block)', 'minecraft:note_block', bom.totalNoteBlocks, '#6d4c41'],
      ['红石中继器 (Repeater)', 'minecraft:repeater', bom.totalRepeaters, '#ef4444'],
      ['白色混凝土 (底板+传导块)', 'minecraft:white_concrete', bom.whiteConcrete, '#e2e8f0'],
      ['红石粉 (起点总线)', 'minecraft:redstone', bom.redstoneDust, '#dc2626'],
      ['石头按钮 (启动开关)', 'minecraft:stone_button', bom.buttons, '#9ca3af'],
    ];

    const instRows = bom.instruments.map(({ inst, count }) => `
      <tr>
        <td><span class="inst-swatch" style="background:${inst.color};display:inline-block;vertical-align:middle;margin-right:8px"></span><b>${inst.blockName}</b></td>
        <td>${inst.name}</td>
        <td style="font-family:Consolas,monospace;color:#93a2bd">${inst.mcBlock}</td>
        <td><b>${count}</b></td>
        <td style="color:#86efac">${formatStacks(count)}</td>
      </tr>
    `).join('');

    const coreHtml = baseRows.map(([name, id, cnt, color]) => `
      <tr>
        <td><span class="inst-swatch" style="background:${color};display:inline-block;vertical-align:middle;margin-right:8px"></span><b>${name}</b></td>
        <td style="font-family:Consolas,monospace;color:#93a2bd">${id}</td>
        <td><b>${cnt}</b></td>
        <td style="color:#93c5fd">${formatStacks(cnt)}</td>
      </tr>
    `).join('');

    container.innerHTML = `
      <div class="panel-card">
        <h3>🧱 核心红石与底板材料统计（占地 ${bom.widthBlocks} 宽 × ${bom.lengthBlocks} 长 × 3 高）</h3>
        <table class="bom-table">
          <thead><tr><th>方块名称</th><th>MC ID</th><th>数量</th><th>换算（组）</th></tr></thead>
          <tbody>${coreHtml}</tbody>
        </table>
      </div>
      <div class="panel-card">
        <h3>🎹 乐器垫块材料清单（放在对应音符盒正下方）</h3>
        <table class="bom-table">
          <thead><tr><th>垫块方块</th><th>对应音色</th><th>MC ID</th><th>数量</th><th>换算（组）</th></tr></thead>
          <tbody>${instRows || '<tr><td colspan="5" style="color:#64748b">当前曲目没有音符</td></tr>'}</tbody>
        </table>
      </div>
    `;
  }

  // =========================================================================
  // Canvas Hit-testing, Hover Tooltip & Click-to-Edit Popover
  // =========================================================================
  function findHitBox(clientX, clientY) {
    const rect = canvas.getBoundingClientRect();
    const scaleX = canvas.width / rect.width;
    const scaleY = canvas.height / rect.height;
    const x = (clientX - rect.left) * scaleX;
    const y = (clientY - rect.top) * scaleY;
    for (const hb of state.hitBoxes) {
      if (x >= hb.x && x <= hb.x + hb.w && y >= hb.y && y <= hb.y + hb.h) return hb;
    }
    return null;
  }

  canvas.addEventListener('mousemove', (e) => {
    if (state.modeKind !== 'song') return;
    const hb = findHitBox(e.clientX, e.clientY);
    const prev = state.hoveredCell;
    const changed = (!hb && prev) || (hb && (!prev || prev.step !== hb.step || prev.lane !== hb.lane || prev.slot !== hb.slot));
    state.hoveredCell = hb ? { step: hb.step, lane: hb.lane, slot: hb.slot } : null;

    if (hb) {
      const m = Math.floor(hb.step / state.bp.stepsPerMeasure);
      const sInM = (hb.step % state.bp.stepsPerMeasure) + 1;
      const slotZh = hb.slot === 'left' ? '左' : (hb.slot === 'center' ? '中' : '右');
      if (hb.note) {
        const inst = INSTRUMENTS[hb.note.instId];
        const noteName = pitchToNoteName(hb.note.pitch, hb.note.instId);
        hoverInfo.innerHTML = `第 <b>${String(m).padStart(3,'0')}</b> 小节 第 <b>${sInM}</b> 步 · 轨 ${hb.lane + 1}(${slotZh}) · 垫块: <b>${inst.blockName}(${inst.name})</b> · 音高: <b>${noteName}</b> · 右键调音 <b>${hb.note.pitch}</b> 下 · 本步中继器 <b>${hb.delay}</b> 档（点击编辑）`;
      } else {
        hoverInfo.textContent = `第 ${String(m).padStart(3,'0')} 小节 第 ${sInM} 步 · 轨 ${hb.lane + 1}(${slotZh}) · 空位（点击可新增音符盒）`;
      }
    }
    if (changed) renderCanvas();
  });

  canvas.addEventListener('mouseleave', () => {
    if (state.hoveredCell) {
      state.hoveredCell = null;
      if (state.modeKind === 'song') renderCanvas();
    }
  });

  function openPopoverFor(hb, clientX, clientY) {
    state.selectedCell = { step: hb.step, lane: hb.lane, slot: hb.slot };
    const note = hb.note || {
      instId: state.bp.lanes[hb.lane]?.primaryInstId ?? 15,
      pitch: 12,
    };
    const eKey = `${hb.step}:${hb.lane}:${hb.slot}`;
    if (!hb.note) {
      state.customEdits[eKey] = { instId: note.instId, pitch: note.pitch };
      rebuildBlueprint();
    }

    AudioEng.playNote(note.instId, note.pitch, 0.9);
    updatePopoverFields(hb.step, hb.lane, hb.slot, note.instId, note.pitch);

    const popW = 248, popH = 190;
    const left = Math.min(window.innerWidth - popW - 14, Math.max(12, clientX + 14));
    const top = Math.min(window.innerHeight - popH - 14, Math.max(12, clientY - 30));
    editPopover.style.left = `${left}px`;
    editPopover.style.top = `${top}px`;
    editPopover.classList.add('open');
    renderCanvas();
  }

  function updatePopoverFields(step, lane, slot, instId, pitch) {
    const m = Math.floor(step / state.bp.stepsPerMeasure);
    const sInM = (step % state.bp.stepsPerMeasure) + 1;
    $('popTitle').textContent = `小节 ${String(m).padStart(3,'0')} · 步 ${sInM} · 轨 ${lane + 1}`;
    $('popInstSel').value = String(instId);
    $('popPitchRange').value = String(pitch);
    $('popPitchVal').textContent = String(pitch);
    $('popNoteName').textContent = pitchToNoteName(pitch, instId);
  }

  function closePopover() {
    editPopover.classList.remove('open');
    if (state.selectedCell) {
      state.selectedCell = null;
      if (state.modeKind === 'song' && state.viewMode === 'blueprint') renderCanvas();
    }
  }

  function applyPopoverEdit(playSound = true) {
    if (!state.selectedCell) return;
    const { step, lane, slot } = state.selectedCell;
    const instId = parseInt($('popInstSel').value, 10);
    const pitch = Math.max(0, Math.min(24, parseInt($('popPitchRange').value, 10)));
    state.customEdits[`${step}:${lane}:${slot}`] = { instId, pitch };
    updatePopoverFields(step, lane, slot, instId, pitch);
    rebuildBlueprint();
    if (playSound) AudioEng.playNote(instId, pitch, 0.9);
  }

  canvas.addEventListener('click', (e) => {
    if (state.modeKind !== 'song') return;
    const hb = findHitBox(e.clientX, e.clientY);
    if (!hb) { closePopover(); return; }
    openPopoverFor(hb, e.clientX, e.clientY);
  });

  $('popCloseBtn').onclick = closePopover;
  $('popInstSel').onchange = () => applyPopoverEdit(true);
  $('popPitchRange').oninput = () => applyPopoverEdit(true);
  $('popPitchDown').onclick = () => {
    $('popPitchRange').value = String(Math.max(0, parseInt($('popPitchRange').value, 10) - 1));
    applyPopoverEdit(true);
  };
  $('popPitchUp').onclick = () => {
    $('popPitchRange').value = String(Math.min(24, parseInt($('popPitchRange').value, 10) + 1));
    applyPopoverEdit(true);
  };
  $('popAuditionBtn').onclick = () => AudioEng.playNote(parseInt($('popInstSel').value, 10), parseInt($('popPitchRange').value, 10), 0.95);
  $('popDeleteBtn').onclick = () => {
    if (!state.selectedCell) return;
    const { step, lane, slot } = state.selectedCell;
    state.customEdits[`${step}:${lane}:${slot}`] = null;
    closePopover();
    rebuildBlueprint();
  };

  // =========================================================================
  // Playback Controls
  // =========================================================================
  function startPlayFrom(stepIdx) {
    if (state.modeKind !== 'song' || !state.bp) return;
    $('playBtn').textContent = '⏸ 暂停试听 (Space)';
    AudioEng.startPlayback(
      state.bp,
      stepIdx,
      (s, stepObj) => {
        state.activeStep = s;
        if (state.viewMode === 'blueprint' && state.pageIndex !== stepObj.measure) {
          state.pageIndex = stepObj.measure;
          updateNavUI();
        }
        $('timeDisplay').textContent = `${formatTime(stepObj.timeSec)} / ${formatTime(state.bp.totalDurationSec)}`;
        if (state.viewMode === 'blueprint') renderCanvas();
      },
      () => {
        state.activeStep = -1;
        $('playBtn').textContent = '▶ 试听本节 (Space)';
        if (state.viewMode === 'blueprint') renderCanvas();
      }
    );
  }

  function stopPlay() {
    AudioEng.stopPlayback();
    state.activeStep = -1;
    $('playBtn').textContent = '▶ 试听本节 (Space)';
    if (state.modeKind === 'song' && state.viewMode === 'blueprint') renderCanvas();
  }

  $('playBtn').onclick = () => {
    if (state.modeKind !== 'song') return;
    if (AudioEng.isPlaying) stopPlay();
    else startPlayFrom(state.pageIndex < 0 ? 0 : state.pageIndex * state.bp.stepsPerMeasure);
  };
  $('playAllBtn').onclick = () => {
    if (state.modeKind !== 'song') return;
    state.pageIndex = 0;
    state.viewMode = 'blueprint';
    renderCurrentView();
    startPlayFrom(0);
  };
  $('stopBtn').onclick = stopPlay;

  // =========================================================================
  // File Import (Click & Drag-and-Drop + Native Desktop PyWebView Bridge)
  // =========================================================================
  let _lastImportSig = '';
  let _lastImportTs = 0;

  async function handleFileBuffer(buf, name) {
    const sig = `${name}:${buf.byteLength}`;
    const now = Date.now();
    if (sig === _lastImportSig && now - _lastImportTs < 1200) return; // dedup double drop events
    _lastImportSig = sig;
    _lastImportTs = now;

    const ext = name.split('.').pop().toLowerCase();
    try {
      if (ext === 'mid' || ext === 'midi') {
        const song = parseMidi(buf, name);
        await loadSong(song, { isAudio: false, saveToHistory: true, fileName: name });
      } else if (ext === 'nbs') {
        const song = parseNbs(buf, name);
        await loadSong(song, { isAudio: false, saveToHistory: true, fileName: name });
      } else if (ext === 'litematic') {
        showToast('正在 100% 无损解析 Litematica 投影方块数据…', 3000);
        const song = await window.BlueprintIO.parseLitematic(buf, name);
        await loadSong(song, { isAudio: false, saveToHistory: true, fileName: name });
      } else if (ext === 'mcfunction') {
        const txt = new TextDecoder('utf-8').decode(buf);
        const song = window.BlueprintIO.parseMcfunction(txt, name);
        await loadSong(song, { isAudio: false, saveToHistory: true, fileName: name });
      } else if (ext === 'rms' || ext === 'json') {
        const txt = new TextDecoder('utf-8').decode(buf);
        const song = window.BlueprintIO.parseRmsProject(txt, name);
        await loadSong(song, { isAudio: false, saveToHistory: true, fileName: name });
      } else if (ext === 'png') {
        const song = window.BlueprintIO.extractRmsFromPng(buf, name);
        await loadSong(song, { isAudio: false, saveToHistory: true, fileName: name });
      } else if (['mp3', 'wav', 'ogg', 'flac', 'm4a'].includes(ext)) {
        state.lastAudioBuffer = buf;
        state.lastAudioName = name;
        const aiMode = ($('aiModeSel') && $('aiModeSel').value) || 'fast';
        if (window.rmsDesktop && window.rmsDesktop.transcribeAudio && (aiMode === 'lite' || aiMode === 'pro')) {
          const st = await window.rmsDesktop.getAiStatus();
          if ((aiMode === 'lite' && st.lite) || (aiMode === 'pro' && st.pro)) {
            $('aiProgWrap').style.display = 'block';
            $('aiProgBar').style.width = '4%';
            $('aiProgText').textContent = `正在启动 ${aiMode === 'lite' ? '轻量 AI (Demucs+BasicPitch)' : '专业大模型 (MuScriptor)'}…`;
            showToast('正在运行离线 AI 分轨与神经网络扒谱，请稍候…', 6000);
            const u8 = new Uint8Array(buf);
            let bin = '';
            for (let i = 0; i < u8.length; i += 0x8000) {
              bin += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
            }
            const res = await window.rmsDesktop.transcribeAudio(aiMode, name, btoa(bin));
            $('aiProgWrap').style.display = 'none';
            if (res && res.ok && res.midB64) {
              const mBin = atob(res.midB64);
              const mU8 = new Uint8Array(mBin.length);
              for (let i = 0; i < mBin.length; i++) mU8[i] = mBin.charCodeAt(i);
              const song = parseMidi(mU8.buffer, name.replace(/\.[^.]+$/, '') + ' (AI多轨扒谱)');
              song.sourceType = aiMode === 'lite' ? '轻量AI六轨扒谱' : '专业AI大模型扒谱';
              await loadSong(song, { isAudio: false, saveToHistory: true, fileName: name });
              showToast('✅ 离线 AI 多轨扒谱完成！已生成红石图纸。', 3600);
              return;
            } else {
              showToast(`AI 扒谱失败，已自动回退内置频谱：${(res && res.error) || '未知错误'}`, 5000);
            }
          } else if (aiMode === 'lite') {
            showToast('轻量 AI 组件尚未安装，请先点左侧「⬇ 安装轻量AI」，本次先用内置频谱演示…', 4500);
          } else if (aiMode === 'pro') {
            showToast('专业版引擎 (MuScriptor) 尚未安装，本次先用内置频谱演示…', 4500);
          }
        }
        showToast('正在本地频谱分析音频并转为红石音符，请稍候…', 6000);
        const sens = parseInt($('audioSensRange').value, 10) / 100;
        const song = await parseAudioFile(buf, name, { sensitivity: sens });
        await loadSong(song, { isAudio: true, saveToHistory: true, fileName: name });
      } else {
        showToast(`不支持的格式 .${ext}，请导入 .litematic / .mcfunction / .rms / .nbs / .mid / .png / .mp3`, 4000);
      }
    } catch (err) {
      console.error(err);
      showToast(`导入失败：${err.message || err}`, 4500);
    }
  }

  async function handleFile(file) {
    if (!file) return;
    const buf = await file.arrayBuffer();
    await handleFileBuffer(buf, file.name);
  }

  // Native desktop bridge (Electron preload or PyWebView)
  window.__rmsImportBase64 = async (name, b64) => {
    const bin = atob(b64);
    const u8 = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
    await handleFileBuffer(u8.buffer, name);
  };

  if (window.rmsDesktop && window.rmsDesktop.onOpenFileData) {
    window.rmsDesktop.onOpenFileData((payload) => {
      if (payload && payload.name && payload.b64) {
        window.__rmsImportBase64(payload.name, payload.b64);
      }
    });
  }

  dropzone.onclick = async () => {
    if (window.rmsDesktop && window.rmsDesktop.openFile) {
      try {
        const res = await window.rmsDesktop.openFile();
        if (res && res.name && res.b64) {
          await window.__rmsImportBase64(res.name, res.b64);
        }
        return;
      } catch (err) {
        console.error('Electron openFile failed, falling back to input:', err);
      }
    }
    if (window.pywebview && window.pywebview.api && window.pywebview.api.open_file) {
      try {
        const res = await window.pywebview.api.open_file();
        if (res && res.name && res.b64) {
          await window.__rmsImportBase64(res.name, res.b64);
        }
        return;
      } catch (err) {
        console.error('Native open_file failed, falling back to input:', err);
      }
    }
    fileInput.click();
  };
  fileInput.onchange = (e) => {
    if (e.target.files && e.target.files[0]) handleFile(e.target.files[0]);
    fileInput.value = '';
  };

  ['dragenter', 'dragover'].forEach(ev => {
    window.addEventListener(ev, (e) => { e.preventDefault(); dropzone.classList.add('drag-over'); });
  });
  ['dragleave', 'drop'].forEach(ev => {
    window.addEventListener(ev, (e) => { e.preventDefault(); dropzone.classList.remove('drag-over'); });
  });
  window.addEventListener('drop', (e) => {
    const f = e.dataTransfer?.files?.[0];
    if (f && f.size > 0) handleFile(f);
  });

  $('reanalyzeAudioBtn').onclick = async () => {
    if (!state.lastAudioBuffer) return;
    try {
      showToast('正在用新灵敏度重新扒谱…', 4000);
      const sens = parseInt($('audioSensRange').value, 10) / 100;
      const song = await parseAudioFile(state.lastAudioBuffer, state.lastAudioName, { sensitivity: sens });
      await loadSong(song, { isAudio: true, saveToHistory: true, fileName: state.lastAudioName });
    } catch (err) {
      showToast(`重解析失败：${err.message}`, 4000);
    }
  };

  document.querySelectorAll('[data-demo]').forEach(btn => {
    btn.onclick = () => loadSong(buildDemoSong(btn.dataset.demo), { isAudio: false, skipAutoSave: true });
  });

  // =========================================================================
  // Quantization Controls, Navigation & Shortcuts
  // =========================================================================
  $('delayModeSel').onchange = (e) => { state.settings.delayMode = e.target.value; rebuildBlueprint(); };
  $('speedMultSel').onchange = (e) => { state.settings.speedMultiplier = parseFloat(e.target.value); rebuildBlueprint(); };
  $('stepsPerMeasureSel').onchange = (e) => { state.settings.stepsPerMeasure = parseInt(e.target.value, 10); state.pageIndex = 0; rebuildBlueprint(); };
  $('transposeIn').onchange = (e) => { state.settings.transpose = Math.max(-12, Math.min(12, parseInt(e.target.value, 10) || 0)); rebuildBlueprint(); };
  $('minVelRange').oninput = (e) => {
    const v = parseInt(e.target.value, 10);
    $('minVelVal').textContent = `${v}%`;
    state.settings.minVelocity = v / 100;
    rebuildBlueprint();
  };
  $('autoPackBtn').onclick = () => {
    if (state.modeKind !== 'song' || !state.song) return;
    autoAssignLanes(state.song, 5);
    renderTrackList();
    rebuildBlueprint();
    showToast('已按乐器声部自动归并到红石轨道');
  };

  function goPage(p) {
    const maxP = getPageCount() - 1;
    closePopover();
    state.pageIndex = Math.max(-1, Math.min(maxP, p));
    state.viewMode = 'blueprint';
    renderCurrentView();
  }

  $('startPageBtn').onclick = () => goPage(-1);
  $('prevPageBtn').onclick = () => goPage(state.pageIndex - 1);
  $('nextPageBtn').onclick = () => goPage(state.pageIndex + 1);

  // =========================================================================
  // Interactive Quick-Jump Measure & Section Picker Popover (#pageIndicator)
  // =========================================================================
  const mpPop = $('measurePickerPopover');
  const mpSectionsEl = $('mpSections');
  const mpGridEl = $('mpGrid');
  const mpSlider = $('mpSlider');
  const mpSliderInfo = $('mpSliderInfo');
  const mpSearchIn = $('mpSearchIn');

  function closeMeasurePicker() {
    mpPop.classList.remove('open');
    pageIndicator.classList.remove('open');
  }

  function getMeasureNoteCount(m) {
    if (!state.bp || m < 0 || m >= state.bp.measureCount) return 0;
    const spm = state.bp.stepsPerMeasure;
    let cnt = 0;
    for (let s = m * spm; s < (m + 1) * spm && s < state.bp.steps.length; s++) {
      for (const cell of state.bp.steps[s].lanes) {
        if (cell.left) cnt++;
        if (cell.center) cnt++;
        if (cell.right) cnt++;
      }
    }
    return cnt;
  }

  function getMeasureTimeSec(m) {
    if (!state.bp || m < 0) return 0;
    const step = m * state.bp.stepsPerMeasure;
    return (state.bp.steps[step] && state.bp.steps[step].timeSec) || 0;
  }

  function getEditedMeasureSet() {
    const set = new Set();
    if (!state.bp) return set;
    const spm = state.bp.stepsPerMeasure;
    for (const k of Object.keys(state.customEdits || {})) {
      const step = parseInt(k.split(':')[0], 10);
      if (!Number.isNaN(step)) set.add(Math.floor(step / spm));
    }
    return set;
  }

  function buildQuickSections(totalMeasures) {
    if (state.modeKind === 'song' && state.song && Array.isArray(state.song.sections) && state.song.sections.length > 0) {
      return state.song.sections;
    }
    if (state.modeKind === 'image_blueprint' && state.imageBp && Array.isArray(state.imageBp.sections) && state.imageBp.sections.length > 0) {
      return state.imageBp.sections;
    }
    const secs = [{ label: '⚡ 起点', pageIndex: -1 }];
    const chunk = totalMeasures > 64 ? 16 : (totalMeasures > 24 ? 8 : 4);
    for (let m = 0; m < totalMeasures; m += chunk) {
      const endM = Math.min(totalMeasures - 1, m + chunk - 1);
      const tStr = state.modeKind === 'song' ? ` · ${formatTime(getMeasureTimeSec(m))}` : '';
      secs.push({
        label: `${String(m).padStart(3, '0')}–${String(endM).padStart(3, '0')}${tStr}`,
        pageIndex: m,
      });
    }
    return secs;
  }

  function renderMeasurePicker() {
    const total = getPageCount();
    const maxP = Math.max(0, total - 1);
    mpSlider.min = -1;
    mpSlider.max = maxP;
    mpSlider.value = state.pageIndex;
    mpSliderInfo.textContent = state.pageIndex < 0
      ? '起点电路'
      : `${String(state.pageIndex).padStart(3, '0')} · ${formatTime(getMeasureTimeSec(state.pageIndex))}`;

    // 1. Section quick pills
    const secs = buildQuickSections(total);
    mpSectionsEl.innerHTML = '';
    secs.forEach((sec, idx) => {
      const btn = document.createElement('button');
      btn.className = 'mp-sec-chip';
      const nextP = idx + 1 < secs.length ? secs[idx + 1].pageIndex : total;
      if ((sec.pageIndex < 0 && state.pageIndex < 0) || (sec.pageIndex >= 0 && state.pageIndex >= sec.pageIndex && state.pageIndex < nextP)) {
        btn.classList.add('active');
      }
      btn.textContent = sec.label;
      btn.onclick = () => {
        goPage(sec.pageIndex);
        closeMeasurePicker();
      };
      mpSectionsEl.appendChild(btn);
    });

    // 2. All-measures grid
    const editedSet = getEditedMeasureSet();
    const counts = [];
    let maxCnt = 1;
    for (let m = 0; m < total; m++) {
      const c = getMeasureNoteCount(m);
      counts.push(c);
      if (c > maxCnt) maxCnt = c;
    }

    mpGridEl.innerHTML = '';
    // Start cell
    const startCell = document.createElement('button');
    startCell.className = 'mp-cell' + (state.pageIndex < 0 ? ' active' : '') + (state.donePages.has(-1) ? ' done' : '');
    startCell.textContent = '起点';
    startCell.title = '起点启动电路';
    startCell.onclick = () => { goPage(-1); closeMeasurePicker(); };
    mpGridEl.appendChild(startCell);

    for (let m = 0; m < total; m++) {
      const cell = document.createElement('button');
      cell.className = 'mp-cell'
        + (state.pageIndex === m ? ' active' : '')
        + (state.donePages.has(m) ? ' done' : '');
      const lbl = String(m).padStart(3, '0');
      const pct = Math.round((counts[m] / maxCnt) * 100);
      cell.innerHTML = `<span>${lbl}</span><span class="mp-density" style="width:${pct}%"></span>`
        + (editedSet.has(m) ? '<span class="mp-edit-dot" title="已手动修改"></span>' : '');
      cell.title = `第 ${lbl} 小节 · ${formatTime(getMeasureTimeSec(m))} · ${counts[m]} 个音符盒`;
      cell.onclick = () => { goPage(m); closeMeasurePicker(); };
      mpGridEl.appendChild(cell);
    }

    // Scroll active cell into view
    const act = mpGridEl.querySelector('.mp-cell.active');
    if (act) act.scrollIntoView({ block: 'nearest' });
  }

  function openMeasurePicker() {
    closePopover();
    renderMeasurePicker();
    const rect = pageIndicator.getBoundingClientRect();
    const popW = Math.min(680, window.innerWidth - 24);
    const left = Math.max(12, Math.min(window.innerWidth - popW - 12, rect.left + rect.width / 2 - popW / 2));
    mpPop.style.left = `${left}px`;
    mpPop.style.top = `${rect.bottom + 8}px`;
    mpPop.classList.add('open');
    pageIndicator.classList.add('open');
    mpSearchIn.value = '';
    mpSearchIn.focus();
  }

  pageIndicator.onclick = (e) => {
    e.stopPropagation();
    if (mpPop.classList.contains('open')) closeMeasurePicker();
    else openMeasurePicker();
  };
  $('mpCloseBtn').onclick = closeMeasurePicker;
  mpSlider.oninput = (e) => {
    const p = parseInt(e.target.value, 10);
    goPage(p);
    mpSliderInfo.textContent = p < 0 ? '起点电路' : `${String(p).padStart(3, '0')} · ${formatTime(getMeasureTimeSec(p))}`;
    renderMeasurePicker();
  };
  mpSearchIn.onkeydown = (e) => {
    if (e.key === 'Enter') {
      const v = mpSearchIn.value.trim();
      if (v === '起点' || v.toLowerCase() === 'start') goPage(-1);
      else {
        const n = parseInt(v, 10);
        if (!Number.isNaN(n)) goPage(n);
      }
      closeMeasurePicker();
    } else if (e.key === 'Escape') {
      closeMeasurePicker();
    }
  };
  document.addEventListener('click', (e) => {
    if (mpPop.classList.contains('open') && !mpPop.contains(e.target) && e.target !== pageIndicator) {
      closeMeasurePicker();
    }
  });
  $('jumpInput').onchange = (e) => {
    const val = e.target.value.trim();
    if (val === 'start' || val === '起点') goPage(-1);
    else if (/^\d+$/.test(val)) goPage(parseInt(val, 10));
    e.target.value = '';
  };

  function toggleCurrentDone() {
    const pKey = state.pageIndex < 0 ? 'start' : String(state.pageIndex).padStart(3, '0');
    if (state.donePages.has(pKey)) state.donePages.delete(pKey);
    else state.donePages.add(pKey);
    saveDonePages();
    updateNavUI();
  }
  $('markDoneBtn').onclick = toggleCurrentDone;

  $('zoomOutBtn').onclick = () => {
    if (state.modeKind === 'image_blueprint') {
      state.imageZoomPct = Math.max(50, state.imageZoomPct - 15);
    } else {
      canvas.classList.remove('fit-width');
      state.cellSize = Math.max(20, state.cellSize - 4);
    }
    renderCurrentView();
  };
  $('zoomInBtn').onclick = () => {
    if (state.modeKind === 'image_blueprint') {
      state.imageZoomPct = Math.min(200, state.imageZoomPct + 15);
    } else {
      canvas.classList.remove('fit-width');
      state.cellSize = Math.min(54, state.cellSize + 4);
    }
    renderCurrentView();
  };
  $('zoomLabel').style.cursor = 'pointer';
  $('zoomLabel').title = '点击重置自适应宽度';
  $('zoomLabel').onclick = () => {
    if (state.modeKind === 'image_blueprint') {
      state.imageZoomPct = 100;
    } else {
      canvas.classList.toggle('fit-width');
      state.cellSize = 34;
    }
    renderCurrentView();
  };

  $('exportCurrPngBtn').onclick = () => {
    if (state.modeKind === 'image_blueprint' && state.imageBp) {
      const pageObj = state.imageBp.pages.find(p => p.index === state.pageIndex) || state.imageBp.pages[0];
      const a = document.createElement('a');
      a.href = pageObj.src;
      a.download = `blueprint_${pageObj.id}.png`;
      a.click();
      return;
    }
    if (state.bp) Exporters.exportPagePng(state.bp, state.pageIndex, state.song);
  };

  $('tabBlueprint').onclick = () => { state.viewMode = 'blueprint'; renderCurrentView(); };
  $('tabOverview').onclick = () => { closePopover(); state.viewMode = 'overview'; renderCurrentView(); };
  $('tabBom').onclick = () => { closePopover(); state.viewMode = 'bom'; renderCurrentView(); };

  // History Modal controls
  const historyModal = $('historyModal');
  const openHist = async () => { await refreshHistoryUI(); historyModal.classList.add('open'); };
  $('openHistoryBtn').onclick = openHist;
  $('openHistoryBtn2').onclick = openHist;
  $('closeHistoryBtn').onclick = () => historyModal.classList.remove('open');
  historyModal.onclick = (e) => { if (e.target === historyModal) historyModal.classList.remove('open'); };
  $('historySearchIn').oninput = renderHistoryModalList;
  $('clearHistoryBtn').onclick = async () => {
    await History.clearUserHistory();
    await refreshHistoryUI();
    showToast('已清空自行导入的历史记录（内置图纸保留）');
  };

  window.addEventListener('keydown', (e) => {
    if (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT') return;
    if (e.key === 'ArrowLeft' || e.key === 'a' || e.key === 'A') goPage(state.pageIndex - 1);
    else if (e.key === 'ArrowRight' || e.key === 'd' || e.key === 'D') goPage(state.pageIndex + 1);
    else if (e.key === ' ') {
      e.preventDefault();
      if (state.modeKind === 'song') $('playBtn').click();
      else toggleCurrentDone();
    }
    else if (e.key === 'c' || e.key === 'C') toggleCurrentDone();
    else if (e.key === 'g' || e.key === 'G') { state.viewMode = state.viewMode === 'overview' ? 'blueprint' : 'overview'; renderCurrentView(); }
    else if (e.key === '+' || e.key === '=') $('zoomInBtn').click();
    else if (e.key === '-') $('zoomOutBtn').click();
    else if (e.key === 'Escape') { closePopover(); closeMeasurePicker(); $('exportModal').classList.remove('open'); historyModal.classList.remove('open'); }
  });

  // =========================================================================
  // Export Modal Handlers
  // =========================================================================
  const exportModal = $('exportModal');
  const exportProg = $('exportProgressBar');
  $('openExportBtn').onclick = () => {
    if (state.modeKind === 'image_blueprint') {
      showToast('当前为图片图纸模式，可点「📷 存本页图」保存单页；切换到乐谱曲目即可导出 .litematic / .mcfunction / .nbs！', 3800);
      return;
    }
    exportProg.textContent = '';
    exportModal.classList.add('open');
  };
  $('closeExportBtn').onclick = () => exportModal.classList.remove('open');
  exportModal.onclick = (e) => { if (e.target === exportModal) exportModal.classList.remove('open'); };

  $('expSinglePngBtn').onclick = async () => {
    if (!state.bp) return;
    await Exporters.exportPagePng(state.bp, state.pageIndex, state.song);
    showToast('已导出无损内嵌数据 PNG！朋友拖进软件即可 100% 还原！');
  };

  $('expRmsBtn').onclick = () => {
    if (!state.bp) return;
    window.BlueprintIO.exportRmsProject(state.bp, state.song);
    exportProg.textContent = '✅ .rms 无损分享工程包已下载！发给朋友直接拖进软件即可 100% 还原。';
  };

  $('expZipPngBtn').onclick = async () => {
    if (!state.bp) return;
    exportProg.textContent = '正在渲染全部小节 PNG 并打包 ZIP…';
    try {
      await Exporters.exportAllPngsZip(state.bp, (done, total) => {
        exportProg.textContent = `正在渲染并打包：${done} / ${total} 页…`;
      });
      exportProg.textContent = '✅ 全部小节 PNG 图纸 ZIP 已生成下载！';
    } catch (err) {
      exportProg.textContent = `❌ 导出失败：${err.message}`;
    }
  };

  $('expHtmlBtn').onclick = async () => {
    if (!state.bp) return;
    exportProg.textContent = '正在生成离线交互建造图册 HTML…';
    try {
      await Exporters.exportStandaloneHtml(state.bp, (done, total) => {
        exportProg.textContent = `正在嵌入图册页面：${done} / ${total} 页…`;
      });
      exportProg.textContent = '✅ 单文件离线交互建造图册已下载！';
    } catch (err) {
      exportProg.textContent = `❌ 导出失败：${err.message}`;
    }
  };

  $('expLitematicBtn').onclick = async () => {
    if (!state.bp) return;
    exportProg.textContent = '正在编码 Litematica v6 NBT 投影文件…';
    try {
      await Exporters.exportLitematic(state.bp);
      exportProg.textContent = '✅ .litematic 投影文件已下载！放进 .minecraft/schematics 即可加载。';
    } catch (err) {
      exportProg.textContent = `❌ 导出失败：${err.message}`;
    }
  };

  $('expMcFuncBtn').onclick = () => {
    if (!state.bp) return;
    Exporters.exportMcFunction(state.bp);
    exportProg.textContent = '✅ .mcfunction 指令文件已下载！放入存档 datapacks 即可一键建造。';
  };

  $('expNbsBtn').onclick = () => {
    if (!state.bp) return;
    Exporters.exportNbs(state.bp);
    exportProg.textContent = '✅ .nbs 文件已下载！可直接导入支持 OpenNBS v5 的音符盒编辑器。';
  };

  // Offline AI Engine Status & One-Click Installer (Electron Desktop)
  async function refreshAiStatus() {
    const badge = $('aiStatusBadge');
    const instBtn = $('installLiteAiBtn');
    const modeSel = $('aiModeSel');
    if (!window.rmsDesktop || !window.rmsDesktop.getAiStatus) {
      badge.textContent = '纯网页模式 (内置频谱)';
      modeSel.value = 'fast';
      return;
    }
    const st = await window.rmsDesktop.getAiStatus();
    if (st.lite) {
      badge.textContent = st.pro ? '🟢 轻量+专业 AI 就绪' : '🟢 轻量 AI 已就绪';
      badge.style.color = '#86efac';
      instBtn.style.display = 'none';
      modeSel.value = 'lite';
    } else if (!st.python) {
      badge.textContent = '⚠ 未检测到 Python';
      badge.style.color = '#fbbf24';
      instBtn.style.display = 'none';
      modeSel.value = 'fast';
    } else {
      badge.textContent = '⚪ 轻量 AI 未安装';
      badge.style.color = '#94a3b8';
      instBtn.style.display = 'inline-block';
      modeSel.value = 'lite';
    }
  }

  if (window.rmsDesktop && window.rmsDesktop.onAiProgress) {
    window.rmsDesktop.onAiProgress(({ pct, msg }) => {
      $('aiProgWrap').style.display = 'block';
      $('aiProgBar').style.width = `${Math.max(0, Math.min(100, pct || 0))}%`;
      if (msg) $('aiProgText').textContent = msg;
    });
  }

  $('installLiteAiBtn').onclick = async () => {
    if (!window.rmsDesktop || !window.rmsDesktop.installLiteAi) return;
    $('installLiteAiBtn').disabled = true;
    $('aiProgWrap').style.display = 'block';
    $('aiProgBar').style.width = '5%';
    $('aiProgText').textContent = '正在准备安装轻量 AI 引擎…';
    const res = await window.rmsDesktop.installLiteAi();
    $('installLiteAiBtn').disabled = false;
    if (res && res.ok) {
      showToast('✅ 轻量 AI 扒谱引擎安装成功！现在可以直接拖入 MP3 测试了！', 4500);
      setTimeout(() => { $('aiProgWrap').style.display = 'none'; }, 1500);
      await refreshAiStatus();
    } else {
      $('aiProgText').textContent = `❌ 安装失败：${(res && res.error) || '未知错误'}`;
      showToast('轻量 AI 安装失败，请检查网络连接或 Python 环境', 4500);
    }
  };

  // Boot: initialize history list & load default 5-track demo song!
  initPopoverOptions();
  refreshAiStatus();
  (async () => {
    await refreshHistoryUI();
    if (state.historyRecords.length > 0) {
      openHistoryRecord(state.historyRecords[0].id);
    } else {
      await loadSong(buildDemoSong('pop_rock_5track'), { isAudio: false, skipAutoSave: true });
    }
  })();
})();
