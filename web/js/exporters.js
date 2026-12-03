// Pure-JS Exporters: PNG, All-Measures ZIP, Standalone HTML Workbook, .mcfunction, .litematic (Litematica v6), and .nbs (OpenNBS v5)

window.BlueprintExporters = (() => {
  const { INSTRUMENTS } = window.MCData;
  const { renderStartPage, renderMeasurePage } = window.BlueprintRenderer;

  async function triggerDownload(blob, filename) {
    const nativeSave = (window.rmsDesktop && window.rmsDesktop.saveFile)
      || (window.pywebview && window.pywebview.api && window.pywebview.api.save_file);
    if (nativeSave) {
      try {
        const ab = await blob.arrayBuffer();
        const u8 = new Uint8Array(ab);
        let bin = '';
        const chunk = 0x8000;
        for (let i = 0; i < u8.length; i += chunk) {
          bin += String.fromCharCode.apply(null, u8.subarray(i, i + chunk));
        }
        await nativeSave(filename, btoa(bin));
        return;
      } catch (err) {
        console.error('Native saveFile failed, falling back to browser download:', err);
      }
    }
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => {
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    }, 1000);
  }

  function safeFilename(title) {
    return (title || 'redstone_music').replace(/[\\/:*?"<>|]+/g, '_').trim() || 'redstone_music';
  }

  // =========================================================================
  // 1. Single Page PNG Export
  // =========================================================================
  async function exportPagePng(bp, pageIndex, song = null) {
    const off = document.createElement('canvas');
    if (pageIndex < 0) {
      renderStartPage(off, bp, { cellSize: 42, showHeaders: true });
    } else {
      renderMeasurePage(off, bp, pageIndex, { cellSize: 42, showHeaders: true });
    }
    let blob = await new Promise(res => off.toBlob(res, 'image/png'));
    if (window.BlueprintIO && window.BlueprintIO.embedRmsInPngBlob) {
      blob = await window.BlueprintIO.embedRmsInPngBlob(blob, bp, song);
    }
    const tag = pageIndex < 0 ? 'start' : String(pageIndex).padStart(3, '0');
    triggerDownload(blob, `${safeFilename(bp.title)}_${tag}.png`);
  }

  // =========================================================================
  // 2. All Measures PNG -> Uncompressed ZIP Builder (with CRC32, zero deps)
  // =========================================================================
  const CRC_TABLE = (() => {
    const tbl = new Uint32Array(256);
    for (let i = 0; i < 256; i++) {
      let c = i;
      for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
      tbl[i] = c >>> 0;
    }
    return tbl;
  })();

  function crc32(bytes) {
    let c = 0xffffffff;
    for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  }

  function buildZipBlob(files) {
    // files: Array<{ name: string, data: Uint8Array }>
    const enc = new TextEncoder();
    const localParts = [];
    const centralParts = [];
    let offset = 0;

    for (const f of files) {
      const nameBytes = enc.encode(f.name);
      const data = f.data;
      const crc = crc32(data);
      const size = data.length;

      // Local file header (30 bytes + name)
      const lh = new ArrayBuffer(30 + nameBytes.length);
      const lv = new DataView(lh);
      lv.setUint32(0, 0x04034b50, true);
      lv.setUint16(4, 20, true); // version
      lv.setUint16(6, 0x0800, true); // UTF-8
      lv.setUint16(8, 0, true);  // store (no compression; PNGs are already compressed!)
      lv.setUint16(10, 0, true);
      lv.setUint16(12, 0, true);
      lv.setUint32(14, crc, true);
      lv.setUint32(18, size, true);
      lv.setUint32(22, size, true);
      lv.setUint16(26, nameBytes.length, true);
      lv.setUint16(28, 0, true);
      new Uint8Array(lh, 30).set(nameBytes);

      localParts.push(new Uint8Array(lh), data);

      // Central directory header (46 bytes + name)
      const ch = new ArrayBuffer(46 + nameBytes.length);
      const cv = new DataView(ch);
      cv.setUint32(0, 0x02014b50, true);
      cv.setUint16(4, 20, true);
      cv.setUint16(6, 20, true);
      cv.setUint16(8, 0x0800, true);
      cv.setUint16(10, 0, true);
      cv.setUint16(12, 0, true);
      cv.setUint16(14, 0, true);
      cv.setUint32(16, crc, true);
      cv.setUint32(20, size, true);
      cv.setUint32(24, size, true);
      cv.setUint16(28, nameBytes.length, true);
      cv.setUint16(30, 0, true);
      cv.setUint16(32, 0, true);
      cv.setUint16(34, 0, true);
      cv.setUint16(36, 0, true);
      cv.setUint32(38, 0, true);
      cv.setUint32(42, offset, true);
      new Uint8Array(ch, 46).set(nameBytes);
      centralParts.push(new Uint8Array(ch));

      offset += 30 + nameBytes.length + size;
    }

    const centralOffset = offset;
    let centralSize = 0;
    for (const cp of centralParts) centralSize += cp.length;

    const eocd = new ArrayBuffer(22);
    const ev = new DataView(eocd);
    ev.setUint32(0, 0x06054b50, true);
    ev.setUint16(4, 0, true);
    ev.setUint16(6, 0, true);
    ev.setUint16(8, files.length, true);
    ev.setUint16(10, files.length, true);
    ev.setUint32(12, centralSize, true);
    ev.setUint32(16, centralOffset, true);
    ev.setUint16(20, 0, true);

    return new Blob([...localParts, ...centralParts, new Uint8Array(eocd)], { type: 'application/zip' });
  }

  async function exportAllPngsZip(bp, onProgress) {
    const off = document.createElement('canvas');
    const entries = [];
    const total = bp.measureCount + 1;

    renderStartPage(off, bp, { cellSize: 36, showHeaders: true });
    let blob = await new Promise(res => off.toBlob(res, 'image/png'));
    entries.push({ name: 'measures/start.png', data: new Uint8Array(await blob.arrayBuffer()) });
    if (onProgress) onProgress(1, total);

    for (let m = 0; m < bp.measureCount; m++) {
      renderMeasurePage(off, bp, m, { cellSize: 36, showHeaders: true });
      blob = await new Promise(res => off.toBlob(res, 'image/png'));
      const fname = `measures/${String(m).padStart(3, '0')}.png`;
      entries.push({ name: fname, data: new Uint8Array(await blob.arrayBuffer()) });
      if (onProgress) onProgress(m + 2, total);
      if (m % 8 === 0) await new Promise(r => setTimeout(r, 0)); // yield to UI
    }

    const zipBlob = buildZipBlob(entries);
    triggerDownload(zipBlob, `${safeFilename(bp.title)}_逐小节图纸.zip`);
  }

  // =========================================================================
  // 3. Minecraft 3D Block World Builder (shared by .mcfunction and .litematic!)
  // =========================================================================
  // Coordinate system:
  //   X: 0 .. width-1 (left to right across tracks)
  //   Y: 0 (sub-floor supporting sand), 1 (floor & instrument blocks under note blocks), 2 (repeaters, note blocks, conductors, dust, button)
  //   Z: 0 .. length-1, where signal starts at Z = length - 2 (South) and travels NORTH toward Z = 0 (-Z)!
  //   Repeater blockstate facing=south => input from South (+Z), output to North (-Z)!
  function buildVoxelStructure(bp) {
    const numLanes = bp.lanes.length;
    const laneSpacing = bp.laneSpacing; // 5
    // X layout: margin 1, lane 0 left at x=1, center at x=2, right at x=3; lane i center at 2 + i*laneSpacing
    const firstLaneX = 2;
    const width = firstLaneX + (numLanes - 1) * laneSpacing + 3;
    const height = 3; // y=0 subfloor, y=1 instrument floor, y=2 redstone & note blocks
    // Z layout:
    //   Start button at z = startBtnZ (Southmost)
    //   Redstone wire bus at z = busZ = startBtnZ - 1
    //   4-tick sync repeaters at z = syncRepZ = busZ - 1
    //   Step s note row at z = firstNoteZ - s * 2
    //   Step s repeater at z = firstNoteZ - s * 2 - 1
    const length = bp.totalSteps * 2 + 5;
    const startBtnZ = length - 2;
    const busZ = startBtnZ - 1;
    const syncRepZ = busZ - 1;
    const firstNoteZ = syncRepZ - 1;

    // Sparse map of non-air blocks: key = `${x},${y},${z}` -> blockStateObj { name, props }
    const blocks = new Map();
    const setBlock = (x, y, z, name, props = null) => {
      blocks.set(`${x},${y},${z}`, { x, y, z, name, props });
    };

    // Sub-floor (y=0) & main white concrete floor (y=1) across entire footprint
    for (let z = 0; z < length; z++) {
      for (let x = 0; x < width; x++) {
        setBlock(x, 0, z, 'minecraft:white_concrete');
        setBlock(x, 1, z, 'minecraft:white_concrete');
      }
    }

    // Start circuit: stone button at center + redstone wire bus + 4-tick sync repeaters
    const firstX = firstLaneX;
    const lastX = firstLaneX + (numLanes - 1) * laneSpacing;
    const midX = Math.round((firstX + lastX) / 2);

    setBlock(midX, 2, startBtnZ, 'minecraft:stone_button', { face: 'floor', facing: 'north', powered: 'false' });
    for (let x = firstX; x <= lastX; x++) {
      setBlock(x, 2, busZ, 'minecraft:redstone_wire');
    }
    for (let li = 0; li < numLanes; li++) {
      const lx = firstLaneX + li * laneSpacing;
      setBlock(lx, 2, syncRepZ, 'minecraft:repeater', { facing: 'south', delay: '4', locked: 'false', powered: 'false' });
    }

    // Place every step's Note Blocks, under-blocks, conductors, and Repeaters
    for (let s = 0; s < bp.totalSteps; s++) {
      const stepObj = bp.steps[s];
      const noteZ = firstNoteZ - s * 2;
      const repZ = noteZ - 1;

      for (let li = 0; li < numLanes; li++) {
        const lx = firstLaneX + li * laneSpacing;
        const cell = stepObj.lanes[li];

        const placeNote = (nx, note) => {
          const inst = INSTRUMENTS[note.instId] || INSTRUMENTS[0];
          // Under-block at y=1
          setBlock(nx, 1, noteZ, inst.mcBlock);
          // Tuned Note Block at y=2
          setBlock(nx, 2, noteZ, 'minecraft:note_block', {
            instrument: inst.key,
            note: String(note.pitch),
            powered: 'false',
          });
        };

        if (cell.center) {
          placeNote(lx, cell.center);
        } else {
          setBlock(lx, 2, noteZ, 'minecraft:white_concrete');
        }
        if (cell.left) placeNote(lx - 1, cell.left);
        if (cell.right) placeNote(lx + 1, cell.right);

        // Repeater immediately North of this note row (except after final step)
        if (s < bp.totalSteps - 1 && repZ >= 0) {
          setBlock(lx, 2, repZ, 'minecraft:repeater', {
            facing: 'south',
            delay: String(stepObj.delay),
            locked: 'false',
            powered: 'false',
          });
        }
      }
    }

    return { width, height, length, blocks };
  }

  // =========================================================================
  // 4. Export .mcfunction (Vanilla MC Java 1.19–1.21+ one-command builder!)
  // =========================================================================
  function exportMcFunction(bp) {
    const vox = buildVoxelStructure(bp);
    const lines = [
      `# Redstone Blueprint Studio - ${bp.title}`,
      `# Dimensions: ${vox.width} (X) x ${vox.height} (Y) x ${vox.length} (Z)`,
      `# Measures: ${bp.measureCount} | Note Blocks: ${bp.bom.totalNoteBlocks} | Repeaters: ${bp.bom.totalRepeaters}`,
      `# Usage: Place inside <world>/datapacks/redstone_music/data/music/function/build.mcfunction`,
      `# Then stand in a flat area facing North (-Z) and run: /function music:build`,
      '',
      `# 1. Clear airspace and lay sub-floor + white concrete deck in chunks`,
    ];

    // Use /fill chunks (max 32768 blocks per /fill command in Minecraft)
    const zChunk = Math.max(1, Math.floor(20000 / Math.max(1, vox.width * 4)));
    for (let z0 = 0; z0 < vox.length; z0 += zChunk) {
      const z1 = Math.min(vox.length - 1, z0 + zChunk - 1);
      // Clear y=2..4 to air so note blocks are never muted
      lines.push(`fill ~0 ~2 ~${-z1} ~${vox.width - 1} ~4 ~${-z0} minecraft:air`);
      // Sub-floor y=0 and floor y=1
      lines.push(`fill ~0 ~0 ~${-z1} ~${vox.width - 1} ~1 ~${-z0} minecraft:white_concrete`);
    }

    lines.push('', '# 2. Place instrument under-blocks, note blocks, repeaters, and start circuit');
    for (const b of vox.blocks.values()) {
      // Skip default white_concrete at y=0 and y=1 since already filled
      if ((b.y === 0 || b.y === 1) && b.name === 'minecraft:white_concrete') continue;
      // Map voxel Z (0..length-1, where length-1 is South/start) to relative MC Z so start button is right in front of player at ~0 ~2 ~-1!
      const relZ = b.z - (vox.length - 1);
      let state = b.name;
      if (b.props) {
        const kv = Object.entries(b.props).map(([k, v]) => `${k}=${v}`).join(',');
        state += `[${kv}]`;
      }
      lines.push(`setblock ~${b.x} ~${b.y} ~${relZ} ${state}`);
    }

    lines.push('', `say [Redstone Blueprint Studio] 已建成《${bp.title}》(${bp.measureCount}小节, ${bp.bom.totalNoteBlocks}音符盒)! 按脚下石按钮即可播放！`);

    const blob = new Blob([lines.join('\n')], { type: 'text/plain;charset=utf-8' });
    triggerDownload(blob, `${safeFilename(bp.title)}.mcfunction`);
  }

  // =========================================================================
  // 5. Export .litematic (Litematica v6 Gzipped NBT Blueprint!)
  // =========================================================================
  class NbtWriter {
    constructor() {
      this.chunks = [];
      this.enc = new TextEncoder();
    }
    pushBytes(arr) { this.chunks.push(arr instanceof Uint8Array ? arr : new Uint8Array(arr)); }
    u8(v)  { this.pushBytes([v & 0xff]); }
    i16(v) { const b = new ArrayBuffer(2); new DataView(b).setInt16(0, v, false); this.pushBytes(new Uint8Array(b)); }
    i32(v) { const b = new ArrayBuffer(4); new DataView(b).setInt32(0, v, false); this.pushBytes(new Uint8Array(b)); }
    i64(big) {
      const b = new ArrayBuffer(8);
      new DataView(b).setBigInt64(0, BigInt(big), false);
      this.pushBytes(new Uint8Array(b));
    }
    strRaw(s) {
      const bytes = this.enc.encode(s);
      this.i16(bytes.length);
      this.pushBytes(bytes);
    }
    tagHeader(type, name) {
      this.u8(type);
      this.strRaw(name);
    }
    tagInt(name, v)    { this.tagHeader(3, name); this.i32(v); }
    tagLong(name, v)   { this.tagHeader(4, name); this.i64(v); }
    tagString(name, s) { this.tagHeader(8, name); this.strRaw(s); }
    tagLongArray(name, bigIntArr) {
      this.tagHeader(12, name);
      this.i32(bigIntArr.length);
      const buf = new ArrayBuffer(bigIntArr.length * 8);
      const dv = new DataView(buf);
      for (let i = 0; i < bigIntArr.length; i++) dv.setBigInt64(i * 8, bigIntArr[i], false);
      this.pushBytes(new Uint8Array(buf));
    }
    startCompound(name) { this.tagHeader(10, name); }
    endCompound() { this.u8(0); }
    startList(name, elemType, count) {
      this.tagHeader(9, name);
      this.u8(elemType);
      this.i32(count);
    }
    toUint8Array() {
      let total = 0;
      for (const c of this.chunks) total += c.length;
      const out = new Uint8Array(total);
      let off = 0;
      for (const c of this.chunks) { out.set(c, off); off += c.length; }
      return out;
    }
  }

  async function gzipBytes(uint8) {
    if (typeof CompressionStream !== 'undefined') {
      const cs = new CompressionStream('gzip');
      const writer = cs.writable.getWriter();
      writer.write(uint8);
      writer.close();
      const buf = await new Response(cs.readable).arrayBuffer();
      return new Uint8Array(buf);
    }
    throw new Error('当前浏览器不支持 CompressionStream(gzip)，请使用新版 Chrome / Edge 导出 .litematic');
  }

  async function exportLitematic(bp) {
    const vox = buildVoxelStructure(bp);
    const { width, height, length, blocks } = vox;
    const volume = width * height * length;

    // Build block state palette (index 0 MUST be minecraft:air)
    const palette = [{ name: 'minecraft:air', props: null }];
    const paletteMap = new Map([['minecraft:air', 0]]);

    function getPaletteIdx(b) {
      const propStr = b.props
        ? Object.keys(b.props).sort().map(k => `${k}=${b.props[k]}`).join(',')
        : '';
      const key = propStr ? `${b.name}[${propStr}]` : b.name;
      if (paletteMap.has(key)) return paletteMap.get(key);
      const idx = palette.length;
      paletteMap.set(key, idx);
      palette.push({ name: b.name, props: b.props });
      return idx;
    }

    // Litematica index order: index = (y * length + z) * width + x
    const indices = new Uint32Array(volume);
    let nonAirCount = 0;
    for (const b of blocks.values()) {
      const pi = getPaletteIdx(b);
      if (pi !== 0) {
        const idx = (b.y * length + b.z) * width + b.x;
        indices[idx] = pi;
        nonAirCount++;
      }
    }

    // Bit-pack palette indices into 64-bit longs (Litematica spec: bits can span across adjacent longs, LSB-first!)
    const bitsPerEntry = Math.max(2, Math.ceil(Math.log2(palette.length)));
    const totalBits = volume * bitsPerEntry;
    const numLongs = Math.ceil(totalBits / 64);
    const packedLongs = new BigInt64Array(numLongs);
    const bpeBig = BigInt(bitsPerEntry);

    for (let i = 0; i < volume; i++) {
      const val = BigInt(indices[i]);
      if (val === 0n) continue;
      const bitPos = i * bitsPerEntry;
      const longIdx = Math.floor(bitPos / 64);
      const bitOffset = BigInt(bitPos % 64);
      packedLongs[longIdx] = BigInt.asIntN(64, packedLongs[longIdx] | (val << bitOffset));
      const overflow = Number(bitOffset) + bitsPerEntry - 64;
      if (overflow > 0 && longIdx + 1 < numLongs) {
        const shiftRight = BigInt(bitsPerEntry - overflow);
        packedLongs[longIdx + 1] = BigInt.asIntN(64, packedLongs[longIdx + 1] | (val >> shiftRight));
      }
    }

    const nowMs = BigInt(Date.now());
    const nbt = new NbtWriter();
    nbt.startCompound('');
    nbt.tagInt('MinecraftDataVersion', 3700); // MC Java 1.20.4 (compatible with 1.20 - 1.21+)
    nbt.tagInt('Version', 6);
    nbt.tagInt('SubVersion', 1);

    // Metadata
    nbt.startCompound('Metadata');
    nbt.tagString('Author', 'Redstone Blueprint Studio');
    nbt.tagString('Description', `${bp.title} (${bp.measureCount} measures, ${bp.bom.totalNoteBlocks} note blocks)`);
    nbt.tagString('Name', bp.title);
    nbt.tagInt('RegionCount', 1);
    nbt.tagLong('TimeCreated', nowMs);
    nbt.tagLong('TimeModified', nowMs);
    nbt.tagInt('TotalBlocks', nonAirCount);
    nbt.tagInt('TotalVolume', volume);
    nbt.startCompound('EnclosingSize');
    nbt.tagInt('x', width);
    nbt.tagInt('y', height);
    nbt.tagInt('z', length);
    nbt.endCompound();
    nbt.endCompound(); // Metadata

    // Regions
    nbt.startCompound('Regions');
    nbt.startCompound('RedstoneMusic');
    nbt.startCompound('Position');
    nbt.tagInt('x', 0);
    nbt.tagInt('y', 0);
    nbt.tagInt('z', 0);
    nbt.endCompound();

    nbt.startCompound('Size');
    nbt.tagInt('x', width);
    nbt.tagInt('y', height);
    nbt.tagInt('z', length);
    nbt.endCompound();

    // BlockStatePalette
    nbt.startList('BlockStatePalette', 10, palette.length);
    for (const p of palette) {
      nbt.tagString('Name', p.name);
      if (p.props && Object.keys(p.props).length > 0) {
        nbt.startCompound('Properties');
        for (const [k, v] of Object.entries(p.props)) {
          nbt.tagString(k, String(v));
        }
        nbt.endCompound();
      }
      nbt.endCompound(); // end list element compound
    }

    nbt.tagLongArray('BlockStates', packedLongs);
    nbt.startList('Entities', 10, 0);
    nbt.startList('PendingBlockTicks', 10, 0);
    nbt.startList('PendingFluidTicks', 10, 0);
    nbt.startList('TileEntities', 10, 0);
    nbt.endCompound(); // RedstoneMusic
    nbt.endCompound(); // Regions
    nbt.endCompound(); // root

    const rawNbt = nbt.toUint8Array();
    const gz = await gzipBytes(rawNbt);
    triggerDownload(new Blob([gz], { type: 'application/octet-stream' }), `${safeFilename(bp.title)}.litematic`);
  }

  // =========================================================================
  // 6. Export .nbs (Standard OpenNBS v5 binary format)
  // =========================================================================
  function exportNbs(bp) {
    const chunks = [];
    const enc = new TextEncoder();
    const push = (arr) => chunks.push(arr instanceof Uint8Array ? arr : new Uint8Array(arr));
    const u8  = (v) => push([v & 0xff]);
    const i16 = (v) => { const b = new ArrayBuffer(2); new DataView(b).setInt16(0, v, true); push(new Uint8Array(b)); };
    const i32 = (v) => { const b = new ArrayBuffer(4); new DataView(b).setInt32(0, v, true); push(new Uint8Array(b)); };
    const str = (s) => { const bytes = enc.encode(s || ''); i32(bytes.length); push(bytes); };

    // Expand blueprint steps onto 10 TPS redstone-tick timeline (so NBS playback matches redstone exact timing!)
    // Each lane has up to 3 sub-layers (left, center, right)
    const totalLayers = bp.lanes.length * 3;
    const tickEvents = []; // Array<{ tick, notes: Array<{ layer, instId, key, vel }> }>
    let curTick = 0;
    for (const st of bp.steps) {
      const notesAtTick = [];
      for (let li = 0; li < bp.lanes.length; li++) {
        const cell = st.lanes[li];
        const slots = [cell.left, cell.center, cell.right];
        slots.forEach((n, si) => {
          if (n) {
            notesAtTick.push({
              layer: li * 3 + si,
              instId: n.instId,
              key: 33 + Math.max(0, Math.min(24, n.pitch)),
              vel: Math.round(Math.max(10, Math.min(100, (n.velocity ?? 0.9) * 100))),
            });
          }
        });
      }
      if (notesAtTick.length > 0) {
        tickEvents.push({ tick: curTick, notes: notesAtTick });
      }
      curTick += st.delay;
    }

    const songLength = Math.min(32766, curTick);

    // Header (OpenNBS v5)
    i16(0);               // new NBS format marker
    u8(5);                // version 5
    u8(16);               // vanilla instrument count
    i16(songLength);      // song length in ticks
    i16(totalLayers);     // layer count
    str(bp.title);        // song name
    str('Redstone Blueprint Studio'); // author
    str('');              // original author
    str(`Exported from Redstone Blueprint Studio (${bp.measureCount} measures)`);
    i16(1000);            // tempo = 10.00 TPS (exact 1 redstone tick!)
    u8(0);                // auto-save
    u8(10);               // auto-save duration
    u8(4);                // time signature (4/4)
    i32(0); i32(0); i32(0); i32(0); i32(0); // stats
    str('');              // midi/schematic name
    u8(0);                // loop off
    u8(0);                // max loop count
    i16(0);               // loop start tick

    // Note blocks section
    let prevTick = -1;
    for (const ev of tickEvents) {
      if (ev.tick > 32766) break;
      i16(ev.tick - prevTick);
      prevTick = ev.tick;
      let prevLayer = -1;
      ev.notes.sort((a, b) => a.layer - b.layer);
      for (const n of ev.notes) {
        i16(n.layer - prevLayer);
        prevLayer = n.layer;
        u8(n.instId);
        u8(n.key);
        u8(n.vel);
        u8(100); // center panning
        i16(0);  // fine pitch 0
      }
      i16(0); // end of tick
    }
    i16(0); // end of notes

    // Layers section
    const slotNames = ['左', '中', '右'];
    for (let li = 0; li < bp.lanes.length; li++) {
      for (let si = 0; si < 3; si++) {
        str(`轨${li + 1}-${slotNames[si]} (${bp.lanes[li].title})`);
        u8(0);   // unlocked
        u8(100); // volume 100%
        u8(100); // center stereo
      }
    }

    u8(0); // 0 custom instruments

    let total = 0;
    for (const c of chunks) total += c.length;
    const out = new Uint8Array(total);
    let off = 0;
    for (const c of chunks) { out.set(c, off); off += c.length; }

    triggerDownload(new Blob([out], { type: 'application/octet-stream' }), `${safeFilename(bp.title)}.nbs`);
  }

  // =========================================================================
  // 7. Export Standalone Offline Interactive HTML Workbook (Single File!)
  // =========================================================================
  async function exportStandaloneHtml(bp, onProgress) {
    // Render crisp compact PNG data URLs for start + every measure and embed into a zero-dependency interactive workbook
    const off = document.createElement('canvas');
    const pages = [];
    const total = bp.measureCount + 1;

    renderStartPage(off, bp, { cellSize: 30, showHeaders: true });
    pages.push({ id: 'start', label: '起点', title: '起点启动电路（按钮 + 红石线 → 000）', img: off.toDataURL('image/png') });
    if (onProgress) onProgress(1, total);

    for (let m = 0; m < bp.measureCount; m++) {
      renderMeasurePage(off, bp, m, { cellSize: 30, showHeaders: true });
      const label = String(m).padStart(3, '0');
      const next = String(m + 1).padStart(3, '0');
      pages.push({ id: label, label, title: `第 ${label} 小节（${label} → ${next}）`, img: off.toDataURL('image/png') });
      if (onProgress) onProgress(m + 2, total);
      if (m % 6 === 0) await new Promise(r => setTimeout(r, 0));
    }

    const legendRows = bp.bom.instruments.map(it =>
      `<span class="chip"><i style="background:${it.inst.color}"></i>${it.inst.blockName} = ${it.inst.name} (${it.count})</span>`
    ).join('');

    const html = `<!DOCTYPE html>
<html lang="zh-CN"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${bp.title} — MC 红石音乐逐小节建造图册</title>
<style>
:root{--bg:#0f1117;--panel:#171a23;--border:#2b3245;--text:#e7ecf5;--muted:#94a0b8;--accent:#4f9cff;--ok:#22c55e}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--text);font-family:-apple-system,"Segoe UI","Microsoft YaHei",sans-serif;display:flex;flex-direction:column;min-height:100vh}
header{position:sticky;top:0;z-index:20;background:rgba(15,17,23,.95);backdrop-filter:blur(8px);border-bottom:1px solid var(--border);padding:10px 16px;display:flex;flex-wrap:wrap;gap:10px;align-items:center;justify-content:space-between}
h1{font-size:15px;margin:0}button,input{background:#1f2431;color:var(--text);border:1px solid var(--border);border-radius:7px;padding:6px 11px;font-size:13px;cursor:pointer}
button:hover{border-color:var(--accent)}button.done{background:rgba(34,197,94,.2);border-color:var(--ok);color:#86efac}
.legend{background:var(--panel);border-bottom:1px solid var(--border);padding:8px 16px;display:flex;flex-wrap:wrap;gap:8px;font-size:12px}
.chip{display:inline-flex;align-items:center;gap:6px;background:#1f2431;padding:3px 8px;border-radius:6px;border:1px solid var(--border)}
.chip i{width:11px;height:11px;border-radius:2px;display:inline-block}
main{flex:1;display:flex;flex-direction:column;align-items:center;padding:16px;gap:12px}
.img-wrap{background:#11131a;border:1px solid var(--border);border-radius:10px;padding:10px;max-width:100%;overflow:auto}
.img-wrap img{display:block;image-rendering:pixelated;max-width:100%;height:auto}
.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(230px,1fr));gap:12px;width:100%;max-width:1360px}
.card{background:var(--panel);border:1px solid var(--border);border-radius:9px;padding:8px;cursor:pointer}
.card.is-done{border-color:var(--ok)}.card img{width:100%;border-radius:5px;display:block}
.card .cap{display:flex;justify-content:space-between;font-size:12px;margin-top:6px;color:var(--muted)}
</style></head><body>
<header>
  <div><h1>🎵 ${bp.title} · 红石建造图册</h1><div style="font-size:12px;color:var(--muted)">共 ${bp.measureCount} 小节 · ${bp.bom.totalNoteBlocks} 音符盒 · ${bp.bom.totalRepeaters} 中继器 · 占地 ${bp.bom.widthBlocks}×${bp.bom.lengthBlocks} 格</div></div>
  <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center">
    <button id="prevBtn">← 上一页</button>
    <input id="jumpIn" type="text" placeholder="跳小节如 005" style="width:96px">
    <button id="nextBtn">下一页 →</button>
    <button id="doneBtn">✓ 打卡本节 (Space)</button>
    <button id="modeBtn">总览网格 (G)</button>
    <span id="progTxt" style="font-size:12px;color:var(--muted)"></span>
  </div>
</header>
<div class="legend">${legendRows}</div>
<main id="stage"></main>
<script>
const PAGES = ${JSON.stringify(pages)};
const STORE_KEY = "rbs_done_" + ${JSON.stringify(bp.title)};
let done = new Set(JSON.parse(localStorage.getItem(STORE_KEY) || "[]"));
let idx = 0, gridMode = false;
const stage = document.getElementById("stage");
const doneBtn = document.getElementById("doneBtn");
const progTxt = document.getElementById("progTxt");
function save(){ localStorage.setItem(STORE_KEY, JSON.stringify([...done])); }
function render(){
  progTxt.textContent = "已完成 " + done.size + " / " + PAGES.length;
  if(gridMode){
    stage.innerHTML = '<div class="grid">' + PAGES.map((p,i)=>
      '<div class="card '+(done.has(p.id)?'is-done':'')+'" onclick="go('+i+')">'+
      '<img src="'+p.img+'"><div class="cap"><b>'+p.label+'</b><span>'+(done.has(p.id)?'✓ 已建':'未建')+'</span></div></div>'
    ).join('') + '</div>';
    return;
  }
  const p = PAGES[idx];
  doneBtn.className = done.has(p.id) ? "done" : "";
  doneBtn.textContent = done.has(p.id) ? "✓ 本节已打卡 (Space)" : "○ 打卡本节 (Space)";
  stage.innerHTML = '<div style="font-size:15px;font-weight:700">'+p.title+' ('+(idx+1)+'/'+PAGES.length+')</div><div class="img-wrap"><img src="'+p.img+'"></div>';
}
window.go = (i)=>{ idx = Math.max(0, Math.min(PAGES.length-1, i)); gridMode = false; render(); };
document.getElementById("prevBtn").onclick = ()=>go(idx-1);
document.getElementById("nextBtn").onclick = ()=>go(idx+1);
document.getElementById("modeBtn").onclick = ()=>{ gridMode = !gridMode; render(); };
doneBtn.onclick = ()=>{ const id = PAGES[idx].id; done.has(id)?done.delete(id):done.add(id); save(); render(); };
document.getElementById("jumpIn").onchange = (e)=>{ const v=e.target.value.trim(); const f=PAGES.findIndex(p=>p.id===v||p.label===v.padStart(3,'0')); if(f>=0) go(f); e.target.value=""; };
window.addEventListener("keydown",(e)=>{ if(e.target.tagName==="INPUT")return; if(e.key==="ArrowLeft"||e.key==="a")go(idx-1); else if(e.key==="ArrowRight"||e.key==="d")go(idx+1); else if(e.key===" "){e.preventDefault();doneBtn.click();} else if(e.key==="g"||e.key==="G"){gridMode=!gridMode;render();} });
render();
</script></body></html>`;

    triggerDownload(new Blob([html], { type: 'text/html;charset=utf-8' }), `${safeFilename(bp.title)}_交互建造图册.html`);
  }

  return {
    exportPagePng,
    exportAllPngsZip,
    exportStandaloneHtml,
    exportMcFunction,
    exportLitematic,
    exportNbs,
    buildVoxelStructure,
  };
})();
