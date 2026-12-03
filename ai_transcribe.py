#!/usr/bin/env python3
"""
Redstone Music Studio — Offline AI Audio-to-MIDI Engine (Dual Mode: Lite & Pro).
  --mode lite : Demucs (htdemucs_6s) 6-stem separation + Spotify basic-pitch + drum onset detection
  --mode pro  : MuScriptor / YourMT3+ end-to-end multi-instrument transcription (high VRAM)

Outputs JSON progress lines to stdout: {"pct": 0..100, "msg": "..."}
Final line on success: {"done": true, "midi": "<path>", "tracks": N}
"""

import argparse
import json
import os
import shutil
import subprocess
import sys
import tempfile
import wave
import numpy as np


def emit(pct, msg):
    print(json.dumps({"pct": pct, "msg": msg}, ensure_ascii=False), flush=True)


def detect_drums_to_track(drums_wav_path, ticks_per_beat=480, bpm=120.0):
    """Lightweight energy-band onset detector for Kick (36), Snare (38), Hi-Hat (42) from separated drums.wav."""
    import mido

    tr = mido.MidiTrack()
    tr.append(mido.MetaMessage("track_name", name="Drums", time=0))

    if not os.path.isfile(drums_wav_path):
        return tr

    with wave.open(drums_wav_path, "rb") as wf:
        sr = wf.getframerate()
        ch = wf.getnchannels()
        sw = wf.getsampwidth()
        raw = wf.readframes(wf.getnframes())
    if sw == 2:
        data = np.frombuffer(raw, dtype=np.int16).astype(np.float32) / 32768.0
    else:
        return tr
    if ch > 1:
        data = data.reshape(-1, ch).mean(axis=1)

    hop = 512
    win = 1024
    n_frames = max(0, (len(data) - win) // hop)
    if n_frames < 8:
        return tr

    hann = np.hanning(win).astype(np.float32)
    freqs = np.fft.rfftfreq(win, 1.0 / sr)
    low_m = (freqs >= 40) & (freqs <= 160)
    mid_m = (freqs >= 180) & (freqs <= 2400)
    hi_m = (freqs >= 4500) & (freqs <= 12000)

    e_low = np.zeros(n_frames, dtype=np.float32)
    e_mid = np.zeros(n_frames, dtype=np.float32)
    e_hi = np.zeros(n_frames, dtype=np.float32)

    for i in range(n_frames):
        seg = data[i * hop : i * hop + win] * hann
        mag = np.abs(np.fft.rfft(seg))
        e_low[i] = mag[low_m].mean()
        e_mid[i] = mag[mid_m].mean()
        e_hi[i] = mag[hi_m].mean()

    def pick_onsets(energy, min_gap_sec=0.14, mult=1.65):
        flux = np.maximum(0.0, np.diff(energy, prepend=energy[0]))
        med = float(np.median(flux))
        std = float(np.std(flux))
        thr = max(med + std * mult, 1e-4)
        min_gap = max(1, int(min_gap_sec * sr / hop))
        peaks = []
        last = -min_gap
        for i in range(1, len(flux) - 1):
            if flux[i] > thr and flux[i] >= flux[i - 1] and flux[i] >= flux[i + 1] and (i - last) >= min_gap:
                peaks.append((i * hop / sr, min(127, int(70 + 50 * min(1.0, flux[i] / (thr * 2.5))))))
                last = i
        return peaks

    events = []
    for t, vel in pick_onsets(e_low, 0.16, 1.65):
        events.append((t, 36, vel))  # Kick
    for t, vel in pick_onsets(e_mid, 0.16, 1.85):
        events.append((t, 38, vel))  # Snare
    for t, vel in pick_onsets(e_hi, 0.12, 1.75):
        events.append((t, 42, vel))  # Closed Hi-Hat

    events.sort(key=lambda x: x[0])
    sec_per_tick = (60.0 / bpm) / ticks_per_beat
    prev_tick = 0
    for t, note, vel in events:
        tk = max(prev_tick, int(round(t / sec_per_tick)))
        tr.append(mido.Message("note_on", channel=9, note=note, velocity=vel, time=tk - prev_tick))
        tr.append(mido.Message("note_off", channel=9, note=note, velocity=0, time=30))
        prev_tick = tk + 30
    return tr


def run_lite(audio_path, out_midi_path):
    import mido
    from basic_pitch.inference import predict
    from basic_pitch import ICASSP_2022_MODEL_PATH

    with tempfile.TemporaryDirectory(prefix="rms_lite_") as tmp:
        emit(10, "正在运行 Demucs (htdemucs_6s) 进行六轨音源分离…")
        stems_root = os.path.join(tmp, "stems")
        cmd = [sys.executable, "-m", "demucs", "-n", "htdemucs_6s", "-o", stems_root, audio_path]
        proc = subprocess.run(cmd, capture_output=True, text=True)
        if proc.returncode != 0:
            raise RuntimeError(f"Demucs 分轨失败: {proc.stderr[-400:]}")

        base = os.path.splitext(os.path.basename(audio_path))[0]
        stem_dir = os.path.join(stems_root, "htdemucs_6s", base)
        if not os.path.isdir(stem_dir):
            # Fallback to first subdir
            sub = os.path.join(stems_root, "htdemucs_6s")
            dirs = [os.path.join(sub, d) for d in os.listdir(sub) if os.path.isdir(os.path.join(sub, d))]
            if not dirs:
                raise RuntimeError("未找到 Demucs 分轨输出目录")
            stem_dir = dirs[0]

        stem_specs = [
            ("vocals", "主旋律 (人声)", 4, 0.55, 0.35),
            ("guitar", "吉他伴奏", 24, 0.50, 0.32),
            ("piano", "钢琴伴奏", 0, 0.50, 0.32),
            ("bass", "低音贝斯", 32, 0.52, 0.35),
            ("other", "其他旋律/弦乐", 73, 0.55, 0.35),
        ]

        merged = mido.MidiFile(ticks_per_beat=480)
        # Track 0: tempo metadata (120 BPM default, frontend layout engine quantizes cleanly)
        meta_tr = mido.MidiTrack()
        meta_tr.append(mido.MetaMessage("set_tempo", tempo=500000, time=0))
        merged.tracks.append(meta_tr)

        chan = 0
        for idx, (stem_key, label, gm_prog, onset_thr, frame_thr) in enumerate(stem_specs):
            wav_p = os.path.join(stem_dir, f"{stem_key}.wav")
            if not os.path.isfile(wav_p):
                continue
            pct = 45 + int((idx / len(stem_specs)) * 42)
            emit(pct, f"正在用 Basic Pitch 神经网络扒谱：{label}…")
            _, midi_data, _ = predict(
                wav_p,
                ICASSP_2022_MODEL_PATH,
                onset_threshold=onset_thr,
                frame_threshold=frame_thr,
                minimum_note_length=70.0,
            )
            tmp_mid = os.path.join(tmp, f"{stem_key}.mid")
            midi_data.write(tmp_mid)
            sub_mid = mido.MidiFile(tmp_mid)
            if chan == 9:
                chan = 10  # skip GM drum channel
            for tr in sub_mid.tracks:
                has_notes = any(m.type == "note_on" and m.velocity > 0 for m in tr)
                if not has_notes:
                    continue
                out_tr = mido.MidiTrack()
                out_tr.append(mido.MetaMessage("track_name", name=label, time=0))
                out_tr.append(mido.Message("program_change", channel=chan, program=gm_prog, time=0))
                for m in tr:
                    if not m.is_meta:
                        mc = m.copy()
                        if hasattr(mc, "channel"):
                            mc.channel = chan
                        out_tr.append(mc)
                merged.tracks.append(out_tr)
                chan = min(15, chan + 1)

        emit(90, "正在分析分离后的鼓组音轨（底鼓 / 军鼓 / 踩镲）…")
        drum_tr = detect_drums_to_track(os.path.join(stem_dir, "drums.wav"), ticks_per_beat=480, bpm=120.0)
        if len(drum_tr) > 2:
            merged.tracks.append(drum_tr)

        emit(96, "正在合并生成多轨 MIDI…")
        merged.save(out_midi_path)
        print(json.dumps({"done": True, "midi": out_midi_path, "tracks": len(merged.tracks) - 1}, ensure_ascii=False), flush=True)


def run_pro(audio_path, out_midi_path):
    """Pro mode hook: calls locally installed `muscriptor` CLI if available."""
    cli = shutil.which("muscriptor")
    if not cli:
        raise RuntimeError("专业版引擎 (MuScriptor) 尚未安装。请先使用「轻量 AI 版」或按文档安装 MuScriptor。")
    emit(15, "正在调用 MuScriptor 多乐器大模型进行高精度转写…")
    proc = subprocess.run([cli, "transcribe", audio_path, "-o", out_midi_path], capture_output=True, text=True)
    if proc.returncode != 0 or not os.path.isfile(out_midi_path):
        raise RuntimeError(f"MuScriptor 转写失败: {proc.stderr[-400:]}")
    print(json.dumps({"done": True, "midi": out_midi_path}, ensure_ascii=False), flush=True)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--mode", choices=["lite", "pro"], default="lite")
    parser.add_argument("input_audio")
    parser.add_argument("output_midi")
    args = parser.parse_args()

    try:
        if args.mode == "lite":
            run_lite(args.input_audio, args.output_midi)
        else:
            run_pro(args.input_audio, args.output_midi)
    except Exception as e:
        print(json.dumps({"error": str(e)}, ensure_ascii=False), flush=True)
        sys.exit(1)


if __name__ == "__main__":
    main()
