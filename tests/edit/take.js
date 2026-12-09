import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import { chmodSync, copyFileSync, existsSync, mkdirSync, renameSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { cscPath } from "../../src/edit/engine/windows.js"

import { heard, lengthOf } from "./script.js"

// A raw take and a stand-in recogniser, shared by the real-media tests of a reel.

/** The raw take: a moving test chart and a voice made of tone bursts, over a quiet room. */
export function rawTake(file) {
  const rate = 48_000
  const seconds = lengthOf()
  const pcm = Buffer.alloc(Math.ceil(seconds * rate) * 2)
  let seed = 7
  const noise = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648 - 0.5) * 0.004
  const words = heard()
  for (let i = 0, w = 0; i < pcm.length / 2; i++) {
    const t = i / rate
    while (w < words.length && t >= words[w].e) w++
    const voiced = w < words.length && t >= words[w].s
    const value = (voiced ? 0.35 * Math.sin(2 * Math.PI * 170 * t) * (0.6 + 0.4 * Math.sin(2 * Math.PI * 5 * t)) : 0) + noise()
    pcm.writeInt16LE(Math.round(Math.max(-1, Math.min(1, value)) * 32767), i * 2)
  }
  const raw = `${file}.pcm`
  writeFileSync(raw, pcm)
  execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", `testsrc2=s=640x360:r=30:d=${seconds.toFixed(3)}`, "-f", "s16le", "-ar", String(rate), "-ac", "1", "-i", raw, "-c:v", "libx264", "-crf", "18", "-g", "30", "-pix_fmt", "yuv420p", "-color_primaries", "bt709", "-color_trc", "bt709", "-colorspace", "bt709", "-c:a", "aac", "-b:a", "192k", "-shortest", "-y", file])
}

export function fakeRuntime(home) {
  installRecogniser(join(home, "media", "9.9.9"), heard().map((w) => [w.text, w.s.toFixed(3), w.e.toFixed(3)]))
  writeFileSync(join(home, "media", "current.json"), JSON.stringify({ current: "9.9.9", previous: null }))
}

/** A stand-in recogniser in runtime `dir` that hears `words` ([text, "s.sss", "e.eee"]), installed as the Media Runtime's own; `weights: false` leaves out the speech model. A manifest already there (a linked motion runtime's) is kept. */
export function installRecogniser(dir, words, { weights = true } = {}) {
  const manifest = (text) => existsSync(join(dir, "manifest.json")) || writeFileSync(join(dir, "manifest.json"), text)
  mkdirSync(dir, { recursive: true })
  if (weights) mkdirSync(join(dir, "models", "whisper-large-v3-turbo"), { recursive: true })
  if (process.platform === "win32") {
    // Windows hears through whisper.cpp (EQ-23): a stand-in whisper-cli.exe, built once by Windows' own C#
    // compiler, prints the lines kept beside it in whisper.cpp's own format, and runs confined as the real one does
    const clock = (s) => new Date(Math.round(Number(s) * 1000)).toISOString().slice(11, 23)
    const bin = join(dir, "whisper-cpp", "Release")
    mkdirSync(bin, { recursive: true })
    copyFileSync(standInExe(), join(bin, "whisper-cli.exe"))
    writeFileSync(join(bin, "heard.txt"), `${words.map(([w, s, e]) => `[${clock(s)} --> ${clock(e)}]  ${w}`).join("\n")}\n`)
    if (weights) writeFileSync(join(dir, "models", "whisper-large-v3-turbo", "ggml-model.bin"), "stand-in weights")
    manifest(JSON.stringify({ platforms: { "win32-x64": { artifacts: [] } } }))
  } else {
    mkdirSync(join(dir, "python", "bin"), { recursive: true })
    const python = join(dir, "python", "bin", "python")
    writeFileSync(python, `#!/bin/sh\ncat <<'EOF'\n${words.map(([w, s, e]) => JSON.stringify({ w: ` ${w}`, s, e, p: 0.95 })).join("\n")}\nEOF\n`)
    chmodSync(python, 0o755)
    manifest("{}")
  }
  writeFileSync(join(dir, ".complete"), "test")
}

// The Windows stand-in recogniser: prints heard.txt from its own folder, whatever it is asked
const STAND_IN = `class P{static void Main(){System.Console.Out.Write(System.IO.File.ReadAllText(System.IO.Path.Combine(System.AppDomain.CurrentDomain.BaseDirectory,"heard.txt")));}}`
function standInExe() {
  const exe = join(tmpdir(), `kriya-test-recogniser-${createHash("sha256").update(STAND_IN).digest("hex").slice(0, 12)}.exe`)
  if (existsSync(exe)) return exe
  const source = `${exe}.${process.pid}.cs`
  writeFileSync(source, STAND_IN)
  execFileSync(cscPath(), ["/nologo", "/target:exe", `/out:${exe}.${process.pid}.exe`, source], { stdio: "ignore", windowsHide: true })
  renameSync(`${exe}.${process.pid}.exe`, exe)
  return exe
}
