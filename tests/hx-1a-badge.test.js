import assert from "node:assert/strict"
import { mkdtempSync } from "node:fs"
import { createServer } from "node:http"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"

import { browserTarget } from "../src/browser.js"
import { safeRealpath } from "../src/skill-switches.js"
import { BLOCKED_CHALLENGE, detectChallenge, recaptchaFrame, WebBrowser } from "../src/web-browse.js"

// Session 1A, a known limit closed: a page that only carries reCAPTCHA's invisible badge asks the person
// nothing, so it can be read. Whatever does ask still stops Kriya, and nothing is sent from a badge page.

const NOTICE = "This site is protected by reCAPTCHA and the Google Privacy Policy and Terms of Service apply."

test("badge: only Google's own invisible anchor counts; everything else about reCAPTCHA is a challenge", () => {
  assert.equal(recaptchaFrame("https://www.google.com/recaptcha/api2/anchor?ar=1&k=x&size=invisible&cb=y"), "badge")
  assert.equal(recaptchaFrame("https://www.recaptcha.net/recaptcha/enterprise/anchor?size=invisible"), "badge")
  assert.equal(recaptchaFrame("https://www.google.com/recaptcha/api2/bframe?k=x"), "popup")
  for (const url of [
    "https://www.google.com/recaptcha/api2/anchor",
    "https://www.google.com/recaptcha/api2/anchor?size=normal",
    "https://www.google.com/recaptcha/api2/anchor?size=normal&size=invisible",
    "https://www.google.com.evil.example/recaptcha/api2/anchor?size=invisible",
    "https://evil.example/recaptcha/api2/anchor?size=invisible",
    "https://newassets.hcaptcha.com/captcha/v1/x?size=invisible",
    "https://challenges.cloudflare.com/turnstile/v0/x?size=invisible",
    "not a url",
  ])
    assert.equal(recaptchaFrame(url), undefined, url)

  assert.equal(detectChallenge({ text: `Docs\n${NOTICE}` }), false)
  assert.equal(detectChallenge({ text: `${NOTICE}\nPlease verify you are human` }), true)
  assert.equal(detectChallenge({ text: "Complete the reCAPTCHA to go on" }), true)
  assert.equal(detectChallenge({ frames: ["https://www.google.com/recaptcha/api2/anchor"] }), true)
})

const chrome = Boolean(browserTarget())
test("badge, in a real browser on a loopback fixture: read, never sent from; a shown challenge, a checkbox or a refusal status still stops", { skip: !chrome && "no Chrome or Chromium on this computer", timeout: 120_000 }, async (t) => {
  const server = createServer((req, res) => {
    const { pathname } = new URL(req.url, "http://x")
    const google = `http://www.google.com:${server.address().port}/recaptcha/api2`
    const page = (body, status = 200) => res.writeHead(status, { "content-type": "text/html" }).end(`<!doctype html><title>Fixture</title><body>${body}`)
    const badge = `<div style="visibility:hidden"><iframe src="${google}/bframe?k=x"></iframe></div><iframe src="${google}/anchor?k=x&size=invisible"></iframe>`
    const form = `<form action="/sent"><input name="q" aria-label="Search"><button>Go</button></form><a href="/next">Next</a>`
    if (pathname.startsWith("/recaptcha/")) return page("frame")
    if (pathname === "/badge") return page(`<h1>Docs</h1><p>${NOTICE}</p>${form}${badge}`)
    if (pathname === "/shown") return page(`<h1>Docs</h1>${badge.replace("visibility:hidden", "")}`)
    if (pathname === "/checkbox") return page(`<h1>Docs</h1><iframe src="${google}/anchor?k=x&size=normal"></iframe>`)
    if (pathname === "/refused") return page(`<h1>Wait</h1>${badge}`, 429)
    if (pathname === "/next") return page("<h1>Next page</h1>")
    if (pathname === "/sent") return page("<h1>Sent</h1>")
    res.writeHead(404).end()
  })
  await new Promise((done) => server.listen(0, "127.0.0.1", done))
  t.after(() => new Promise((done) => (server.closeAllConnections(), server.close(done))))
  const browser = new WebBrowser({
    profileDir: join(safeRealpath(mkdtempSync(join(tmpdir(), "kriya-1a-badge-"))), "profile"),
    // As in hx-web-browse.test.js: every name resolves to a public address, dialled on the fixture
    schemes: ["http:"],
    resolve: async () => ["93.184.216.34"],
    dial: (_address, port) => ({ host: "127.0.0.1", port }),
    args: ["--disable-features=HttpsUpgrades,HttpsFirstBalancedModeAutoEnable"],
  })
  t.after(() => browser.close())
  const site = `http://site.kriya.test:${server.address().port}`

  assert.equal((await browser.open("s", `${site}/badge`)).blocked, undefined)
  await browser.pages.get("s").waitForLoadState("load")
  const read = await browser.read("s")
  assert.equal(read.blocked, undefined, read.note)
  assert.match(read.text, /Docs/)
  const ref = (name) => read.elements.find((e) => e.name === name).ref
  await assert.rejects(browser.submit("s", ref("Search")), /reCAPTCHA.*the person sends it/s)
  await assert.rejects(browser.click("s", ref("Go")), /reCAPTCHA.*the person sends it/s)
  assert.match((await browser.click("s", ref("Next"))).url, /\/next$/)

  for (const path of ["/shown", "/checkbox", "/refused"]) {
    await browser.open("s", `${site}${path}`)
    await browser.pages.get("s").waitForLoadState("load")
    assert.equal((await browser.read("s")).blocked, BLOCKED_CHALLENGE, path)
  }
})
