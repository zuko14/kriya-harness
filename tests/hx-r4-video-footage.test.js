import assert from "node:assert/strict"
import { existsSync, linkSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, symlinkSync, utimesSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"

import { wallAround } from "../src/never-send.js"
import { safeRealpath } from "../src/skill-switches.js"
import { about, changedSince, cleanName, footageDir, harms, inside, look, mayReceive, mediaPath, mediaResponse, readiness, readProbe, receive, scan, stamp, strays, takeIn } from "../src/video-footage.js"
import { VideoError } from "../src/video-store.js"

// H4-42g to m (Harness 4.x Video): footage is read and never written.

const windows = process.platform === "win32"
function shoot(files = {}) {
  const dir = safeRealpath(mkdtempSync(join(tmpdir(), "kriya-shoot-")))
  for (const [name, text] of Object.entries({ "footage/clip.mp4": "CLIP", "footage/day 2/b.mov": "B", "stray.wav": "S", "work/cut.mp4": "W", "renders/out.mp4": "R", "notes.txt": "n", ...files })) {
    mkdirSync(join(dir, name, ".."), { recursive: true })
    writeFileSync(join(dir, name), text)
  }
  return dir
}
const originals = (dir) => [...strays(dir), ...footageDir(dir)]
const stream = (...chunks) => new Blob(chunks).stream()

test("H4-42g: footage is the media outside the folders for made things; a hidden file and a plugin folder are neither", () => {
  const dir = shoot({ ".hidden.mp4": "x", "node_modules/a/b.mp4": "x", "kriya-media/gen.png": "x", "footage/work/x.mp4": "x" })
  const s = scan(dir)
  assert.deepEqual(s.footage.map((f) => f.file).sort(), ["footage/clip.mp4", "footage/day 2/b.mov", "footage/work/x.mp4", "stray.wav"])
  assert.deepEqual(s.made.map((f) => f.file).sort(), ["kriya-media/gen.png", "renders/out.mp4", "work/cut.mp4"])
  assert.equal(mediaPath(dir, "footage/clip.mp4").type, "video/mp4")
  for (const bad of ["../x.mp4", "notes.txt", "/etc/passwd", ".hidden.mp4", "footage/../../x.mp4", ""]) assert.throws(() => mediaPath(dir, bad), VideoError, bad)
})

test("H4-42g: the player gets the part it asks for, and never past the end", async () => {
  const dir = shoot({ "footage/clip.mp4": "0123456789" })
  const get = (range) => mediaResponse(mediaPath(dir, "footage/clip.mp4"), range)
  assert.equal(await get(null).text(), "0123456789")
  for (const [range, said, at] of [["bytes=2-4", "234", "bytes 2-4/10"], ["bytes=7-", "789", "bytes 7-9/10"], ["bytes=-2", "89", "bytes 8-9/10"], ["bytes=5-99", "56789", "bytes 5-9/10"]]) {
    const r = get(range)
    assert.deepEqual([r.status, await r.text(), r.headers.get("content-range"), r.headers.get("x-content-type-options")], [206, said, at, "nosniff"])
  }
  assert.equal(get("bytes=10-").status, 416)
})

test("H4-42h: ffprobe's answer in the page's words; without ffprobe, or without an answer, it says so and nothing is made up", async () => {
  const info = readProbe({ format: { duration: "12.5" }, streams: [{ codec_type: "video", codec_name: "h264", width: 1920, height: 1080, avg_frame_rate: "30000/1001", side_data_list: [{ rotation: -90 }] }, { codec_type: "audio", codec_name: "aac", channels: 2, sample_rate: "48000" }] })
  assert.deepEqual(info, { seconds: 12.5, width: 1080, height: 1920, fps: 29.97, codec: "h264", audio: "aac", channels: 2, hz: 48000 })
  assert.deepEqual(readProbe({}), {})
  assert.deepEqual(readProbe({ streams: [{ codec_type: "audio", codec_name: "mp3" }, { codec_type: "video", codec_name: "mjpeg", width: 10, disposition: { attached_pic: 1 } }] }), { audio: "mp3" }, "a cover isn't a picture track")
  const dir = shoot()
  const none = await look(dir, { env: { PATH: dir } })
  assert.ok(none.footage.every((f) => f.unread === "none" && f.seconds === undefined))
  // A stand-in by that name, so the call itself can be read
  const bin = shoot()
  const tool = join(bin, windows ? "ffprobe.exe" : "ffprobe")
  writeFileSync(tool, "", { mode: 0o755 })
  const calls = []
  const env = { PATH: bin, HOME: "/h", OPENAI_API_KEY: "secret", KRIYA_DEVICE_TOKEN: "secret" }
  const run = (path, args, options, done) => (calls.push({ path, args, options }), setImmediate(done, null, JSON.stringify({ format: { duration: "3" } })))
  assert.deepEqual(await about(join(dir, "footage", "clip.mp4"), { env, run }), { state: "ready", info: { seconds: 3 } })
  await about(join(dir, "footage", "clip.mp4"), { env, run })
  assert.equal(calls.length, 1, "asked once per version of a file")
  assert.ok(calls[0].args.join(" ").includes("-protocol_whitelist file"), "a playlist can't make it call an address")
  assert.doesNotMatch(JSON.stringify(calls[0].options.env), /secret/)
  assert.ok(calls[0].options.timeout > 0)
  assert.deepEqual(await about(join(dir, "stray.wav"), { env, run: (a, b, c, done) => setImmediate(done, new Error("no")) }), { state: "unread" })
  // Windows: Node throws at once for a .cmd shim or a damaged .exe; a file can go between the list and the question
  const thrown = () => { throw Object.assign(new Error("spawn EINVAL"), { code: "EINVAL" }) }
  assert.deepEqual(await about(join(dir, "work", "cut.mp4"), { env, run: thrown }), { state: "unread" })
  assert.deepEqual(await about(join(dir, "gone.mp4"), { env, run }), { state: "unread" })
  assert.deepEqual(await about(join(dir, "renders", "out.mp4"), { env, run }), { state: "ready", info: { seconds: 3 } }, "and the next one is asked")
})

test("H4-42i: a dropped file gets a free name, replaces nothing, and leaves nothing behind when it breaks off", async () => {
  const dir = shoot()
  assert.deepEqual(await receive(dir, "clip.mp4", stream("NEW"), { size: 3 }), { file: "footage/clip 2.mp4", size: 3 })
  assert.equal(readFileSync(join(dir, "footage", "clip.mp4"), "utf8"), "CLIP")
  await assert.rejects(receive(dir, "short.mp4", stream("NEW"), { size: 9 }), /didn't arrive whole/)
  await assert.rejects(receive(dir, "empty.mp4", stream(), {}), /empty/)
  const broken = async function* () {
    yield Buffer.from("half")
    throw new Error("gone")
  }
  await assert.rejects(receive(dir, "broken.mp4", broken(), {}), /gone/)
  await assert.rejects(receive(dir, "big.mp4", stream("x"), { size: 1e18 }), /room/)
  await assert.rejects(receive(dir, "script.sh", stream("x")), VideoError)
  // The page asks first, so a refusal is said before any of the file is sent
  assert.throws(() => mayReceive(dir, "notes.txt", 4), /isn't a video/)
  assert.throws(() => mayReceive(dir, "clip.mp4", 0), /empty/)
  assert.throws(() => mayReceive(dir, "clip.mp4", 1e18), /room/)
  assert.equal(mayReceive(dir, "clip.mp4", 3).safe, "clip.mp4")
  assert.deepEqual(readdirSync(join(dir, "footage")).sort(), ["clip 2.mp4", "clip.mp4", "day 2"])
  for (const [given, clean] of [["../../x.mp4", "x.mp4"], ["C:\\a\\b.mov", "b.mov"], ["con.mp4", "_con.mp4"], ["a:b?.wav", "ab.wav"], [".mp4", undefined], ["x.exe", undefined], ["..", undefined]]) assert.equal(cleanName(given), clean, given)
  const from = join(shoot(), "stray.wav")
  assert.equal(takeIn(dir, from).file, "footage/stray.wav")
  assert.equal(takeIn(dir, from).file, "footage/stray 2.wav")
  if (!windows) {
    const out = shoot()
    const linked = safeRealpath(mkdtempSync(join(tmpdir(), "kriya-linked-")))
    symlinkSync(join(out, "footage"), join(linked, "footage"))
    await assert.rejects(receive(linked, "a.mp4", stream("x")), /link to another place/)
    assert.deepEqual(readdirSync(join(out, "footage")).sort(), ["clip.mp4", "day 2"])
  }
})

test("H4-42j: the tools' line says what is there, and gives a command only for what isn't", async () => {
  const look = async () => ({ ffmpeg: { state: "ready", version: "7.1" }, ffprobe: { state: "missing" }, whisper: { state: "missing" }, node: { state: "ready", version: "24.9.0" }, manim: { state: "broken" } })
  for (const platform of ["darwin", "linux", "win32"]) {
    const tools = Object.fromEntries((await readiness({ platform, look, chrome: () => false, fresh: true })).map((t) => [t.id, t]))
    assert.equal(tools.ffmpeg.hint, undefined)
    assert.match(tools.ffprobe.hint, { darwin: /^brew install/, linux: /^sudo apt install/, win32: /^winget install/ }[platform])
    assert.equal(tools.chrome.get, "google.com/chrome")
    assert.deepEqual([tools.whisper.needed, tools.motion.needed, tools.manim.needed, tools.manim.state], [true, false, false, "broken"])
  }
  const dir = shoot({ "package.json": JSON.stringify({ dependencies: { "@motion-canvas/core": "^3.17.0" } }) })
  const motion = (await readiness({ folder: dir, look, chrome: () => true })).find((t) => t.id === "motion")
  assert.deepEqual([motion.state, motion.version], ["ready", "3.17.0"])
})

test("H4-42k: a command that would change an original is named before it runs; one that reads it goes through", () => {
  const dir = shoot()
  const own = originals(dir)
  const change = [
    "echo x > footage/clip.mp4", "echo x >> 'footage/clip.mp4'", 'cat a >"footage/day 2/b.mov"', "rm footage/clip.mp4", "rm -rf footage", "rm -rf .", "rm -rf ../", "rm footage/*.mp4", "rm -f footage/clip.mp?", "rm *.wav", "rm str[a]y.wav",
    "mv stray.wav work/", "mv footage old", "cp work/cut.mp4 footage/clip.mp4", "cp work/cut.mp4 footage/", "ffmpeg -y -i work/cut.mp4 footage/clip.mp4", "ffmpeg -i stray.wav -af loudnorm stray.wav", "cd footage && rm clip.mp4", "cd footage; ffmpeg -i clip.mp4 -y clip.mp4",
    "true && sudo rm stray.wav", "sed -i '' s/a/b/ stray.wav", "dd if=/dev/zero of=stray.wav", "truncate -s 0 stray.wav", "find footage -name '*.mp4' -delete", "find . -exec rm {} +", "ls | tee stray.wav", "bash -c 'rm footage/clip.mp4'", "exiftool -all= stray.wav", `rm "${join(dir, "footage", "clip.mp4").replaceAll("\\", "/")}"`, "rsync -a new/ footage/", "FOO=1 rm stray.wav", "rm \\\n footage/clip.mp4",
    // "&": the shell's "meanwhile", and how PowerShell runs a quoted program; and a command inside a command
    "sleep 1 & rm stray.wav", "ls& rm stray.wav&", '& "/Program Files/ffmpeg/bin/ffmpeg.exe" -y -i work/cut.mp4 footage/clip.mp4', 'cmd /c "del footage/clip.mp4"', "cmd.exe /C del stray.wav", 'powershell -NoProfile -Command "Remove-Item stray.wav"',
  ]
  for (const c of change) assert.ok(harms(c, own, dir), `not named: ${c}`)
  const read = [
    "ffprobe footage/clip.mp4", "ffmpeg -i footage/clip.mp4 -n renders/a.mp4", "ffmpeg -n -i footage/clip.mp4 -i stray.wav -map 0:v -map 1:a work/a.mp4", "cp footage/clip.mp4 work/", "cp -r footage work/copy", "cat footage/clip.mp4 > work/x.bin", "rm work/cut.mp4", "rm -rf work renders", "ls footage/*.mp4",
    "echo 'rm footage/clip.mp4'", "grep -r x footage 2>/dev/null", "ffmpeg -i footage/clip.mp4 -f null - 2>&1 | tail -3", "find footage -name '*.mp4' -exec ffprobe {} \\;", "mv work/cut.mp4 renders/footage.mp4", "mkdir -p renders && echo ok > renders/a.txt", "sed s/a/b/ notes.txt", "bash -c 'ffprobe footage/clip.mp4'",
    "ffmpeg -i footage/clip.mp4 -n renders/a.mp4 & echo ok", '& "/Program Files/ffmpeg/bin/ffprobe.exe" footage/clip.mp4', "cmd /c type stray.wav", "curl 'http://localhost/?a=1&b=2'",
  ]
  for (const c of read) assert.equal(harms(c, own, dir), undefined, `refused: ${c}`)
  assert.equal(harms("rm footage/clip.mp4", [], dir), undefined)
  assert.equal(inside(dir, harms("rm stray.wav", own, dir)), "stray.wav")
})

test("H4-42k: footage on another disk, linked into the project, is an original by both its names", { skip: windows && "links need a privilege on Windows" }, () => {
  const disk = shoot()
  const dir = shoot()
  symlinkSync(join(disk, "footage", "clip.mp4"), join(dir, "footage", "linked.mp4"))
  symlinkSync(join(disk, "stray.wav"), join(dir, "far.wav"))
  const own = originals(dir)
  for (const path of [join(disk, "footage", "clip.mp4"), join(disk, "stray.wav")]) assert.ok(own.includes(path), path)
  assert.ok(harms(`rm ${join(disk, "footage", "clip.mp4")}`, own, dir))
  assert.ok(harms("echo > far.wav", own, dir))
  // bwrap refuses to mount over a link, and then no command runs at all; what the links lead to is closed
  const { argv } = wallAround({ argv: ["/usr/bin/bwrap", "--bind", dir, dir, "--", "sh"] }, own, { writes: true })
  const closed = argv.filter((_, i) => argv[i - 1] === "--ro-bind")
  for (const path of [join(disk, "footage", "clip.mp4"), join(disk, "stray.wav"), join(dir, "footage"), join(dir, "stray.wav")]) assert.ok(closed.includes(path), path)
  for (const link of [join(dir, "footage", "linked.mp4"), join(dir, "far.wav")]) assert.ok(!closed.includes(link), link)
  // A link that leads to itself is nothing, and doesn't take the project away
  symlinkSync("loop.mp4", join(dir, "footage", "loop.mp4"))
  assert.ok(!scan(dir).footage.some((f) => f.file === "footage/loop.mp4"))
  // The same file by a third name
  linkSync(join(dir, "stray.wav"), join(dir, "work", "same.wav"))
  assert.equal(harms("rm work/same.wav", own, dir), undefined, "taking one name away leaves the original")
})

test("H4-42l: the wall closes the originals to writing and leaves them to be read, on macOS and on Linux", () => {
  const dir = shoot()
  const own = originals(dir)
  const mac = wallAround({ argv: ["/usr/bin/sandbox-exec", "-p", "(version 1)(allow default)", "sh"] }, own, { writes: true }).argv[2]
  assert.match(mac, /^\(version 1\)\(allow default\) \(deny file-write\* file-link /, "after DSH's own, so it decides")
  assert.doesNotMatch(mac, /file-read/)
  const quoted = (p) => p.replace(/[\\"]/g, "\\$&")
  for (const p of own) assert.ok(mac.includes(`(subpath "${quoted(p)}")`), p)
  assert.ok(mac.includes(`(literal "${quoted(dir)}")`), "nor may a folder above move")
  const linux = wallAround({ argv: ["/usr/bin/bwrap", "--bind", dir, dir, "--", "sh"] }, own, { writes: true }).argv
  for (const p of own) assert.ok(linux.some((a, i) => a === "--ro-bind" && linux[i + 1] === p && linux[i + 2] === p), p)
  assert.ok(linux.indexOf("--ro-bind") > linux.indexOf("--bind") && linux.lastIndexOf("--ro-bind") < linux.indexOf("--"))
  const secret = wallAround({ argv: ["/usr/bin/sandbox-exec", "-p", "(version 1)", "sh"] }, own).argv[2]
  assert.match(secret, /file-read-data file-write\*/, "the never-send wall is as it was")
})

test("H4-42m: an original that changed, went or was replaced is seen afterwards; a new file is no harm", () => {
  const dir = shoot()
  const before = stamp(originals(dir))
  assert.equal(before.size, 3)
  writeFileSync(join(dir, "footage", "new.mp4"), "x")
  writeFileSync(join(dir, "work", "cut.mp4"), "changed")
  assert.deepEqual(changedSince(before), [])
  utimesSync(join(dir, "stray.wav"), new Date(1), new Date(1))
  assert.deepEqual(changedSince(before).map((p) => inside(dir, p)), ["stray.wav"])
  writeFileSync(join(dir, "footage", "clip.mp4"), "SHORTER?")
  assert.equal(changedSince(before).length, 2)
  assert.ok(existsSync(join(dir, "footage", "day 2", "b.mov")))
})
