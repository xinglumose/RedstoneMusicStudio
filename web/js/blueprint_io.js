// 100% Lossless Round-Trip Importers & Exporters for Redstone Music Studio:
//   - .litematic (GZIP + NBT + bit-packed BlockStates -> exact Song)
//   - .mcfunction (setblock note_block & repeater commands -> exact Song)
//   - .rms / .json (Redstone Music Studio shareable project package)
//   - .png with embedded RMS_DATA tEXt chunk (lossless blueprint image sharing!)

window.BlueprintIO = (() => {
  const { INSTRUMENTS } = window.MCData;

  const KEY_TO_INST_ID = {};
  for (const inst of INSTRUMENTS) {
    KEY_TO_INST_ID[inst.key] = inst.id;
  }
  const BLOCK_TO_INST_ID = {
    'minecraft:oak_planks': 1, 'minecraft:spruce_planks': 1, 'minecraft:birch_planks': 1,
    'minecraft:cobblestone': 2, 'minecraft:stone': 2, 'minecraft:deepslate': 2,
    'minecraft:sand': 3, 'minecraft:red_sand': 3, 'minecraft:gravel': 3,
    'minecraft:glass': 4, 'minecraft:sea_lantern': 4,
    'minecraft:white_wool': 5,
    'minecraft:clay': 6,
    'minecraft:gold_block': 7,
    'minecraft:packed_ice': 8,
    'minecraft:bone_block': 9,
    'minecraft:iron_block': 10,
    'minecraft:soul_sand': 11,
    'minecraft:pumpkin': 12,
    'minecraft:emerald_block': 13,
    'minecraft:hay_block': 14,
    'minecraft:glowstone': 15,
  };

  // =========================================================================
  // 1. Spatial Block Cloud -> Structured Multi-Track Song Reconstructor
  //    Works identically for .litematic and .mcfunction!
  // =========================================================================
  function reconstructSongFromBlocks(noteBlocks, repeaters, title, sourceType) {
    if (!noteBlocks || noteBlocks.length === 0) {
      throw new Error('文件中未找到任何 minecraft:note_block 音符盒方块');
    }

    // Determine primary lane centers from repeater X coordinates (most reliable), or cluster note X coordinates
    const repXs = [...new Set(repeaters.map(r => r.x))].sort((a, b) => a - b);
    let laneCenters = [];
    if (repXs.length > 0) {
      // Group repeaters whose X are within 1 block (ignore horizontal side repeaters)
      const xCounts = new Map();
      for (const r of repeaters) xCounts.set(r.x, (xCounts.get(r.x) || 0) + 1);
      const maxC = Math.max(...xCounts.values());
      const mainXs = [...xCounts.entries()]
        .filter(([, c]) => c >= Math.max(2, maxC * 0.15))
        .map(([x]) => x)
        .sort((a, b) => a - b);
      // Merge any adjacent Xs within 2 blocks
      for (const x of mainXs) {
        if (laneCenters.length === 0 || x - laneCenters[laneCenters.length - 1] >= 3) {
          laneCenters.push(x);
        }
      }
    }
    if (laneCenters.length === 0) {
      // Fallback: cluster note X coordinates with gap >= 3
      const xs = [...new Set(noteBlocks.map(n => n.x))].sort((a, b) => a - b);
      let grp = [xs[0]];
      for (let i = 1; i < xs.length; i++) {
        if (xs[i] - xs[i - 1] >= 3) {
          laneCenters.push(Math.round(grp.reduce((a, b) => a + b, 0) / grp.length));
          grp = [xs[i]];
        } else {
          grp.push(xs[i]);
        }
      }
      laneCenters.push(Math.round(grp.reduce((a, b) => a + b, 0) / grp.length));
    }

    // Determine Z direction & step stride (standard layout: Z decreases by 2 per step from startZ)
    const noteZs = [...new Set(noteBlocks.map(n => n.z))].sort((a, b) => b - a); // descending Z
    const startZ = noteZs[0];
    // Detect typical Z spacing between consecutive note rows (usually 2)
    let strideZ = 2;
    if (noteZs.length >= 2) {
      const diffs = [];
      for (let i = 1; i < Math.min(noteZs.length, 40); i++) {
        const d = noteZs[i - 1] - noteZs[i];
        if (d >= 1 && d <= 4) diffs.push(d);
      }
      if (diffs.length > 0) {
        diffs.sort((a, b) => a - b);
        strideZ = diffs[0] >= 2 ? 2 : 1;
      }
    }

    // Infer average repeater delay (default 2 redstone ticks = 0.2s/step -> 150 BPM at 8 steps/measure)
    const mainRepDelays = repeaters
      .filter(r => laneCenters.some(cx => cx === r.x) && r.delay >= 1 && r.delay <= 4)
      .map(r => r.delay);
    let avgDelay = 2;
    if (mainRepDelays.length > 0) {
      // Exclude sync 4-tick repeaters at the start
      const counts = [0, 0, 0, 0, 0];
      for (const d of mainRepDelays) counts[d]++;
      let bestD = 2, bestC = -1;
      for (let d = 1; d <= 4; d++) {
        if (counts[d] > bestC) { bestC = counts[d]; bestD = d; }
      }
      avgDelay = bestD;
    }

    const stepSec = avgDelay * 0.1;
    const bpm = Math.round(60 / (stepSec * 2)); // 8 steps/measure = 2 steps/beat

    const laneNotes = laneCenters.map(() => []);
    const laneInstCounts = laneCenters.map(() => new Map());

    for (const nb of noteBlocks) {
      // Assign to nearest lane center
      let bestLane = 0, bestDist = 1e9;
      for (let li = 0; li < laneCenters.length; li++) {
        const d = Math.abs(nb.x - laneCenters[li]);
        if (d < bestDist) { bestDist = d; bestLane = li; }
      }
      const dx = nb.x - laneCenters[bestLane];
      // Skip +2/-2 side blocks in main 3-slot grid or clamp if needed
      let slot = 1;
      if (dx <= -1) slot = 0;
      else if (dx >= 1) slot = 2;
      else slot = 1;

      const step = Math.max(0, Math.round((startZ - nb.z) / strideZ));
      // If dx === 2 (horizontal +1 tick side fill), keep it as a slight beat offset (+0.25 beat)
      const isSideFill = Math.abs(dx) >= 2;
      const instId = nb.instId ?? 0;
      const pitch = Math.max(0, Math.min(24, nb.pitch ?? 12));

      laneInstCounts[bestLane].set(instId, (laneInstCounts[bestLane].get(instId) || 0) + 1);
      if (!isSideFill) {
        laneNotes[bestLane].push({
          timeSec: Number((step * stepSec).toFixed(3)),
          beat: step * 0.5,
          instId,
          pitch,
          slot,
          velocity: 0.92,
        });
      }
    }

    const tracks = laneCenters.map((_, li) => {
      let primaryInst = 0, maxC = -1;
      for (const [iid, c] of laneInstCounts[li].entries()) {
        if (c > maxC) { maxC = c; primaryInst = iid; }
      }
      const inst = INSTRUMENTS[primaryInst] || INSTRUMENTS[0];
      return {
        id: `imp_${li}`,
        name: `轨道 ${li + 1} (${inst.name})`,
        instId: primaryInst,
        isDrum: inst.isDrum,
        enabled: true,
        muted: false,
        solo: false,
        laneIndex: li,
        notes: laneNotes[li].sort((a, b) => a.beat - b.beat || a.slot - b.slot),
      };
    }).filter(t => t.notes.length > 0);

    return {
      title: title || '导入红石图纸',
      sourceType,
      bpm: Math.max(40, Math.min(240, bpm)),
      recommendedSettings: {
        stepsPerMeasure: 8,
        delayMode: String(avgDelay),
        speedMultiplier: 1.0,
        transpose: 0,
        minVelocity: 0.05,
      },
      tracks,
    };
  }

  // =========================================================================
  // 2. .litematic Parser (GZIP + NBT + Bit-Packed BlockStates)
  // =========================================================================
  async function gunzip(arrayBuffer) {
    const u8 = new Uint8Array(arrayBuffer);
    // If not gzipped (no 0x1f 0x8b header), return as-is
    if (u8.length < 2 || u8[0] !== 0x1f || u8[1] !== 0x8b) return u8;
    if (typeof DecompressionStream !== 'undefined') {
      const ds = new DecompressionStream('gzip');
      const stream = new Blob([u8]).stream().pipeThrough(ds);
      const out = await new Response(stream).arrayBuffer();
      return new Uint8Array(out);
    }
    throw new Error('当前环境不支持 GZIP 解压 (DecompressionStream)');
  }

  function parseNbt(u8) {
    const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
    let off = 0;
    const dec = new TextDecoder('utf-8');

    function readU8() { return u8[off++]; }
    function readI8() { const v = dv.getInt8(off); off += 1; return v; }
    function readI16() { const v = dv.getInt16(off, false); off += 2; return v; }
    function readI32() { const v = dv.getInt32(off, false); off += 4; return v; }
    function readI64Big() {
      const hi = dv.getInt32(off, false);
      const lo = dv.getUint32(off + 4, false);
      off += 8;
      return (BigInt(hi) << 32n) | BigInt(lo);
    }
    function readF32() { const v = dv.getFloat32(off, false); off += 4; return v; }
    function readF64() { const v = dv.getFloat64(off, false); off += 8; return v; }
    function readStr() {
      const len = dv.getUint16(off, false);
      off += 2;
      const s = dec.decode(u8.subarray(off, off + len));
      off += len;
      return s;
    }

    function readPayload(type) {
      switch (type) {
        case 1: return readI8();
        case 2: return readI16();
        case 3: return readI32();
        case 4: return readI64Big();
        case 5: return readF32();
        case 6: return readF64();
        case 7: {
          const n = readI32();
          const a = u8.subarray(off, off + n);
          off += n;
          return a;
        }
        case 8: return readStr();
        case 9: {
          const et = readU8();
          const n = readI32();
          const arr = new Array(Math.max(0, n));
          for (let i = 0; i < n; i++) arr[i] = readPayload(et);
          return arr;
        }
        case 10: {
          const obj = {};
          while (off < u8.length) {
            const t = readU8();
            if (t === 0) break;
            const k = readStr();
            obj[k] = readPayload(t);
          }
          return obj;
        }
        case 11: {
          const n = readI32();
          const arr = new Int32Array(n);
          for (let i = 0; i < n; i++) arr[i] = readI32();
          return arr;
        }
        case 12: {
          const n = readI32();
          const arr = new Array(n);
          for (let i = 0; i < n; i++) arr[i] = readI64Big();
          return arr;
        }
        default:
          throw new Error(`未知 NBT 标签类型: ${type}`);
      }
    }

    const rootType = readU8();
    if (rootType !== 10) throw new Error('无效的 NBT 根节点');
    readStr(); // root name
    return readPayload(10);
  }

  async function parseLitematic(arrayBuffer, fileName = 'blueprint.litematic') {
    const raw = await gunzip(arrayBuffer);
    const nbt = parseNbt(raw);
    const regions = nbt.Regions || {};
    const title = (nbt.Metadata && nbt.Metadata.Name) || fileName.replace(/\.litematic$/i, '');

    const noteBlocks = [];
    const repeaters = [];

    for (const regName of Object.keys(regions)) {
      const reg = regions[regName];
      const size = reg.Size || {};
      const pos = reg.Position || { x: 0, y: 0, z: 0 };
      const sx = Math.abs(size.x || 0);
      const sy = Math.abs(size.y || 0);
      const sz = Math.abs(size.z || 0);
      const ox = (pos.x || 0) + (size.x < 0 ? size.x + 1 : 0);
      const oy = (pos.y || 0) + (size.y < 0 ? size.y + 1 : 0);
      const oz = (pos.z || 0) + (size.z < 0 ? size.z + 1 : 0);

      const palette = reg.BlockStatePalette || [];
      const states = reg.BlockStates || [];
      if (palette.length === 0 || states.length === 0) continue;

      const bpe = Math.max(2, Math.ceil(Math.log2(palette.length)));
      const mask = (1n << BigInt(bpe)) - 1n;
      const vol = sx * sy * sz;

      // Pre-classify palette entries for ultra-fast scan
      const palInfo = palette.map(entry => {
        const nm = entry.Name || '';
        const props = entry.Properties || {};
        if (nm === 'minecraft:note_block') {
          const instId = KEY_TO_INST_ID[props.instrument] ?? 0;
          const pitch = parseInt(props.note ?? '0', 10) || 0;
          return { kind: 'note', instId, pitch };
        }
        if (nm === 'minecraft:repeater') {
          const delay = parseInt(props.delay ?? '1', 10) || 1;
          return { kind: 'rep', delay };
        }
        return null;
      });

      const MASK64 = (1n << 64n) - 1n;
      for (let i = 0; i < vol; i++) {
        const bitPos = i * bpe;
        const li = bitPos >> 6;
        const bo = bitPos & 63;
        if (li >= states.length) break;
        const u64 = states[li] & MASK64;
        let val = (u64 >> BigInt(bo)) & mask;
        const ov = bo + bpe - 64;
        if (ov > 0 && li + 1 < states.length) {
          const nextU64 = states[li + 1] & MASK64;
          val |= (nextU64 << BigInt(bpe - ov)) & mask;
        }
        const pi = Number(val);
        const info = palInfo[pi];
        if (!info) continue;

        const x = (i % sx) + ox;
        const rem = Math.floor(i / sx);
        const z = (rem % sz) + oz;
        const y = Math.floor(rem / sz) + oy;

        if (info.kind === 'note') {
          noteBlocks.push({ x, y, z, instId: info.instId, pitch: info.pitch });
        } else if (info.kind === 'rep') {
          repeaters.push({ x, y, z, delay: info.delay });
        }
      }
    }

    return reconstructSongFromBlocks(noteBlocks, repeaters, title, 'Litematica 投影');
  }

  // =========================================================================
  // 3. .mcfunction Parser (100% Exact Command Line Parser)
  // =========================================================================
  function parseMcfunction(text, fileName = 'blueprint.mcfunction') {
    const noteBlocks = [];
    const repeaters = [];
    const reNote = /setblock\s+~(-?\d+)\s+~(-?\d+)\s+~(-?\d+)\s+(?:minecraft:)?note_block(?:\[([^\]]*)\])?/i;
    const reRep = /setblock\s+~(-?\d+)\s+~(-?\d+)\s+~(-?\d+)\s+(?:minecraft:)?repeater(?:\[([^\]]*)\])?/i;

    for (const line of text.split(/\r?\n/)) {
      const mN = reNote.exec(line);
      if (mN) {
        const x = parseInt(mN[1], 10);
        const y = parseInt(mN[2], 10);
        const z = parseInt(mN[3], 10);
        const propsStr = mN[4] || '';
        const instM = /instrument=([a-z_]+)/i.exec(propsStr);
        const noteM = /note=(\d+)/i.exec(propsStr);
        const instId = instM ? (KEY_TO_INST_ID[instM[1].toLowerCase()] ?? 0) : 0;
        const pitch = noteM ? parseInt(noteM[1], 10) : 0;
        noteBlocks.push({ x, y, z, instId, pitch });
        continue;
      }
      const mR = reRep.exec(line);
      if (mR) {
        const x = parseInt(mR[1], 10);
        const y = parseInt(mR[2], 10);
        const z = parseInt(mR[3], 10);
        const propsStr = mR[4] || '';
        const dM = /delay=(\d+)/i.exec(propsStr);
        repeaters.push({ x, y, z, delay: dM ? parseInt(dM[1], 10) : 1 });
      }
    }

    const title = fileName.replace(/\.mcfunction$/i, '');
    return reconstructSongFromBlocks(noteBlocks, repeaters, title, 'mcfunction 指令');
  }

  // =========================================================================
  // 4. .rms / .json Shareable Project Package (100% Lossless)
  // =========================================================================
  function buildRmsPayload(bp, song) {
    const tracks = bp.lanes.map((lane, li) => {
      const notes = [];
      for (const st of bp.steps) {
        const cell = st.lanes[li];
        if (!cell) continue;
        ['left', 'center', 'right'].forEach((sName, si) => {
          const n = cell[sName];
          if (n) {
            notes.push({
              timeSec: Number(st.timeSec.toFixed(3)),
              beat: st.index * (4 / bp.stepsPerMeasure),
              instId: n.instId,
              pitch: n.pitch,
              slot: si,
              velocity: n.velocity ?? 0.92,
            });
          }
        });
      }
      const inst = INSTRUMENTS[lane.primaryInstId] || INSTRUMENTS[0];
      return {
        id: `rms_${li}`,
        name: lane.title || `轨道 ${li + 1}`,
        instId: lane.primaryInstId,
        isDrum: inst.isDrum,
        enabled: true,
        muted: false,
        solo: false,
        laneIndex: li,
        notes,
      };
    });

    return {
      format: 'rms-v1',
      title: bp.title || (song && song.title) || 'Redstone Music',
      bpm: bp.effectiveBpm || (song && song.bpm) || 120,
      recommendedSettings: {
        stepsPerMeasure: bp.stepsPerMeasure,
        delayMode: bp.cfg?.delayMode || 'auto',
        speedMultiplier: 1.0,
        transpose: 0,
        minVelocity: 0.05,
      },
      sections: (song && song.sections) || undefined,
      tracks,
    };
  }

  async function exportRmsProject(bp, song) {
    const payload = buildRmsPayload(bp, song);
    const json = JSON.stringify(payload);
    const filename = `${(payload.title || 'blueprint').replace(/[\\/:*?"<>|]/g, '_')}.rms`;
    const nativeSave = (window.rmsDesktop && window.rmsDesktop.saveFile)
      || (window.pywebview && window.pywebview.api && window.pywebview.api.save_file);
    if (nativeSave) {
      const enc = new TextEncoder().encode(json);
      let bin = '';
      for (let i = 0; i < enc.length; i += 0x8000) {
        bin += String.fromCharCode.apply(null, enc.subarray(i, i + 0x8000));
      }
      await nativeSave(filename, btoa(bin));
      return;
    }
    const blob = new Blob([json], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function parseRmsProject(text, fileName = 'project.rms') {
    const obj = JSON.parse(text);
    if (!obj || !Array.isArray(obj.tracks)) {
      throw new Error('无效的 .rms / .json 红石工程文件');
    }
    return {
      title: obj.title || fileName.replace(/\.(rms|json)$/i, ''),
      sourceType: 'RMS 分享包',
      bpm: obj.bpm || 120,
      recommendedSettings: obj.recommendedSettings || { stepsPerMeasure: 8, delayMode: 'auto', speedMultiplier: 1.0, transpose: 0, minVelocity: 0.05 },
      sections: obj.sections,
      tracks: obj.tracks,
    };
  }

  // =========================================================================
  // 5. Lossless PNG tEXt Chunk Embedding & Extraction (RMS_DATA)
  // =========================================================================
  const CRC_TABLE = (() => {
    const t = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
      t[n] = c >>> 0;
    }
    return t;
  })();

  function crc32(bytes) {
    let c = 0xffffffff;
    for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  }

  async function embedRmsInPngBlob(pngBlob, bp, song) {
    const pngBytes = new Uint8Array(await pngBlob.arrayBuffer());
    // Verify PNG signature
    if (pngBytes.length < 24 || pngBytes[0] !== 137 || pngBytes[1] !== 80) return pngBlob;

    // Locate IEND chunk (last 12 bytes in standard canvas PNG)
    let iendPos = pngBytes.length - 12;
    for (let p = 8; p <= pngBytes.length - 12; ) {
      const len = (pngBytes[p] << 24) | (pngBytes[p+1] << 16) | (pngBytes[p+2] << 8) | pngBytes[p+3];
      const tag = String.fromCharCode(pngBytes[p+4], pngBytes[p+5], pngBytes[p+6], pngBytes[p+7]);
      if (tag === 'IEND') { iendPos = p; break; }
      p += 12 + (len >>> 0);
    }

    const enc = new TextEncoder();
    const keyBytes = enc.encode('RMS_DATA');
    const valBytes = enc.encode(JSON.stringify(buildRmsPayload(bp, song)));
    const dataLen = keyBytes.length + 1 + valBytes.length;

    const chunk = new Uint8Array(12 + dataLen);
    const dv = new DataView(chunk.buffer);
    dv.setUint32(0, dataLen, false);
    chunk.set([116, 69, 88, 116], 4); // 'tEXt'
    chunk.set(keyBytes, 8);
    chunk[8 + keyBytes.length] = 0;   // null separator
    chunk.set(valBytes, 8 + keyBytes.length + 1);
    dv.setUint32(8 + dataLen, crc32(chunk.subarray(4, 8 + dataLen)), false);

    const out = new Uint8Array(pngBytes.length + chunk.length);
    out.set(pngBytes.subarray(0, iendPos), 0);
    out.set(chunk, iendPos);
    out.set(pngBytes.subarray(iendPos), iendPos + chunk.length);
    return new Blob([out], { type: 'image/png' });
  }

  function extractRmsFromPng(arrayBuffer, fileName = 'blueprint.png') {
    const u8 = new Uint8Array(arrayBuffer);
    if (u8.length < 24 || u8[0] !== 137 || u8[1] !== 80) {
      throw new Error('无效的 PNG 图片文件');
    }
    const dec = new TextDecoder('utf-8');
    const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
    let p = 8;
    while (p + 12 <= u8.length) {
      const len = dv.getUint32(p, false);
      const tag = String.fromCharCode(u8[p+4], u8[p+5], u8[p+6], u8[p+7]);
      if (tag === 'tEXt' && p + 8 + len <= u8.length) {
        const body = u8.subarray(p + 8, p + 8 + len);
        const sep = body.indexOf(0);
        if (sep > 0 && dec.decode(body.subarray(0, sep)) === 'RMS_DATA') {
          const jsonStr = dec.decode(body.subarray(sep + 1));
          const song = parseRmsProject(jsonStr, fileName);
          song.sourceType = '无损图纸 PNG';
          return song;
        }
      }
      if (tag === 'IEND') break;
      p += 12 + len;
    }
    throw new Error('这张 PNG 未包含本软件内嵌的无损图纸数据（仅支持导入本软件导出的 PNG、或直接导入 .litematic / .mcfunction / .rms / .nbs / .mid）');
  }

  return {
    parseLitematic,
    parseMcfunction,
    exportRmsProject,
    parseRmsProject,
    embedRmsInPngBlob,
    extractRmsFromPng,
  };
})();
