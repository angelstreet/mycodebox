#!/usr/bin/env python3
# Voice input worker (spawned by transcribe.js): reads one JSON job per line on stdin ({"id", "path", "lang"?}), writes one
# JSON result per line on stdout ({"id", "text", "lang", "ms", "engine"} or {"id", "error"}).
# English and French go to TinyASR (scripts/install-tinyasr.sh). faster-whisper, loaded on first need, takes every other
# language, clips in which TinyASR hears no words (it misses some one-word answers such as "yes" or "two"), and everything
# when TinyASR is not installed or fails. STT_ENGINE=whisper turns TinyASR off.
import ctypes as C, json, os, subprocess, sys, time
import warnings
warnings.filterwarnings("ignore")

THREADS = int(os.environ.get("WHISPER_THREADS", "4"))
TINY_DIR = os.environ.get("TINYASR_DIR") or os.path.expanduser("~/.local/share/tinyasr")
PACKS = {"en": "en-es-it-pt.tzf", "fr": "fr-de.tzf"}
# Another language must be this much likelier than English and French before Whisper gets the clip: one-word answers
# ("no", "stop") sound alike in many languages.
OTHER_MIN = 0.8


class Tiny:
    def __init__(self, folder):
        lib = C.CDLL(os.path.join(folder, "libtinyasr.so"))
        ptr, size, text = C.c_void_p, C.c_size_t, C.c_char_p

        def fn(name, ret, *args):
            f = getattr(lib, name)
            f.restype, f.argtypes = ret, args
            return f
        self._new = fn("tinyasr_file_new", ptr, ptr, text, C.c_uint32, text, size)
        self._push = fn("tinyasr_file_push", None, ptr, ptr, size)
        self._finish = fn("tinyasr_file_finish", None, ptr)
        self._next = fn("tinyasr_file_next", text, ptr)
        self._free = fn("tinyasr_file_free", None, ptr)
        self._predict = fn("tinylid_predict_parallel", C.c_int32, ptr, ptr, size, C.c_uint32, C.c_int32, ptr)
        load = fn("tinyasr_load_file", ptr, text, text, text, size)
        threads = fn("tinyasr_set_threads", None, ptr, C.c_uint32)
        self.err = C.create_string_buffer(512)
        at = lambda name: os.path.join(folder, name).encode()
        self.packs = {}
        for lang, name in PACKS.items():
            pack = load(at(name), at("silero_vad.onnx"), self.err, 512)
            if not pack:
                raise RuntimeError(f"{name}: {self.err.value.decode(errors='replace')}")
            threads(pack, THREADS)
            self.packs[lang] = pack
        with open(at("tinylid.bin"), "rb") as f:
            blob = f.read()
        self.lid = fn("tinylid_load", ptr, text, size)(blob, len(blob))
        if not self.lid:
            raise RuntimeError("tinylid.bin is not a valid model")
        fn("tinylid_set_threads", None, ptr, C.c_uint32)(self.lid, THREADS)
        name = fn("tinylid_language", text, ptr, C.c_uint32)
        self.langs = [name(self.lid, i).decode() for i in range(fn("tinylid_num_languages", C.c_uint32, ptr)(self.lid))]

    def language(self, pcm, n):
        """(best of our packs, True when another language is clearly likelier)"""
        probs = (C.c_float * len(self.langs))()
        if self._predict(self.lid, pcm, n, 16000, 0, probs) != 0:
            return "en", False
        p = dict(zip(self.langs, probs))
        best = max(PACKS, key=lambda k: p.get(k, 0))
        return best, max(v for k, v in p.items() if k not in PACKS and k != "nospeech") >= OTHER_MIN

    def transcribe(self, path, lang):
        """(text, lang); an empty text means the clip is for Whisper, with lang as its hint (None: let it detect)"""
        if lang and lang not in PACKS:
            return "", lang
        raw = subprocess.run(["ffmpeg", "-v", "error", "-nostdin", "-i", path, "-f", "f32le", "-ac", "1", "-ar", "16000", "-"],
                             capture_output=True, check=True).stdout
        n = len(raw) // 4
        if not n:
            return "", lang
        pcm = (C.c_float * n).from_buffer_copy(raw, 0)
        if not lang:
            lang, other = self.language(pcm, n)
            if other:
                return "", None
        job = self._new(self.packs[lang], lang.encode(), 0, self.err, 512)
        if not job:
            raise RuntimeError(self.err.value.decode(errors="replace"))
        try:
            self._push(job, pcm, n)
            self._finish(job)
            words = []
            while (part := self._next(job)):
                words += [w["text"] for w in json.loads(part)]
        finally:
            self._free(job)
        return " ".join(words).strip(), lang


_whisper = None


def whisper():
    global _whisper
    if _whisper is None:
        from faster_whisper import WhisperModel
        _whisper = WhisperModel(os.environ.get("WHISPER_MODEL", "base"), device="cpu", compute_type="int8", cpu_threads=THREADS)
    return _whisper


def with_whisper(path, lang):
    segs, info = whisper().transcribe(path, language=lang, beam_size=1, vad_filter=True)
    return " ".join(s.text.strip() for s in segs).strip(), info.language


def load_tiny():
    if os.environ.get("STT_ENGINE") == "whisper" or not os.path.exists(os.path.join(TINY_DIR, "libtinyasr.so")):
        return None
    try:
        return Tiny(TINY_DIR)
    except Exception as e:
        print(f"tinyasr not usable, using whisper: {e}", file=sys.stderr, flush=True)
        return None


def main():
    tiny = load_tiny()
    if not tiny:
        whisper()
    print(json.dumps({"ready": True}), flush=True)
    for line in sys.stdin:
        try:
            job = json.loads(line)
        except ValueError:
            continue
        t = time.time()
        try:
            text, lang, engine = "", job.get("lang") or None, "tinyasr"
            if tiny:
                try:
                    text, lang = tiny.transcribe(job["path"], lang)
                except Exception as e:
                    print(f"tinyasr failed, using whisper: {e}", file=sys.stderr, flush=True)
            if not text:
                (text, lang), engine = with_whisper(job["path"], lang), "whisper"
            out = {"id": job.get("id"), "text": text, "lang": lang, "ms": int((time.time() - t) * 1000), "engine": engine}
        except Exception as e:  # a bad upload must not kill the worker
            out = {"id": job.get("id"), "error": str(e)[:300]}
        print(json.dumps(out), flush=True)


if __name__ == "__main__":
    main()
