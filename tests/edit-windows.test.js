import assert from "node:assert/strict"
import { EventEmitter } from "node:events"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, win32 } from "node:path"
import { PassThrough } from "node:stream"
import { test } from "node:test"

import { appContainerArgs, confine } from "../src/edit/engine/confine.js"
import { ffmpegHome, motionEnv } from "../src/edit/engine/motion.js"
import { confined, graphScript } from "../src/edit/engine/tool.js"
import { buildRunner, confinedChromeEnv, filterFiles, judgeProbe, mediaGrants, powershellHelper, prepareRunner, runnerPath, runtimeChrome, selfTest, stampPath, verifiedRunner, whichExe } from "../src/edit/engine/windows.js"
import { ocrHelper } from "../src/edit/gates/copy.js"
import { escapeFilterValue, joinArgs } from "../src/edit/core/ffmpeg.js"
import { handoffManifest, toEdl, toFcpxml, toOtio } from "../src/edit/core/handoff.js"
import { apply } from "../src/edit/core/ops.js"
import { solve } from "../src/edit/core/solver.js"
import { faceHelper } from "../src/edit/index/layers/faces.js"
import { decimalFlicks } from "../src/edit/index/layers/meta.js"
import { readWords, recogniser, transcribeArgs } from "../src/edit/index/layers/words.js"
import { checkRuntime, hardwareTier, SUPPORTED, systemFor } from "../src/edit/runtime/doctor.js"
import { openManifest } from "../src/edit/runtime/manifest.js"
import { childEnv, unsafeEntry, unzipInto, venvPython } from "../src/edit/runtime/setup.js"
import { makeIndex, makeProject, ms } from "./edit/fixture.js"

// Windows x64 (EQ-11), simulated on any computer: every Windows branch of the Studio driven with a fake
// system (paths, processes, the runner's probe output). None of this proves the AppContainer on a real PC:
// src/edit/runtime/windows-sandbox.js and `kriya edit doctor` do that there, and CI's windows-smoke runs it.

const temp = (prefix) => mkdtempSync(join(tmpdir(), prefix))
const WIN_ENV = { PATH: "C:\\Windows\\system32;C:\\Users\\Asha Rao\\AppData\\Local\\Microsoft\\WinGet\\Links", SystemRoot: "C:\\Windows", USERPROFILE: "C:\\Users\\Asha Rao", LOCALAPPDATA: "C:\\Users\\Asha Rao\\AppData\\Local", TEMP: "C:\\Users\\Asha Rao\\AppData\\Local\\Temp", PATHEXT: ".COM;.EXE;.BAT;.CMD", OPENROUTER_API_KEY: "sk-secret", KRIYA_TOKEN: "t", GITHUB_TOKEN: "g" }

test("ES-23 on Windows: the child keeps the variables Windows needs and no secret", () => {
  const env = childEnv("C:\\Users\\Asha Rao\\.kriya", WIN_ENV, "win32")
  for (const key of ["PATH", "SystemRoot", "USERPROFILE", "LOCALAPPDATA", "TEMP", "PATHEXT"]) assert.equal(env[key], WIN_ENV[key], key)
  for (const key of ["OPENROUTER_API_KEY", "KRIYA_TOKEN", "GITHUB_TOKEN"]) assert.equal(env[key], undefined, key)
  assert.equal(childEnv("/h", WIN_ENV, "darwin").SystemRoot, undefined, "a Mac gets none of them")
  assert.equal(venvPython("C:\\rt\\python", "win32"), "C:\\rt\\python\\Scripts\\python.exe")
  assert.equal(venvPython("/rt/python", "darwin"), "/rt/python/bin/python")
})

test("zip-slip: an entry outside its folder is refused before anything unpacks, on Windows through Windows' own tar", async () => {
  for (const bad of ["../x", "a/../../x", "..\\x", "a\\..\\x", "/etc/x", "C:\\Windows\\x", "c:x", "\\\\server\\x"]) assert.equal(unsafeEntry(bad), true, bad)
  for (const good of ["chrome-headless-shell-win64/chrome-headless-shell.exe", "a/b..c/d", "fonts/Inter.ttf"]) assert.equal(unsafeEntry(good), false, good)
  const calls = []
  const run = (list) => async (command, args) => (calls.push([command, ...args]), args[0] === "-tf" ? list : "")
  await unzipInto("C:\\dl\\c.zip", "C:\\rt\\chrome", run("chrome/\r\nchrome/chrome.exe\r\n"), "win32")
  assert.deepEqual(calls.map((c) => c.slice(1)), [["-tf", "C:\\dl\\c.zip"], ["-xf", "C:\\dl\\c.zip", "-C", "C:\\rt\\chrome"]])
  assert.match(calls[0][0], /System32[\\/]tar\.exe$/, "bsdtar in System32 reads zip; Git's GNU tar on PATH doesn't")
  calls.length = 0
  await assert.rejects(unzipInto("C:\\dl\\c.zip", "C:\\rt", run("ok.txt\r\n..\\..\\evil.dll\r\n"), "win32"), /outside its folder/)
  assert.equal(calls.length, 1, "listed, never extracted")
})

test("the doctor on Windows: winget fixes, no uv, each GPU encoder tried on one frame, the tier not locked, the sandbox proved or editing is none", async () => {
  assert.ok(SUPPORTED.includes("win32-x64"))
  assert.deepEqual(systemFor("win32-x64").map((t) => t.id), ["ffmpeg"])
  assert.match(systemFor("win32-x64")[0].fix, /^winget install Gyan\.FFmpeg/)
  assert.deepEqual(systemFor("darwin-arm64").map((t) => t.id), ["ffmpeg", "uv"])
  assert.equal(hardwareTier({ memory: 32 * 2 ** 30, metal: false, encoders: ["h264_nvenc"] }), "standard")
  assert.equal(hardwareTier({ memory: 32 * 2 ** 30, metal: false, encoders: [], threads: 16 }), "standard")
  assert.equal(hardwareTier({ memory: 8 * 2 ** 30, metal: false, encoders: ["h264_nvenc"], threads: 16 }), "core")

  const home = temp("kwin-doc-")
  const tried = []
  const run = async (command, args) => {
    if (command === "system_profiler") throw new Error("no system_profiler on Windows")
    if (args[0] === "-version") return "ffmpeg version 7.1-full_build-www.gyan.dev\n"
    if (args.includes("-encoders")) return " V....D h264_nvenc NVIDIA\n V....D h264_qsv Intel\n V....D h264_amf AMD\n V....D hevc_nvenc NVIDIA\n"
    if (args.includes("-filters")) return " ... drawtext\n"
    if (args.includes("lavfi")) {
      const encoder = args[args.indexOf("-c:v") + 1]
      tried.push(encoder)
      if (encoder.endsWith("_nvenc")) return ""
      throw new Error("no device")
    }
    if (command === "uv") throw new Error("uv must not be asked on Windows")
    throw new Error(`unexpected ${command} ${args.join(" ")}`)
  }
  const lines = []
  const base = { home, platform: "win32-x64", run, free: () => 1e12, memory: 32 * 2 ** 30, cpu: "AMD Ryzen 9", threads: 16, cwd: home, say: (line) => lines.push(line) }
  const refused = await checkRuntime({ ...base, sandbox: async () => ({ missing: "Kriya's Windows sandbox failed its check on this PC: connect:127.0.0.1:5: allowed" }) })
  assert.deepEqual(tried.sort(), ["h264_amf", "h264_nvenc", "h264_qsv", "hevc_nvenc"])
  assert.deepEqual(refused.encoders.sort(), ["h264_nvenc", "hevc_nvenc"], "only the encoders that worked")
  assert.equal(refused.tier, "standard")
  assert.equal(refused.editing, "none", "no proved sandbox: FFmpeg would be refused, so the doctor says none")
  assert.ok(lines.some((l) => /^FAIL {2}Windows sandbox — .*connect/.test(l)))
  assert.ok(!lines.some((l) => /Metal/.test(l)), "no Metal note off a Mac")

  lines.length = 0
  let asked
  const proved = await checkRuntime({ ...base, sandbox: async (options) => ((asked = options), { path: "C:\\k\\runner.exe", chrome: false, loopback: true, chromeError: "code 121: refused" }) })
  assert.equal(asked.force, true, "proved again on every doctor run")
  assert.equal(proved.editing, "local")
  assert.ok(lines.some((l) => /^ok {4}Windows sandbox for FFmpeg/.test(l)))
  assert.ok(lines.some((l) => /motion layer stays off/.test(l) && /code 121: refused/.test(l)))
})

test("the runner is used only after this PC's self-test proved this exact source; a refused one stays refused until doctor", async () => {
  const binDir = temp("kwin-bin-")
  assert.equal(verifiedRunner(binDir), null, "nothing built")
  const runs = []
  const fakeCsc = async (command, args) => {
    runs.push([command, ...args])
    writeFileSync(args.find((a) => a.startsWith("/out:")).slice(5), "MZ")
  }
  const env = { SystemRoot: "C:\\Windows" }
  assert.match((await buildRunner(binDir, fakeCsc, { env, exists: () => false })).missing, /C# compiler/)
  const built = await buildRunner(binDir, fakeCsc, { env, exists: (p) => p.endsWith("csc.exe") || existsSync(p) })
  assert.equal(built.path, runnerPath(binDir))
  assert.match(runs[0][0], /Framework64[\\/]v4\.0\.30319[\\/]csc\.exe$/)
  assert.deepEqual(runs[0].slice(1, 5), ["/nologo", "/optimize+", "/target:exe", "/platform:x64"])
  assert.equal(verifiedRunner(binDir), null, "built is not proved")

  writeFileSync(stampPath(binDir), JSON.stringify({ runner: "appcontainer-runner-000000000000.exe", isolated: true, chrome: true }))
  assert.equal(verifiedRunner(binDir), null, "a stamp for another source proves nothing")
  writeFileSync(stampPath(binDir), JSON.stringify({ runner: runnerPath(binDir).split(/[\\/]/).at(-1), isolated: false, failures: ["read:x: allowed"] }))
  assert.equal(verifiedRunner(binDir), null)
  writeFileSync(stampPath(binDir), "{not json")
  assert.equal(verifiedRunner(binDir), null)

  const home = temp("kwin-home-")
  const failing = async ({ binDir: dir, runner }) => {
    const stamp = { runner: runner.split(/[\\/]/).at(-1), isolated: false, loopback: false, chrome: false, failures: ["connect:127.0.0.1:9: allowed, but it must be refused"] }
    writeFileSync(stampPath(dir), JSON.stringify(stamp))
    return stamp
  }
  const exists = (p) => p.endsWith("csc.exe") || existsSync(p)
  const first = await prepareRunner({ home, run: fakeCsc, test: failing, exists })
  assert.match(first.missing, /failed its check on this PC: connect/)
  let tested = 0
  const passing = async ({ binDir: dir, runner }) => {
    tested++
    const stamp = { runner: runner.split(/[\\/]/).at(-1), isolated: true, loopback: true, chrome: true, failures: [] }
    writeFileSync(stampPath(dir), JSON.stringify(stamp))
    return stamp
  }
  assert.match((await prepareRunner({ home, run: fakeCsc, test: passing, exists })).missing, /failed its check/, "the Host doesn't retest a refusal by itself")
  assert.equal(tested, 0)
  const forced = await prepareRunner({ home, run: fakeCsc, test: passing, exists, force: true })
  assert.equal(tested, 1)
  assert.equal(forced.chrome, true)
  assert.equal((await prepareRunner({ home, run: fakeCsc, test: passing, exists })).fresh, false, "proved once: no retest at each start")
})

// A fake Windows: the runner's probe answers each step as the AppContainer is configured to
function fakeWindows({ leak = null, survive = false, chrome = true } = {}) {
  const calls = []
  const spawn = (command, args, options) => {
    calls.push({ command, args, env: options.env })
    const child = new EventEmitter()
    child.stdout = new PassThrough()
    child.stderr = new PassThrough()
    child.kill = () => setImmediate(() => child.emit("close", 1))
    const split = args.indexOf("--")
    const rest = args.slice(split + 1)
    setImmediate(() => {
      if (rest[1] === "--probe" && rest[2]?.startsWith("sleep:")) return child.stdout.write("pid\t4242\n")
      if (rest[1] === "--probe") {
        const grants = { read: [], write: [] }
        for (let i = 0; i < split; i += 2) grants[args[i].slice(2)]?.push(args[i + 1])
        const lines = ["pid\t77"]
        for (const step of rest.slice(2)) {
          const [kind, ...parts] = step.split(":")
          const target = parts.join(":")
          const under = (list) => list.some((dir) => target === dir || target.startsWith(`${dir}/`) || target.startsWith(`${dir}\\`))
          const allowed = kind === "loopback" || (kind === "read" && under([...grants.read, ...grants.write])) || (kind === "write" && under(grants.write)) || (leak && step.startsWith(leak))
          lines.push(allowed ? `${step}\tok` : `${step}\tdenied\tAccess is denied`)
        }
        child.stdout.end(`${lines.join("\n")}\n`)
        return child.emit("close", 0)
      }
      child.stdout.end(chrome ? "<html><body><p>kriya-confined</p></body></html>" : "")
      child.emit("close", 0)
    })
    return child
  }
  return { spawn, calls, alive: (pid) => survive && pid === 4242 }
}

test("the self-test: isolated only when every step holds, the job kills the child, Chrome inside with its own folders", async () => {
  const binDir = join(temp("kwin-st-"), "bin")
  mkdirSync(binDir)
  const runner = runnerPath(binDir)
  const good = fakeWindows()
  const stamp = await selfTest({ binDir, runner, chrome: "C:\\rt\\chrome\\chrome-headless-shell.exe", spawn: good.spawn, alive: good.alive, wait: async () => {} })
  assert.deepEqual(stamp.failures, [])
  assert.equal(stamp.isolated, true)
  assert.equal(stamp.chrome, true)
  assert.equal(stamp.chromeError, undefined)
  assert.equal(stamp.loopback, true)
  assert.deepEqual(JSON.parse(readFileSync(stampPath(binDir), "utf8")).runner, runner.split(/[\\/]/).at(-1))
  const probe = good.calls[0]
  assert.equal(probe.args[probe.args.indexOf("--network") + 1], "none", "FFmpeg's grant: no network at all")
  const chromeCall = good.calls.at(-1)
  assert.equal(chromeCall.args[chromeCall.args.indexOf("--network") + 1], "loopback", "Chrome: loopback only, for HyperFrames")
  assert.ok(chromeCall.env.USERPROFILE.endsWith("chrome") && chromeCall.env.LOCALAPPDATA.endsWith("local") && chromeCall.env.TEMP.endsWith("tmp"))

  const leaky = fakeWindows({ leak: "connect:127.0.0.1:" })
  const leaked = await selfTest({ binDir, runner, spawn: leaky.spawn, alive: leaky.alive, wait: async () => {} })
  assert.equal(leaked.isolated, false)
  assert.match(leaked.failures.join(), /connect:127\.0\.0\.1:\d+: allowed, but it must be refused/)
  assert.equal(verifiedRunner(binDir), null, "a leak leaves nothing usable")

  const orphan = fakeWindows({ survive: true })
  const survived = await selfTest({ binDir, runner, chrome: "C:\\c.exe", spawn: orphan.spawn, alive: orphan.alive, wait: async () => {} })
  assert.match(survived.failures.join(), /didn't end the confined child \(pid 4242\)/)
  assert.equal(survived.chrome, false, "Chrome isn't tried once isolation failed")

  const noChrome = fakeWindows({ chrome: false })
  const chromeFailed = await selfTest({ binDir, runner, chrome: "C:\\c.exe", spawn: noChrome.spawn, alive: noChrome.alive, wait: async () => {} })
  assert.equal(chromeFailed.isolated, true)
  assert.equal(chromeFailed.chrome, false)
  assert.equal(chromeFailed.chromeError, "code 0")
  writeFileSync(runner, "MZ")
  assert.equal(verifiedRunner(binDir)?.chromeError, "code 0")

  assert.deepEqual(judgeProbe("pid\t9\r\nread:a\tok\r\n", { "read:a": true, "write:b": false }).wrong, ["write:b: no answer"])
})

test("FFmpeg on Windows: only through the proved runner, no network, its inputs one by one, never open (ES-05)", () => {
  const exe = "C:\\Users\\Asha Rao\\AppData\\Local\\Microsoft\\WinGet\\Packages\\Gyan.FFmpeg\\bin\\ffmpeg.exe"
  const args = ["-i", "C:\\Users\\Asha Rao\\Videos\\take 1.mov", "-y", "C:\\Users\\Asha Rao\\.kriya\\edit\\cache\\seg 1.mp4"]
  assert.deepEqual(mediaGrants("ffmpeg", exe, args), {
    read: ["C:\\Users\\Asha Rao\\AppData\\Local\\Microsoft\\WinGet\\Packages\\Gyan.FFmpeg\\bin", "C:\\Users\\Asha Rao\\Videos\\take 1.mov"],
    write: ["C:\\Users\\Asha Rao\\.kriya\\edit\\cache"],
  })
  assert.deepEqual(mediaGrants("ffprobe", exe, ["-v", "error", "C:\\v\\a.mov"]).write, [], "FFprobe only reads")
  assert.deepEqual(mediaGrants("ffmpeg", exe, ["-i", "C:\\v\\a.mov", "C:\\cache\\frames\\%06d.png"]).write, ["C:\\cache\\frames"])
  // A LUT inside the filtergraph (colour match, LUT effect, HDR tone-map): that .cube alone, unescaped from both levels
  const cube = "C:\\Users\\Asha Rao\\.kriya\\edit\\cache\\lut\\it's [pq]:1.cube"
  const graph = `[0:v]trim=duration=2,setpts=PTS-STARTPTS,lut3d=file=${escapeFilterValue(cube)},scale=w=1920:h=1080[v0]`
  assert.deepEqual(filterFiles(graph), [cube])
  assert.ok(mediaGrants("ffmpeg", exe, ["-i", "C:\\v\\a.mov", "-filter_complex", graph, "-y", "C:\\out\\b.mp4"]).read.includes(cube))
  assert.ok(mediaGrants("ffmpeg", exe, ["-i", "C:\\v\\a.mov", "-vf", `lut3d=file=${escapeFilterValue(cube)}`, "-y", "C:\\out\\b.mp4"]).read.includes(cube))
  assert.deepEqual(filterFiles("scale=w=1920:h=1080,format=yuv420p"), [], "no lut3d, nothing granted")
  // Words in a caption that look like a lut3d are text to FFmpeg, so they are granted nothing (escaped, or quoted)
  const words = "hi,lut3d=file=C:\\Users\\Asha Rao\\secret.txt;[x]lut3d=file=C:\\k.cube"
  assert.deepEqual(filterFiles(`[0:v]drawtext=text=${escapeFilterValue(words)}:x=10[v];[v]scale=w=640:h=360`), [])
  assert.deepEqual(filterFiles("drawtext=text='a,lut3d=file=C\\:/s.txt':x=1"), [])
  // A label is read as FFmpeg reads it: an escaped or quoted "]" doesn't end it, and one never closed grants nothing after
  assert.deepEqual(filterFiles("[a\\],lut3d=file=C\\:/s.txt]scale=w=2:h=2"), [])
  assert.deepEqual(filterFiles("[a'],lut3d=file=C\\:/s.txt']scale=w=2:h=2"), [])
  assert.deepEqual(filterFiles("[a,lut3d=file=C\\:/s.txt"), [])
  assert.ok(!mediaGrants("ffmpeg", exe, ["-i", "C:\\v\\a.mov", "-vf", `drawtext=text=${escapeFilterValue(words)}`, "-y", "C:\\out\\b.mp4"]).read.some((p) => /secret|k\.cube/.test(p)))
  // Several filters and labels: each lut3d found, nothing else
  assert.deepEqual(filterFiles(`[0:v] scale=w=640:h=360 , lut3d=file=${escapeFilterValue("C:\\a b\\one.cube")} [a];[a]lut3d=interp=tetrahedral:file=${escapeFilterValue("C:\\two.cube")}[out]`), ["C:\\a b\\one.cube", "C:\\two.cube"])
  // A concat list: each segment it names beside it, never the folder; a line naming anything else is refused
  const list = "C:\\k\\edit\\cache\\segments\\ab.ffconcat"
  const lines = "ffconcat version 1.0\nfile 'a1.mp4'\nfile 'b2.mp4'\nfile '..\\..\\secret.txt'\nfile 'C:\\Users\\x.mov'\n"
  const joined = mediaGrants("ffmpeg", exe, joinArgs({ list, audio: "C:\\k\\edit\\cache\\audio\\s.m4a", output: "C:\\k\\edit\\cache\\out\\j.mp4" }), { readList: () => lines })
  assert.deepEqual(joined.read, [win32.dirname(exe), list, "C:\\k\\edit\\cache\\segments\\a1.mp4", "C:\\k\\edit\\cache\\segments\\b2.mp4", "C:\\k\\edit\\cache\\audio\\s.m4a"])
  assert.ok(!joined.read.includes("C:\\k\\edit\\cache\\segments"), "never the list's folder")
  // Only a list read as concat: an ordinary input names no other files
  assert.deepEqual(mediaGrants("ffmpeg", exe, ["-i", list, "-y", "C:\\out\\b.mp4"], { readList: () => lines }).read, [win32.dirname(exe), list])

  assert.throws(() => confined("ffmpeg", args, { platform: "win32", runner: () => null }), (e) => e.reason === "no_confinement" && /kriya edit doctor/.test(e.message))
  const [file, argv] = confined("ffmpeg", args, { platform: "win32", runner: () => ({ path: "C:\\k\\runner.exe" }), which: () => exe })
  assert.equal(file, "C:\\k\\runner.exe")
  assert.equal(argv[argv.indexOf("--network") + 1], "none")
  assert.deepEqual(argv.slice(argv.indexOf("--") + 1), [exe, ...args], "each argument its own argv entry: spaces need no quoting here")
  assert.throws(() => confined("ffmpeg", [], { platform: "win32", runner: () => ({ path: "C:\\k\\r.exe" }), which: () => null }), (e) => e.reason === "missing_tool")

  const links = "C:\\Users\\Asha Rao\\AppData\\Local\\Microsoft\\WinGet\\Links"
  assert.equal(whichExe("ffmpeg", WIN_ENV, (p) => p === `${links}\\ffmpeg.exe`, () => exe), exe, "a WinGet link resolves to its real file")
  assert.equal(whichExe("ffmpeg", WIN_ENV, () => false), null)
  assert.deepEqual(ffmpegHome("win32", () => exe), ["C:\\Users\\Asha Rao\\AppData\\Local\\Microsoft\\WinGet\\Packages\\Gyan.FFmpeg\\bin"])
  assert.deepEqual(ffmpegHome("win32", () => null), [])
})

test("Chrome on Windows: the runner from a spec file, its folders inside the work folder, paths with spaces and quotes", () => {
  assert.deepEqual(appContainerArgs({ read: ["C:\\Program Files\\rt", "C:\\Program Files\\rt"], write: ["C:\\Users\\A B\\work"] }), ["--read", "C:\\Program Files\\rt", "--write", "C:\\Users\\A B\\work", "--network", "loopback", "--"])
  const wrapped = confine("C:\\rt\\chrome.exe", ["--headless"], { read: ["C:\\rt"], write: ["C:\\w"] }, { kind: "appcontainer", path: "C:\\k\\runner.exe" })
  assert.equal(wrapped.command, "C:\\k\\runner.exe")
  const work = temp("kwin-motion-")
  const env = motionEnv(work, { chrome: "C:\\rt\\chrome.exe" }, WIN_ENV, "win32")
  for (const key of ["USERPROFILE", "LOCALAPPDATA", "APPDATA", "TEMP", "TMP", "HOME"]) assert.ok(env[key].startsWith(work), key)
  assert.equal(env.SystemRoot, "C:\\Windows")
  assert.equal(env.OPENROUTER_API_KEY, undefined)
  assert.ok(existsSync(join(work, "local")) && existsSync(join(work, "roaming")))
  assert.equal(confinedChromeEnv(work, WIN_ENV).PATHEXT, WIN_ENV.PATHEXT)
  assert.equal(runtimeChrome({ dir: "C:\\rt", manifest: { platforms: { "win32-x64": { artifacts: [{ id: "chrome-headless-shell", entry: "c\\c.exe" }] } } } }, "win32-x64", () => true), join("C:\\rt", "chrome-headless-shell", "c\\c.exe"))
  assert.equal(runtimeChrome(null), null)
})

test("EQ-17 on Windows: OCR and faces through Windows' own readers, asked once per script version; missing ones say so", async () => {
  const binDir = temp("kwin-ps-")
  const asked = []
  const run = (answer) => async (command, args) => (asked.push([command, ...args]), JSON.stringify(answer))
  const exists = () => true
  const english = await powershellHelper(join(import.meta.dirname, "..", "src", "edit", "gates", "text.ps1"), binDir, run({ "en-US": true, "hi-IN": false }), { env: WIN_ENV, exists, missing: "x" })
  assert.match(english.path, /WindowsPowerShell[\\/]v1\.0[\\/]powershell\.exe$/)
  assert.deepEqual(english.args.slice(0, 6), ["-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File"])
  assert.equal(asked.at(-1).at(-1), "-Check")
  const again = await powershellHelper(join(import.meta.dirname, "..", "src", "edit", "gates", "text.ps1"), binDir, run({ "en-US": false }), { env: WIN_ENV, exists, missing: "x" })
  assert.deepEqual(again.check, { "en-US": true, "hi-IN": false }, "kept, not asked again")
  assert.equal(asked.length, 1)

  const bin2 = temp("kwin-ocr-")
  const latin = await ocrHelper(bin2, run({ "en-US": true, "hi-IN": false }), "win32")
  if (latin.missing) assert.match(latin.missing, /PowerShell/, "only where PowerShell isn't at Windows' path (this computer)")
  else assert.deepEqual(latin.reads, ["latin"])
  const faces = await faceHelper(temp("kwin-faces-"), run({ faces: false }), "win32")
  assert.ok(faces.missing)
})

test("speech on Windows (EQ-23): whisper.cpp on the PC's Visual C++ runtime, each lack said plainly; confined, granted its two files", () => {
  const rt = temp("kwin-speech-")
  const sys = temp("kwin-sys32-")
  const runtime = { dir: rt, manifest: { platforms: { "win32-x64": { artifacts: [] } } } }
  const hear = () => recogniser(runtime, "win32-x64", { system32: sys })
  assert.match(hear().missing, /no speech-to-text for Windows yet/, "a runtime without the engine (2026.11.3)")
  const cli = join(rt, "whisper-cpp", "Release", "whisper-cli.exe")
  mkdirSync(join(rt, "whisper-cpp", "Release"), { recursive: true })
  writeFileSync(cli, "")
  writeFileSync(join(sys, "msvcp140.dll"), "")
  writeFileSync(join(sys, "vcruntime140.dll"), "")
  assert.match(hear().missing, /lacks vcruntime140_1\.dll, vcomp140\.dll\. Install Microsoft's Visual C\+\+ Redistributable \(x64\): https:\/\/aka\.ms\/vs\/17\/release\/vc_redist\.x64\.exe$/)
  writeFileSync(join(sys, "vcruntime140_1.dll"), "")
  writeFileSync(join(sys, "vcomp140.dll"), "")
  assert.match(hear().missing, /speech model isn't installed/)
  const model = join(rt, "packs", "pack-speech", "whisper-large-v3-turbo", "ggml-model.bin")
  mkdirSync(join(model, ".."), { recursive: true })
  writeFileSync(model, "")
  const engine = hear()
  assert.deepEqual(engine, { command: cli, model, engine: "whisper.cpp" })
  const audio = "C:\\Users\\Asha Rao\\cache\\speech\\a b.wav"
  const args = transcribeArgs(engine, audio, "hi")
  assert.deepEqual(args.slice(0, 12), ["-m", model, "-f", audio, "-l", "hi", "-ml", "1", "-sow", "-mc", "0", "-sns"])
  // Confined as FFmpeg is: its own folder (DLLs), the model and the audio, read; nothing written
  const grants = mediaGrants("whisper-cli", "C:\\rt\\whisper.cpp\\Release\\whisper-cli.exe", ["-m", "C:\\rt\\m.bin", "-f", audio, "-l", "en", "-t", "8"])
  assert.deepEqual(grants, { read: ["C:\\rt\\whisper.cpp\\Release", "C:\\rt\\m.bin", audio], write: [] })
  const [file, argv] = confined("C:\\rt\\whisper.cpp\\Release\\whisper-cli.exe", ["-m", "C:\\rt\\m.bin"], { platform: "win32", runner: () => ({ path: "C:\\k\\runner.exe" }) })
  assert.equal(file, "C:\\k\\runner.exe")
  assert.ok(argv.includes("none") && argv.includes("C:\\rt\\whisper.cpp\\Release\\whisper-cli.exe"), "no network")
  assert.throws(() => confined("C:\\rt\\whisper.cpp\\Release\\whisper-cli.exe", [], { platform: "win32", runner: () => null }), /hasn't passed its check/, "never open")
  // The Mac and Linux engines still take their paths in argv only
  const python = transcribeArgs({ engine: "faster", model: "C:\\rt\\models\\whisper" }, "C:\\Users\\Asha Rao\\a b.wav", "en")
  assert.ok(python.includes("C:\\Users\\Asha Rao\\a b.wav") && python.includes("C:\\rt\\models\\whisper"))
  assert.doesNotMatch(python[1] ?? "", /Asha Rao/, "never inside the Python text")
})

test("whisper.cpp's lines read as words, to the flick, with no float: verbatim text, hours past one, Devanagari", () => {
  const words = readWords(["[00:00:01.230 --> 00:00:01.560]   Pricing", "[00:00:01.560 --> 00:00:02.000]  isn't", "", "[01:02:03.004 --> 01:02:03.500]  नमस्ते", "[00:00:05.000 --> 00:00:05.000]   "].join("\r\n"))
  assert.deepEqual(words.map((w) => [w.text, w.start, w.end, w.conf]), [
    ["Pricing", decimalFlicks("1.230"), decimalFlicks("1.560"), null],
    ["isn't", decimalFlicks("1.560"), decimalFlicks("2.000"), null],
    ["नमस्ते", decimalFlicks("3723.004"), decimalFlicks("3723.500"), null],
  ])
  // The Python engines' JSON lines read as before
  assert.deepEqual(readWords('{"w":" hi","s":"0.100","e":"0.300","p":0.9}').map((w) => [w.text, w.conf]), [["hi", 0.9]])
})

test("handoff from Windows paths with spaces: relative media paths, no drive letter or backslash in any file", () => {
  const index = makeIndex()
  const w = (n, edge = "start") => ({ word: `a1:w${n}`, edge })
  const project = makeProject()
  const where = { a1: "C:\\Users\\Asha Rao\\Videos\\take 1.mov", a2: "D:\\b roll\\take 1.mov", m1: "C:\\Users\\Asha Rao\\Music\\song & more.wav" }
  for (const asset of project.assets) if (where[asset.id]) asset.path = where[asset.id]
  const { project: edited, diagnostics } = apply(project, [{ op: "keep_range", asset: "a1", from: w(0), to: w(14, "end") }, { op: "place_broll", asset: "a2", at: w(5), duration: ms(1500) }, { op: "set_music", asset: "m1" }], { index, author: "agent" })
  assert.deepEqual(diagnostics, [])
  const timeline = solve(edited, index)
  const manifest = handoffManifest(edited, timeline)
  assert.deepEqual(manifest.map((m) => m.path).sort(), ["media/a1-take 1.mov", "media/a2-take 1.mov", "media/song & more.wav"])
  const fcpxml = toFcpxml(edited, timeline).text
  const edl = [toEdl(edited, timeline)].map((out) => out.text ?? out)[0]
  for (const text of [JSON.stringify(manifest), toOtio(edited, timeline), fcpxml, edl]) {
    assert.equal(typeof text, "string")
    assert.doesNotMatch(text, /[A-Z]:\\|Asha Rao/, "no absolute Windows path leaves the computer in a handoff")
  }
  assert.match(fcpxml, /src="media\/a1-take%201\.mov"/)
  assert.match(fcpxml, /song%20&amp;%20more\.wav/)
  assert.match(edl, /FROM CLIP NAME: take 1\.mov/)
})

test("the 2026.11.3 manifest shape: a platform without Python opens, and install never asks for uv there", async () => {
  const { generateKeyPairSync, sign } = await import("node:crypto")
  const sorted = (v) => (Array.isArray(v) ? v.map(sorted) : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, x]) => [k, sorted(x)])) : v)
  const data = { schema: 1, version: "2026.11.3", platforms: { "win32-x64": { system: [{ id: "ffmpeg", tools: ["ffmpeg", "ffprobe"], minVersion: "6.0", fix: "winget install Gyan.FFmpeg" }], artifacts: [], packs: {} } } }
  const text = JSON.stringify(sorted(data))
  const { publicKey, privateKey } = generateKeyPairSync("ed25519")
  const opened = openManifest({ manifest: text, signature: sign(null, Buffer.from(text), privateKey).toString("base64") }, [publicKey.export({ type: "spki", format: "der" }).toString("base64")])
  assert.equal(opened.data.platforms["win32-x64"].python, undefined)
})

test("a filtergraph too long for Windows' command line goes in a file FFmpeg reads, granted by itself", () => {
  const short = ["-i", "C:\\v\\a.mov", "-filter_complex", "[0:v]scale=64:36[v]", "-map", "[v]", "C:\\out\\a.mp4"]
  assert.equal(graphScript("ffmpeg", short, "win32"), null, "a short graph stays on the command line")
  const graph = `[0:v]lut3d=file=${escapeFilterValue("C:\\luts\\look.cube")}[v];[v]drawtext=text='a,lut3d=file=C\\:/Users/secret.txt'${",null".repeat(6000)}[out]`
  const long = ["-i", "C:\\v\\a.mov", "-filter_complex", graph, "-map", "[out]", "C:\\out\\a.mp4"]
  assert.equal(graphScript("ffmpeg", long, "darwin"), null, "only Windows has the limit")
  assert.equal(graphScript("ffprobe", long, "win32"), null)
  const script = graphScript("ffmpeg", long, "win32")
  try {
    const file = script.args[script.args.indexOf("-/filter_complex") + 1]
    assert.equal(readFileSync(file, "utf8"), graph)
    assert.ok(!script.args.includes(graph) && !script.args.includes("-filter_complex"))
    assert.ok(script.args.join(" ").length < 1000)
    const grants = mediaGrants("ffmpeg", "C:\\rt\\ffmpeg\\bin\\ffmpeg.exe", ["-i", "C:\\v\\a.mov", "-/filter_complex", "C:\\t\\graph.txt", "C:\\out\\a.mp4"], { readList: () => graph })
    assert.deepEqual(grants.read.sort(), ["C:\\luts\\look.cube", "C:\\rt\\ffmpeg\\bin", "C:\\t\\graph.txt", "C:\\v\\a.mov"].sort(), "the script, its LUT and the input; never the caption's text")
    assert.deepEqual(grants.write, ["C:\\out"], "the script isn't taken for an output")
  } finally {
    rmSync(script.dir, { recursive: true, force: true })
  }
})
