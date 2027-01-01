import { execFileSync } from "node:child_process"
import { closeSync, lstatSync, mkdirSync, openSync, readFileSync, realpathSync, rmSync } from "node:fs"
import { join, resolve } from "node:path"

import { writeAtomic } from "./paths.js"

const limit = 4 * 1024 * 1024
// Node mode bits do not describe an NTFS DACL. Inspect it read-only with the
// system utility. No user input is interpolated into the program.
const windows = process.platform === "win32"
// NTFS updates ChangeTime (ctimeNs) on ACL/owner edits and ino/dev on replacement.
// Cache verified entries by canonical path + (dev, ino, ctimeNs) to avoid spawning
// PowerShell repeatedly when nothing changed; any metadata change re-runs checkAcl.
const verifiedAcls = new Map()
const aclStamp = (s) => `${s.dev}:${s.ino}:${s.ctimeNs}`
const rememberAcl = (path, s) => {
  if (verifiedAcls.size >= 4096 && !verifiedAcls.has(path)) verifiedAcls.delete(verifiedAcls.keys().next().value)
  verifiedAcls.set(path, aclStamp(s))
}
const needsAcl = (path, s) => windows && verifiedAcls.get(path) !== aclStamp(s)
function checkAcl(paths) {
  const list = Array.isArray(paths) ? paths : [paths]
  if (!list.length || list.some((p) => /[\r\n]/.test(p))) throw new Error("Unsafe private storage")
  const systemRoot = process.env.SystemRoot ?? process.env.SYSTEMROOT
  const script = `
    $ErrorActionPreference = 'Stop'
    $id = [Security.Principal.WindowsIdentity]::GetCurrent()
    $self = $id.User.Value
    $admin = [Security.Principal.WindowsPrincipal]::new($id).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
    $owners = if ($admin) { @($self,'S-1-5-18','S-1-5-32-544') } else { @($self,'S-1-5-18') }
    $allowed = @($self,'S-1-5-18','S-1-5-32-544')
    foreach ($p in ($env:KRIYA_ACL_PATHS -split [char]10)) {
      if (!$p) { continue }
      $acl = if ([System.IO.Directory]::Exists($p)) { [System.IO.Directory]::GetAccessControl($p) } else { [System.IO.File]::GetAccessControl($p) }
      if ($acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -notin $owners) { exit 1 }
      $rules = $acl.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier])
      if (!$rules.Count) { exit 1 }
      foreach ($rule in $rules) {
        if ($rule.AccessControlType -eq 'Allow' -and $rule.IdentityReference.Value -notin $allowed) { exit 1 }
      }
    }
  `
  execFileSync(
    join(systemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe"),
    ["-NoProfile", "-NonInteractive", "-Command", script],
    { windowsHide: true, timeout: 30_000, stdio: "ignore", env: { SystemRoot: systemRoot, KRIYA_ACL_PATHS: list.join("\n") } }
  )
}
function check(path, directory, verifyAcl = true) {
  const s = lstatSync(path, { bigint: true })
  if (
    (!windows && (s.uid !== BigInt(process.getuid()) || s.mode & BigInt(directory ? 0o022 : 0o077))) ||
    (directory ? !s.isDirectory() : !s.isFile() || s.nlink !== 1n || s.size > BigInt(limit))
  )
    throw new Error("Unsafe private storage")
  if (verifyAcl && needsAcl(path, s)) {
    checkAcl(path)
    rememberAcl(path, s)
  }
  return s
}

// Refuse where we cannot establish private storage. No best-effort fallback.
export function privateDir(home, kind, key) {
  if ((!windows && !process.getuid) || !["decision-replay", "video-rights", "premises", "video-index"].includes(kind) || !/^[a-f0-9]{16,64}$/.test(key))
    throw new Error("Private storage unavailable")
  let dir = resolve(home)
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  check(dir, true)
  dir = realpathSync.native(dir)
  const pending = []
  for (const name of [kind, key]) {
    dir = join(dir, name)
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    const s = check(dir, true, false)
    if ((s.mode & 0o077n && !windows) || realpathSync.native(dir) !== dir) throw new Error("Unsafe private directory")
    if (needsAcl(dir, s)) pending.push([dir, s])
  }
  if (pending.length) {
    checkAcl(pending.map(([p]) => p))
    for (const [p, s] of pending) rememberAcl(p, s)
  }
  return dir
}

export function sidecar(dir, name) {
  if (!/^[a-z0-9-]{1,64}$/.test(name)) throw new Error("Invalid sidecar")
  const path = join(dir, name + ".json")
  function exists() {
    if (!lstatSync(path, { throwIfNoEntry: false })) return false
    check(path, false)
    if (realpathSync.native(path) !== path) throw new Error("Aliased private file")
    return true
  }
  return {
    read: () => (exists() ? JSON.parse(readFileSync(path, "utf8")) : null),
    remove: () => {
      if (exists()) rmSync(path)
    },
    write(value) {
      exists()
      const data = JSON.stringify(value)
      if (Buffer.byteLength(data) > limit) throw new Error("Private record too large")
      writeAtomic(path, data)
      check(path, false)
    },
    locked(work) {
      const lock = path + ".lock"
      closeSync(openSync(lock, "wx", 0o600))
      try {
        return work()
      } finally {
        rmSync(lock)
      }
    },
  }
}
