// Browser integration run (required in Linux CI): node tests/fixtures/hx/budget-chrome.js
// Requires the installed Google Chrome. No remote models or real profile.
import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, readFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { chromium } from "playwright-core"
import { app, scriptedModel } from "./app.js"
import { savePlan } from "../../../src/loop.js"

async function exercise(launch) {
  const prior = process.env.KRIYA_HOME
  const dir = mkdtempSync(join(tmpdir(), "budget-chrome-")),
    cwd = join(dir, "Payroll"),
    home = join(dir, "home")
  mkdirSync(cwd)
  mkdirSync(home)
  let hold
  const model = await scriptedModel(async () => {
    if (hold) await hold.promise
    return "Ready to work."
  })
  let web, browser
  try {
    web = await app(model.url, cwd, {
      home,
      args:["--standalone","--kriya-presets","--budget","--local-model",model.url],
      env: {
        KRIYA_SETTINGS_PANEL: "on",
        KRIYA_MODES3: "on",
        KRIYA_WORK_MODES: "on",
        KRIYA_ACTIVITY_UI: "on",
        KRIYA_COCKPIT: "on",
        KRIYA_EDIT: "off",
        KRIYA_MAX_STEPS: undefined,
        KRIYA_TURN_MINUTES: undefined,
        KRIYA_BUILDER_STEPS: undefined,
        KRIYA_BUILDER_MINUTES: undefined,
        KRIYA_DAILY_CAP_USD: undefined,
        ...launch,
      },
    })
    const { workspace } = await web.call("workspace/create", { path: cwd })
    const { sessionId } = await web.call("session/create", { workspaceId: workspace.workspaceId, agentPreset: "kriya-standard" })
    process.env.KRIYA_HOME = home

    savePlan(cwd, sessionId, { goal: "Complete payroll", steps: [{ title: "Check amounts", done_when: "Tests pass" }] })
    await web.say(sessionId, "Check the payroll")
    browser = await chromium.launch({ channel: "chrome", headless: true })
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } })
    let p = await ctx.newPage()
    const errors = []
    p.on("console", (m) => {
      if (m.type() === "error") errors.push(m.type())
    })
    p.on("pageerror", (e) => errors.push(e.name))
    p.setDefaultTimeout(12000)
    await p.goto(web.url)
    await p.waitForTimeout(2000)
    if (launch) {
      await p.getByText("Title", { exact: true }).first().click()
      await p.locator(".kh-bd-chip").click()
      await p.locator(".kh-bd-modes").waitFor()
      for (const width of [1280, 1024, 768, 360])
        for (const colorScheme of ["light", "dark"]) {
          await p.setViewportSize({ width, height: 800 })
          await p.emulateMedia({ colorScheme })
          await p.waitForTimeout(300)
          for (const [k, n] of Object.entries({ "Lead steps": "9", "Builder steps": "6", "Daily USD limit": "2.00" })) {
            const x = p.getByLabel(k, { exact: true })
            assert.equal(await x.inputValue(), n)
            assert.equal(await x.isDisabled(), true)
          }
          assert.match(await p.locator(".kh-bd").innerText(), /KRIYA_DAILY_CAP_USD/)
          assert.ok(await p.locator(".kh-bd").evaluate((e) => e.scrollWidth === e.clientWidth))
        }
      for (const contents of ["", "{", '{"v":1,"global":{"mode":"continuous"},"projects":{}}']) {
        await p.keyboard.press("Escape")
        writeFileSync(join(home, "budgets.json"), contents)
        await p.locator(".kh-bd-chip").click()
        await p
          .getByText(/Cannot read budgets.json/)
          .first()
          .waitFor()
        assert.ok(await p.locator(".kh-bd").getByRole("button", { name: "Save", exact: true }).isDisabled())
        assert.equal(readFileSync(join(home, "budgets.json"), "utf8"), contents)
      }
      console.log("env & damaged", errors)
      assert.deepEqual(errors, [])
      return
    }
    // Saving the dialog triggers an independent asynchronous chip refresh.
    const chipReady = pattern => p.waitForFunction(({ source, flags }) =>
      new RegExp(source, flags).test(document.querySelector(".kh-bd-chip")?.title ?? ""),
      { source: pattern.source, flags: pattern.flags }, { timeout: 5000 })
    const click = (name) => p.locator(".kh-bd").getByRole("button", { name, exact: true }).click()
    const field = (name) => p.locator(".kh-bd").getByLabel(name, { exact: true })
    const expect = async (word) => p.locator(".kh-bd").getByText(word, { exact: true }).first().waitFor()
    async function inspect(id) {
      await p.waitForTimeout(350)
      const v = await p.evaluate(() => {
        const area = document.querySelector(".kh-bd"),
          bar = area.querySelector(".kh-bd-modes")
        const sizes = [...area.querySelectorAll("button,input:not([type=checkbox]),label,select")]
          .map((e) => [e.ariaLabel || e.textContent, e.offsetWidth, e.offsetHeight])
          .filter((a) => a[1] < 44 || a[2] < 44)
        return {
          overflow: [area, area.closest(".kh-page"), document.documentElement].map((e) => e.scrollWidth - e.clientWidth),
          sizes,
          body: getComputedStyle(area).fontFamily,
          head: getComputedStyle(area.querySelector("h2")).fontFamily,
          ink: getComputedStyle(area).color,
          ring: getComputedStyle(document.activeElement).outlineWidth,
          position: bar.offsetTop,
          fonts: [...document.fonts].filter((f) => f.family.includes("KH ") && f.status === "loaded").map((f) => f.family),
        }
      })
      assert.equal(v.ring, "2px")
      assert.ok(v.fonts.includes("KH Newsreader") && v.fonts.includes("KH Geist"))
      assert.equal(v.ink, id.endsWith("dark") ? "rgb(242, 234, 223)" : "rgb(19, 41, 43)")
      assert.ok(v.overflow.every((n) => n === 0))
      assert.equal(v.sizes.length, 0)
      assert.match(v.body, /KH Geist/)
      assert.match(v.head, /KH Newsreader/)
    }
    async function menus() {
      await p.locator(".kh-ac-dock").waitFor()
      for (const cmd of ["+", "/", "@", "mode"]) {
        if (cmd === "+") await p.getByRole("button", { name: /Add files or run/ }).click()
        else if (cmd === "mode") await p.locator(".kh-wm-chip").click()
        else {
          await p.locator("[contenteditable=true]").first().click()
          await p.keyboard.type(cmd)
        }
        const menu = p.locator(cmd === "mode" ? ".kh-wm-pop" : "[role=menu]:visible,[role=listbox]:visible").first()
        await menu.waitFor()
        await p.waitForTimeout(360)
        const top = await menu.evaluate((e) => {
          const r = e.getBoundingClientRect()
          const hit = (x, y) => e.contains(document.elementFromPoint(x, y))
          return [
            r.x,
            r.y,
            r.right,
            r.bottom,
            hit(r.x + r.width / 2, r.y + 10),
            hit(r.x + r.width / 2, r.bottom - 10),
            r.right <= innerWidth + 1 && r.x >= -1 && r.y >= -1 && r.bottom <= innerHeight + 1,
          ]
        })

        assert.ok(top.slice(4).every(Boolean))
        await p.keyboard.press("Escape")
        if (["/", "@"].includes(cmd)) await p.keyboard.press("Backspace")
      }
    }
    await p.getByText("Title", { exact: true }).first().click()
    await p.locator(".kh-bd-chip").waitFor()
    hold = Promise.withResolvers()
    await web.say(sessionId,"Keep working")
    await web.until(()=>model.requests.some(r=>JSON.stringify(r.messages).includes("Keep working")), "held turn never started")
    await p.locator(".kh-bd-chip").click()
    await click("Continuous")
    await click("Save")
    await expect("Saved")
    await p.locator(".kh-bd").getByText(/Active.*150 steps/).waitFor()
    await p.keyboard.press("Escape")
    for (const width of [360,768,1024,1280]) for (const colorScheme of ["light","dark"]) {
      await p.setViewportSize({width,height:800})
      await p.emulateMedia({colorScheme})
      const chip = p.locator(".kh-bd-chip")
      await chipReady(/Active.*150 steps.*Next.*Continuous/)
      assert.match(await chip.getAttribute("aria-label"),/Active.*150 steps.*Next.*Continuous/)
      assert.match(await chip.innerText(),/150.*→/)
      assert.ok(await chip.evaluate(e=>{
        const r=e.getBoundingClientRect()
        return r.width>=44 && r.height>=44 && r.left>=0 && r.right<=innerWidth && document.documentElement.scrollWidth<=innerWidth
      }))
    }
    await p.locator(".kh-bd-chip").click()
    await click("Custom")
    await field("Repeat-call brake").fill("9")
    await click("Save")
    await expect("Saved")
    await chipReady(/Next.*Custom.*builder.*9 repeats/i)
    assert.match(await p.locator(".kh-bd-chip").getAttribute("title"),/Next.*Custom.*builder.*9 repeats/i)
    await click("Standard")
    await click("Save")
    await expect("Saved")
    await p.locator(".kh-bd").getByText(/Active.*150 steps/).waitFor()
    await click("Reset to global")
    await click("Confirm reset")
    await expect("Inherits global")
    await p.keyboard.press("Escape")
    hold.resolve()
    await p.waitForTimeout(800)
    await p.evaluate(()=>window.dispatchEvent(new Event("kh-budget-changed")))
    for (const width of [1280, 1024, 768, 360])
      for (const colorScheme of ["light", "dark"]) {
        const id = "s" + width + colorScheme
        await p.setViewportSize({ width, height: 800 })
        await p.emulateMedia({ colorScheme })
        await p.waitForTimeout(500)
        await menus()
        await p.locator(".kh-bd-chip").click()
        await click("Global default")
        await click("Long")
        await expect("Unsaved changes")
        await field("Daily USD limit").fill("3")
        await click("Save")
        await expect("Saved")
        const checkCap = () => p.evaluate(async () => (await (await fetch("/api/kriya.models")).json()).own?.cap.limit)
        assert.equal(await checkCap(), "$3.00")
        await field("Daily USD limit").fill("")
        await click("Save")
        await expect("Saved")
        const dev = await p.evaluate(async () => (await (await fetch("/api/kriya.models")).json()).own?.cap)
        assert.equal(dev?.limit, null)
        await click("This project")
        await click("Continuous")
        await expect("No daily spend cap is set — paid API calls won't stop on cost")
        await field("Daily USD limit").fill("2")
        await field("Soft warning (%)").fill("75")
        await click("Save")
        await expect("Saved")
        await chipReady(/Continuous · \$2\.00/)
        assert.match(await p.locator(".kh-bd-chip").getAttribute("title"), /Continuous · \$2.00/)
        await click("Custom")
        await field("No limit for Lead steps").uncheck()
        await field("Lead steps").fill("220")
        await field("No limit for Builder steps").check()
        await field("Repeat-call brake").fill("1")
        await click("Save")
        await expect(/Repeat-call brake needs/)
        await field("Repeat-call brake").fill("8")
        await click("Save")
        await expect("Saved")
        await click("Reset to global")
        await click("Confirm reset")
        await expect("Inherits global")
        assert.equal(await field("Lead steps").inputValue(), "400")
        await click("Global default")
        await click("Standard")
        await click("Save")
        await expect("Saved")
        await p.keyboard.press("Escape")
        await p.getByRole("button", { name: "More", exact: true }).click()
        await p.getByText("Kriya settings", { exact: true }).first().click()
        await p.locator(".kh-bd-modes button").first().focus()
        await p.keyboard.press("ArrowRight")
        await expect("Unsaved changes")
        await inspect(id)
        await click("Save")
        await expect("Saved")
        await click("Reset to global")
        await click("Confirm reset")
        await p.setViewportSize({ width: 1280, height: 800 })
        await p.waitForTimeout(400)
        await p.getByText("Title", { exact: true }).first().click()
        await p.locator(".kh-bd-chip").waitFor()
        console.log("done", id, errors)
      }
    assert.deepEqual(errors, [])
  } finally {
    hold?.resolve()
    await browser?.close()
    await web?.stop()
    await model.close()
    if (prior === undefined) delete process.env.KRIYA_HOME
    else process.env.KRIYA_HOME = prior
    rmSync(dir, { recursive: true, force: true, maxRetries: 3 })
  }
}
await exercise()
await exercise({ KRIYA_MAX_STEPS: "9", KRIYA_BUILDER_STEPS: "6", KRIYA_DAILY_CAP_USD: "2" })
