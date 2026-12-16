# Ouroboros media (step 12)

`media.py` turns a storyboard (1 to 6 shots, up to 30 seconds) into a verified H.264 MP4 with
captions, camera moves, trimmed clips, frame holds and narration, caching every shot by its
inputs. It is the Ouroboros app's `apps/media.py` from fraymus-ultimate (0cd5dbf), with one change:
narration no longer needs Windows.

The voice, in order:

1. **The box's voice route.** `FRAYMUS_VOICE_URL` is the core (for example `http://fraymus_core:8380`);
   the text goes in a JSON body to `POST /v1/audio/speech` with the route `FRAYMUS_VOICE_MODEL`
   (default `fraymus-voice`) and an agent token from `FRAYMUS_VOICE_TOKEN` or
   `FRAYMUS_VOICE_TOKEN_FILE`. The gateway sends it to a voice server such as Speaches from the
   media stack, and a local-only route never leaves the local network.
2. **espeak-ng** (or espeak), with the text on stdin.
3. **macOS `say`**, with the text on stdin.
4. **Windows SAPI**, as before.

With none of these it says so instead of failing deep in a render. The voice's name is part of the
audio cache key, so changing the voice speaks the narration again.

```bash
npm run test:media      # python3 -m pytest: needs Python 3.11+, Pillow, pytest and FFmpeg
```
