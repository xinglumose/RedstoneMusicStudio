// Parsers for MIDI (.mid/.midi), OpenNBS (.nbs v0..v5), Audio (.mp3/.wav/.ogg/.flac), plus built-in demo songs

window.MusicParsers = (() => {
  const { gmProgramToMcInst, gmDrumToMc, midiToMcPitch, INSTRUMENTS } = window.MCData;

  // =========================================================================
  // 1. Standard MIDI File (.mid / .midi) Parser (Type 0 & Type 1, full tempo map)
  // =========================================================================
  function parseMidi(arrayBuffer, fileName = 'Untitled.mid') {
    const view = new DataView(arrayBuffer);
    const bytes = new Uint8Array(arrayBuffer);
    let pos = 0;

    function readStr(n) {
      let s = '';
      for (let i = 0; i < n; i++) s += String.fromCharCode(bytes[pos++]);
      return s;
    }
    function readU32() { const v = view.getUint32(pos); pos += 4; return v; }
    function readU16() { const v = view.getUint16(pos); pos += 2; return v; }
    function readU8()  { return bytes[pos++]; }
    function readVLQ() {
      let val = 0;
      for (let i = 0; i < 4; i++) {
        const b = bytes[pos++];
        val = (val << 7) | (b & 0x7f);
        if ((b & 0x80) === 0) break;
      }
      return val;
    }

    if (readStr(4) !== 'MThd') throw new Error('无效的 MIDI 文件头 (缺少 MThd)');
    const headerLen = readU32();
    const format = readU16();
    const numTracks = readU16();
    const division = readU16();
    pos = 8 + headerLen;

    const ppq = (division & 0x8000) ? 480 : division;
    const tempoEvents = [{ tick: 0, usPerBeat: 500000 }]; // default 120 BPM
    const rawTracks = [];

    for (let t = 0; t < numTracks && pos < bytes.length; t++) {
      if (readStr(4) !== 'MTrk') break;
      const trkLen = readU32();
      const trkEnd = Math.min(bytes.length, pos + trkLen);

      let tick = 0;
      let runningStatus = 0;
      let trackName = '';
      const channelProgram = new Array(16).fill(0);
      const notes = [];

      while (pos < trkEnd) {
        tick += readVLQ();
        if (pos >= trkEnd) break;
        let status = bytes[pos];
        if (status < 0x80) {
          status = runningStatus;
        } else {
          pos++;
          if (status < 0xf0) runningStatus = status;
        }

        if (status === 0xff) {
          // Meta event
          const metaType = readU8();
          const len = readVLQ();
          if (metaType === 0x51 && len === 3) {
            const us = (bytes[pos] << 16) | (bytes[pos + 1] << 8) | bytes[pos + 2];
            if (us > 0) tempoEvents.push({ tick, usPerBeat: us });
          } else if (metaType === 0x03 && len > 0) {
            try {
              trackName = new TextDecoder('utf-8').decode(bytes.slice(pos, pos + len)).replace(/\0/g, '').trim();
            } catch {
              trackName = '';
            }
          }
          pos += len;
        } else if (status === 0xf0 || status === 0xf7) {
          const len = readVLQ();
          pos += len;
        } else {
          const type = status & 0xf0;
          const ch = status & 0x0f;
          if (type === 0x90) {
            const note = readU8();
            const vel = readU8();
            if (vel > 0) {
              notes.push({
                tick,
                midiNote: note,
                velocity: vel / 127,
                channel: ch,
                program: channelProgram[ch],
                isDrum: ch === 9,
              });
            }
          } else if (type === 0x80 || type === 0xa0 || type === 0xb0 || type === 0xe0) {
            pos += 2;
          } else if (type === 0xc0) {
            channelProgram[ch] = readU8();
          } else if (type === 0xd0) {
            pos += 1;
          }
        }
      }
      pos = trkEnd;
      if (notes.length > 0) {
        rawTracks.push({ name: trackName, notes });
      }
    }

    // Build tempo map (tick -> seconds)
    tempoEvents.sort((a, b) => a.tick - b.tick);
    const dedupTempo = [];
    for (const te of tempoEvents) {
      if (dedupTempo.length && dedupTempo[dedupTempo.length - 1].tick === te.tick) {
        dedupTempo[dedupTempo.length - 1] = te;
      } else {
        dedupTempo.push(te);
      }
    }
    let accSec = 0;
    const tempoSegs = [];
    for (let i = 0; i < dedupTempo.length; i++) {
      const cur = dedupTempo[i];
      if (i > 0) {
        const prev = dedupTempo[i - 1];
        accSec += ((cur.tick - prev.tick) / ppq) * (prev.usPerBeat / 1e6);
      }
      tempoSegs.push({ tick: cur.tick, sec: accSec, usPerBeat: cur.usPerBeat });
    }

    function tickToSec(tk) {
      let lo = 0, hi = tempoSegs.length - 1;
      while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (tempoSegs[mid].tick <= tk) lo = mid;
        else hi = mid - 1;
      }
      const seg = tempoSegs[lo];
      return seg.sec + ((tk - seg.tick) / ppq) * (seg.usPerBeat / 1e6);
    }

    // Estimate dominant BPM (weighted by duration or first non-trivial tempo)
    const primaryBpm = Math.round((60e6 / (tempoSegs[0]?.usPerBeat || 500000)) * 10) / 10;

    // Split Type 0 or mixed-channel tracks by (trackIdx, channel) so drums & instruments stay cleanly separated
    const grouped = new Map();
    rawTracks.forEach((trk, ti) => {
      for (const n of trk.notes) {
        const gKey = `${ti}_${n.channel}`;
        if (!grouped.has(gKey)) {
          grouped.set(gKey, {
            baseName: trk.name,
            channel: n.channel,
            program: n.program,
            isDrum: n.isDrum,
            notes: [],
          });
        }
        grouped.get(gKey).notes.push(n);
      }
    });

    // Convert into normalized Song tracks
    const tracks = [];
    let idx = 0;
    for (const g of grouped.values()) {
      const avgPitch = g.notes.reduce((s, n) => s + n.midiNote, 0) / g.notes.length;
      let instId = gmProgramToMcInst(g.program, g.isDrum);
      // Smart heuristic: if piano/harp track has very low average pitch (<48), treat as Bass; very high (>78), treat as Bell/Pling
      if (!g.isDrum && (instId === 0 || instId === 15)) {
        if (avgPitch < 47) instId = 1; // Bass
      }

      const normNotes = g.notes.map((n) => {
        const timeSec = tickToSec(n.tick);
        if (g.isDrum) {
          const d = gmDrumToMc(n.midiNote);
          return {
            timeSec,
            beat: n.tick / ppq,
            midiNote: n.midiNote,
            instId: d.instId,
            pitch: d.pitch,
            velocity: n.velocity,
          };
        }
        return {
          timeSec,
          beat: n.tick / ppq,
          midiNote: n.midiNote,
          instId,
          pitch: midiToMcPitch(n.midiNote, instId, 0),
          velocity: n.velocity,
        };
      });

      const instInfo = INSTRUMENTS[instId] || INSTRUMENTS[0];
      const defaultName = g.isDrum
        ? '打击乐鼓组'
        : (g.baseName || `${instInfo.name} #${idx + 1}`);

      tracks.push({
        id: `trk_${idx}`,
        name: defaultName,
        instId,
        isDrum: g.isDrum,
        enabled: true,
        muted: false,
        solo: false,
        laneIndex: 0, // assigned automatically by layout engine
        notes: normNotes,
      });
      idx++;
    }

    if (tracks.length === 0) throw new Error('MIDI 文件中未找到音符事件');

    // Smart Piano-Solo Auto-Orchestration:
    // If the MIDI only contains 1-2 monotone piano/harp tracks spanning >2.5 octaves,
    // split voices by pitch register into MC native octaves (Bell/Flute/Pling/Harp/Guitar/Bass)
    // so the user doesn't get a muddy single-instrument electric piano wall!
    const allPianoLike = tracks.length <= 2 && tracks.every(t => !t.isDrum && (t.instId === 0 || t.instId === 15 || t.instId === 1));
    if (allPianoLike) {
      const allNotes = tracks.flatMap(t => t.notes);
      const minM = Math.min(...allNotes.map(n => n.midiNote));
      const maxM = Math.max(...allNotes.map(n => n.midiNote));
      if (maxM - minM >= 28) {
        // Group simultaneous notes by 16th-note bucket to separate top melody from inner harmony and bass
        const bySlot = new Map();
        for (const n of allNotes) {
          const sk = Math.round(n.beat * 4);
          if (!bySlot.has(sk)) bySlot.set(sk, []);
          bySlot.get(sk).push(n);
        }
        const melHigh = [], melMid = [], harmMid = [], bassLow = [];
        for (const grp of bySlot.values()) {
          grp.sort((a, b) => a.midiNote - b.midiNote);
          const lowest = grp[0];
          const highest = grp[grp.length - 1];
          for (const n of grp) {
            if (n.midiNote <= 54) {
              // Native Bass octave (F#1..F#3) -> Oak Planks Bass!
              bassLow.push({ ...n, instId: 1, pitch: midiToMcPitch(n.midiNote, 1, 0) });
            } else if (n === highest && n.midiNote >= 78) {
              // High sparkle / soaring melody (F#5..F#7) -> Gold Bell / Clay Flute!
              melHigh.push({ ...n, instId: n.midiNote >= 84 ? 7 : 6, pitch: midiToMcPitch(n.midiNote, n.midiNote >= 84 ? 7 : 6, 0) });
            } else if (n === highest && n.midiNote >= 64) {
              // Main melody (E4..F#5) -> Glowstone Pling!
              melMid.push({ ...n, instId: 15, pitch: midiToMcPitch(n.midiNote, 15, 0) });
            } else {
              // Inner piano / chord accompaniment -> Harp (Piano) or Wool Guitar
              const hInst = n.midiNote < 60 ? 5 : 0;
              harmMid.push({ ...n, instId: hInst, pitch: midiToMcPitch(n.midiNote, hInst, 0) });
            }
          }
        }
        const splitTracks = [];
        if (melMid.length)  splitTracks.push({ id: 'sp_mel',  name: '自动分声部·主旋律 (萤石)', instId: 15, isDrum: false, enabled: true, muted: false, solo: false, laneIndex: 0, notes: melMid });
        if (melHigh.length) splitTracks.push({ id: 'sp_hi',   name: '自动分声部·高音笛/钟琴 (粘土/金块)', instId: 6, isDrum: false, enabled: true, muted: false, solo: false, laneIndex: 0, notes: melHigh });
        if (harmMid.length) splitTracks.push({ id: 'sp_harm', name: '自动分声部·钢琴/吉他和弦', instId: 0, isDrum: false, enabled: true, muted: false, solo: false, laneIndex: 1, notes: harmMid });
        if (bassLow.length) splitTracks.push({ id: 'sp_bass', name: '自动分声部·低音贝斯 (木板)', instId: 1, isDrum: false, enabled: true, muted: false, solo: false, laneIndex: 2, notes: bassLow });
        if (splitTracks.length >= 2) {
          tracks.length = 0;
          tracks.push(...splitTracks);
        }
      }
    }

    // Shift start time so first note starts cleanly near 0 (preserving beat phase)
    const minBeat = Math.min(...tracks.flatMap(t => t.notes.map(n => n.beat)));
    const beatOffset = Math.floor(minBeat / 4) * 4;
    if (beatOffset > 0) {
      const secOffset = tickToSec(beatOffset * ppq);
      for (const t of tracks) {
        for (const n of t.notes) {
          n.beat -= beatOffset;
          n.timeSec = Math.max(0, n.timeSec - secOffset);
        }
      }
    }

    return {
      title: fileName.replace(/\.(mid|midi)$/i, ''),
      sourceType: 'MIDI',
      bpm: Math.max(40, Math.min(240, primaryBpm)),
      tracks,
    };
  }

  // =========================================================================
  // 2. Open Note Block Studio (.nbs) Parser (Classic v0 and OpenNBS v1..v5)
  // =========================================================================
  function parseNbs(arrayBuffer, fileName = 'Untitled.nbs') {
    const view = new DataView(arrayBuffer);
    const bytes = new Uint8Array(arrayBuffer);
    let pos = 0;

    function readI8()  { const v = view.getInt8(pos); pos += 1; return v; }
    function readU8()  { const v = view.getUint8(pos); pos += 1; return v; }
    function readI16() { const v = view.getInt16(pos, true); pos += 2; return v; }
    function readI32() { const v = view.getInt32(pos, true); pos += 4; return v; }
    function readStr() {
      const len = readI32();
      if (len <= 0) return '';
      const slice = bytes.slice(pos, pos + len);
      pos += len;
      return new TextDecoder('utf-8').decode(slice);
    }

    const firstShort = readI16();
    let version = 0;
    let vanillaInstCount = 16;
    let songLength = firstShort;

    if (firstShort === 0) {
      version = readU8();
      vanillaInstCount = readU8();
      if (version >= 3) songLength = readI16();
    }

    const layerCount = readI16();
    const songName = readStr() || fileName.replace(/\.nbs$/i, '');
    const songAuthor = readStr();
    const origAuthor = readStr();
    const desc = readStr();
    const tempoCentiTps = readI16(); // e.g., 1000 = 10.00 TPS
    const tps = Math.max(1, tempoCentiTps / 100);

    // Skip metadata flags
    readU8(); // autoSave
    readU8(); // autoSaveDuration
    const timeSig = readU8() || 4; // beats per measure (usually 4)
    readI32(); // minutesSpent
    readI32(); // leftClicks
    readI32(); // rightClicks
    readI32(); // blocksAdded
    readI32(); // blocksRemoved
    readStr(); // midi/schematic file name
    if (version >= 4) {
      readU8();  // loop
      readU8();  // maxLoopCount
      readI16(); // loopStartTick
    }

    // Parse note blocks: tick jumps -> layer jumps
    const layerNotes = new Map();
    let tick = -1;
    while (pos < bytes.length) {
      const tickJump = readI16();
      if (tickJump === 0) break;
      tick += tickJump;

      let layer = -1;
      while (pos < bytes.length) {
        const layerJump = readI16();
        if (layerJump === 0) break;
        layer += layerJump;

        const instRaw = readU8();
        const keyRaw = readU8(); // 33..57 -> pitch 0..24
        let vel = 100;
        if (version >= 4) {
          vel = readU8();
          readU8();  // panning
          readI16(); // pitch fine-tune
        }

        const instId = instRaw < 16 ? instRaw : (instRaw % 16);
        let pitch = keyRaw - 33;
        while (pitch < 0) pitch += 12;
        while (pitch > 24) pitch -= 12;

        if (!layerNotes.has(layer)) layerNotes.set(layer, []);
        layerNotes.get(layer).push({
          tick,
          timeSec: tick / tps,
          beat: tick / 4, // standard NBS uses 4 ticks per beat (or scaled via TPS)
          instId,
          pitch,
          midiNote: (INSTRUMENTS[instId]?.baseMidi || 54) + pitch,
          velocity: Math.max(0.1, Math.min(1, vel / 100)),
        });
      }
    }

    // Read layer names if present
    const layerNames = new Map();
    for (let l = 0; l < layerCount && pos < bytes.length; l++) {
      try {
        const name = readStr();
        if (version >= 4 && pos < bytes.length) readU8(); // lock
        if (pos < bytes.length) readU8(); // volume
        if (version >= 2 && pos < bytes.length) readU8(); // stereo
        if (name) layerNames.set(l, name);
      } catch {
        break;
      }
    }

    const tracks = [];
    const sortedLayers = [...layerNotes.keys()].sort((a, b) => a - b);
    for (const l of sortedLayers) {
      const notes = layerNotes.get(l);
      if (!notes || notes.length === 0) continue;
      // Dominant instrument on this layer
      const counts = new Map();
      for (const n of notes) counts.set(n.instId, (counts.get(n.instId) || 0) + 1);
      const domInst = [...counts.entries()].sort((a, b) => b[1] - a[1])[0][0];
      const isDrum = INSTRUMENTS[domInst]?.isDrum || false;
      tracks.push({
        id: `nbs_l${l}`,
        name: layerNames.get(l) || `${INSTRUMENTS[domInst].name} 轨 ${l + 1}`,
        instId: domInst,
        isDrum,
        enabled: true,
        muted: false,
        solo: false,
        laneIndex: 0,
        notes,
      });
    }

    if (tracks.length === 0) throw new Error('NBS 文件中没有音符数据');

    // Derive equivalent BPM assuming 4 ticks per quarter note (standard NBS convention)
    const bpm = Math.round(tps * 15 * 10) / 10;

    return {
      title: songName,
      author: songAuthor || origAuthor || '',
      sourceType: `NBS v${version}`,
      nbsTps: tps,
      bpm: Math.max(40, Math.min(240, bpm)),
      tracks,
    };
  }

  // =========================================================================
  // 3. Audio (.mp3 / .wav / .ogg / .flac) -> Multi-track Note Block Analyzer
  // =========================================================================
  function fftRadix2(re, im) {
    const n = re.length;
    for (let i = 1, j = 0; i < n; i++) {
      let bit = n >> 1;
      for (; j & bit; bit >>= 1) j ^= bit;
      j ^= bit;
      if (i < j) {
        let tmp = re[i]; re[i] = re[j]; re[j] = tmp;
        tmp = im[i]; im[i] = im[j]; im[j] = tmp;
      }
    }
    for (let len = 2; len <= n; len <<= 1) {
      const ang = -2 * Math.PI / len;
      const wlenRe = Math.cos(ang);
      const wlenIm = Math.sin(ang);
      for (let i = 0; i < n; i += len) {
        let wRe = 1, wIm = 0;
        const half = len >> 1;
        for (let j = 0; j < half; j++) {
          const uRe = re[i + j], uIm = im[i + j];
          const vRe = re[i + j + half] * wRe - im[i + j + half] * wIm;
          const vIm = re[i + j + half] * wIm + im[i + j + half] * wRe;
          re[i + j] = uRe + vRe;
          im[i + j] = uIm + vIm;
          re[i + j + half] = uRe - vRe;
          im[i + j + half] = uIm - vIm;
          const nextWRe = wRe * wlenRe - wIm * wlenIm;
          wIm = wRe * wlenIm + wIm * wlenRe;
          wRe = nextWRe;
        }
      }
    }
  }

  async function parseAudioFile(arrayBuffer, fileName = 'Audio.mp3', opts = {}) {
    const sensitivity = opts.sensitivity ?? 0.35; // 0.1 (sparse) .. 0.8 (dense)
    const includeDrums = opts.includeDrums ?? true;
    const maxDurationSec = opts.maxDurationSec ?? 240;

    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    const ctx = new AudioCtx();
    let decoded;
    try {
      decoded = await ctx.decodeAudioData(arrayBuffer.slice(0));
    } finally {
      ctx.close().catch(() => {});
    }

    // Mix down to mono and resample to 22050 Hz for fast & accurate FFT
    const targetSr = 22050;
    const srcSr = decoded.sampleRate;
    const dur = Math.min(decoded.duration, maxDurationSec);
    const outLen = Math.floor(dur * targetSr);
    const mono = new Float32Array(outLen);
    const numCh = decoded.numberOfChannels;
    const chData = [];
    for (let c = 0; c < numCh; c++) chData.push(decoded.getChannelData(c));
    const ratio = srcSr / targetSr;
    for (let i = 0; i < outLen; i++) {
      const si = Math.min(chData[0].length - 1, Math.floor(i * ratio));
      let sum = 0;
      for (let c = 0; c < numCh; c++) sum += chData[c][si];
      mono[i] = sum / numCh;
    }

    // Step A: Estimate BPM using energy onset flux autocorrelation
    const hopEnv = 512;
    const numEnv = Math.floor((outLen - 1024) / hopEnv);
    const env = new Float32Array(numEnv);
    for (let f = 0; f < numEnv; f++) {
      const start = f * hopEnv;
      let e = 0;
      for (let k = 0; k < 1024; k++) {
        const s = mono[start + k];
        e += s * s;
      }
      env[f] = Math.sqrt(e / 1024);
    }
    const flux = new Float32Array(numEnv);
    for (let f = 1; f < numEnv; f++) flux[f] = Math.max(0, env[f] - env[f - 1]);

    const envFps = targetSr / hopEnv; // ~43.066 Hz
    let bestBpm = opts.overrideBpm || 120;
    if (!opts.overrideBpm && numEnv > 100) {
      let bestScore = -1;
      for (let bpm = 68; bpm <= 165; bpm += 1) {
        const lag = Math.round((60 / bpm) * envFps);
        let score = 0;
        const limit = Math.min(numEnv - lag, 1800);
        for (let i = 0; i < limit; i++) score += flux[i] * flux[i + lag];
        // Slight preference for common pop tempos 85..145
        if (bpm >= 85 && bpm <= 145) score *= 1.12;
        if (score > bestScore) {
          bestScore = score;
          bestBpm = bpm;
        }
      }
    }

    // Step B: Analyze at 8th-note (or 16th-note) steps aligned to estimated BPM
    const stepSec = (60 / bestBpm) / 2; // 8th note
    const fftSize = 4096;
    const hann = new Float32Array(fftSize);
    for (let i = 0; i < fftSize; i++) hann[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (fftSize - 1)));

    // Precompute MIDI bin ranges (MIDI 30 = F#1 .. MIDI 84 = C6)
    const minMidi = 30, maxMidi = 84;
    const midiBins = [];
    for (let m = minMidi; m <= maxMidi; m++) {
      const freq = 440 * Math.pow(2, (m - 69) / 12);
      const loF = 440 * Math.pow(2, (m - 0.45 - 69) / 12);
      const hiF = 440 * Math.pow(2, (m + 0.45 - 69) / 12);
      const b0 = Math.max(1, Math.floor((loF * fftSize) / targetSr));
      const b1 = Math.min(fftSize / 2 - 1, Math.ceil((hiF * fftSize) / targetSr));
      midiBins.push({ m, freq, b0, b1 });
    }

    const totalSteps = Math.floor(dur / stepSec);
    const re = new Float32Array(fftSize);
    const im = new Float32Array(fftSize);

    const melodyNotes = [];
    const chordNotes = [];
    const bassNotes = [];
    const drumNotes = [];

    let prevSpec = new Float32Array(maxMidi - minMidi + 1);
    let prevSub = 0, prevHigh = 0;

    // Measure global RMS to set adaptive noise floor
    let maxFrameRms = 1e-5;
    const stepData = [];

    for (let s = 0; s < totalSteps; s++) {
      const center = Math.floor(s * stepSec * targetSr);
      if (center + fftSize >= outLen) break;
      let rms = 0;
      for (let i = 0; i < fftSize; i++) {
        const v = mono[center + i];
        rms += v * v;
        re[i] = v * hann[i];
        im[i] = 0;
      }
      rms = Math.sqrt(rms / fftSize);
      if (rms > maxFrameRms) maxFrameRms = rms;

      fftRadix2(re, im);

      // Compute per-MIDI-note magnitude + drum bands
      const mags = new Float32Array(maxMidi - minMidi + 1);
      for (let idx = 0; idx < midiBins.length; idx++) {
        const { b0, b1 } = midiBins[idx];
        let peak = 0;
        for (let b = b0; b <= b1; b++) {
          const mag = Math.hypot(re[b], im[b]);
          if (mag > peak) peak = mag;
        }
        mags[idx] = peak;
      }

      // Sub-bass (45..125 Hz) and snare/hi-hat band (2800..7500 Hz)
      let subE = 0, highE = 0;
      const bSub0 = Math.floor((45 * fftSize) / targetSr);
      const bSub1 = Math.ceil((125 * fftSize) / targetSr);
      for (let b = bSub0; b <= bSub1; b++) subE += Math.hypot(re[b], im[b]);
      subE /= Math.max(1, bSub1 - bSub0 + 1);

      const bHi0 = Math.floor((2800 * fftSize) / targetSr);
      const bHi1 = Math.min(fftSize / 2 - 1, Math.ceil((7500 * fftSize) / targetSr));
      for (let b = bHi0; b <= bHi1; b++) highE += Math.hypot(re[b], im[b]);
      highE /= Math.max(1, bHi1 - bHi0 + 1);

      stepData.push({ s, timeSec: s * stepSec, beat: s * 0.5, rms, mags, subE, highE });
    }

    const threshScale = 1.15 - sensitivity; // higher sensitivity -> lower threshold
    for (let i = 0; i < stepData.length; i++) {
      const { s, timeSec, beat, rms, mags, subE, highE } = stepData[i];
      if (rms < maxFrameRms * 0.06) {
        prevSpec.fill(0);
        prevSub = subE;
        prevHigh = highE;
        continue;
      }

      // Compute onset-weighted score per semitone (suppress 2nd/3rd harmonics)
      const scores = new Float32Array(mags.length);
      let maxMag = 1e-5;
      for (let k = 0; k < mags.length; k++) if (mags[k] > maxMag) maxMag = mags[k];

      for (let k = 0; k < mags.length; k++) {
        const onset = Math.max(0, mags[k] - prevSpec[k] * 0.65);
        // Harmonic bonus from octave above (k+12) helps confirm true fundamental
        const h2 = (k + 12 < mags.length) ? mags[k + 12] * 0.25 : 0;
        // Penalty if k-12 (an octave below) is much stronger -> k is probably an overtone
        const subPen = (k >= 12 && mags[k - 12] > mags[k] * 0.85) ? 0.35 : 1.0;
        scores[k] = (onset * 0.7 + mags[k] * 0.3 + h2) * subPen;
      }

      // 1. Melody: strongest peak in MIDI 54..82 (k=24..52)
      let melK = -1, melVal = 0;
      for (let k = 24; k <= 52 && k < scores.length; k++) {
        if (scores[k] > melVal) { melVal = scores[k]; melK = k; }
      }
      if (melK >= 0 && melVal > maxMag * 0.32 * threshScale) {
        const midiNote = minMidi + melK;
        melodyNotes.push({
          timeSec, beat, midiNote, instId: 15,
          pitch: midiToMcPitch(midiNote, 15, 0),
          velocity: Math.min(1, melVal / maxMag),
        });
      }

      // 2. Harmony/Guitar: up to 2 chord tones in MIDI 42..66 (k=12..36), at least 3 semitones apart from melody
      const cands = [];
      for (let k = 12; k <= 36 && k < scores.length; k++) {
        if (k !== melK && Math.abs(k - melK) >= 2 && scores[k] > maxMag * 0.28 * threshScale) {
          cands.push({ k, v: scores[k] });
        }
      }
      cands.sort((a, b) => b.v - a.v);
      let pickedChord = 0;
      const usedC = [];
      for (const c of cands) {
        if (pickedChord >= 2) break;
        if (usedC.some(u => Math.abs(u - c.k) < 3)) continue;
        usedC.push(c.k);
        pickedChord++;
        const midiNote = minMidi + c.k;
        chordNotes.push({
          timeSec, beat, midiNote, instId: 5,
          pitch: midiToMcPitch(midiNote, 5, 0),
          velocity: Math.min(1, c.v / maxMag),
        });
      }

      // 3. Bass: strongest peak in MIDI 30..52 (k=0..22)
      let bassK = -1, bassVal = 0;
      for (let k = 0; k <= 22 && k < scores.length; k++) {
        if (scores[k] > bassVal) { bassVal = scores[k]; bassK = k; }
      }
      if (bassK >= 0 && bassVal > maxMag * 0.36 * threshScale) {
        const midiNote = minMidi + bassK;
        bassNotes.push({
          timeSec, beat, midiNote, instId: 1,
          pitch: midiToMcPitch(midiNote, 1, 0),
          velocity: Math.min(1, bassVal / maxMag),
        });
      }

      // 4. Drums: kick & snare onset detection
      if (includeDrums) {
        if (subE > prevSub * 1.45 && subE > maxMag * 0.25 * threshScale) {
          drumNotes.push({ timeSec, beat, midiNote: 36, instId: 2, pitch: 6, velocity: 0.9 });
        }
        if (highE > prevHigh * 1.55 && highE > maxMag * 0.08 * threshScale) {
          drumNotes.push({ timeSec, beat, midiNote: 38, instId: 3, pitch: 12, velocity: 0.8 });
        }
      }

      prevSpec.set(mags);
      prevSub = subE;
      prevHigh = highE;
    }

    const tracks = [];
    if (melodyNotes.length) tracks.push({ id: 'aud_mel', name: '提取主旋律 (萤石)', instId: 15, isDrum: false, enabled: true, muted: false, solo: false, laneIndex: 0, notes: melodyNotes });
    if (chordNotes.length)  tracks.push({ id: 'aud_chd', name: '提取和弦伴奏 (羊毛)', instId: 5, isDrum: false, enabled: true, muted: false, solo: false, laneIndex: 1, notes: chordNotes });
    if (bassNotes.length)   tracks.push({ id: 'aud_bas', name: '提取低音贝斯 (木板)', instId: 1, isDrum: false, enabled: true, muted: false, solo: false, laneIndex: 2, notes: bassNotes });
    if (drumNotes.length)   tracks.push({ id: 'aud_drm', name: '提取节奏鼓点 (圆石/沙子)', instId: 2, isDrum: true, enabled: true, muted: false, solo: false, laneIndex: 3, notes: drumNotes });

    if (tracks.length === 0) throw new Error('未能从音频中识别出明显音符，请调高识别灵敏度或改用 MIDI/NBS 文件');

    return {
      title: fileName.replace(/\.(mp3|wav|ogg|flac|m4a)$/i, ''),
      sourceType: '音频扒谱',
      bpm: bestBpm,
      tracks,
    };
  }

  // =========================================================================
  // 4. Built-in Public-Domain & Original Demo Songs
  // =========================================================================
  function buildDemoSong(demoId) {
    if (demoId === 'pop_rock_5track') {
      // Original G-major pop-rock progression (Em7 - Cmaj7 - G - D/F#) 5-track redstone demo
      // 150 BPM -> 8 eighth-notes per bar -> 2 redstone ticks per step
      const bpm = 150;
      const stepSec = 0.2; // 2 redstone ticks = 0.2s
      const leadNotes = [];
      const guitarNotes = [];
      const bassNotes = [];
      const drum1Notes = [];
      const drum2Notes = [];

      const add = (arr, step, instId, pitch) => {
        arr.push({
          timeSec: step * stepSec,
          beat: step * 0.5,
          instId,
          pitch,
          midiNote: (INSTRUMENTS[instId]?.baseMidi || 54) + pitch,
          velocity: 0.9,
        });
      };

      // 16 bars (bars 0..3 intro guitar solo, bars 4..7 bass+drums enter, bars 8..15 full chorus w/ glowstone+clay)
      // Chords in G major (pitch 0=F#, 1=G, 3=A, 5=B, 6=C, 8=D, 10=E, 12=F#4, 13=G4, 15=A4, 17=B4, 18=C5, 20=D5, 22=E5)
      const prog = [
        { root: 10, gArp: [10, 17, 20, 13, 17, 20, 13, 17], chord: [10, 17, 20], bass: 10 }, // Em7
        { root: 6,  gArp: [6, 13, 17, 20, 13, 17, 20, 13],  chord: [6, 13, 17],  bass: 6  }, // Cmaj7
        { root: 1,  gArp: [1, 8, 13, 17, 8, 13, 17, 8],     chord: [1, 8, 13],   bass: 1  }, // G
        { root: 8,  gArp: [8, 12, 15, 20, 12, 15, 20, 15],  chord: [8, 12, 15],  bass: 0  }, // D/F#
      ];

      // Melodic phrase over bars 4..15 (8 steps per bar)
      const verseMel = [
        // Bar 0 (Em7)
        [0, 17], [1, 17], [2, 15], [3, 13], [4, 15], [6, 17],
        // Bar 1 (Cmaj7)
        [8, 13], [10, 15], [11, 17], [12, 15], [14, 13],
        // Bar 2 (G)
        [16, 13], [17, 13], [18, 15], [19, 17], [20, 20], [22, 17],
        // Bar 3 (D)
        [24, 15], [26, 13], [28, 15], [30, 17],
      ];
      const chorusMel = [
        [0, 20], [1, 20], [2, 17], [3, 20], [4, 22], [6, 20],
        [8, 18], [9, 17], [10, 15], [11, 13], [12, 15], [14, 17],
        [16, 17], [17, 20], [18, 17], [19, 15], [20, 13], [22, 15],
        [24, 15], [26, 17], [27, 15], [28, 13],
      ];

      for (let bar = 0; bar < 16; bar++) {
        const ch = prog[bar % 4];
        const baseStep = bar * 8;

        // Track 2: Wool Guitar (plays every bar!)
        if (bar < 8) {
          for (let s = 0; s < 8; s++) add(guitarNotes, baseStep + s, 5, ch.gArp[s]);
        } else {
          // Strumming power chords (3 parallel note blocks on beats!)
          for (let s = 0; s < 8; s++) {
            if (s === 0 || s === 2 || s === 3 || s === 5 || s === 6) {
              for (const p of ch.chord) add(guitarNotes, baseStep + s, 5, p);
            } else {
              add(guitarNotes, baseStep + s, 5, ch.chord[0]);
              add(guitarNotes, baseStep + s, 5, ch.chord[2]);
            }
          }
        }

        // Track 3: Oak Planks Bass (enters at bar 4)
        if (bar >= 4) {
          const bSteps = bar >= 8 ? [0, 2, 3, 4, 6, 7] : [0, 3, 4, 6];
          for (const s of bSteps) {
            add(bassNotes, baseStep + s, 1, ch.bass);
            if (bar >= 8 && (s === 0 || s === 4)) {
              add(bassNotes, baseStep + s, 1, Math.min(24, ch.bass + 12));
            }
          }
        }

        // Track 4 & 5: Percussion (enters at bar 4)
        if (bar >= 4) {
          // Kick on 0, 3, 4; Snare on 2, 6
          add(drum1Notes, baseStep + 0, 2, 6);
          add(drum1Notes, baseStep + 2, 3, 12);
          add(drum1Notes, baseStep + 3, 2, 6);
          add(drum1Notes, baseStep + 4, 2, 6);
          add(drum1Notes, baseStep + 6, 3, 12);
          if (bar % 4 === 3) {
            add(drum1Notes, baseStep + 7, 3, 14);
          }
          // Hi-hat / secondary rhythm fill on Track 5
          for (let s = 0; s < 8; s++) {
            if (bar >= 8 || s % 2 === 0) {
              add(drum2Notes, baseStep + s, 4, s % 2 === 0 ? 18 : 14);
            }
          }
          if (bar === 7 || bar === 15) {
            add(drum2Notes, baseStep + 6, 2, 10);
            add(drum2Notes, baseStep + 7, 2, 14);
          }
        }
      }

      // Track 1: Lead (Glowstone in bars 4..7, Glowstone + Clay layered in bars 8..11, Emerald 8-bit in bars 12..15)
      for (const [relS, p] of verseMel) {
        add(leadNotes, 4 * 8 + relS, 15, p);
      }
      for (const [relS, p] of chorusMel) {
        add(leadNotes, 8 * 8 + relS, 15, p);
        add(leadNotes, 8 * 8 + relS, 6, p); // Glowstone + Clay double timbre just like 049.png!
      }
      for (const [relS, p] of chorusMel) {
        add(leadNotes, 12 * 8 + relS, 13, p); // Emerald 8-bit outro!
      }

      return {
        title: '流行摇滚·五轨红石演示曲 (G大调)',
        sourceType: '内置演示',
        bpm,
        tracks: [
          { id: 'd1', name: '主旋律 (萤石/粘土/绿宝石)', instId: 15, isDrum: false, enabled: true, muted: false, solo: false, laneIndex: 0, notes: leadNotes },
          { id: 'd2', name: '吉他和弦 (羊毛)', instId: 5, isDrum: false, enabled: true, muted: false, solo: false, laneIndex: 1, notes: guitarNotes },
          { id: 'd3', name: '低音贝斯 (木板)', instId: 1, isDrum: false, enabled: true, muted: false, solo: false, laneIndex: 2, notes: bassNotes },
          { id: 'd4', name: '主鼓组 (圆石/沙子)', instId: 2, isDrum: true, enabled: true, muted: false, solo: false, laneIndex: 3, notes: drum1Notes },
          { id: 'd5', name: '节奏填充 (玻璃踩镲)', instId: 4, isDrum: true, enabled: true, muted: false, solo: false, laneIndex: 4, notes: drum2Notes },
        ],
      };
    }

    if (demoId === 'canon') {
      const bpm = 120;
      const stepSec = 0.25;
      const bellNotes = [], harpNotes = [], bassNotes = [];
      const add = (arr, step, instId, pitch) => arr.push({
        timeSec: step * stepSec, beat: step * 0.5, instId, pitch,
        midiNote: (INSTRUMENTS[instId]?.baseMidi || 54) + pitch, velocity: 0.9,
      });
      // D major Canon progression: D - A - Bm - F#m - G - D - G - A (8 chords, 4 steps each = 32 steps = 4 bars)
      const bassP = [8, 3, 5, 0, 1, 8, 1, 3];
      const chords = [
        [8, 12, 15], [3, 7, 10], [5, 8, 12], [0, 3, 7],
        [1, 5, 8],   [8, 12, 15], [1, 5, 8], [3, 7, 10],
      ];
      const melody = [
        24,22,20,19, 17,15,17,19, 20,17,20,22, 24,20,17,15,
        13,17,20,17, 15,12,15,17, 13,15,17,20, 19,17,15,19,
      ];
      for (let rep = 0; rep < 2; rep++) {
        for (let i = 0; i < 8; i++) {
          const st = (rep * 32) + i * 4;
          add(bassNotes, st, 1, bassP[i]);
          add(bassNotes, st + 2, 1, bassP[i] + 12 <= 24 ? bassP[i] + 12 : bassP[i]);
          add(harpNotes, st, 0, chords[i][0]);
          add(harpNotes, st + 1, 0, chords[i][1]);
          add(harpNotes, st + 2, 0, chords[i][2]);
          add(harpNotes, st + 3, 0, chords[i][1]);
        }
        for (let s = 0; s < 32; s++) {
          add(bellNotes, rep * 32 + s, rep === 0 ? 7 : 8, melody[s]);
        }
      }
      return {
        title: 'D大调卡农·红石三重奏',
        sourceType: '内置演示',
        bpm,
        tracks: [
          { id: 'c1', name: '主旋律 (金块钟琴/浮冰)', instId: 7, isDrum: false, enabled: true, muted: false, solo: false, laneIndex: 0, notes: bellNotes },
          { id: 'c2', name: '分解和弦 (钢琴)', instId: 0, isDrum: false, enabled: true, muted: false, solo: false, laneIndex: 1, notes: harpNotes },
          { id: 'c3', name: '低音线 (木板贝斯)', instId: 1, isDrum: false, enabled: true, muted: false, solo: false, laneIndex: 2, notes: bassNotes },
        ],
      };
    }

    // Twinkle Star (tiny 3-track starter test)
    const bpm = 150;
    const stepSec = 0.2;
    const mel = [6,6,13,13,15,15,13,-1, 11,11,10,10,8,8,6,-1, 13,13,11,11,10,10,8,-1, 13,13,11,11,10,10,8,-1];
    const bas = [6,-1,13,-1,11,-1,6,-1, 11,-1,6,-1,13,-1,6,-1, 6,-1,11,-1,6,-1,13,-1, 6,-1,11,-1,6,-1,13,-1];
    const t1 = [], t2 = [];
    mel.forEach((p, i) => { if (p >= 0) t1.push({ timeSec: i * stepSec * 2, beat: i, instId: 15, pitch: p, midiNote: 54 + p, velocity: 0.9 }); });
    bas.forEach((p, i) => { if (p >= 0) t2.push({ timeSec: i * stepSec * 2, beat: i, instId: 5, pitch: p, midiNote: 42 + p, velocity: 0.8 }); });
    return {
      title: '小星星·红石入门测试',
      sourceType: '内置演示',
      bpm,
      tracks: [
        { id: 's1', name: '旋律 (萤石电钢琴)', instId: 15, isDrum: false, enabled: true, muted: false, solo: false, laneIndex: 0, notes: t1 },
        { id: 's2', name: '伴奏 (羊毛吉他)', instId: 5, isDrum: false, enabled: true, muted: false, solo: false, laneIndex: 1, notes: t2 },
      ],
    };
  }

  return {
    parseMidi,
    parseNbs,
    parseAudioFile,
    buildDemoSong,
  };
})();
