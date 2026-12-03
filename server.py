#!/usr/bin/env python3
"""
Redstone Music Studio — Local Desktop Server & Optional Offline AI Audio-to-MIDI Backend.
Double-click start.bat or run `python server.py` to launch in your default browser.
Zero external dependencies required for core MIDI / NBS / Blueprint / Export features.
"""

import http.server
import json
import os
import shutil
import socketserver
import subprocess
import tempfile
import threading
import urllib.parse
import webbrowser

PORT = int(os.environ.get("RMS_PORT", "8765"))
ROOT_DIR = os.path.dirname(os.path.abspath(__file__))
WEB_DIR = os.path.join(ROOT_DIR, "web")


def check_ai_available():
    """Check whether optional offline AI transcription packages (demucs + basic-pitch) are installed."""
    has_demucs = shutil.which("demucs") is not None
    try:
        import basic_pitch  # noqa: F401
        has_bp = True
    except Exception:
        has_bp = False
    return {"demucs": has_demucs, "basic_pitch": has_bp, "ready": has_demucs and has_bp}


class StudioHandler(http.server.SimpleHTTPRequestHandler):
    extensions_map = {
        **http.server.SimpleHTTPRequestHandler.extensions_map,
        ".js": "application/javascript; charset=utf-8",
        ".mjs": "application/javascript; charset=utf-8",
        ".css": "text/css; charset=utf-8",
        ".html": "text/html; charset=utf-8",
        ".json": "application/json; charset=utf-8",
        ".svg": "image/svg+xml",
        ".png": "image/png",
        ".ico": "image/x-icon",
    }

    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=WEB_DIR, **kwargs)

    def log_message(self, format, *args):
        # Keep console clean
        pass

    def do_GET(self):
        parsed = urllib.parse.urlparse(self.path)
        if parsed.path == "/api/status":
            payload = json.dumps({"ok": True, "ai": check_ai_available()}).encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(payload)))
            self.end_headers()
            self.wfile.write(payload)
            return
        super().do_GET()

    def do_POST(self):
        parsed = urllib.parse.urlparse(self.path)
        if parsed.path != "/api/transcribe":
            self.send_error(404)
            return

        status = check_ai_available()
        if not status["ready"]:
            msg = json.dumps({
                "ok": False,
                "error": "Offline AI components not installed. Run: pip install -r requirements-ai.txt",
                "ai": status,
            }).encode("utf-8")
            self.send_response(503)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(msg)))
            self.end_headers()
            self.wfile.write(msg)
            return

        content_len = int(self.headers.get("Content-Length", "0"))
        if content_len <= 0 or content_len > 100 * 1024 * 1024:
            self.send_error(400, "Invalid audio payload size")
            return

        audio_bytes = self.rfile.read(content_len)
        ext = os.path.splitext(self.headers.get("X-Filename", "audio.mp3"))[1] or ".mp3"
        with tempfile.TemporaryDirectory(prefix="rms_ai_") as tmp:
            in_path = os.path.join(tmp, "input" + ext)
            with open(in_path, "wb") as f:
                f.write(audio_bytes)

            # 1. Separate stems using Demucs htdemucs_6s
            stems_out = os.path.join(tmp, "stems")
            subprocess.run(
                ["demucs", "-n", "htdemucs_6s", "-o", stems_out, in_path],
                check=True,
                capture_output=True,
            )
            stem_dir = os.path.join(stems_out, "htdemucs_6s", "input")

            # 2. Transcribe melodic stems with basic-pitch
            midi_out = os.path.join(tmp, "midi")
            os.makedirs(midi_out, exist_ok=True)
            stems_to_transcribe = [
                os.path.join(stem_dir, name + ".wav")
                for name in ("vocals", "guitar", "piano", "bass", "other")
                if os.path.exists(os.path.join(stem_dir, name + ".wav"))
            ]
            from basic_pitch.inference import predict_and_save
            from basic_pitch import ICASSP_2022_MODEL_PATH

            predict_and_save(
                stems_to_transcribe,
                midi_out,
                save_midi=True,
                sonify_midi=False,
                save_model_outputs=False,
                save_notes=False,
                model_or_model_path=ICASSP_2022_MODEL_PATH,
            )

            # 3. Merge per-stem MIDIs into one multi-track MIDI with standard GM programs
            import mido

            gm_map = {"vocals": 4, "guitar": 24, "piano": 0, "bass": 32, "other": 73}
            merged = mido.MidiFile(ticks_per_beat=480)
            for name, prog in gm_map.items():
                mp = os.path.join(midi_out, f"{name}_basic_pitch.mid")
                if not os.path.exists(mp):
                    continue
                sub = mido.MidiFile(mp)
                for tr in sub.tracks:
                    out_tr = mido.MidiTrack()
                    out_tr.append(mido.MetaMessage("track_name", name=name, time=0))
                    out_tr.append(mido.Message("program_change", program=prog, time=0))
                    for m in tr:
                        if not m.is_meta or m.type in ("set_tempo", "time_signature"):
                            out_tr.append(m.copy())
                    merged.tracks.append(out_tr)

            out_mid = os.path.join(tmp, "transcribed.mid")
            merged.save(out_mid)
            mid_bytes = open(out_mid, "rb").read()

        self.send_response(200)
        self.send_header("Content-Type", "audio/midi")
        self.send_header("Content-Length", str(len(mid_bytes)))
        self.end_headers()
        self.wfile.write(mid_bytes)


def main():
    socketserver.TCPServer.allow_reuse_address = True
    with socketserver.TCPServer(("127.0.0.1", PORT), StudioHandler) as httpd:
        url = f"http://127.0.0.1:{PORT}/"
        ai = check_ai_available()
        print("====================================================")
        print("  Redstone Music Studio (红石音乐图纸工坊)")
        print(f"  Running at: {url}")
        print(f"  Offline AI MP3 Plugin: {'READY' if ai['ready'] else 'Not installed (optional)'}")
        print("  Press Ctrl+C to stop.")
        print("====================================================")
        threading.Timer(0.6, lambda: webbrowser.open(url)).start()
        try:
            httpd.serve_forever()
        except KeyboardInterrupt:
            print("\nStopped.")


if __name__ == "__main__":
    main()
