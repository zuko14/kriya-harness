import { createHash } from "node:crypto"
import { closeSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, statfsSync, unlinkSync } from "node:fs"
import { execFileSync } from "node:child_process"
import { dirname, join, parse, resolve } from "node:path"
import { writeAtomic } from "./paths.js"

export const digest = (value) => createHash("sha256").update(JSON.stringify(value)).digest("hex")

// Exclusive create + same-directory replacement on known local volumes only.
// Windows provides file flushes, not POSIX directory fsync. tmpfs is volatile.
const volumes = new Map()
export function localCapability(platform, type) {
  const fs = ({
    darwin: { 26: "APFS", 17: "HFS" },
    linux: { [0xef53]: "ext", [0x58465342]: "XFS", [0x9123683e]: "Btrfs", [0x01021994]: "tmpfs" },
    win32: { "Fixed:NTFS": "NTFS" },
  })[platform]?.[type]
  return typeof fs === "string"
    ? { supported: true, platform, fs, directorySync: platform !== "win32", volatile: fs === "tmpfs" }
    : { supported: false, code: "UNSUPPORTED_PLATFORM", platform, type }
}

function windowsVolume(dir) {
  const root = parse(dir).root
  if (!/^[a-z]:\\$/i.test(root)) return "unknown"
  // Refuse junctions and mounted folders. A drive letter alone doesn't identify those volumes.
  for (let p = dir; p !== root; p = dirname(p)) if (lstatSync(p).isSymbolicLink()) return "redirected"
  const dev = lstatSync(dir).dev
  if (lstatSync(root).dev !== dev) return "mounted"
  const key = root + dev
  if (!volumes.has(key)) {
    const systemRoot = process.env.SystemRoot ?? process.env.SYSTEMROOT
    const shell = join(systemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe")
    const probe = `$d = [System.IO.DriveInfo]::new('${root}'); [Console]::Out.Write($d.DriveType.ToString() + ':' + $d.DriveFormat)`
    const type = execFileSync(shell, ["-NoProfile", "-NonInteractive", "-Command", probe], {
      windowsHide: true, timeout: 30_000, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"],
    }).trim()
    volumes.set(key, type)
  }
  return volumes.get(key)
}

export function requireLocal(directory) {
  let dir = resolve(directory)
  let type = "unknown"
  try {
    while (!lstatSync(dir, { throwIfNoEntry: false })) {
      if (dirname(dir) === dir) break
      dir = dirname(dir)
    }
    if (lstatSync(dir).isDirectory())
      type = process.platform === "win32" ? windowsVolume(dir) : statfsSync(dir).type >>> 0
  } catch {
    // An unavailable volume probe is never permission to create state.
  }
  const result = localCapability(process.platform, type)
  if (!result.supported)
    throw Object.assign(Error(`Exclusive local writes unavailable on ${result.platform} filesystem ${type}. Use a supported local volume.`), result)
  return result
}

// An abandoned short transaction requires operator reconciliation, even after reboot.
export function exclusive(lock, work) {
  const dir = dirname(lock)
  const capability = requireLocal(dir)
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const until = performance.now() + 3000
  let fd
  for (;;) {
    try {
      fd = openSync(lock, "wx", 0o600)
      break
    } catch (e) {
      if (e.code !== "EEXIST" || performance.now() >= until) throw Error("Writer unavailable. Reconcile the lock.", { cause: e })
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10)
    }
  }
  try {
    return work(capability)
  } finally {
    closeSync(fd)
    unlinkSync(lock)
  }
}

export function snapshot(file, initial) {
  const stat = lstatSync(file, { throwIfNoEntry: false })
  if (!stat) return initial
  if (!stat.isFile() || stat.nlink !== 1) throw Error("Unsafe state file")
  const { data, checksum } = JSON.parse(readFileSync(file, "utf8"))
  if (!data || digest(data) !== checksum) throw Error("Corrupt state. Reconciliation required.")
  return data
}

export function transaction(file, initial, change) {
  return exclusive(file + ".lock", ({ directorySync }) => {
    const data = snapshot(file, initial)
    const result = change(data)
    if (result?.then) throw Error("Asynchronous transaction refused")
    writeAtomic(file, JSON.stringify({ data, checksum: digest(data) }))
    for (const path of directorySync ? [file, dirname(file)] : [file]) {
      const fd = openSync(path, directorySync ? "r" : "r+")
      try {
        fsyncSync(fd)
      } finally {
        closeSync(fd)
      }
    }
    return result
  })
}
