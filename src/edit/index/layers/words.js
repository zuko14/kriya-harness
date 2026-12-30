// L2 Words: a word-level transcript, kept verbatim (ET-HR-08), from the Media
// Runtime's Whisper: mlx-whisper on Apple silicon, whisper.cpp on Windows, faster-whisper elsewhere (EX-04).
// The language is the person's setting, never detected (PERCEPTION §5). The model
// runs offline: weights come with the runtime, or the layer is unavailable.

import { existsSync } from "node:fs"
import { availableParallelism } from "node:os"
import { delimiter, join } from "node:path"

import { venvPython } from "../../runtime/setup.js"
import { decimalFlicks } from "./meta.js"

export const WORDS_VERSION = "l2-1"
export const MODEL = "whisper-large-v3-turbo"

// Prints one JSON line per word; times as fixed decimals, so no float crosses into Node. Every path (audio,
// model) arrives in argv, never inside this text, so a Windows path's backslashes are never Python escapes
const SCRIPT = `
import json, sys
audio, engine, model, language = sys.argv[1:5]
def say(text, start, end, p):
    print(json.dumps({"w": text, "s": f"{start:.3f}", "e": f"{end:.3f}", "p": round(float(p), 3)}), flush=True)
if engine == "mlx":
    import mlx_whisper
    result = mlx_whisper.transcribe(audio, path_or_hf_repo=model, language=language, word_timestamps=True, condition_on_previous_text=False)
    for segment in result["segments"]:
        for w in segment.get("words", []):
            say(w["word"], w["start"], w["end"], w.get("probability", 0))
else:
    from faster_whisper import WhisperModel
    segments, _ = WhisperModel(model).transcribe(audio, language=language, word_timestamps=True, condition_on_previous_text=False)
    for segment in segments:
        for w in segment.words or []:
            say(w.word, w.start, w.end, w.probability)
`

/** 16 kHz mono PCM for the recogniser, decoded by our FFmpeg, not the model's. */
export const speechArgs = (source, output) => ["-hide_banner", "-nostdin", "-loglevel", "error", "-protocol_whitelist", "file,pipe", "-i", source, "-vn", "-sn", "-dn", "-ac", "1", "-ar", "16000", "-c:a", "pcm_s16le", "-y", output]

/**
 * Where the runtime's recogniser is, or why there isn't one.
 * @param {{ dir: string } | null} runtime from activeRuntime()
 */
export function recogniser(runtime, platform = `${process.platform}-${process.arch}`, { system32 = join(process.env.SystemRoot ?? "C:\\Windows", "System32"), path = process.env.PATH ?? "", extraDirs } = {}) {
  if (!runtime) return { missing: "Speech-to-text needs the Media Runtime. Run kriya edit setup." }
  if (platform.startsWith("win32")) return windowsRecogniser(runtime, system32)
  if (platform === "darwin-x64") return intelMacRecogniser(runtime, path, extraDirs)
  const python = venvPython(join(runtime.dir, "python"), platform.split("-")[0])
  // Placed by hand into models/, or installed as the speech pack (EB-11)
  const model = [join(runtime.dir, "models", MODEL), join(runtime.dir, "packs", "pack-speech", MODEL)].find((dir) => existsSync(join(dir, "weights.safetensors"))) ?? join(runtime.dir, "models", MODEL)
  if (!existsSync(python)) return { missing: "The Media Runtime has no Python environment. Run kriya edit setup again." }
  if (!existsSync(model)) return { missing: "The speech model isn't installed with this Media Runtime yet." }
  return { command: python, python, model, engine: platform === "darwin-arm64" ? "mlx" : "faster" }
}

// EQ-23, decided by the owner (2026-12-09): Windows hears through whisper.cpp (MIT), the Media Runtime's
// `whisper-cpp` artifact, on the Visual C++ runtime already on the PC. Kriya ships none of Microsoft's DLLs
// (outside the licence table); without them speech is off, and says how to add them
export const WHISPER_CPP = "whisper.cpp"
// The Media Runtime artifact it comes in (an artifact id has no dot)
export const WHISPER_ARTIFACT = "whisper-cpp"
export const GGML_MODEL = "ggml-model.bin"
export const VC_RUNTIME = ["msvcp140.dll", "vcruntime140.dll", "vcruntime140_1.dll", "vcomp140.dll"]
export const VC_REDIST = "https://aka.ms/vs/17/release/vc_redist.x64.exe"

function windowsRecogniser(runtime, system32) {
  const command = join(runtime.dir, WHISPER_ARTIFACT, "Release", "whisper-cli.exe")
  if (!existsSync(command)) return { missing: "This Media Runtime has no speech-to-text for Windows yet. Everything else edits as usual; a newer runtime (kriya edit setup) adds it." }
  const absent = VC_RUNTIME.filter((dll) => !existsSync(join(system32, dll)))
  if (absent.length) return { missing: `Speech-to-text on Windows needs Microsoft's Visual C++ runtime, and this PC lacks ${absent.join(", ")}. Install Microsoft's Visual C++ Redistributable (x64): ${VC_REDIST}` }
  const model = [join(runtime.dir, "models", MODEL, GGML_MODEL), join(runtime.dir, "packs", "pack-speech", MODEL, GGML_MODEL)].find((file) => existsSync(file))
  if (!model) return { missing: "The speech model isn't installed with this Media Runtime yet. Run kriya edit setup --pack speech." }
  return { command, model, engine: WHISPER_CPP }
}

// An Intel Mac hears through whisper.cpp (MIT) as Windows does: MLX needs Apple silicon. Its whisper-cli is the
// person's own, from Homebrew (EDD-06 (c), like FFmpeg), confined like FFmpeg (engine/tool.js); the model is the speech pack's
export const INTEL_MAC_SPEECH_FIX = "brew install whisper-cpp"
function intelMacRecogniser(runtime, path, extraDirs = ["/usr/local/bin", "/opt/homebrew/bin"]) {
  const command = [...path.split(delimiter).filter(Boolean), ...extraDirs].map((dir) => join(dir, "whisper-cli")).find((file) => existsSync(file))
  if (!command) return { missing: `Speech-to-text on an Intel Mac needs whisper.cpp. Install it with: ${INTEL_MAC_SPEECH_FIX}` }
  const model = [join(runtime.dir, "models", MODEL, GGML_MODEL), join(runtime.dir, "packs", "pack-speech", MODEL, GGML_MODEL)].find((file) => existsSync(file))
  if (!model) return { missing: "The speech model isn't installed with this Media Runtime yet. Run kriya edit setup --pack speech." }
  return { command, model, engine: WHISPER_CPP }
}

// whisper-cli: a word a line (-ml 1 -sow), nothing but the lines (-np), no carried-over text (-mc 0, as
// condition_on_previous_text=False), no [BLANK_AUDIO]-style tokens (-sns); the language is the person's
export const transcribeArgs = ({ engine, model }, audio, language) =>
  engine === WHISPER_CPP
    ? ["-m", model, "-f", audio, "-l", language, "-ml", "1", "-sow", "-mc", "0", "-sns", "-np", "-t", String(Math.min(8, availableParallelism()))]
    : ["-I", "-c", SCRIPT, audio, engine, model, language]

// whisper.cpp's line: [hh:mm:ss.mmm --> hh:mm:ss.mmm]  word; to decimal seconds as text, so no float is made
const CPP_LINE = /^\[(\d+):(\d\d):(\d\d)\.(\d{3}) --> (\d+):(\d\d):(\d\d)\.(\d{3})\]\s?(.*)$/
const seconds = (h, m, s, ms) => `${Number(h) * 3600 + Number(m) * 60 + Number(s)}.${ms}`

/** The recogniser's lines → words, text kept exactly as heard; only the surrounding space goes. */
export function readWords(text) {
  const words = []
  for (const line of text.split("\n")) {
    if (!line.trim()) continue
    const cpp = CPP_LINE.exec(line.trimEnd())
    const { w, s, e, p } = cpp ? { w: cpp[9], s: seconds(...cpp.slice(1, 5)), e: seconds(...cpp.slice(5, 9)), p: null } : JSON.parse(line)
    const body = String(w).trim()
    if (!body) continue
    const start = decimalFlicks(s)
    words.push({ text: body, start, end: Math.max(start, decimalFlicks(e)), conf: typeof p === "number" ? p : null })
  }
  return words
}
