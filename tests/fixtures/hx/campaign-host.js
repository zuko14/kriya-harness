import { spawn } from "node:child_process"
import { fileURLToPath } from "node:url"

import { runSession, startCampaigns } from "../../../src/campaigns.js"
import { asleep, ON, plainShell } from "./campaign.js"

// A process that runs campaigns, to be killed: sessions are the real ones' holder around campaign-session.js
const FAKE = fileURLToPath(new URL("./campaign-session.js", import.meta.url))
startCampaigns({ home: process.env.KRIYA_HOME, env: { ...ON, CAMPAIGN_NOTES: process.env.CAMPAIGN_NOTES }, shell: plainShell, awake: asleep(), every: 30, session: (o) => runSession({ ...o, spawn: (exe, [holder, , ...args], options) => spawn(exe, [holder, FAKE, ...args], options) }) })
setInterval(() => {}, 1000)
