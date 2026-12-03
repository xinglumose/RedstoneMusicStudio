// Top-Down Multi-Track Minecraft Redstone Blueprint Renderer (Canvas 2D)

window.BlueprintRenderer = (() => {
  const {
    INSTRUMENTS,
    getInstrumentTexture,
    getFloorTexture,
    getConductorTexture,
    getMeasureSignTexture,
  } = window.MCData;

  // Draw a Minecraft Redstone Repeater facing UP (North), with delay 1..4 & optional lit red state
  function drawRepeater(ctx, x, y, size, delay, isLit) {
    // Stone slab base
    const pad = Math.max(1, Math.floor(size * 0.04));
    ctx.fillStyle = '#a8a8aa';
    ctx.fillRect(x + pad, y + pad, size - pad * 2, size - pad * 2);

    // Subtle stone texture bevel
    ctx.strokeStyle = '#6f7178';
    ctx.lineWidth = Math.max(1, size * 0.04);
    ctx.strokeRect(x + pad + 0.5, y + pad + 0.5, size - pad * 2 - 1, size - pad * 2 - 1);

    // Inner grey grooves (Minecraft repeater tracks)
    ctx.fillStyle = '#7e8086';
    ctx.fillRect(x + size * 0.43, y + size * 0.16, size * 0.14, size * 0.68);

    // Triangle arrow pointing UP (signal direction)
    ctx.fillStyle = isLit ? '#ff3b30' : '#5b5d64';
    ctx.beginPath();
    ctx.moveTo(x + size * 0.5, y + size * 0.10);
    ctx.lineTo(x + size * 0.68, y + size * 0.34);
    ctx.lineTo(x + size * 0.32, y + size * 0.34);
    ctx.closePath();
    ctx.fill();

    // Fixed front torch (top)
    const torchR = Math.max(2, size * 0.09);
    const drawTorch = (tx, ty) => {
      // Wooden post shadow
      ctx.fillStyle = '#4a2f1d';
      ctx.fillRect(tx - torchR * 0.7, ty - torchR * 0.7, torchR * 1.4, torchR * 1.4);
      // Redstone tip
      ctx.fillStyle = isLit ? '#ff2a1f' : '#8b1616';
      ctx.fillRect(tx - torchR * 0.9, ty - torchR * 0.9, torchR * 1.8, torchR * 1.8);
      if (isLit) {
        ctx.fillStyle = '#ff9c7a';
        ctx.fillRect(tx - torchR * 0.4, ty - torchR * 0.4, torchR * 0.8, torchR * 0.8);
      }
    };

    // Top torch at y + 0.24*size
    drawTorch(x + size * 0.5, y + size * 0.24);
    // Movable bottom torch based on delay 1..4
    const movableYFrac = [0.44, 0.57, 0.70, 0.83][Math.max(0, Math.min(3, delay - 1))];
    drawTorch(x + size * 0.5, y + size * movableYFrac);

    // Glowing aura when active during playback
    if (isLit) {
      ctx.fillStyle = 'rgba(255, 50, 30, 0.22)';
      ctx.fillRect(x, y, size, size);
    }

    // Red/dark digit in top-right corner showing repeater delay (1..4 ticks)
    ctx.save();
    ctx.font = `900 ${Math.round(size * 0.38)}px "Segoe UI", Consolas, monospace`;
    ctx.textAlign = 'right';
    ctx.textBaseline = 'top';
    ctx.lineWidth = Math.max(2, size * 0.09);
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.92)';
    const label = String(delay);
    ctx.strokeText(label, x + size * 0.93, y + size * 0.04);
    ctx.fillStyle = isLit ? '#ff1e1e' : (delay === 2 ? '#b91c1c' : delay === 1 ? '#1e293b' : '#7c2d12');
    ctx.fillText(label, x + size * 0.93, y + size * 0.04);
    ctx.restore();
  }

  // Draw a Minecraft Note Block with procedural instrument texture + bold white tuning number (0..24)
  function drawNoteBlock(ctx, x, y, size, instId, pitch, isLit, isSelected) {
    const tex = getInstrumentTexture(instId);
    ctx.save();
    ctx.imageSmoothingEnabled = false;
    // Slight drop shadow on the left (mimics Minecraft directional sunlight)
    ctx.fillStyle = 'rgba(30, 41, 59, 0.16)';
    ctx.fillRect(x - size * 0.12, y + size * 0.06, size * 0.12, size * 0.94);

    ctx.drawImage(tex, x, y, size, size);

    if (isLit) {
      ctx.fillStyle = 'rgba(255, 235, 110, 0.38)';
      ctx.fillRect(x, y, size, size);
      ctx.strokeStyle = '#facc15';
      ctx.lineWidth = Math.max(2, size * 0.08);
      ctx.strokeRect(x + 1, y + 1, size - 2, size - 2);
    }
    if (isSelected) {
      ctx.strokeStyle = '#38bdf8';
      ctx.lineWidth = Math.max(2.5, size * 0.1);
      ctx.strokeRect(x + 1, y + 1, size - 2, size - 2);
    }

    // Crisp white number with strong dark outline for clear blueprint readability
    const numStr = String(pitch);
    const fontSize = numStr.length >= 2 ? Math.round(size * 0.56) : Math.round(size * 0.62);
    ctx.font = `900 ${fontSize}px "Segoe UI", Arial, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.lineJoin = 'round';
    ctx.lineWidth = Math.max(2.5, size * 0.14);
    ctx.strokeStyle = 'rgba(18, 22, 30, 0.92)';
    ctx.strokeText(numStr, x + size * 0.5, y + size * 0.53);
    ctx.fillStyle = '#ffffff';
    ctx.fillText(numStr, x + size * 0.5, y + size * 0.53);
    ctx.restore();
  }

  // Draw a raised white conductor block (when a lane has no center note at this step)
  function drawConductorBlock(ctx, x, y, size, isLit) {
    const tex = getConductorTexture();
    ctx.save();
    ctx.imageSmoothingEnabled = false;
    ctx.fillStyle = 'rgba(30, 41, 59, 0.12)';
    ctx.fillRect(x - size * 0.10, y + size * 0.05, size * 0.10, size * 0.95);
    ctx.drawImage(tex, x, y, size, size);
    if (isLit) {
      ctx.fillStyle = 'rgba(255, 70, 60, 0.14)';
      ctx.fillRect(x, y, size, size);
    }
    ctx.restore();
  }

  // Draw the 3-block dark oak measure number sign (e.g. [0][4][9])
  function drawMeasureSign(ctx, x, y, size, measureNum) {
    const tex = getMeasureSignTexture();
    const digits = String(measureNum).padStart(3, '0');
    ctx.save();
    ctx.imageSmoothingEnabled = false;
    for (let i = 0; i < 3; i++) {
      const bx = x + i * size;
      ctx.drawImage(tex, bx, y, size, size);
      ctx.font = `800 ${Math.round(size * 0.60)}px Consolas, "Courier New", monospace`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.lineWidth = Math.max(2, size * 0.1);
      ctx.strokeStyle = 'rgba(20, 12, 8, 0.9)';
      ctx.strokeText(digits[i], bx + size * 0.5, y + size * 0.53);
      ctx.fillStyle = '#f8fafc';
      ctx.fillText(digits[i], bx + size * 0.5, y + size * 0.53);
    }
    ctx.restore();
  }

  // Compute grid geometry for a given blueprint & cellSize
  function getGridGeometry(bp, cellSize, showHeaders = true) {
    const numLanes = bp.lanes.length;
    const laneSpacing = bp.laneSpacing; // 5
    // Columns: [0: margin] [1,2,3: 3-digit sign] [4: gap] [5.. : lanes, lane i center at 6 + i*laneSpacing]
    const firstLaneCol = 6;
    const lastLaneCol = firstLaneCol + (numLanes - 1) * laneSpacing;
    const totalCols = lastLaneCol + 3; // right side note (+1) + 2 margin cols

    // Rows per measure page:
    // Bottom margin (1) + stepsPerMeasure * 2 (16) + next measure marker row (1) + top margin (1) = 19 rows for 8-step measure
    const rowsPerPage = bp.stepsPerMeasure * 2 + 3;
    const headerH = showHeaders ? Math.round(cellSize * 1.45) : 0;

    return {
      cellSize,
      firstLaneCol,
      laneSpacing,
      totalCols,
      rowsPerPage,
      headerH,
      width: totalCols * cellSize,
      height: headerH + rowsPerPage * cellSize,
      laneCenterCol: (laneIdx) => firstLaneCol + laneIdx * laneSpacing,
    };
  }

  // Draw the tiled white concrete floor background
  function drawFloorBackground(ctx, geom) {
    const floorTex = getFloorTexture();
    ctx.save();
    ctx.imageSmoothingEnabled = false;
    for (let r = 0; r < geom.rowsPerPage; r++) {
      for (let c = 0; c < geom.totalCols; c++) {
        ctx.drawImage(
          floorTex,
          c * geom.cellSize,
          geom.headerH + r * geom.cellSize,
          geom.cellSize,
          geom.cellSize
        );
      }
    }
    ctx.restore();
  }

  // Draw top header bar showing Lane names & build direction
  function drawLaneHeaders(ctx, bp, geom) {
    if (geom.headerH <= 0) return;
    ctx.save();
    ctx.fillStyle = '#151923';
    ctx.fillRect(0, 0, geom.width, geom.headerH);
    ctx.strokeStyle = '#2c3549';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, geom.headerH - 0.5);
    ctx.lineTo(geom.width, geom.headerH - 0.5);
    ctx.stroke();

    // Left direction badge
    ctx.fillStyle = '#94a3b8';
    ctx.font = `700 ${Math.max(11, Math.round(geom.cellSize * 0.36))}px "Segoe UI", "Microsoft YaHei", sans-serif`;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText('↑ 由下往上建造', geom.cellSize * 0.6, geom.headerH * 0.5);

    // Track column labels
    for (let li = 0; li < bp.lanes.length; li++) {
      const lane = bp.lanes[li];
      const cx = (geom.laneCenterCol(li) + 0.5) * geom.cellSize;
      const inst = INSTRUMENTS[lane.primaryInstId] || INSTRUMENTS[0];

      // Color dot
      ctx.fillStyle = inst.color;
      ctx.beginPath();
      ctx.arc(cx - geom.cellSize * 1.15, geom.headerH * 0.36, Math.max(4, geom.cellSize * 0.14), 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = '#e2e8f0';
      ctx.font = `700 ${Math.max(11, Math.round(geom.cellSize * 0.36))}px "Segoe UI", "Microsoft YaHei", sans-serif`;
      ctx.textAlign = 'center';
      ctx.fillText(`第 ${li + 1} 轨`, cx, geom.headerH * 0.36);

      ctx.fillStyle = '#94a3b8';
      ctx.font = `500 ${Math.max(10, Math.round(geom.cellSize * 0.28))}px "Segoe UI", "Microsoft YaHei", sans-serif`;
      const shortTitle = lane.title.length > 10 ? lane.title.slice(0, 10) + '…' : lane.title;
      ctx.fillText(shortTitle, cx, geom.headerH * 0.74);
    }
    ctx.restore();
  }

  // Render the START circuit page (button + redstone wire bus + 4-tick sync repeaters -> 000)
  function renderStartPage(canvas, bp, options = {}) {
    const cellSize = options.cellSize || 34;
    const showHeaders = options.showHeaders ?? true;
    const activeStep = options.activeStep ?? -1;
    const geom = getGridGeometry(bp, cellSize, showHeaders);

    canvas.width = geom.width;
    canvas.height = geom.height;
    const ctx = canvas.getContext('2d');

    drawLaneHeaders(ctx, bp, geom);
    drawFloorBackground(ctx, geom);

    // Place start redstone wire near bottom (row = rowsPerPage - 4)
    const busRow = geom.rowsPerPage - 4;
    const syncRepRow = busRow - 1;
    const firstNoteRow = busRow - 2; // step 0 (measure 000!)
    const hitBoxes = [];

    // Draw measure 000 sign aligned with firstNoteRow
    drawMeasureSign(ctx, 1 * cellSize, geom.headerH + firstNoteRow * cellSize, cellSize, 0);

    // Draw redstone dust bus connecting all lanes
    const firstCol = geom.laneCenterCol(0);
    const lastCol = geom.laneCenterCol(bp.lanes.length - 1);
    const midCol = Math.round((firstCol + lastCol) / 2);
    const busY = geom.headerH + (busRow + 0.5) * cellSize;
    const isStartLit = activeStep === 0;

    ctx.save();
    // Main horizontal redstone line
    ctx.strokeStyle = isStartLit ? '#ff2a1f' : '#dc2626';
    ctx.lineWidth = Math.max(4, cellSize * 0.22);
    ctx.lineCap = 'square';
    ctx.beginPath();
    ctx.moveTo((firstCol + 0.5) * cellSize, busY);
    ctx.lineTo((lastCol + 0.5) * cellSize, busY);
    ctx.stroke();

    // Vertical stubs going UP into each sync repeater
    for (let li = 0; li < bp.lanes.length; li++) {
      const lx = (geom.laneCenterCol(li) + 0.5) * cellSize;
      ctx.beginPath();
      ctx.moveTo(lx, busY);
      ctx.lineTo(lx, geom.headerH + busRow * cellSize);
      ctx.stroke();
    }

    // Signal strength numbers on dust + Stone Button under center column
    const btnX = midCol * cellSize;
    const btnY = geom.headerH + (busRow + 1) * cellSize;
    ctx.fillStyle = '#9ca3af';
    ctx.fillRect(btnX + cellSize * 0.22, btnY + cellSize * 0.30, cellSize * 0.56, cellSize * 0.36);
    ctx.strokeStyle = '#4b5563';
    ctx.lineWidth = 1.5;
    ctx.strokeRect(btnX + cellSize * 0.22, btnY + cellSize * 0.30, cellSize * 0.56, cellSize * 0.36);

    // Label below button
    ctx.fillStyle = '#334155';
    ctx.font = `700 ${Math.max(11, Math.round(cellSize * 0.38))}px "Segoe UI", "Microsoft YaHei", sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    ctx.fillText('▲ 起点按钮（按此开始播放）', (midCol + 0.5) * cellSize, btnY + cellSize * 0.85);
    ctx.restore();

    // Draw 4-tick sync repeaters at syncRepRow
    for (let li = 0; li < bp.lanes.length; li++) {
      const col = geom.laneCenterCol(li);
      drawRepeater(ctx, col * cellSize, geom.headerH + syncRepRow * cellSize, cellSize, 4, isStartLit);
    }

    // Draw first few steps (0..6) above the start bus so player sees exact alignment into measure 000
    const maxPreviewSteps = Math.floor(firstNoteRow / 2) + 1;
    for (let s = 0; s < Math.min(maxPreviewSteps, bp.totalSteps); s++) {
      const noteRow = firstNoteRow - s * 2;
      const repRow = noteRow - 1;
      const stepObj = bp.steps[s];
      const isStepLit = activeStep === s;

      for (let li = 0; li < bp.lanes.length; li++) {
        const cCol = geom.laneCenterCol(li);
        const cell = stepObj.lanes[li];
        const ny = geom.headerH + noteRow * cellSize;

        if (cell.center) {
          drawNoteBlock(ctx, cCol * cellSize, ny, cellSize, cell.center.instId, cell.center.pitch, isStepLit, false);
        } else {
          drawConductorBlock(ctx, cCol * cellSize, ny, cellSize, isStepLit);
        }
        if (cell.left) {
          drawNoteBlock(ctx, (cCol - 1) * cellSize, ny, cellSize, cell.left.instId, cell.left.pitch, isStepLit, false);
        }
        if (cell.right) {
          drawNoteBlock(ctx, (cCol + 1) * cellSize, ny, cellSize, cell.right.instId, cell.right.pitch, isStepLit, false);
        }

        if (repRow >= 0) {
          drawRepeater(ctx, cCol * cellSize, geom.headerH + repRow * cellSize, cellSize, stepObj.delay, isStepLit);
        }
      }
    }

    return { geom, hitBoxes };
  }

  // Render a single measure page (m = 0 .. bp.measureCount - 1)
  // Bottom row shows measure m (step m*stepsPerMeasure); Top row shows measure m+1 (step (m+1)*stepsPerMeasure) for seamless chaining!
  function renderMeasurePage(canvas, bp, measureIndex, options = {}) {
    const cellSize = options.cellSize || 34;
    const showHeaders = options.showHeaders ?? true;
    const activeStep = options.activeStep ?? -1;
    const selectedCell = options.selectedCell || null; // { step, lane, slot }
    const hoveredCell = options.hoveredCell || null;
    const geom = getGridGeometry(bp, cellSize, showHeaders);

    canvas.width = geom.width;
    canvas.height = geom.height;
    const ctx = canvas.getContext('2d');

    drawLaneHeaders(ctx, bp, geom);
    drawFloorBackground(ctx, geom);

    const spm = bp.stepsPerMeasure;
    const baseStep = measureIndex * spm;
    // Bottom note row (stepInMeasure = 0) sits at row = rowsPerPage - 2 (leaving 1 repeater row below it)
    const bottomNoteRow = geom.rowsPerPage - 2;
    const hitBoxes = [];

    // Draw incoming repeater row below bottomNoteRow (from previous step, or 4-tick start sync for measure 0)
    const prevDelay = baseStep > 0 ? bp.steps[baseStep - 1].delay : 4;
    for (let li = 0; li < bp.lanes.length; li++) {
      const cCol = geom.laneCenterCol(li);
      drawRepeater(
        ctx,
        cCol * cellSize,
        geom.headerH + (bottomNoteRow + 1) * cellSize,
        cellSize,
        prevDelay,
        activeStep === baseStep - 1
      );
    }

    // Draw bottom measure sign (measureIndex) and top measure sign (measureIndex + 1)
    drawMeasureSign(ctx, 1 * cellSize, geom.headerH + bottomNoteRow * cellSize, cellSize, measureIndex);
    const topNoteRow = bottomNoteRow - spm * 2;
    if (topNoteRow >= 0) {
      drawMeasureSign(ctx, 1 * cellSize, geom.headerH + topNoteRow * cellSize, cellSize, measureIndex + 1);
    }

    // Draw steps 0..spm (including top seam row = start of next measure so player can seamlessly connect pages!)
    for (let rel = 0; rel <= spm; rel++) {
      const s = baseStep + rel;
      const noteRow = bottomNoteRow - rel * 2;
      if (noteRow < 0) break;
      const repRow = noteRow - 1;
      const stepObj = s < bp.totalSteps ? bp.steps[s] : null;
      const isStepLit = activeStep === s;

      // Subtle horizontal beat guide line on every 2nd step (quarter-note beat)
      if (rel % 2 === 0) {
        ctx.fillStyle = 'rgba(59, 130, 246, 0.05)';
        ctx.fillRect(0, geom.headerH + noteRow * cellSize, geom.width, cellSize);
      }

      for (let li = 0; li < bp.lanes.length; li++) {
        const cCol = geom.laneCenterCol(li);
        const ny = geom.headerH + noteRow * cellSize;
        const cell = stepObj ? stepObj.lanes[li] : { left: null, center: null, right: null };

        const slotDefs = [
          { slot: 'left',   col: cCol - 1, note: cell.left },
          { slot: 'center', col: cCol,     note: cell.center },
          { slot: 'right',  col: cCol + 1, note: cell.right },
        ];

        for (const sd of slotDefs) {
          const sx = sd.col * cellSize;
          const isSel = !!(selectedCell && selectedCell.step === s && selectedCell.lane === li && selectedCell.slot === sd.slot);
          const isHov = !!(hoveredCell && hoveredCell.step === s && hoveredCell.lane === li && hoveredCell.slot === sd.slot);

          if (sd.note) {
            drawNoteBlock(ctx, sx, ny, cellSize, sd.note.instId, sd.note.pitch, isStepLit, isSel);
          } else if (sd.slot === 'center') {
            drawConductorBlock(ctx, sx, ny, cellSize, isStepLit);
          }

          if (isHov) {
            ctx.save();
            ctx.strokeStyle = 'rgba(56, 189, 248, 0.9)';
            ctx.lineWidth = 2;
            ctx.strokeRect(sx + 1, ny + 1, cellSize - 2, cellSize - 2);
            ctx.restore();
          }

          if (s < bp.totalSteps) {
            hitBoxes.push({
              x: sx,
              y: ny,
              w: cellSize,
              h: cellSize,
              step: s,
              lane: li,
              slot: sd.slot,
              note: sd.note,
              delay: stepObj.delay,
            });
          }
        }

        // Repeater above this note row (if within canvas & within song)
        if (repRow >= 0 && stepObj) {
          drawRepeater(ctx, cCol * cellSize, geom.headerH + repRow * cellSize, cellSize, stepObj.delay, isStepLit);
        }
      }
    }

    return { geom, hitBoxes };
  }

  return {
    getGridGeometry,
    renderStartPage,
    renderMeasurePage,
  };
})();
