import { topAgent } from "./auto-safety.js"

// What leaves this computer for the repository's host asks the person first, whichever way it goes (LIVE-37).
// repo_push, pr_create and gh_pr_write always did; a builder that was refused there ran `git push` and
// `gh pr create` in the shell instead. DSH pins every helper to "never ask", so a helper is told to leave it to the
// lead. Where the person chose not to be asked (Auto, Full access), the shell stays theirs.

export const DECLINED =
  "The person didn't approve it, or couldn't be asked: a helper or builder never can, nor can anyone in Auto, Read only or Full access mode (use Ask mode). " +
  "Don't do it another way, the shell included. Finish the rest and say what is left to do, so the lead can do it and the person is asked."

export const HELPER =
  "This sends something out of this computer, so the person has to approve it, and a helper or builder can't ask them. It did not run. " +
  "Don't do it another way. Finish the rest and say what is left to do: the lead does it, and the person is asked."

// The verbs of gh's nouns that only read; every other one writes
const READS = /^(?:view|list|status|diff|checks|checkout|download|watch|clone|get|verify|verify-asset|set-default|-.*)$/
const NOUNS = "pr|issue|release|repo|gist|label|secret|variable|workflow|run|cache|project|ruleset|ssh-key|gpg-key|codespace"
// Where a command begins (also after `$out =`, `cmd /c` and `pwsh -Command`), with variables set for it and a path in front
const START = String.raw`(?:^|[;&|({\n!]|\$[\w:]+\s*\+?=|\b(?:then|do|else|exec|command|xargs|time|env)\s|\s(?:/[ck]|-c|-command)\s)\s*(?:\w+=\S*\s+)*(?:[\w./\\:-]*[/\\])?`
const PUSH = new RegExp(String.raw`${START}git(?:\.exe)?(?:\s+(?:-[Cc]\s+\S+|--?[\w-]+(?:=\S*)?))*\s+push(?=$|[\s;&|)}])`, "i")
const GH = new RegExp(String.raw`${START}gh(?:\.exe)?(?:\s+(?:-R|--repo)[\s=]\S+)*\s+(?:(api)\b([^;&|\n]*)|(?:${NOUNS})\s+(\S+)([^;&|\n]*))`, "gi")

/**
 * Whether a shell command pushes, or writes to GitHub through `gh`.
 * shortcut: reads the command as written, `sh -c "…"` and `eval` included; a script file that pushes, or curl to
 * GitHub's API, isn't seen. The wall itself would be a login that can't write.
 * @param {string} [command]
 * @param {boolean} [powershell] PowerShell's rules: a backtick escapes, a backslash is only part of a path
 */
export function sendsOut(command, powershell = false) {
  const raw = String(command ?? "")
    .replace(powershell ? /@(["'])[ \t]*\r?\n[\s\S]*?\n\1@/g : /<<-?\s*(["']?)(\w+)\1[^\n]*\n[\s\S]*?\n\s*\2(?=\s|$)/g, " ")
    .replace(powershell ? /`\r?\n/g : /\\\r?\n/g, " ")
    // A program named by its quoted path is still that program
    .replace(/(["'])(?:[^"'\n]*[\\/])?(git|gh)(?:\.exe)?\1/gi, "$2")
  const nested = /\b(?:sh|bash|zsh|dash)(?:\.exe)?\s+-\w*c\b|\beval\b|\b(?:pwsh|powershell)\b.*\s-c|\bcmd(?:\.exe)?\s+\/[ck]\b|\b(?:iex|invoke-expression)\b/i.test(raw)
  const code = nested ? raw.replace(/["']/g, "\n") : raw.replace(powershell ? /`[^\n]/g : /\\[^\n]/g, "").replace(/'[^']*'|"[^"]*"/g, "S").replace(/(^|\s)#.*$/gm, "$1")
  if (PUSH.test(code)) return true
  return [...code.matchAll(GH)].some(([, api, call, verb, rest]) => {
    if (!api) return !READS.test(verb) && !/\s(?:--help|-h)\b/.test(rest)
    if (/^\s+graphql\b/.test(call)) return /\bmutation\b/.test(raw)
    const method = /\s(?:-X|--method)[\s=]*(\w+)/.exec(call)?.[1]
    return method ? !/^(?:get|head)$/i.test(method) : /\s(?:-f|-F|--field|--raw-field|--input)\b/.test(call)
  })
}

/** The tools/pre-execute hook. @param {{ approval: () => any, agents: () => any }} host */
export function outwardGuard(host) {
  return async (exec, next) => {
    // terminal_send is DSH's optional terminal, and `text` is what it types
    const command = exec.arguments?.command ?? exec.arguments?.text
    const powershell = exec.name === "pwsh" || (exec.name === "terminal_send" && process.platform === "win32")
    if (!/^(bash|pwsh|terminal_send)$/.test(exec.name) || !exec.agent || !sendsOut(command, powershell)) return next()
    const approval = host.approval()
    const lead = topAgent(exec.agent, host.agents())
    // Not asked where the person chose that; a helper whose lead can't be found is held
    if (!approval || (lead && approval.effectivePolicy(lead.session) !== "ask")) return next()
    // What the person's own guard refuses whatever they answer isn't asked about (HXR-225); with that guard off, nothing is
    const refused = host.refused?.(exec)
    if (refused) return { kind: "deny", reason: refused }
    if (lead !== exec.agent) return { kind: "deny", reason: HELPER }
    const reason = `Run in the shell, sending it out of this computer:\n${command}`
    const answer = await approval.request({ agent: exec.agent, toolName: exec.name, callId: exec.callId, reason, signal: exec.signal })
    return answer === "allowed-once" ? next() : { kind: "deny", reason: DECLINED }
  }
}
