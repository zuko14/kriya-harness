import { execFileSync } from "node:child_process"
import { closeSync, lstatSync, mkdirSync, openSync, readFileSync, realpathSync, rmSync } from "node:fs"
import { join, resolve } from "node:path"

import { writeAtomic } from "./paths.js"

const limit = 4 * 1024 * 1024
// Node mode bits do not describe an NTFS DACL. Inspect it read-only with the
// system utility. No user input is interpolated into the program.
const windows = process.platform === "win32"
function checkAcl(path) {
  const script = `
    $ErrorActionPreference = 'Stop'
    $self = [Security.Principal.WindowsIdentity]::GetCurrent().User
    $acl = Get-Acl -LiteralPath $env:KRIYA_ACL_PATH
    if ($acl.GetOwner([Security.Principal.SecurityIdentifier]) -ne $self) {exit 1}
    $rules = $acl.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier])
    if (!$rules.Count) {exit 1}
    foreach ($rule in $rules) {
      if ($rule.AccessControlType -eq 'Allow' -and $rule.IdentityReference.Value -notin @($self.Value,'S-1-5-18','S-1-5-32-544')) {exit 1}
    }
  `
  execFileSync(
    join(process.env.SystemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe"),
    ["-NoProfile", "-NonInteractive", "-Command", script],
    { windowsHide: true, timeout: 5000, stdio: "ignore", env: { SystemRoot: process.env.SystemRoot, KRIYA_ACL_PATH: path } }
  )
}
function check(path, directory) {
  const s = lstatSync(path)
  if (windows) checkAcl(path)
  if (
    (!windows && (s.uid !== process.getuid() || s.mode & (directory ? 0o022 : 0o077))) ||
    (directory ? !s.isDirectory() : !s.isFile() || s.nlink !== 1 || s.size > limit)
  )
    throw new Error("Unsafe private storage")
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
  for (const name of [kind, key]) {
    dir = join(dir, name)
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    if ((check(dir, true).mode & 0o077 && !windows) || realpathSync.native(dir) !== dir) throw new Error("Unsafe private directory")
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
