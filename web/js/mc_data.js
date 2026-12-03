// Minecraft Java Edition 1.20+ Note Block instruments, pitch tables, and procedural 16x16 pixel-art textures

window.MCData = (() => {
  // All 16 vanilla Minecraft Note Block instruments (matching NBS IDs 0..15)
  const INSTRUMENTS = [
    { id: 0,  key: 'harp',           name: '钢琴 / 竖琴', blockName: '草方块 / 泥土', mcBlock: 'minecraft:white_concrete', baseMidi: 54, octaveShift: 0,  color: '#6b8e4e', textColor: '#ffffff', shortTag: '钢琴',  isDrum: false },
    { id: 1,  key: 'bass',           name: '贝斯',        blockName: '橡木木板',     mcBlock: 'minecraft:oak_planks',     baseMidi: 30, octaveShift: -2, color: '#b8945f', textColor: '#ffffff', shortTag: '木板',  isDrum: false },
    { id: 2,  key: 'basedrum',       name: '底鼓',        blockName: '圆石',         mcBlock: 'minecraft:cobblestone',    baseMidi: 54, octaveShift: 0,  color: '#7f7f7f', textColor: '#ffffff', shortTag: '圆石',  isDrum: true  },
    { id: 3,  key: 'snare',          name: '军鼓',        blockName: '沙子',         mcBlock: 'minecraft:sand',           baseMidi: 54, octaveShift: 0,  color: '#dfd3a4', textColor: '#ffffff', shortTag: '沙子',  isDrum: true  },
    { id: 4,  key: 'hat',            name: '鼓棒 / 踩镲', blockName: '玻璃',         mcBlock: 'minecraft:glass',          baseMidi: 54, octaveShift: 0,  color: '#a8d8ea', textColor: '#ffffff', shortTag: '玻璃',  isDrum: true  },
    { id: 5,  key: 'guitar',         name: '吉他',        blockName: '白色羊毛',     mcBlock: 'minecraft:white_wool',     baseMidi: 42, octaveShift: -1, color: '#ececec', textColor: '#ffffff', shortTag: '羊毛',  isDrum: false },
    { id: 6,  key: 'flute',          name: '长笛',        blockName: '粘土块',       mcBlock: 'minecraft:clay',           baseMidi: 66, octaveShift: 1,  color: '#a0a8b8', textColor: '#ffffff', shortTag: '粘土',  isDrum: false },
    { id: 7,  key: 'bell',           name: '钟琴 / 铃铛', blockName: '金块',         mcBlock: 'minecraft:gold_block',     baseMidi: 78, octaveShift: 2,  color: '#f5cc3b', textColor: '#ffffff', shortTag: '金块',  isDrum: false },
    { id: 8,  key: 'chime',          name: '风铃',        blockName: '浮冰',         mcBlock: 'minecraft:packed_ice',     baseMidi: 78, octaveShift: 2,  color: '#8db4f5', textColor: '#ffffff', shortTag: '浮冰',  isDrum: false },
    { id: 9,  key: 'xylophone',      name: '木琴',        blockName: '骨块',         mcBlock: 'minecraft:bone_block',     baseMidi: 78, octaveShift: 2,  color: '#e3dec8', textColor: '#ffffff', shortTag: '骨块',  isDrum: false },
    { id: 10, key: 'iron_xylophone', name: '铁琴',        blockName: '铁块',         mcBlock: 'minecraft:iron_block',     baseMidi: 54, octaveShift: 0,  color: '#d8d8d8', textColor: '#ffffff', shortTag: '铁块',  isDrum: false },
    { id: 11, key: 'cow_bell',       name: '牛铃',        blockName: '灵魂沙',       mcBlock: 'minecraft:soul_sand',      baseMidi: 66, octaveShift: 1,  color: '#5a4538', textColor: '#ffffff', shortTag: '灵魂沙', isDrum: false },
    { id: 12, key: 'didgeridoo',     name: '迪吉里杜管',  blockName: '南瓜',         mcBlock: 'minecraft:pumpkin',        baseMidi: 30, octaveShift: -2, color: '#d47922', textColor: '#ffffff', shortTag: '南瓜',  isDrum: false },
    { id: 13, key: 'bit',            name: '8-bit 芯片',  blockName: '绿宝石块',     mcBlock: 'minecraft:emerald_block',  baseMidi: 54, octaveShift: 0,  color: '#34d36e', textColor: '#ffffff', shortTag: '绿宝石', isDrum: false },
    { id: 14, key: 'banjo',          name: '班卓琴',      blockName: '干草块',       mcBlock: 'minecraft:hay_block',      baseMidi: 54, octaveShift: 0,  color: '#c9a632', textColor: '#ffffff', shortTag: '干草块', isDrum: false },
    { id: 15, key: 'pling',          name: '电钢琴',      blockName: '萤石',         mcBlock: 'minecraft:glowstone',      baseMidi: 54, octaveShift: 0,  color: '#d8a657', textColor: '#ffffff', shortTag: '萤石',  isDrum: false },
  ];

  const NOTE_NAMES = ['F#', 'G', 'G#', 'A', 'A#', 'B', 'C', 'C#', 'D', 'D#', 'E', 'F'];

  function pitchToNoteName(pitch, instId = 0) {
    const inst = INSTRUMENTS[instId] || INSTRUMENTS[0];
    const midi = inst.baseMidi + pitch;
    const names = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
    const oct = Math.floor(midi / 12) - 1;
    return names[((midi % 12) + 12) % 12] + oct;
  }

  // Convert any MIDI note number (0..127) to MC pitch (0..24) for a given instrument,
  // folding out-of-range notes cleanly by octaves.
  function midiToMcPitch(midiNote, instId = 0, transpose = 0) {
    const inst = INSTRUMENTS[instId] || INSTRUMENTS[0];
    let rel = (midiNote + transpose) - inst.baseMidi;
    while (rel < 0) rel += 12;
    while (rel > 24) rel -= 12;
    return Math.max(0, Math.min(24, Math.round(rel)));
  }

  // General MIDI program (0..127) -> best matching MC Note Block instrument ID
  function gmProgramToMcInst(program, isPercussion = false) {
    if (isPercussion) return 2; // handled per-note for drums
    if (program >= 0 && program <= 3) return 15;   // Acoustic Piano -> Glowstone (Pling) or Harp
    if (program >= 4 && program <= 7) return 15;   // Electric Piano -> Pling (Glowstone)
    if (program === 8 || program === 9 || program === 14) return 7; // Celesta/Glockenspiel/Tubular Bells -> Bell
    if (program === 10 || program === 11) return 10; // Music Box/Vibraphone -> Iron Xylophone
    if (program === 12 || program === 13) return 9;  // Marimba/Xylophone -> Xylophone
    if (program >= 16 && program <= 23) return 6;  // Organ/Accordion -> Flute
    if (program >= 24 && program <= 31) return 5;  // Guitar -> Guitar (Wool)
    if (program >= 32 && program <= 39) return 1;  // Bass -> Bass (Planks)
    if (program >= 40 && program <= 55) return 6;  // Strings/Choir -> Flute
    if (program >= 56 && program <= 71) return 12; // Brass/Reed -> Didgeridoo or Flute
    if (program >= 72 && program <= 79) return 6;  // Pipe/Flute -> Flute (Clay)
    if (program >= 80 && program <= 87) return 13; // Synth Lead -> Bit (Emerald)
    if (program >= 88 && program <= 103) return 8; // Synth Pad/FX -> Chime
    if (program >= 104 && program <= 111) return 14; // Ethnic plucked -> Banjo
    if (program >= 112 && program <= 119) return 11; // Percussive -> Cow Bell
    return 0; // Harp
  }

  // GM Drum MIDI note -> { instId, pitch }
  function gmDrumToMc(midiNote) {
    // Kick drums (35, 36)
    if (midiNote === 35 || midiNote === 36) return { instId: 2, pitch: 6 };
    // Side stick / rimshot (37)
    if (midiNote === 37) return { instId: 4, pitch: 12 };
    // Snare / Clap (38, 39, 40)
    if (midiNote === 38 || midiNote === 39 || midiNote === 40) return { instId: 3, pitch: 10 };
    // Low/Mid/High Toms (41, 43, 45, 47, 48, 50)
    if (midiNote === 41 || midiNote === 43) return { instId: 2, pitch: 10 };
    if (midiNote === 45 || midiNote === 47) return { instId: 2, pitch: 14 };
    if (midiNote === 48 || midiNote === 50) return { instId: 2, pitch: 18 };
    // Hi-hats / Cymbals (42, 44, 46, 49, 51, 52, 53, 55, 57, 59)
    if (midiNote === 42 || midiNote === 44) return { instId: 4, pitch: 18 };
    if (midiNote === 46 || midiNote === 49 || midiNote === 51 || midiNote === 57) return { instId: 3, pitch: 18 };
    // Cowbell (56)
    if (midiNote === 56) return { instId: 11, pitch: 12 };
    // Default percussion -> snare/hat
    return { instId: 4, pitch: 16 };
  }

  // Deterministic PRNG for procedural Minecraft 16x16 pixel textures
  function makeRng(seed) {
    let s = seed >>> 0;
    return () => {
      s = (s * 1664525 + 1013904223) >>> 0;
      return s / 4294967296;
    };
  }

  const textureCache = new Map();

  function createPixelCanvas(w, h, drawFn) {
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    const ctx = c.getContext('2d');
    drawFn(ctx, w, h);
    return c;
  }

  function hexToRgb(hex) {
    const v = parseInt(hex.slice(1), 16);
    return [(v >> 16) & 255, (v >> 8) & 255, v & 255];
  }

  function clamp(v) { return Math.max(0, Math.min(255, Math.round(v))); }

  function shade(rgb, delta) {
    return `rgb(${clamp(rgb[0] + delta)},${clamp(rgb[1] + delta)},${clamp(rgb[2] + delta)})`;
  }

  // Generate crisp 16x16 Minecraft-inspired top-down block texture for each instrument
  function getInstrumentTexture(instId) {
    const key = `inst_${instId}`;
    if (textureCache.has(key)) return textureCache.get(key);

    const inst = INSTRUMENTS[instId] || INSTRUMENTS[0];
    const canvas = createPixelCanvas(16, 16, (ctx) => {
      const rng = makeRng(1000 + instId * 97);
      const base = hexToRgb(inst.color);

      // Base fill with subtle noise
      for (let y = 0; y < 16; y++) {
        for (let x = 0; x < 16; x++) {
          let d = (rng() - 0.5) * 26;
          if (instId === 1) {
            // Oak Planks: horizontal wood planks with dark seams
            const seam = (y % 4 === 0) ? -45 : ((x === ((Math.floor(y / 4) * 7 + 3) % 16)) ? -35 : 0);
            d = (rng() - 0.5) * 18 + seam + Math.sin(x * 0.6 + y) * 6;
          } else if (instId === 5) {
            // White Wool: soft woven cotton texture
            d = (rng() - 0.5) * 18 + (((x + y) % 2 === 0) ? 5 : -5);
          } else if (instId === 2) {
            // Cobblestone: stone chunks & mortar cracks
            const cx = Math.floor((x + (Math.floor(y / 4) % 2) * 2) / 4);
            const cy = Math.floor(y / 4);
            const edge = (y % 4 === 0 || (x + (cy % 2) * 2) % 4 === 0);
            d = edge ? -42 + rng() * 14 : ((cx * 17 + cy * 31) % 3 - 1) * 16 + (rng() - 0.5) * 18;
          } else if (instId === 3) {
            // Sand: fine warm speckles
            d = (rng() - 0.5) * 22;
          } else if (instId === 4) {
            // Glass: light cyan border + diagonal shine
            const border = (x === 0 || y === 0 || x === 15 || y === 15);
            const shine = (x + y === 5 || x + y === 6 || (x === 11 && y === 11));
            d = border ? -22 : (shine ? 52 : (rng() - 0.5) * 8);
          } else if (instId === 6) {
            // Clay: smooth muted blue-grey
            d = (rng() - 0.5) * 16;
          } else if (instId === 15) {
            // Glowstone: dark amber crust with bright glowing yellow clusters
            const glow = ((x * 5 + y * 7) % 11 < 4) || (rng() > 0.68);
            d = glow ? 55 + rng() * 25 : -58 + rng() * 22;
          } else if (instId === 13) {
            // Emerald Block: faceted diamond gem
            const dist = Math.abs(x - 7.5) + Math.abs(y - 7.5);
            const bevel = (x < 2 || y < 2) ? 35 : (x > 13 || y > 13 ? -35 : 0);
            d = bevel + (dist < 4 ? 42 : (dist < 7 ? 12 : -18)) + (rng() - 0.5) * 12;
          } else if (instId === 7 || instId === 10) {
            // Gold / Iron Block: metallic beveled border
            const bevel = (x <= 1 || y <= 1) ? 36 : (x >= 14 || y >= 14 ? -34 : 0);
            d = bevel + (rng() - 0.5) * 12;
          } else if (instId === 8) {
            // Packed Ice: crystalline diagonal streaks
            const streak = ((x - y + 16) % 6 === 0) ? 34 : 0;
            d = streak + (rng() - 0.5) * 16;
          } else if (instId === 9) {
            // Bone Block: vertical striations
            d = (x % 3 === 0 ? -18 : 8) + (rng() - 0.5) * 12;
          } else if (instId === 14) {
            // Hay Block: golden straw + red ribbon band
            if (y === 6 || y === 7) {
              ctx.fillStyle = `rgb(${180 + Math.floor(rng()*25)},${42 + Math.floor(rng()*15)},36)`;
              ctx.fillRect(x, y, 1, 1);
              continue;
            }
            d = (x % 2 === 0 ? 12 : -12) + (rng() - 0.5) * 18;
          } else if (instId === 12) {
            // Pumpkin: vertical ribs + dark stem center
            if (x >= 6 && x <= 9 && y >= 6 && y <= 9) {
              ctx.fillStyle = '#5c4b2a';
              ctx.fillRect(x, y, 1, 1);
              continue;
            }
            d = (x % 4 === 0 ? -28 : 8) + (rng() - 0.5) * 14;
          }
          ctx.fillStyle = shade(base, d);
          ctx.fillRect(x, y, 1, 1);
        }
      }

      // Subtle dark outer pixel border so every note block pops cleanly on the white concrete grid
      ctx.strokeStyle = 'rgba(20, 22, 28, 0.55)';
      ctx.lineWidth = 1;
      ctx.strokeRect(0.5, 0.5, 15, 15);
    });

    textureCache.set(key, canvas);
    return canvas;
  }

  // Generate 16x16 white concrete / floor grid block texture
  function getFloorTexture() {
    if (textureCache.has('floor')) return textureCache.get('floor');
    const c = createPixelCanvas(16, 16, (ctx) => {
      const rng = makeRng(42);
      for (let y = 0; y < 16; y++) {
        for (let x = 0; x < 16; x++) {
          const v = 236 + Math.floor((rng() - 0.5) * 10);
          ctx.fillStyle = `rgb(${v},${v + 2},${v + 5})`;
          ctx.fillRect(x, y, 1, 1);
        }
      }
      ctx.strokeStyle = 'rgba(175, 186, 202, 0.45)';
      ctx.lineWidth = 1;
      ctx.strokeRect(0.5, 0.5, 15, 15);
    });
    textureCache.set('floor', c);
    return c;
  }

  // Solid white conductor block (slightly raised with soft shadow)
  function getConductorTexture() {
    if (textureCache.has('conductor')) return textureCache.get('conductor');
    const c = createPixelCanvas(16, 16, (ctx) => {
      const rng = makeRng(99);
      for (let y = 0; y < 16; y++) {
        for (let x = 0; x < 16; x++) {
          const v = 247 + Math.floor((rng() - 0.5) * 6);
          ctx.fillStyle = `rgb(${v},${v},${v + 2})`;
          ctx.fillRect(x, y, 1, 1);
        }
      }
      ctx.strokeStyle = 'rgba(130, 145, 168, 0.65)';
      ctx.lineWidth = 1;
      ctx.strokeRect(0.5, 0.5, 15, 15);
    });
    textureCache.set('conductor', c);
    return c;
  }

  // Dark brown oak measure sign block for measure index indicators
  function getMeasureSignTexture() {
    if (textureCache.has('sign')) return textureCache.get('sign');
    const c = createPixelCanvas(16, 16, (ctx) => {
      const rng = makeRng(777);
      for (let y = 0; y < 16; y++) {
        for (let x = 0; x < 16; x++) {
          const border = (x === 0 || y === 0 || x === 15 || y === 15);
          const r = border ? 48 : 88 + Math.floor((rng() - 0.5) * 14);
          const g = border ? 34 : 62 + Math.floor((rng() - 0.5) * 10);
          const b = border ? 26 : 48 + Math.floor((rng() - 0.5) * 10);
          ctx.fillStyle = `rgb(${r},${g},${b})`;
          ctx.fillRect(x, y, 1, 1);
        }
      }
    });
    textureCache.set('sign', c);
    return c;
  }

  return {
    INSTRUMENTS,
    NOTE_NAMES,
    pitchToNoteName,
    midiToMcPitch,
    gmProgramToMcInst,
    gmDrumToMc,
    getInstrumentTexture,
    getFloorTexture,
    getConductorTexture,
    getMeasureSignTexture,
  };
})();
