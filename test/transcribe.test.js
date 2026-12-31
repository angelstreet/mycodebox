import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { extFor } from '../transcribe.js';

test('extFor maps recorder mime types to extensions ffmpeg knows', () => {
  assert.equal(extFor('audio/webm;codecs=opus'), 'webm');
  assert.equal(extFor('audio/mp4'), 'm4a');          // iOS Safari
  assert.equal(extFor('audio/ogg; codecs=opus'), 'ogg');
  assert.equal(extFor('audio/wav'), 'wav');
  assert.equal(extFor(undefined), 'webm');
});

// The real worker with stand-in models: which engine gets a clip.
const WORKER = new URL('../scripts/', import.meta.url).pathname;
const STUB = `
import sys, types
sys.path.insert(0, ${JSON.stringify(WORKER)})
fw = types.ModuleType("faster_whisper")
class WhisperModel:
    def __init__(self, *a, **k): pass
    def transcribe(self, path, language=None, **k):
        return [types.SimpleNamespace(text=" whisper heard ")], types.SimpleNamespace(language=language or "auto")
fw.WhisperModel = WhisperModel
sys.modules["faster_whisper"] = fw
import transcribe as w
class Tiny:
    def transcribe(self, path, lang):
        if path == "boom": raise RuntimeError("no ffmpeg")
        return {"en": ("tiny heard", "en"), "short": ("", "fr"), "de": ("", None)}[path]
w.load_tiny = lambda: Tiny() if sys.argv[1] == "tiny" else None
w.main()
`;
function runWorker(mode, paths) {
  const input = paths.map((path, id) => JSON.stringify({ id, path })).join('\n') + '\n';
  const r = spawnSync('python3', ['-B', '-c', STUB, mode], { input, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  const [ready, ...out] = r.stdout.trim().split('\n').map((l) => JSON.parse(l));
  assert.deepEqual(ready, { ready: true });
  return out.map((o) => [o.text, o.lang, o.engine]);
}

test('worker: TinyASR first, whisper for other languages, unheard words and failures', () => {
  assert.deepEqual(runWorker('tiny', ['en', 'short', 'de', 'boom']), [
    ['tiny heard', 'en', 'tinyasr'],
    ['whisper heard', 'fr', 'whisper'],     // nothing heard: whisper retries in the detected language
    ['whisper heard', 'auto', 'whisper'],
    ['whisper heard', 'auto', 'whisper'],
  ]);
});

test('worker: whisper takes everything when TinyASR is not installed', () => {
  assert.deepEqual(runWorker('none', ['en']), [['whisper heard', 'auto', 'whisper']]);
});
