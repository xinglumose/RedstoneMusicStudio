// Quantizes a parsed Song into a buildable top-down multi-track Minecraft Redstone Blueprint

window.LayoutEngine = (() => {
  const { INSTRUMENTS, midiToMcPitch } = window.MCData;

  const DEFAULT_SETTINGS = {
    stepsPerMeasure: 8,      // 8 note rows + 8 repeater rows = 16 blocks per measure
    delayMode: 'auto',       // 'auto' (error-diffused 1..4), or fixed '1', '2', '3', '4'
    speedMultiplier: 1.0,    // 0.5, 0.75, 1.0, 1.25, 1.5, 2.0
    transpose: 0,            // -12 .. +12 semitones
    minVelocity: 0.05,       // filter very quiet ghost notes
    maxLanes: 6,             // auto-pack into at most N lanes (unless user manually assigns more)
    laneSpacing: 5,          // blocks between lane centers (5 = 2 empty columns between side note blocks -> zero crosstalk!)
  };

  // Auto-assign sensible lane indices when a song is freshly loaded
  function autoAssignLanes(song, maxLanes = 5) {
    const enabled = song.tracks.filter(t => t.enabled);
    if (enabled.length <= maxLanes) {
      enabled.forEach((t, i) => { t.laneIndex = i; });
      return;
    }
    // Group by role: Lead (pling/flute/bit/bell/chime), Harmony (guitar/harp/banjo/xylo), Bass (bass/didg), Drums (basedrum/snare/hat)
    const buckets = [[], [], [], [], []];
    for (const t of enabled) {
      if (t.isDrum) {
        buckets[t.instId === 4 ? 4 : 3].push(t);
      } else if (t.instId === 1 || t.instId === 12) {
        buckets[2].push(t);
      } else if (t.instId === 5 || t.instId === 0 || t.instId === 14) {
        buckets[1].push(t);
      } else {
        buckets[0].push(t);
      }
    }
    let lane = 0;
    for (const b of buckets) {
      if (b.length === 0) continue;
      for (const t of b) t.laneIndex = Math.min(maxLanes - 1, lane);
      lane++;
    }
  }

  function buildBlueprint(song, settingsInput = {}, customEdits = {}) {
    const cfg = { ...DEFAULT_SETTINGS, ...settingsInput };
    const stepsPerMeasure = cfg.stepsPerMeasure;
    const effectiveBpm = Math.max(30, Math.min(300, song.bpm * cfg.speedMultiplier));
    // Steps per quarter note: 2 for 8 steps/measure (4/4 eighth notes), 4 for 16 steps/measure (16th notes)
    const stepsPerBeat = stepsPerMeasure / 4;
    const idealStepSec = 60 / (effectiveBpm * stepsPerBeat);

    const anySolo = song.tracks.some(t => t.enabled && t.solo);
    const activeTracks = song.tracks.filter(t => t.enabled && (!anySolo || t.solo) && !t.muted);

    // Determine lanes used
    const laneMap = new Map(); // laneIdx -> { index, nameParts: Set, primaryInstId }
    for (const t of song.tracks) {
      if (!t.enabled) continue;
      const li = Math.max(0, Math.min(7, t.laneIndex || 0));
      if (!laneMap.has(li)) {
        laneMap.set(li, { index: li, names: [], primaryInstId: t.instId });
      }
      laneMap.get(li).names.push(t.name);
    }
    const sortedLaneIndices = [...laneMap.keys()].sort((a, b) => a - b);
    if (sortedLaneIndices.length === 0) {
      sortedLaneIndices.push(0);
      laneMap.set(0, { index: 0, names: ['轨道 1'], primaryInstId: 15 });
    }
    const laneIdxToCompact = new Map();
    const lanes = sortedLaneIndices.map((origIdx, compactIdx) => {
      laneIdxToCompact.set(origIdx, compactIdx);
      const info = laneMap.get(origIdx);
      return {
        compactIndex: compactIdx,
        origIndex: origIdx,
        title: info.names.slice(0, 2).join(' + '),
        primaryInstId: info.primaryInstId,
      };
    });

    // Quantize all notes onto integer steps
    let maxStep = stepsPerMeasure - 1;
    // stepMap[step][compactLane] = Array<{ instId, pitch, velocity, trackId }>
    const rawGrid = new Map();

    for (const t of activeTracks) {
      const compactLane = laneIdxToCompact.get(Math.max(0, Math.min(7, t.laneIndex || 0))) ?? 0;
      for (const n of t.notes) {
        if ((n.velocity ?? 1) < cfg.minVelocity) continue;
        // Prefer beat-based quantization for MIDI/NBS so measures align cleanly with bar lines!
        let step;
        if (typeof n.beat === 'number' && !Number.isNaN(n.beat)) {
          step = Math.max(0, Math.round(n.beat * stepsPerBeat));
        } else {
          step = Math.max(0, Math.round(n.timeSec / idealStepSec));
        }
        if (step > maxStep) maxStep = step;

        const instId = (t.overrideInst && !t.isDrum) ? t.instId : (n.instId ?? t.instId);
        let pitch;
        if (t.isDrum) {
          pitch = Math.max(0, Math.min(24, n.pitch));
        } else if (typeof n.midiNote === 'number') {
          pitch = midiToMcPitch(n.midiNote, instId, cfg.transpose);
        } else {
          let p = (n.pitch ?? 12) + cfg.transpose;
          while (p < 0) p += 12;
          while (p > 24) p -= 12;
          pitch = p;
        }

        if (!rawGrid.has(step)) rawGrid.set(step, new Map());
        const laneDict = rawGrid.get(step);
        if (!laneDict.has(compactLane)) laneDict.set(compactLane, []);
        const list = laneDict.get(compactLane);
        // Deduplicate identical (instId, pitch) on same lane & step (unless explicit distinct slots are provided)
        if (typeof n.slot === 'number' || !list.some(x => x.instId === instId && x.pitch === pitch)) {
          list.push({ instId, pitch, velocity: n.velocity ?? 0.9, trackId: t.id, slot: n.slot });
        }
      }
    }

    // Pad totalSteps to whole measures (minimum 1 measure)
    const measureCount = Math.max(1, Math.ceil((maxStep + 1) / stepsPerMeasure));
    const totalSteps = measureCount * stepsPerMeasure;

    // Compute per-step repeater delay (1..4 redstone ticks, where 1 tick = 0.1s)
    // Using Bresenham-style error diffusion in 'auto' mode so average tempo matches effectiveBpm precisely!
    const stepDelays = new Uint8Array(totalSteps);
    const stepTimes = new Float64Array(totalSteps + 1);
    const idealTicksPerStep = Math.max(1, Math.min(4, idealStepSec / 0.1));

    let accIdeal = 0;
    let accActual = 0;
    for (let s = 0; s < totalSteps; s++) {
      let d;
      if (cfg.delayMode === 'auto') {
        accIdeal += idealTicksPerStep;
        d = Math.round(accIdeal - accActual);
        d = Math.max(1, Math.min(4, d));
        accActual += d;
      } else {
        d = Math.max(1, Math.min(4, parseInt(cfg.delayMode, 10) || 2));
        accActual += d;
      }
      stepDelays[s] = d;
      stepTimes[s + 1] = stepTimes[s] + d * 0.1;
    }

    // Build structured step cells: for each step & lane, slots = { left: Note|null, center: Note|null, right: Note|null }
    // Slot order priority:
    //   1 note  -> center
    //   2 notes -> left, center
    //   3 notes -> left, center, right
    const steps = new Array(totalSteps);
    for (let s = 0; s < totalSteps; s++) {
      const laneCells = lanes.map(() => ({ left: null, center: null, right: null }));
      const laneDict = rawGrid.get(s);
      if (laneDict) {
        const slotNames = ['left', 'center', 'right'];
        for (const [li, list] of laneDict.entries()) {
          // If notes carry explicit left/center/right slot positions, preserve exact layout!
          if (list.every(x => typeof x.slot === 'number' && x.slot >= 0 && x.slot <= 2)) {
            for (const x of list) {
              const sName = slotNames[x.slot];
              if (!laneCells[li][sName]) laneCells[li][sName] = x;
            }
            continue;
          }
          // Otherwise sort by velocity desc, then pitch asc so primary chord tones sit neatly left -> center -> right
          list.sort((a, b) => (b.velocity - a.velocity) || (a.pitch - b.pitch));
          const top3 = list.slice(0, 3);
          if (top3.length === 1) {
            laneCells[li].center = top3[0];
          } else if (top3.length === 2) {
            top3.sort((a, b) => a.pitch - b.pitch);
            laneCells[li].left = top3[0];
            laneCells[li].center = top3[1];
          } else if (top3.length >= 3) {
            top3.sort((a, b) => a.pitch - b.pitch);
            laneCells[li].left = top3[0];
            laneCells[li].center = top3[1];
            laneCells[li].right = top3[2];
          }
        }
      }

      // Apply user manual blueprint edits ("step:lane:slot" -> null | { instId, pitch })
      for (let li = 0; li < lanes.length; li++) {
        for (const slot of ['left', 'center', 'right']) {
          const eKey = `${s}:${li}:${slot}`;
          if (Object.prototype.hasOwnProperty.call(customEdits, eKey)) {
            laneCells[li][slot] = customEdits[eKey] ? { ...customEdits[eKey], velocity: 0.95 } : null;
          }
        }
      }

      steps[s] = {
        index: s,
        measure: Math.floor(s / stepsPerMeasure),
        stepInMeasure: s % stepsPerMeasure,
        delay: stepDelays[s],
        timeSec: stepTimes[s],
        lanes: laneCells,
      };
    }

    // Calculate Survival Bill of Materials (BOM) & physical Minecraft dimensions
    const instCounts = new Map();
    let totalNoteBlocks = 0;
    let totalRepeaters = lanes.length * (totalSteps + 1); // +1 for start sync repeaters
    let totalConductorBlocks = 0;

    for (const st of steps) {
      for (const cell of st.lanes) {
        if (!cell.center) totalConductorBlocks++;
        for (const slot of ['left', 'center', 'right']) {
          const n = cell[slot];
          if (n) {
            totalNoteBlocks++;
            instCounts.set(n.instId, (instCounts.get(n.instId) || 0) + 1);
          }
        }
      }
    }

    const laneSpacing = cfg.laneSpacing;
    const widthBlocks = 4 + (lanes.length - 1) * laneSpacing + 3; // left sign + lanes + margin
    const lengthBlocks = 3 + totalSteps * 2 + 2; // start bus + 2 blocks per step + end margin
    const redstoneDust = Math.max(1, (lanes.length - 1) * laneSpacing + 1);
    const whiteConcrete = widthBlocks * lengthBlocks - totalNoteBlocks + totalConductorBlocks;

    // Average achieved BPM
    const totalDurationSec = stepTimes[totalSteps];
    const avgTicks = totalSteps > 0 ? (totalDurationSec / 0.1) / totalSteps : 2;
    const achievedBpm = Math.round((60 / (avgTicks * 0.1 * stepsPerBeat)) * 10) / 10;

    const bom = {
      widthBlocks,
      lengthBlocks,
      totalNoteBlocks,
      totalRepeaters,
      totalConductorBlocks,
      redstoneDust,
      buttons: 1,
      whiteConcrete,
      instruments: [...instCounts.entries()]
        .map(([instId, count]) => ({ inst: INSTRUMENTS[instId], count }))
        .sort((a, b) => b.count - a.count),
    };

    return {
      title: song.title,
      sourceType: song.sourceType,
      originalBpm: song.bpm,
      achievedBpm,
      avgRepeaterDelay: Math.round(avgTicks * 100) / 100,
      stepsPerMeasure,
      measureCount,
      totalSteps,
      totalDurationSec,
      laneSpacing,
      lanes,
      steps,
      bom,
    };
  }

  return {
    DEFAULT_SETTINGS,
    autoAssignLanes,
    buildBlueprint,
  };
})();
