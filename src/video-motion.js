// V41-07. Only original declarative layers. No markup, stylesheets, scripts,
// paths, project modules or callbacks cross the renderer boundary.
import { hash } from "node:crypto"
import { release } from "node:os"
import { isDeepStrictEqual } from "node:util"
import { mediaInput, mediaTool } from "./video-footage.js"
import { sourceDigest } from "./video-interchange.js"
import { decodeMaster } from "./video-preflight.js"

// Existing playwright-core 1.64.1 (Apache-2.0). Its external Chromium
// revision 1248 is used in place, never installed or redistributed here.
export const rendererBuild = "playwright-core@1.64.1/chromium-1248/156.0.8078.4"
const environment = Object.freeze([process.platform, process.arch, release(), rendererBuild, "layers-v1"])
const digest = (value) => hash("sha256", JSON.stringify(value))
const integer = Number.isSafeInteger
const positive = (n) => integer(n) && n > 0 && n <= 1000000
const sha = (s) => typeof s === "string" && /^[a-f0-9]{64}$/.test(s)
const record = (x) => x && Object.getPrototypeOf(x) === Object.prototype
const vector = (x, n) => Array.isArray(x) && x.length === n && x.every((v) => Number.isFinite(v) && Math.abs(v) <= 100000)
const rect = (x) => vector(x, 4) && x[0] < x[2] && x[1] < x[3]
const inside = (r, b) => rect(r) && r[0] >= b[0] && r[1] >= b[1] && r[2] <= b[2] && r[3] <= b[3]
const identifier = (s) => typeof s === "string" && /^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(s)
function validateMotion(ok, field) {
  if (!ok) throw Error("Invalid motion " + field)
}
function fields(value, allowed) {
  validateMotion(record(value) && Object.keys(value).every((k) => allowed.includes(k)), "fields")
}
function timing({ rate, frames }) {
  validateMotion(positive(frames) && frames <= 3600 && vector(rate, 2) && rate.every(positive), "timing")
}
function resources(data, hashes, magic) {
  validateMotion(Array.isArray(data) && Array.isArray(hashes) && data.length === hashes.length && data.length <= 32, "resources")
  data.forEach((base64, i) => {
    validateMotion(typeof base64 === "string" && base64.length <= 4000000, "resource size")
    const bytes = Buffer.from(base64, "base64")
    validateMotion(
      bytes.toString("base64") === base64 && bytes.subarray(0, 4).toString("hex") === magic && hash("sha256", bytes) === hashes[i],
      "resource digest",
    )
    if (magic === "89504e47")
      validateMotion(
        bytes.subarray(0, 8).toString("hex") === "89504e470d0a1a0a" &&
          bytes.toString("ascii", 12, 16) === "IHDR" &&
          positive(bytes.readUInt32BE(16)) &&
          positive(bytes.readUInt32BE(20)) &&
          bytes.readUInt32BE(16) * bytes.readUInt32BE(20) <= 8294400,
        "image size",
      )
    else validateMotion(bytes.readUInt32BE(16) <= 16777216, "font size")
  })
}

// Static inspection is available without loading a browser. The person
// reviews the entire JSON revision including input, licence and timing.
export function inspectMotion(job) {
  fields(job, [
    "component",
    "componentHash",
    "licenseRef",
    "propsSchema",
    "props",
    "seed",
    "rate",
    "frames",
    "rendererBuild",
    "fontHashes",
    "assetHashes",
    "expectedBounds",
    "allowedBlank",
    "fonts",
    "assets",
    "kitHash",
  ])
  const { component, licenseRef, propsSchema, props, seed, frames, expectedBounds, allowedBlank, kitHash } = job
  validateMotion(JSON.stringify(job).length <= 16000000, "size")
  timing(job)
  validateMotion(
    typeof licenseRef === "string" &&
      licenseRef.trim() &&
      licenseRef.length <= 256 &&
      integer(seed) &&
      (!Object.hasOwn(job, "kitHash") || sha(kitHash)),
    "identity",
  )
  validateMotion(job.rendererBuild === rendererBuild, "renderer")
  validateMotion(record(propsSchema) && record(props) && Object.keys(propsSchema).length === Object.keys(props).length, "props")
  for (const [key, type] of Object.entries(propsSchema)) {
    validateMotion(
      identifier(key) && type === "string" && Object.hasOwn(props, key) && typeof props[key] === type && props[key].length <= 512,
      "text prop",
    )
  }
  resources(job.fonts ?? [], job.fontHashes, "774f4632")
  resources(job.assets ?? [], job.assetHashes, "89504e47")
  fields(component, ["width", "height", "layers"])
  const { width, height, layers } = component
  validateMotion(
    positive(width) && positive(height) && width <= 3840 && height <= 2160 && Array.isArray(layers) && layers.length && layers.length <= 32,
    "scene",
  )
  validateMotion(
    record(expectedBounds) && Object.keys(expectedBounds).length === layers.length && new Set(layers.map((l) => l.id)).size === layers.length,
    "required layers",
  )
  validateMotion(
    Array.isArray(allowedBlank) && allowedBlank.length < frames && allowedBlank.every((i) => integer(i) && i >= 0 && i < frames),
    "blank frames",
  )
  for (const layer of layers) {
    fields(layer, ["id", "type", "rect", "color", "velocity", "textProp", "font", "asset", "hidden"])
    const { id, type, color, velocity, textProp, font, asset, hidden } = layer
    validateMotion(
      identifier(id) && ["html", "css", "canvas", "svg"].includes(type) && rect(layer.rect) && inside(expectedBounds[id], [0, 0, width, height]),
      "layer",
    )
    validateMotion(
      velocity !== null &&
        inside(layer.rect, [0, 0, width, height]) &&
        layer.rect.every(integer) &&
        typeof color === "string" &&
        /^#[a-f0-9]{6}$/i.test(color) &&
        vector(velocity ?? [0, 0], 2),
      "geometry",
    )
    validateMotion(hidden === undefined || (Array.isArray(hidden) && hidden.every((i) => integer(i) && i >= 0 && i < frames)), "hidden frames")
    if (textProp !== undefined || font !== undefined)
      validateMotion(type === "html" && identifier(textProp) && Object.hasOwn(props, textProp) && integer(font) && job.fontHashes[font], "font")
    if (asset !== undefined) validateMotion(type === "canvas" && integer(asset) && job.assetHashes[asset], "asset")
  }
  const componentHash = digest(component)
  validateMotion(job.componentHash === undefined || componentHash === job.componentHash, "revision")
  return { componentHash, environment, reviewHash: digest([environment, { ...job, componentHash }]) }
}

function checkTiming(job, encoded, issues) {
  const { pts, timeBase, end } = encoded ?? {}
  if (!Array.isArray(pts) || !vector(timeBase, 2) || !timeBase.every(positive) || !integer(pts[0])) return issues.add("encoded-unknown")
  const [num, den] = job.rate
  const onGrid = (p, i) =>
    integer(p) && (BigInt(p) - BigInt(pts[0])) * BigInt(timeBase[0]) * BigInt(num) === BigInt(i) * BigInt(timeBase[1]) * BigInt(den)
  if (pts.length !== job.frames || !onGrid(end, job.frames)) issues.add("encoded-count")
  for (let i = 0; i < pts.length; i++) if (!onGrid(pts[i], i)) issues.add("pts:" + i)
}

// Pure diagnostics never grant a rendering receipt.
export function checkMotion(job, sequential, repeated, encoded) {
  timing(job)
  const issues = new Set()
  const byIndex = new Map(sequential.map((row) => [row.index, row]))
  for (const rows of [sequential, repeated]) {
    if (rows.length !== job.frames || new Set(rows.map((row) => row.index)).size !== job.frames) issues.add("frame-count")
    for (const row of rows) {
      const i = row.index
      if (!integer(i) || i < 0 || i >= job.frames || (rows === sequential && rows[i] !== row)) issues.add("frame-order")
      if (row.ready !== true) issues.add("late:" + i)
      if (typeof row.blank !== "boolean" || (row.blank && !job.allowedBlank.includes(i))) issues.add("blank:" + i)
      if (!row.blank || !job.allowedBlank.includes(i))
        for (const [id, box] of Object.entries(job.expectedBounds)) {
          if (!inside(row.bounds?.[id], box)) issues.add("bounds:" + i + ":" + id)
        }
      if (!sha(row.hash) || !isDeepStrictEqual(row, byIndex.get(i))) issues.add("unstable:" + i)
    }
  }
  if (encoded !== undefined) checkTiming(job, encoded, issues)
  return { issues: [...issues] }
}

// External animation tools supply already rendered PNG bytes in display order.
export function inspectSequence({ tool, rate, frames, images, hashes }) {
  timing({ rate, frames })
  validateMotion(
    ["Manim", "Motion Canvas"].includes(tool) && Array.isArray(images) && images.length === frames && hashes?.length === frames,
    "sequence",
  )
  for (let i = 0; i < frames; i++) resources([images[i]], [hashes[i]], "89504e47")
  return { state: "static", fullFrame: false, rate, frames, sequenceHash: digest([tool, rate, hashes]) }
}

function shuffled(indices, seed) {
  const order = indices.slice()
  let state = seed >>> 0
  for (let i = order.length - 1; i > 0; i--) {
    state = (Math.imul(1664525, state) + 1013904223) >>> 0
    const j = state % (i + 1)
    ;[order[i], order[j]] = [order[j], order[i]]
  }
  if (order.length > 1 && order.every((v, i) => v === indices[i])) order.reverse()
  return order
}

async function launch() {
  const { chromium } = await import("playwright-core")
  const { default: pkg } = await import("playwright-core/package.json", { with: { type: "json" } })
  validateMotion(pkg.version === "1.64.1", "playwright")
  validateMotion(!process.env.PLAYWRIGHT_BROWSERS_PATH && chromium.executablePath().includes("chromium-1248"), "browser cache")
  return chromium.launch({
    channel: "chromium",
    chromiumSandbox: true,
    env: {},
    timeout: 10000,
    args: ["--disable-background-networking", "--host-resolver-rules=MAP * ~NOTFOUND", "--disable-gpu"],
  })
}

async function render(browser, job, indices) {
  validateMotion(rendererBuild.endsWith("/" + browser.version()), "build")
  const {
    component: { width, height, layers },
    props,
    fonts = [],
    assets = [],
    rate,
  } = job
  const context = await browser.newContext({
    offline: true,
    serviceWorkers: "block",
    acceptDownloads: false,
    permissions: [],
    viewport: { width, height },
    deviceScaleFactor: 1,
    locale: "en-US",
    timezoneId: "UTC",
  })
  let attempted = false
  await context.route("**/*", (route) => {
    attempted = true
    return route.abort()
  })
  const page = await context.newPage()
  await page.setContent(
    `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'"><style>body{margin:0;background:black;overflow:hidden}body>*{position:absolute;overflow:hidden}</style><body></body>`,
  )
  const screenshot = async () => page.screenshot({ type: "png", timeout: 5000 })
  const empty = await screenshot()
  await page.evaluate(
    async ({ layers, props, fonts, assets }) => {
      for (const [i, data] of fonts.entries()) {
        const face = new FontFace("motion" + i, Uint8Array.fromBase64(data))
        document.fonts.add(await face.load())
      }
      const images = await Promise.all(
        assets.map(async (data) => {
          const img = new Image()
          img.src = "data:image/png;base64," + data
          await img.decode()
          return img
        }),
      )
      for (const layer of layers) {
        const {
          type,
          rect: [x, y, r, b],
          asset,
          color,
          textProp,
          font,
        } = layer
        const el =
          type === "svg"
            ? document.createElementNS("http://www.w3.org/2000/svg", "svg")
            : document.createElement(type === "canvas" ? "canvas" : "div")
        const w = r - x,
          h = b - y
        el.style.width = w + "px"
        el.style.height = h + "px"
        if (type === "canvas") {
          el.width = w
          el.height = h
          const ctx = el.getContext("2d")
          ctx.fillStyle = color
          if (asset !== undefined) ctx.drawImage(images[asset], 0, 0, w, h)
          else ctx.fillRect(0, 0, w, h)
        } else if (type === "svg") {
          const shape = document.createElementNS(el.namespaceURI, "rect")
          shape.setAttribute("width", "100%")
          shape.setAttribute("height", "100%")
          shape.setAttribute("fill", color)
          el.append(shape)
        } else if (textProp !== undefined) {
          el.style.font = h + "px/" + h + "px motion" + font
          el.style.color = color
          el.textContent = props[textProp]
        } else el.style.backgroundColor = color
        document.body.append(el)
      }
      document.body.getBoundingClientRect()
      await document.fonts.ready
    },
    { layers, props, fonts, assets },
  )

  let poster
  const reference = []
  async function capture(index, save) {
    const { ready, bounds } = await page.evaluate(
      ({ layers, index, rate }) => {
        const bounds = {}
        for (const [
          k,
          {
            id,
            rect: [x, y],
            velocity: [vx, vy] = [0, 0],
            hidden = [],
          },
        ] of layers.entries()) {
          const el = document.body.children[k]
          el.style.visibility = hidden.includes(index) ? "hidden" : "visible"
          el.style.left = x + (vx * index * rate[1]) / rate[0] + "px"
          el.style.top = y + (vy * index * rate[1]) / rate[0] + "px"
          const b = el.getBoundingClientRect()
          if (el.style.visibility === "visible" && el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight)
            bounds[id] = [b.left, b.top, b.right, b.bottom]
        }
        return { bounds, ready: document.fonts.status === "loaded" && [...document.fonts].every((f) => f.status === "loaded") }
      },
      { layers, index, rate },
    )
    const png = await screenshot()
    poster ??= png.toString("base64")
    if (save) {
      // A small spatial reference for lossy output. Full-resolution seek
      // comparisons still use the exact screenshot hash.
      reference.push(
        await page.evaluate(async (data) => {
          const bitmap = await createImageBitmap(new Blob([Uint8Array.fromBase64(data)], { type: "image/png" }), {
            resizeWidth: 32,
            resizeHeight: 18,
            resizeQuality: "high",
          })
          const ctx = new OffscreenCanvas(32, 18).getContext("2d")
          ctx.drawImage(bitmap, 0, 0)
          bitmap.close()
          return Array.from(ctx.getImageData(0, 0, 32, 18).data).filter((_, i) => i % 4 !== 3)
        }, png.toString("base64")),
      )
    }
    const blank = png.equals(empty)
    // A box can exist but contribute no visible pixels (covered or transparent).
    if (!blank && layers.length > 1)
      for (const [k, { id }] of layers.entries()) {
        if (!bounds[id]) continue
        await page.evaluate((k) => (document.body.children[k].style.visibility = "hidden"), k)
        if (png.equals(await screenshot())) delete bounds[id]
        await page.evaluate((k) => (document.body.children[k].style.visibility = "visible"), k)
      }
    validateMotion(!attempted, "isolation")
    return { index, ready, blank, bounds, hash: hash("sha256", png) }
  }
  const sequential = [],
    repeated = []
  for (const i of indices) sequential.push(await capture(i, true))
  for (const i of shuffled(indices, job.seed)) repeated.push(await capture(i))
  return { sequential, repeated, poster, reference }
}

// Decoding stays on the host after the browser closes. Never accept a
// caller-supplied timestamp list or a path inside the renderer.
async function compareMaster(master, encoded, job, reference, issues) {
  if (!isDeepStrictEqual(encoded.displaySize, [job.component.width, job.component.height])) {
    issues.push("geometry")
    return
  }
  const size = 32 * 18 * 3
  try {
    const { data } = await mediaTool(
      "ffmpeg",
      [
        "-v",
        "error",
        "-xerror",
        ...mediaInput(master),
        "-map",
        "0:" + encoded.stream,
        "-vf",
        "scale=32:18:flags=area",
        "-fps_mode",
        "passthrough",
        "-pix_fmt",
        "rgb24",
        "-f",
        "rawvideo",
        "-",
      ],
      { limit: size * job.frames },
    )
    if (data.length !== size * job.frames || (await sourceDigest(master)) !== encoded.digest) throw Error()
    for (const [i, expected] of reference.entries()) {
      const actual = data.subarray(i * size, (i + 1) * size)
      const distance = actual.reduce((sum, v, k) => sum + Math.abs(v - expected[k]), 0)
      const signal = expected.reduce((sum, v) => sum + v, 0)
      if (!job.allowedBlank.includes(i) && !actual.some((v) => v > 3)) issues.push("encoded-blank:" + i)
      if (distance > Math.min(size * 12, signal * 0.35 + size * 2)) issues.push("encoded-content:" + i)
    }
  } catch {
    issues.push("encoded-unknown")
  }
}

export async function previewMotion(input, approval, options = {}) {
  const job = structuredClone(input)
  const review = inspectMotion(job)
  const pending = { ...review, fullFrame: false }
  if (review.reviewHash !== approval) return { ...pending, state: "review-required" }
  const { sample, master } = options
  const baseline = options.baseline && { reviewHash: options.baseline.reviewHash, baselineHash: options.baseline.baselineHash }
  validateMotion(sample === undefined || Array.isArray(sample), "sample")
  const indices = sample ? [...sample] : Array.from({ length: job.frames }, (_, i) => i)
  validateMotion(
    indices.length &&
      indices.length <= job.frames &&
      indices.every((i) => integer(i) && i >= 0 && i < job.frames) &&
      new Set(indices).size === indices.length,
    "sample",
  )
  let browser, timer, captures
  try {
    browser = await (options.launch ?? launch)()
    captures = await Promise.race([
      render(browser, job, indices),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(Error("timeout")), 120000)
      }),
    ])
  } catch {
    return { ...pending, state: "unknown", recovery: "Isolated preview unavailable. Use static inspection." }
  } finally {
    clearTimeout(timer)
    await browser?.close().catch(() => {})
  }
  const { sequential, repeated, poster } = captures
  const hashes = sequential.map((row) => row.hash)
  const encoded = !sample && master ? await decodeMaster(master) : undefined
  const { issues } = checkMotion(job, sequential, repeated, encoded)
  if (encoded?.state === "decoded" && !issues.length) await compareMaster(master, encoded, job, captures.reference, issues)
  const report = { ...pending, indices, hashes, poster, issues }
  if (sample) return { ...report, state: "sample", issues: issues.filter((i) => i !== "frame-count" && i !== "frame-order") }
  if (issues.includes("encoded-unknown")) return { ...report, state: "unknown" }
  if (issues.length) return { ...report, state: "failed" }
  const baselineHash = digest([review.reviewHash, hashes])
  if (baseline && baseline.reviewHash !== review.reviewHash) return { ...report, baselineHash, state: "baseline-required" }
  if (baseline && baseline.baselineHash !== baselineHash) return { ...report, state: "failed", issues: ["baseline"] }
  if (!encoded || encoded.state !== "decoded") return { ...report, baselineHash, state: "captured" }
  if (!baseline) return { ...report, baselineHash, state: "baseline-required" }
  return { ...report, baselineHash, masterHash: encoded.digest, state: "verified", fullFrame: true }
}
