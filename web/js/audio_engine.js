// Authentic Web Audio synthesizer modeling all 16 Minecraft Java Note Block instruments + soft limiter

window.AudioEngine = (() => {
  const { INSTRUMENTS } = window.MCData;

  let ctx = null;
  let noiseBuffer = null;
  let isPlaying = false;
  let playTimer = null;
  let currentStep = 0;
  let masterGain = null;
  let compressor = null;

  function ensureContext() {
    if (!ctx) {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      ctx = new AudioCtx();
      compressor = ctx.createDynamicsCompressor();
      compressor.threshold.value = -10;
      compressor.knee.value = 18;
      compressor.ratio.value = 6;
      compressor.attack.value = 0.003;
      compressor.release.value = 0.12;

      masterGain = ctx.createGain();
      masterGain.gain.value = 0.62;
      masterGain.connect(compressor);
      compressor.connect(ctx.destination);

      // Shared white noise buffer for snare / hi-hat
      noiseBuffer = ctx.createBuffer(1, ctx.sampleRate * 0.4, ctx.sampleRate);
      const data = noiseBuffer.getChannelData(0);
      for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
    }
    if (ctx.state === 'suspended') ctx.resume();
    return ctx;
  }

  function pitchToFreq(instId, pitch) {
    const inst = INSTRUMENTS[instId] || INSTRUMENTS[0];
    const midi = inst.baseMidi + pitch;
    return 440 * Math.pow(2, (midi - 69) / 12);
  }

  // Official Minecraft note-block playback speed multiplier: 2^((pitch - 12) / 12) (0.5x .. 2.0x)
  function mcSpeedRatio(pitch) {
    return Math.pow(2, (pitch - 12) / 12);
  }

  // Synthesize a single Minecraft Note Block sound modeled closely after Java Edition timbres
  function playNote(instId, pitch, velocity = 0.85, when = null) {
    const ac = ensureContext();
    const now = when ?? ac.currentTime;
    const vel = Math.max(0.1, Math.min(1, velocity)) * 0.28;
    const freq = pitchToFreq(instId, pitch);
    const ratio = mcSpeedRatio(pitch);

    // 2 = Bass Drum (Cobblestone): warm punchy kick scaled by MC pitch ratio
    if (instId === 2) {
      const osc = ac.createOscillator();
      const g = ac.createGain();
      const baseF = 72 * ratio;
      osc.type = 'sine';
      osc.frequency.setValueAtTime(Math.min(320, baseF * 2.1), now);
      osc.frequency.exponentialRampToValueAtTime(Math.max(36, baseF * 0.68), now + 0.09);
      g.gain.setValueAtTime(vel * 1.25, now);
      g.gain.exponentialRampToValueAtTime(0.001, now + 0.14);
      osc.connect(g);
      g.connect(masterGain);
      osc.start(now);
      osc.stop(now + 0.16);
      return;
    }

    // 3 = Snare (Sand): crisp dry MC snare whose length & brightness scale with pitch!
    // Low pitch (0..8) = punchy snare drum; High pitch (16..24) = tight, subtle hi-hat/brush tick!
    if (instId === 3) {
      const dur = Math.max(0.04, Math.min(0.14, 0.085 / Math.sqrt(ratio)));
      const src = ac.createBufferSource();
      src.buffer = noiseBuffer;
      const bp = ac.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.setValueAtTime(1600 * ratio, now);
      bp.Q.value = pitch >= 15 ? 1.8 : 0.95;
      const g = ac.createGain();
      const snVol = pitch >= 15 ? vel * 0.38 : vel * 0.68;
      g.gain.setValueAtTime(snVol, now);
      g.gain.exponentialRampToValueAtTime(0.001, now + dur);
      src.connect(bp); bp.connect(g); g.connect(masterGain);
      src.start(now); src.stop(now + dur + 0.02);

      // Add subtle drum body snap on low-mid pitches (like pitch 4 snare!)
      if (pitch <= 12) {
        const body = ac.createOscillator();
        const bg = ac.createGain();
        body.type = 'triangle';
        body.frequency.setValueAtTime(210 * ratio, now);
        body.frequency.exponentialRampToValueAtTime(105 * ratio, now + 0.055);
        bg.gain.setValueAtTime(vel * 0.55, now);
        bg.gain.exponentialRampToValueAtTime(0.001, now + 0.07);
        body.connect(bg); bg.connect(masterGain);
        body.start(now); body.stop(now + 0.08);
      }
      return;
    }

    // 4 = Hat / Sticks (Glass): crisp wooden click / closed hi-hat
    if (instId === 4) {
      const src = ac.createBufferSource();
      src.buffer = noiseBuffer;
      const hp = ac.createBiquadFilter();
      hp.type = 'highpass';
      hp.frequency.setValueAtTime(3800 * ratio, now);
      const g = ac.createGain();
      g.gain.setValueAtTime(vel * 0.36, now);
      g.gain.exponentialRampToValueAtTime(0.001, now + 0.045);
      src.connect(hp); hp.connect(g); g.connect(masterGain);
      src.start(now); src.stop(now + 0.06);
      return;
    }

    // 1 = Bass (Oak Planks): warm, round plucked acoustic/electric bass
    if (instId === 1) {
      const osc = ac.createOscillator();
      const lp = ac.createBiquadFilter();
      const g = ac.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(freq, now);
      lp.type = 'lowpass';
      lp.frequency.setValueAtTime(Math.max(260, freq * 3.8), now);
      lp.frequency.exponentialRampToValueAtTime(Math.max(160, freq * 1.4), now + 0.22);
      g.gain.setValueAtTime(0.001, now);
      g.gain.linearRampToValueAtTime(vel * 1.15, now + 0.006);
      g.gain.exponentialRampToValueAtTime(0.001, now + 0.44);
      osc.connect(lp); lp.connect(g); g.connect(masterGain);
      osc.start(now); osc.stop(now + 0.48);
      return;
    }

    // 5 = Guitar (White Wool): warm plucked acoustic nylon guitar (clean triangle + soft 2nd harmonic, NOT harsh sawtooth!)
    if (instId === 5) {
      const osc1 = ac.createOscillator();
      const osc2 = ac.createOscillator();
      const lp = ac.createBiquadFilter();
      const g = ac.createGain();
      osc1.type = 'triangle';
      osc2.type = 'sine';
      osc1.frequency.setValueAtTime(freq, now);
      osc2.frequency.setValueAtTime(freq * 2, now);
      const g2 = ac.createGain();
      g2.gain.setValueAtTime(0.26, now);
      g2.gain.exponentialRampToValueAtTime(0.02, now + 0.16);

      lp.type = 'lowpass';
      lp.frequency.setValueAtTime(Math.min(3600, freq * 4.2), now);
      lp.frequency.exponentialRampToValueAtTime(Math.max(280, freq * 1.35), now + 0.20);

      g.gain.setValueAtTime(0.001, now);
      g.gain.linearRampToValueAtTime(vel * 0.68, now + 0.004);
      g.gain.exponentialRampToValueAtTime(0.001, now + 0.42);

      osc1.connect(lp);
      osc2.connect(g2); g2.connect(lp);
      lp.connect(g); g.connect(masterGain);
      osc1.start(now); osc2.start(now);
      osc1.stop(now + 0.45); osc2.stop(now + 0.22);
      return;
    }

    // 15 = Pling (Glowstone): bright singing MC electric piano lead
    if (instId === 15) {
      const osc = ac.createOscillator();
      const osc2 = ac.createOscillator();
      const g = ac.createGain();
      const g2 = ac.createGain();
      osc.type = 'triangle';
      osc2.type = 'sine';
      osc.frequency.setValueAtTime(freq, now);
      osc2.frequency.setValueAtTime(freq * 2, now);
      g.gain.setValueAtTime(0.001, now);
      g.gain.linearRampToValueAtTime(vel * 1.05, now + 0.005);
      g.gain.exponentialRampToValueAtTime(0.001, now + 0.58);
      g2.gain.setValueAtTime(vel * 0.28, now);
      g2.gain.exponentialRampToValueAtTime(0.001, now + 0.16);
      osc.connect(g); g.connect(masterGain);
      osc2.connect(g2); g2.connect(masterGain);
      osc.start(now); osc2.start(now);
      osc.stop(now + 0.62); osc2.stop(now + 0.19);
      return;
    }

    // 6 = Flute (Clay): smooth airy wooden flute (soft attack, gentle volume so octave doubling sounds lush!)
    if (instId === 6) {
      const osc = ac.createOscillator();
      const g = ac.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, now);
      g.gain.setValueAtTime(0.001, now);
      g.gain.linearRampToValueAtTime(vel * 0.58, now + 0.022);
      g.gain.exponentialRampToValueAtTime(0.001, now + 0.50);
      osc.connect(g); g.connect(masterGain);
      osc.start(now); osc.stop(now + 0.54);
      return;
    }

    // 13 = Bit (Emerald Block): clean retro 8-bit chiptune square wave with gentle lowpass
    if (instId === 13) {
      const osc = ac.createOscillator();
      const lp = ac.createBiquadFilter();
      const g = ac.createGain();
      osc.type = 'square';
      osc.frequency.setValueAtTime(freq, now);
      lp.type = 'lowpass';
      lp.frequency.setValueAtTime(3400, now);
      g.gain.setValueAtTime(0.001, now);
      g.gain.linearRampToValueAtTime(vel * 0.42, now + 0.004);
      g.gain.exponentialRampToValueAtTime(0.001, now + 0.34);
      osc.connect(lp); lp.connect(g); g.connect(masterGain);
      osc.start(now); osc.stop(now + 0.38);
      return;
    }

    // Remaining instruments (0=Harp, 7=Bell, 8=Chime, 9=Xylo, 10=IronXylo, 11=CowBell, 12=Didgeridoo, 14=Banjo)
    const osc = ac.createOscillator();
    const g = ac.createGain();
    let decay = 0.46;
    let attack = 0.006;

    if (instId === 7 || instId === 8) {
      osc.type = 'sine';
      decay = 0.72;
      const osc2 = ac.createOscillator();
      const g2 = ac.createGain();
      osc2.type = 'sine';
      osc2.frequency.setValueAtTime(freq * 2.756, now);
      g2.gain.setValueAtTime(vel * 0.16, now);
      g2.gain.exponentialRampToValueAtTime(0.001, now + 0.24);
      osc2.connect(g2); g2.connect(masterGain);
      osc2.start(now); osc2.stop(now + 0.26);
    } else if (instId === 9 || instId === 10) {
      osc.type = 'sine';
      decay = 0.25;
    } else if (instId === 12 || instId === 14) {
      osc.type = 'sawtooth';
      decay = 0.35;
    } else {
      // Harp / Piano (0) & Cow Bell (11)
      osc.type = 'triangle';
      decay = 0.48;
    }

    osc.frequency.setValueAtTime(freq, now);
    const peakGain = (instId === 12 || instId === 14) ? vel * 0.48 : vel * 0.80;
    g.gain.setValueAtTime(0.001, now);
    g.gain.linearRampToValueAtTime(peakGain, now + attack);
    g.gain.exponentialRampToValueAtTime(0.001, now + decay);
    osc.connect(g);
    g.connect(masterGain);
    osc.start(now);
    osc.stop(now + decay + 0.04);
  }

  function startPlayback(bp, startStep, onStepChange, onEnded) {
    stopPlayback();
    if (!bp || bp.totalSteps === 0) return;
    ensureContext();
    isPlaying = true;
    currentStep = Math.max(0, Math.min(bp.totalSteps - 1, startStep));

    function scheduleNext() {
      if (!isPlaying) return;
      if (currentStep >= bp.totalSteps) {
        isPlaying = false;
        if (onEnded) onEnded();
        return;
      }
      const stepObj = bp.steps[currentStep];
      const now = ctx.currentTime + 0.01;
      for (const cell of stepObj.lanes) {
        for (const slot of ['left', 'center', 'right']) {
          const n = cell[slot];
          if (n) playNote(n.instId, n.pitch, n.velocity, now);
        }
      }
      if (onStepChange) onStepChange(currentStep, stepObj);
      const waitMs = Math.max(40, stepObj.delay * 100);
      currentStep++;
      playTimer = setTimeout(scheduleNext, waitMs);
    }

    scheduleNext();
  }

  function stopPlayback() {
    isPlaying = false;
    if (playTimer) {
      clearTimeout(playTimer);
      playTimer = null;
    }
  }

  function setVolume(v) {
    ensureContext();
    masterGain.gain.value = Math.max(0, Math.min(1, v));
  }

  return {
    playNote,
    startPlayback,
    stopPlayback,
    setVolume,
    get isPlaying() { return isPlaying; },
  };
})();
