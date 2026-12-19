import { readdirSync } from "node:fs"
import { join } from "node:path"

import { SWITCHES } from "../../../src/modes.js"
import { readRecord, runsDir } from "../../../src/runrecord.js"
import { folder, spikeRun } from "./spike.js"

// HXT-SIL-00 (Harness 3.0, TEST_STRATEGY §2): the silent-failure harness every 3.0
// engine's test uses. It turns one switch on (with the run record, which is where an
// engine proves it ran), runs a scripted session on the real pinned DSH and returns
// the run record's events, so "on but inert" fails CI instead of shipping.

const variableOf = (flag) => {
  const row = SWITCHES.find(([name]) => name === flag)
  if (!row) throw new Error(`No switch ${flag}`)
  return row[1]
}

/** Every event of every session record in a Kriya home */
export function recordedEvents(home) {
  const events = []
  let projects = []
  try {
    projects = readdirSync(runsDir(home))
  } catch {
    return events
  }
  for (const project of projects)
    for (const file of readdirSync(join(runsDir(home), project)))
      for (const event of readRecord(join(runsDir(home), project, file))) events.push({ ...event, session: file.slice(0, -6) })
  return events
}

/**
 * One scripted session with `flag` on (and run-record, unless `record: false`).
 * @returns {Promise<{ run: any, events: any[], engines: any[], skips: any[], home: string, dir: string }>}
 */
export async function switchedRun(flag, { chat, job = "Do the task", files = {}, env = {}, record = true, args = [] } = {}) {
  const dir = folder(files)
  const on = { [variableOf(flag)]: "on", ...(record && { KRIYA_RUN_RECORD: "on" }) }
  const result = await spikeRun({ chat, job, dir, args, env: { ...on, ...env } })
  const events = recordedEvents(result.home)
  return { ...result, events, engines: events.filter((e) => e.kind === "engine"), skips: events.filter((e) => e.kind === "skip") }
}
