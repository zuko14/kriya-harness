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
// Directories whose verified DACL has at least one ObjectInherit Allow rule and no
// disallowed Allow rules, so files freshly created inside them via wx inherit safely.
const inheritingDirs = new Map()
const aclStamp = (s) => `${s.dev}:${s.ino}:${s.ctimeNs}`
const rememberAcl = (path, s, inherits = false) => {
  if (verifiedAcls.size >= 4096 && !verifiedAcls.has(path)) {
    const oldest = verifiedAcls.keys().next().value
    verifiedAcls.delete(oldest)
    inheritingDirs.delete(oldest)
  }
  const stamp = aclStamp(s)
  verifiedAcls.set(path, stamp)
  if (inherits) inheritingDirs.set(path, stamp)
  else inheritingDirs.delete(path)
}
const needsAcl = (path, s) => windows && verifiedAcls.get(path) !== aclStamp(s)
function checkAcl(paths) {
  const list = Array.isArray(paths) ? paths : [paths]
  if (!list.length || list.some((p) => !p || /[\r\n]/.test(p))) throw new Error("Unsafe private storage")
  const systemRoot = process.env.SystemRoot ?? process.env.SYSTEMROOT
  if (!systemRoot) throw new Error("Unsafe private storage")
  const script = `
    $ErrorActionPreference = 'Stop'
    $id = [Security.Principal.WindowsIdentity]::GetCurrent()
    $self = $id.User.Value
    $admin = [Security.Principal.WindowsPrincipal]::new($id).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
    $owners = if ($admin) { @($self,'S-1-5-18','S-1-5-32-544') } else { @($self,'S-1-5-18') }
    $allowed = @($self,'S-1-5-18','S-1-5-32-544')
    $inherit = [Security.AccessControl.InheritanceFlags]::ObjectInherit
    foreach ($p in ($env:KRIYA_ACL_PATHS -split [char]10)) {
      if (!$p) { continue }
      $isDir = [System.IO.Directory]::Exists($p)
      $acl = if ($isDir) { [System.IO.Directory]::GetAccessControl($p) } else { [System.IO.File]::GetAccessControl($p) }
      if ($acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -notin $owners) { exit 1 }
      $rules = $acl.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier])
      if (!$rules.Count) { exit 1 }
      $hasObj = $false
      foreach ($rule in $rules) {
        if ($rule.AccessControlType -eq 'Allow') {
          if ($rule.IdentityReference.Value -notin $allowed) { exit 1 }
          if ($isDir -and (($rule.InheritanceFlags -band $inherit) -ne 0)) { $hasObj = $true }
        }
      }
      [Console]::Out.WriteLine($(if ($hasObj) { '1' } else { '0' }))
    }
  `
  const out = execFileSync(
    join(systemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe"),
    ["-NoProfile", "-NonInteractive", "-Command", script],
    { windowsHide: true, timeout: 30_000, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], env: { SystemRoot: systemRoot, KRIYA_ACL_PATHS: list.join("\n") } }
  )
  const lines = out.replace(/^\uFEFF/, "").trim().split(/\r?\n/)
  if (lines.length !== list.length || lines.some((l) => l !== "0" && l !== "1")) throw new Error("Unsafe private storage")
  return lines.map((l) => l === "1")
}
function check(path, directory, verifyAcl = true) {
  const s = lstatSync(path, { bigint: true })
  if (
    (!windows && (s.uid !== BigInt(process.getuid()) || s.mode & BigInt(directory ? 0o022 : 0o077))) ||
    (directory ? !s.isDirectory() : !s.isFile() || s.nlink !== 1n || s.size > BigInt(limit))
  )
    throw new Error("Unsafe private storage")
  if (verifyAcl && needsAcl(path, s)) {
    const [inherits] = checkAcl(path)
    rememberAcl(path, s, inherits)
  }
  return s
}

// Keep a verified directory's cached ACL stamp across our own lock/atomic-write
// mutations inside it; if its stamp didn't match beforehand, leave it uncached.
function withDirStamp(dir, work) {
  const before = windows && lstatSync(dir, { bigint: true })
  const valid = Boolean(before && before.isDirectory() && verifiedAcls.get(dir) === aclStamp(before))
  const inherits = valid && inheritingDirs.get(dir) === aclStamp(before)
  const result = work(inherits)
  if (valid) {
    const after = lstatSync(dir, { bigint: true })
    if (!after.isDirectory() || after.dev !== before.dev || after.ino !== before.ino || realpathSync.native(dir) !== dir)
      throw new Error("Unsafe private directory")
    rememberAcl(dir, after, inherits)
  }
  return result
}

// Refuse where we cannot establish private storage. No best-effort fallback.
export function privateDir(home, kind, key) {
  if ((!windows && !process.getuid) || !["decision-replay", "video-rights", "premises", "video-index"].includes(kind) || !/^[a-f0-9]{16,64}$/.test(key))
    throw new Error("Private storage unavailable")
  let dir = resolve(home)
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  check(dir, true, false)
  dir = realpathSync.native(dir)
  const pending = []
  const rootStat = check(dir, true, false)
  if (needsAcl(dir, rootStat)) pending.push([dir, rootStat])
  for (const name of [kind, key]) {
    dir = join(dir, name)
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    const s = check(dir, true, false)
    if ((s.mode & 0o077n && !windows) || realpathSync.native(dir) !== dir) throw new Error("Unsafe private directory")
    if (needsAcl(dir, s)) pending.push([dir, s])
  }
  if (pending.length) {
    const inherits = checkAcl(pending.map(([p]) => p))
    for (let i = 0; i < pending.length; i++) rememberAcl(pending[i][0], pending[i][1], inherits[i])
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
      if (exists()) withDirStamp(dir, () => rmSync(path))
    },
    write(value) {
      exists()
      const data = JSON.stringify(value)
      if (Buffer.byteLength(data) > limit) throw new Error("Private record too large")
      const written = withDirStamp(dir, (inherits) => {
        writeAtomic(path, data)
        const s = check(path, false, !inherits)
        if (realpathSync.native(path) !== path) throw new Error("Aliased private file")
        return { s, inherits }
      })
      if (written.inherits) rememberAcl(path, written.s, false)
    },
    locked(work) {
      const lock = path + ".lock"
      withDirStamp(dir, () => closeSync(openSync(lock, "wx", 0o600)))
      try {
        return work()
      } finally {
        withDirStamp(dir, () => rmSync(lock))
      }
    },
  }
}
