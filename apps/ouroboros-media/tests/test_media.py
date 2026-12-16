# Ported from fraymus-ultimate fraymus-ouroboros/tests/test_media.py (0cd5dbf). The four original
# tests are unchanged; test_render_and_shot_reuse, which failed on Linux because narration needed
# Windows PowerShell, now narrates through a stand-in for the box's voice route. Step 12 adds the
# voice tests at the end.
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import io
import json
from pathlib import Path
import shutil
import subprocess
import threading
import wave

import pytest
from PIL import Image

import media
from media import render, sha


def silent_wav(seconds: float, rate=16000) -> bytes:
    buf = io.BytesIO()
    with wave.open(buf, "wb") as w:
        w.setparams((1, 2, rate, 0, "NONE", ""))
        w.writeframes(b"\0\0" * int(seconds * rate))
    return buf.getvalue()


@pytest.fixture
def voice_route(monkeypatch):
    """A stand-in for the core's POST /v1/audio/speech: it records each request and answers with a WAV."""
    heard = []

    class Handler(BaseHTTPRequestHandler):
        def do_POST(self):
            body = json.loads(self.rfile.read(int(self.headers["content-length"])))
            heard.append({"path": self.path, "body": body, "auth": self.headers.get("authorization")})
            if body.get("voice") == "nobody":
                data = json.dumps({"error": {"message": "unknown voice"}}).encode()
                self.send_response(400)
                self.send_header("content-type", "application/json")
            else:
                data = silent_wav(2)
                self.send_response(200)
                self.send_header("content-type", "audio/wav")
            self.send_header("content-length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)

        def log_message(self, *a):
            pass

    srv = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    monkeypatch.setenv("FRAYMUS_VOICE_URL", f"http://127.0.0.1:{srv.server_address[1]}")
    monkeypatch.setenv("FRAYMUS_VOICE_TOKEN", "agent-token-for-tests")
    monkeypatch.delenv("FRAYMUS_VOICE", raising=False)
    monkeypatch.delenv("FRAYMUS_VOICE_MODEL", raising=False)
    yield heard
    srv.shutdown()


DEMO = {
    "title": "Solar greenhouse at sunrise",
    "aspect": "9:16",
    "narration": "Each morning starts with a little more light.",
    "shots": [
        {"prompt": "Wide reveal of a solar greenhouse at sunrise", "duration": 3, "move": "push", "seed": 11, "caption": "Wide"},
        {"prompt": "Pan over seedlings in warm morning light", "duration": 3, "move": "pan-right", "seed": 22, "caption": "Seedlings"},
        {"prompt": "Close-up push on a sprout catching first light", "duration": 3, "move": "push", "seed": 33, "caption": "Macro"},
    ],
}


def test_render_and_shot_reuse(tmp_path: Path, voice_route):
    first = render(tmp_path, DEMO, lambda: False)
    assert first["voice"] == "box voice fraymus-voice"
    assert len(voice_route) == 1
    assert first["width"] == 720 and first["height"] == 1280
    assert first["seconds"] == 9
    assert (tmp_path / "assets" / first["video"]).is_file()
    assert all(not s["reused"] for s in first["shots"])

    retake = dict(DEMO)
    retake["shots"] = [dict(s) for s in DEMO["shots"]]
    retake["shots"][1] = dict(retake["shots"][1], seed=99, prompt="Pan over seedlings after misting")
    second = render(tmp_path, retake, lambda: False)
    assert second["shots"][0]["reused"] is True
    assert second["shots"][2]["reused"] is True
    assert second["shots"][1]["reused"] is False
    assert second["video"] != first["video"]
    assert second["audio"] == first["audio"]
    assert second["audioReused"]
    assert len(voice_route) == 1, "the same narration with the same voice is not spoken twice"
    assert second["shots"][0]["sha256"] == first["shots"][0]["sha256"]
    assert second["shots"][2]["sha256"] == first["shots"][2]["sha256"]


def test_trim_preserves_motion_and_cache_tracks_input_bytes(tmp_path):
    assets = tmp_path / "assets"
    assets.mkdir()
    # Only the second second changes colour. A frozen frame or ignored trim fails.
    src = assets / "take.mp4"
    subprocess.run(["ffmpeg", "-v", "error", "-f", "lavfi", "-i",
                    "color=green:s=160x90:r=30:d=1[g];color=red:s=160x90:r=30:d=0.5[r];"
                    "color=blue:s=160x90:r=30:d=0.5[b];[g][r][b]concat=n=3:v=1:a=0",
                    "-c:v", "libx264", str(src)], check=True)
    still = assets / "still.png"
    Image.new("RGB", (48, 64), "white").save(still)
    board = dict(title="Cut", aspect="16:9", shots=[
        dict(prompt="Change", asset=src.name, trim=1, duration=1, caption="Colour"),
        dict(prompt="Card", asset=still.name, duration=1, zoom=[1, 1.1]),
    ])
    result = render(tmp_path, board, lambda: False)
    assert result["frames"] == 48
    assert result["shots"][0]["assetSha256"] == sha(src.read_bytes())
    pixels = subprocess.check_output(["ffmpeg", "-v", "error", "-i", str(assets / result["video"]),
                                      "-vf", "crop=8:8,scale=1:1", "-pix_fmt", "rgb24", "-f", "rawvideo", "-"])
    assert pixels[0] > 200 and pixels[3*20+2] > 200
    Image.new("RGB", (48, 64), "yellow").save(still)
    next_cut = render(tmp_path, board, lambda: False)
    assert [shot["reused"] for shot in next_cut["shots"]] == [True, False]
    assert result["video"] != next_cut["video"]
    (assets / next_cut["shots"][0]["clip"]).write_bytes(b"broken")
    repaired = render(tmp_path, board, lambda: False)
    assert not repaired["shots"][0]["reused"]
    assert repaired["sha256"] == next_cut["sha256"]
    board["shots"][0]["trim"] = 1.75
    with pytest.raises(ValueError, match="shorter"):
        render(tmp_path, board, lambda: False)
    board["shots"][0]["freeze"] = True
    hold = render(tmp_path, board, lambda: False)
    assert hold["shots"][0]["freeze"] and hold["shots"][1]["reused"]
    with Image.open(assets / hold["shots"][0]["thumbnail"]) as thumb:
        assert thumb.getpixel((640, 360))[2] > 200


def test_uploaded_wav_padded_but_never_truncated(tmp_path):
    assets = tmp_path / "assets"
    assets.mkdir()
    audio = assets / "track.wav"
    Image.new("RGB", (30, 30), "blue").save(assets / "card.jpg")
    board = dict(title="Audio", aspect="1:1", audio=audio.name, narration="Ignored",
                 shots=[dict(prompt="Card", duration=1, asset="card.jpg")])
    def write_track(samples):
        with wave.open(str(audio), "wb") as wav:
            wav.setparams((1, 2, 8000, 0, "NONE", ""))
            wav.writeframes(b"\0\0" * samples)
    write_track(8300)
    with pytest.raises(ValueError, match="longer"):
        render(tmp_path, board, lambda: False)
    write_track(1800)
    result = render(tmp_path, board, lambda: False)
    assert result["audioSha256"] == sha(audio.read_bytes())
    duration = subprocess.check_output(["ffprobe", "-v", "error", "-select_streams", "a",
                                        "-show_entries", "stream=duration", "-of", "csv=p=0",
                                        str(assets / result["video"])])
    assert float(duration) == pytest.approx(1, abs=0.01)


@pytest.mark.parametrize("extra", [{"trim": 0.5}, {"zoom": [1, 10]}, {"zoom": [1]}, {"asset": "audio.wav"}])
def test_invalid_edits_rejected(tmp_path, extra):
    with pytest.raises(ValueError):
        render(tmp_path, dict(title="Invalid", aspect="1:1", shots=[dict(prompt="A", duration=1, **extra)]),
               lambda: False)


# ---- Step 12: the voice ----

def test_box_voice_request_carries_text_in_the_body_and_the_token(tmp_path, voice_route, monkeypatch):
    monkeypatch.setenv("FRAYMUS_VOICE", "af_heart")
    assets = tmp_path / "assets"
    assets.mkdir()
    name = media.narration_wav(assets, "Text with $(quotes) and 'marks'", lambda: False)
    assert (assets / name).read_bytes()[:4] == b"RIFF"
    assert voice_route == [{"path": "/v1/audio/speech", "auth": "Bearer agent-token-for-tests",
                            "body": {"model": "fraymus-voice", "input": "Text with $(quotes) and 'marks'",
                                     "response_format": "wav", "voice": "af_heart"}}]


def test_box_voice_refusal_and_bad_address_are_clear(tmp_path, voice_route, monkeypatch):
    assets = tmp_path / "assets"
    assets.mkdir()
    monkeypatch.setenv("FRAYMUS_VOICE", "nobody")
    with pytest.raises(ValueError, match="answered 400: unknown voice"):
        media.narration_wav(assets, "Hello", lambda: False)
    monkeypatch.setenv("FRAYMUS_VOICE_URL", "file:///etc/passwd")
    with pytest.raises(ValueError, match="http"):
        media.pick_voice()
    monkeypatch.setenv("FRAYMUS_VOICE_URL", "http://user:pw@127.0.0.1:1")
    with pytest.raises(ValueError, match="without credentials"):
        media.pick_voice()
    monkeypatch.setenv("FRAYMUS_VOICE_URL", "http://127.0.0.1:1")
    with pytest.raises(ValueError, match="not reachable"):
        media.narration_wav(assets, "Hello", lambda: False)


def test_no_voice_anywhere_says_what_to_do(monkeypatch):
    monkeypatch.delenv("FRAYMUS_VOICE_URL", raising=False)
    monkeypatch.setattr(media.shutil, "which", lambda exe: None)
    with pytest.raises(ValueError, match="No voice is available"):
        media.pick_voice()


def test_local_voice_order(monkeypatch):
    monkeypatch.delenv("FRAYMUS_VOICE_URL", raising=False)
    have = {"espeak", "powershell"}
    monkeypatch.setattr(media.shutil, "which", lambda exe: f"/usr/bin/{exe}" if exe in have else None)
    assert media.pick_voice()["name"] == "espeak"
    have = {"powershell"}
    assert media.pick_voice()["name"] == "Windows SAPI default"


@pytest.mark.skipif(not (shutil.which("espeak-ng") or shutil.which("espeak")), reason="espeak-ng is not installed here")
def test_espeak_narrates_on_linux(tmp_path, monkeypatch):
    monkeypatch.delenv("FRAYMUS_VOICE_URL", raising=False)
    board = dict(DEMO, narration="Each morning starts with a little more light.")
    out = render(tmp_path, board, lambda: False)
    assert out["voice"] in ("espeak-ng", "espeak") and out["audio"]
