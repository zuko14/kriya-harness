import { spawnSync } from "node:child_process"
import { existsSync, statSync } from "node:fs"
import { homedir } from "node:os"
import { basename, join } from "node:path"

// The network-off shell (Session 1A, switch shell-offline, plugins/shell-offline). DSH builds every confined
// command line in one place (ctx.sandbox.confine); this adds the network to what that line closes. Where the
// runner can't close it, the command doesn't run: "off" never means "probably off".
// What it covers: the agent's shell, code runs and workflows, kriya_verify and hooks, all of which DSH starts
// through that seam. What it doesn't: tools that go online themselves (web search, MCP servers, the browser)
// have their own switches. Localhost is closed too: a proxy listening there would be a way out.

export class ShellOfflineError extends Error {}

export const FULL_ACCESS = "danger-full-access"
export const NO_RUNNER = "The network-off shell (--shell-offline) can't close the network on this computer, so nothing was run. It needs macOS, or Linux with bubblewrap (bwrap). Tell the person; they can start Kriya with --no-shell-offline."
export const NO_FULL_ACCESS = "The network-off shell (--shell-offline) is on: a command with full access would have the network, so it wasn't run. Work inside the project, or tell the person what to run themselves."
export const OFFLINE_NOTE = "The shell in this session has no network, by the person's choice: downloads, installs from a registry, pushes and calls to any address (localhost too) fail there, and full access is refused. Don't retry such a command or look for a way around it: use what's on this computer, or tell the person exactly what to run themselves."

// Opening an app or a link, scripting another app and handing launchd a job would use a program that has the network
const SEATBELT = "(deny network*) (deny lsopen) (deny appleevent-send) (deny job-creation)"

// Without a network namespace's reach, files are the way out: sockets of programs that run commands for others.
// shortcut: the usual ones by path; a program of the person's own listening on a file socket isn't known here
const HELPERS = (home) => ["/run/docker.sock", "/run/podman", "/run/containerd", "/run/crio", "/run/dbus", "/run/user", "/run/systemd/private", "/run/snapd.socket", "/run/snapd-snap.socket", join(home, ".docker", "run"), join(home, ".docker", "desktop")]

/**
 * DSH's confined command line with the network closed as well.
 * @param {{ argv: string[] }} confined what ctx.sandbox.confine returned
 * @throws {ShellOfflineError} for a runner that can't (Landlock, Windows, one the person configured)
 */
export function closeNetwork(confined, { stat = (path) => statSync(path, { throwIfNoEntry: false }), home = homedir() } = {}) {
  const [runner = "", ...rest] = confined.argv
  const end = rest.indexOf("--")
  if (basename(runner) === "bwrap" && end >= 0) {
    // After DSH's own mounts, so nothing it binds shows them again
    const hide = HELPERS(home).flatMap((path) => {
      const found = stat(path)
      return !found ? [] : found.isDirectory() ? ["--tmpfs", path] : ["--ro-bind", "/dev/null", path]
    })
    return { ...confined, argv: [runner, ...rest.slice(0, end), "--unshare-net", ...hide, ...rest.slice(end)] }
  }
  // Seatbelt's last matching rule decides, so these stand after "(allow default)"
  if (basename(runner) === "sandbox-exec" && rest[0] === "-p") return { ...confined, argv: [runner, "-p", `${rest[1]} ${SEATBELT}`, ...rest.slice(2)] }
  throw new ShellOfflineError(NO_RUNNER)
}

/** Why the network can't be closed here, for `kriya doctor --features`; undefined when it can */
export function offlineProblem(platform = process.platform, run = spawnSync) {
  if (platform === "darwin") return existsSync("/usr/bin/sandbox-exec") ? undefined : "needs macOS's sandbox-exec; until then the shell refuses to run"
  if (platform === "linux") return run("bwrap", ["--ro-bind", "/", "/", "--unshare-net", "true"], { stdio: "ignore", timeout: 5000 }).status === 0 ? undefined : "needs bubblewrap (bwrap) able to close the network; until then the shell refuses to run"
  return "this system's sandbox can't close the network; the shell refuses to run while this is on"
}
