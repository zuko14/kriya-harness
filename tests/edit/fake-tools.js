import { execFile } from "node:child_process"
import { createHash } from "node:crypto"
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { basename, delimiter, join } from "node:path"
import { promisify } from "node:util"

import { kriyaHome } from "../../src/paths.js"

const exec = promisify(execFile)
const win = () => process.platform === "win32"

const FAKE_TOOL_CS = `using System;
using System.Collections;
using System.Collections.Generic;
using System.IO;
using System.Reflection;
using System.Text;
using System.Threading;

static class FakeTool
{
    static string B64(Dictionary<string, string> cfg, string key)
    {
        string raw;
        if (!cfg.TryGetValue(key, out raw) || raw.Length == 0) return null;
        return Encoding.UTF8.GetString(Convert.FromBase64String(raw));
    }

    static bool HasArg(string[] args, string flag)
    {
        for (int i = 0; i < args.Length; i++)
            if (args[i] == flag) return true;
        return false;
    }

    static string OutDir(string[] args)
    {
        for (int i = args.Length - 1; i >= 0; i--)
        {
            string a = args[i];
            if (a.Length >= 3 && char.IsLetter(a[0]) && a[1] == ':' && a[2] == '\\\\' && (i == 0 || args[i - 1] != "-i"))
                return Path.GetDirectoryName(a);
        }
        return null;
    }

    static int Main(string[] args)
    {
        string exe = Assembly.GetExecutingAssembly().Location;
        Dictionary<string, string> cfg = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        foreach (string line in File.ReadAllLines(exe + ".cfg", Encoding.UTF8))
        {
            int eq = line.IndexOf('=');
            if (eq > 0) cfg[line.Substring(0, eq)] = line.Substring(eq + 1);
        }

        string joined = string.Join(" ", args);
        if (HasArg(args, "-filters")) { string s = B64(cfg, "filters_b64"); if (s != null) { Console.Write(s); return 0; } }
        if (HasArg(args, "-encoders")) { string s = B64(cfg, "encoders_b64"); if (s != null) { Console.Write(s); return 0; } }
        if (HasArg(args, "-version")) { string s = B64(cfg, "version_b64"); if (s != null) { Console.Write(s); return 0; } }
        if (joined.Contains("packet=pts")) { string s = B64(cfg, "pts_b64"); if (s != null) { Console.Write(s); return 0; } }

        if (cfg.ContainsKey("envlog"))
        {
            string dir = OutDir(args);
            if (!string.IsNullOrEmpty(dir) && Directory.Exists(dir))
            {
                StringBuilder sb = new StringBuilder();
                foreach (DictionaryEntry e in Environment.GetEnvironmentVariables())
                    sb.Append(e.Key).Append('=').Append(e.Value).Append('\\n');
                File.AppendAllText(Path.Combine(dir, "tool-env.log"), sb.ToString(), Encoding.UTF8);
            }
        }

        if (cfg.ContainsKey("progressCount"))
        {
            int count = int.Parse(cfg["progressCount"]);
            int ms = cfg.ContainsKey("progressMs") ? int.Parse(cfg["progressMs"]) : 0;
            for (int i = 0; i < count; i++) { Console.Error.WriteLine("p"); Thread.Sleep(ms); }
        }

        if (cfg.ContainsKey("dumpEnv"))
        {
            foreach (DictionaryEntry e in Environment.GetEnvironmentVariables())
                Console.WriteLine(e.Key + "=" + e.Value);
            return 0;
        }

        string outText = B64(cfg, "stdout_b64");
        if (outText != null) { Console.Write(outText); return 0; }

        int sleepMs = cfg.ContainsKey("sleepMs") ? int.Parse(cfg["sleepMs"]) : 0;
        if (sleepMs > 0) Thread.Sleep(sleepMs);
        string errText = B64(cfg, "stderr_b64");
        if (errText != null) Console.Error.Write(errText);
        return cfg.ContainsKey("exitCode") ? int.Parse(cfg["exitCode"]) : 0;
    }
}
`

const toolHash = createHash("sha256").update(FAKE_TOOL_CS).digest("hex").slice(0, 12)
const CACHE_ROOT = join(tmpdir(), "kriya-test-win-cache")

async function withLock(lockFile, fn) {
  mkdirSync(CACHE_ROOT, { recursive: true })
  const started = Date.now()
  while (true) {
    try {
      writeFileSync(lockFile, String(process.pid), { flag: "wx" })
      break
    } catch (error) {
      if (error.code !== "EEXIST") throw error
      try {
        const holder = Number(readFileSync(lockFile, "utf8"))
        if (holder > 0) process.kill(holder, 0)
        else throw new Error("stale")
      } catch {
        rmSync(lockFile, { force: true })
        continue
      }
      if (Date.now() - started > 60_000) rmSync(lockFile, { force: true })
      else await new Promise((done) => setTimeout(done, 50))
    }
  }
  try {
    return await fn()
  } finally {
    rmSync(lockFile, { force: true })
  }
}

async function fakeToolExe() {
  const exe = join(CACHE_ROOT, `fake-tool-${toolHash}.exe`)
  if (existsSync(exe)) return exe
  return withLock(join(CACHE_ROOT, "tool.lock"), async () => {
    if (existsSync(exe)) return exe
    const { cscPath } = await import("../../src/edit/engine/windows.js")
    const cs = join(CACHE_ROOT, `fake-tool-${toolHash}.cs`)
    const part = `${exe}.${process.pid}.part.exe`
    writeFileSync(cs, FAKE_TOOL_CS)
    await exec(cscPath(), ["/nologo", "/optimize+", "/target:exe", "/platform:x64", `/out:${part}`, cs], { timeoutMs: 120_000 })
    renameSync(part, exe)
    return exe
  })
}

/** Ensures `home/edit/bin` has a real Windows AppContainer runner proved once per test machine. */
export async function prepareTestRunner(home = kriyaHome()) {
  if (!win()) return
  const { helperDir, prepareRunner, runnerPath, stampPath } = await import("../../src/edit/engine/windows.js")
  const { runChild } = await import("../../src/edit/runtime/setup.js")
  const cachedHome = join(CACHE_ROOT, "runner-home")
  const srcBin = helperDir(cachedHome)
  const srcRunner = runnerPath(srcBin)
  const srcStamp = stampPath(srcBin)
  if (!existsSync(srcRunner) || !existsSync(srcStamp)) {
    await withLock(join(CACHE_ROOT, "runner.lock"), async () => {
      if (existsSync(srcRunner) && existsSync(srcStamp)) return
      const res = await prepareRunner({ home: cachedHome, run: runChild(cachedHome), chrome: null })
      if (res.missing) throw new Error(res.missing)
    })
  }
  const destBin = helperDir(home)
  mkdirSync(destBin, { recursive: true })
  copyFileSync(srcRunner, join(destBin, basename(srcRunner)))
  copyFileSync(srcStamp, join(destBin, basename(srcStamp)))
}

/** Env with `bin` ahead of PATH using the host's separator and a single PATH casing. */
export function pathEnv(bin, extra = {}) {
  const current = process.env.PATH ?? process.env.Path ?? ""
  const base = Object.fromEntries(Object.entries(process.env).filter(([k]) => k.toUpperCase() !== "PATH"))
  const tail = extra.PATH ?? extra.Path
  const merged = { ...base, ...extra }
  delete merged.Path
  merged.PATH = tail ? `${bin}${delimiter}${tail}` : `${bin}${delimiter}${current}`
  return merged
}

const b64 = (s) => Buffer.from(s, "utf8").toString("base64")

function writeCfg(path, entries) {
  const lines = Object.entries(entries)
    .filter(([, v]) => v !== undefined && v !== null)
    .map(([k, v]) => `${k}=${v}`)
  writeFileSync(`${path}.cfg`, `${lines.join("\n")}\n`, "utf8")
}

const DEFAULT_FFPROBE_JSON = '{"streams":[{"index":0,"codec_type":"audio","sample_rate":"48000","channels":2,"duration_ts":48000,"time_base":"1/48000"}],"format":{"format_name":"wav","duration":"1.0"}}'

/**
 * Installs fake `ffmpeg` and `ffprobe` in `bin` (shell scripts on POSIX; native `.exe` + `.cfg` on Windows)
 * and prepares the Windows AppContainer runner in `home` so tests run confined without repeating csc.
 */
export async function fakeTools(
  home,
  bin,
  {
    filters = " .S. lut3d V->V x",
    encoders = " V....D libx264 x",
    version = "ffmpeg version 9.0.2",
    slow = 0,
    exitCode = 1,
    stderr = "failed\n",
    ffprobeJson = DEFAULT_FFPROBE_JSON,
    ffprobePts = null,
    envLog = null,
  } = {},
) {
  mkdirSync(bin, { recursive: true })
  if (!win()) {
    const logLine = envLog ? `env >> "${envLog}"\n` : ""
    const sleepLine = slow ? `sleep ${slow}; ` : ""
    const errPart = stderr ? `echo ${JSON.stringify(stderr.trim())} >&2; ` : ""
    writeFileSync(
      join(bin, "ffmpeg"),
      `#!/bin/sh\n${logLine}case "$*" in\n*-filters*) echo ${JSON.stringify(filters)};;\n*-encoders*) echo ${JSON.stringify(encoders)};;\n*-version*) echo ${JSON.stringify(version)};;\n*) ${sleepLine}${errPart}exit ${exitCode};;\nesac\n`,
    )
    if (ffprobePts !== null) {
      writeFileSync(join(bin, "ffprobe"), `#!/bin/sh\ncase "$*" in\n*packet=pts*) printf ${JSON.stringify(ffprobePts)};;\n*) echo '${ffprobeJson}';;\nesac\n`)
    } else {
      writeFileSync(join(bin, "ffprobe"), `#!/bin/sh\necho '${ffprobeJson}'\n`)
    }
    chmodSync(join(bin, "ffmpeg"), 0o755)
    chmodSync(join(bin, "ffprobe"), 0o755)
    return
  }

  await prepareTestRunner(home)
  const exe = await fakeToolExe()
  const ffmpeg = join(bin, "ffmpeg.exe")
  const ffprobe = join(bin, "ffprobe.exe")
  copyFileSync(exe, ffmpeg)
  copyFileSync(exe, ffprobe)
  writeCfg(ffmpeg, {
    filters_b64: b64(`${filters}\n`),
    encoders_b64: b64(`${encoders}\n`),
    version_b64: b64(`${version}\n`),
    sleepMs: slow ? Math.round(Number(slow) * 1000) : 0,
    stderr_b64: stderr ? b64(stderr) : undefined,
    exitCode,
    ...(envLog ? { envlog: "1" } : {}),
  })
  writeCfg(ffprobe, {
    stdout_b64: b64(`${ffprobeJson}\n`),
    ...(ffprobePts !== null ? { pts_b64: b64(ffprobePts) } : {}),
  })
}

/** Creates a fake standalone executable tool for `runTool` tests (`edit-engine.test.js`). */
export async function fakeCommand(dir, name, { sh, stdout, stderr, sleepMs, progressCount, progressMs, dumpEnv, exitCode = 0 } = {}) {
  if (!win()) {
    const file = join(dir, name)
    writeFileSync(file, `#!/bin/sh\n${sh}\n`)
    chmodSync(file, 0o755)
    return file
  }
  const exe = await fakeToolExe()
  const target = join(dir, `${name}.exe`)
  copyFileSync(exe, target)
  writeCfg(target, {
    stdout_b64: stdout !== undefined ? b64(stdout) : undefined,
    stderr_b64: stderr !== undefined ? b64(stderr) : undefined,
    sleepMs,
    progressCount,
    progressMs,
    dumpEnv: dumpEnv ? "1" : undefined,
    exitCode,
  })
  return target
}

export const linkDir = (target, path) => symlinkSync(target, path, win() ? "junction" : undefined)

export function linkFile(target, path) {
  try {
    symlinkSync(target, path)
    return true
  } catch (error) {
    if (win() && error.code === "EPERM") return false
    throw error
  }
}
