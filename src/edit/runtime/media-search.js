// Standalone Mode's own search for openly licensed pictures, clips and cited definitions (EDD-52, EDD-57),
// the same rules as Kriya's (Kriya-Tavi lib/editing/media.ts, kept in step by tests): official APIs
// only, no key, only search words leave this computer. Only what reads as public domain, CC0 or CC BY
// passes; share-alike, non-commercial and unknown are dropped, never guessed. Results are data.

import { MEDIA_HOSTS } from "../engine/found-media.js"

const AGENT = "KriyaEditingStudio/1.0 (https://github.com/zuko14/kriya-harness)"
const TIMEOUT_MS = 8_000
const PER_SOURCE = 6
const MAX_VIDEO_BYTES = 80 * 1024 * 1024
const MAX_QUOTE = 100

const clean = (text, max = 160) =>
  String(text ?? "")
    .replace(/<[^>]*>/g, " ")
    .replace(/&[a-z#0-9]+;/gi, " ")
    .replace(/[\u0000-\u001f<>]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max)

/** A licence's rights, or null when it isn't one EDD-52 allows. */
export function readLicence(raw) {
  const text = clean(raw, 60).toLowerCase()
  if (!text || /\b(?:sa|nc|nd)\b|share|non-?commercial|no ?deriv|gfdl|fair use|copyright|all rights/.test(text)) return null
  if (/^(?:cc0|cc-zero|cc zero)\b/.test(text)) return { licence: "CC0", rights: "public_domain" }
  if (/^(?:public domain|pd\b|pdm\b|pd-)/.test(text)) return { licence: "Public domain", rights: "public_domain" }
  const by = /^cc[ -]by(?:[ -](\d(?:\.\d)?))?$/.exec(text)
  return by ? { licence: `CC BY${by[1] ? ` ${by[1]}` : ""}`, rights: "licensed" } : null
}

const onAllowedHost = (url) => {
  try {
    const parsed = new URL(String(url))
    return parsed.protocol === "https:" && MEDIA_HOSTS.includes(parsed.hostname)
  } catch {
    return false
  }
}

async function getJson(url, { signal, get = fetch } = {}) {
  const limit = AbortSignal.timeout(TIMEOUT_MS)
  const response = await get(url, { headers: { "user-agent": AGENT, accept: "application/json" }, redirect: "error", signal: signal ? AbortSignal.any([signal, limit]) : limit })
  if (!response.ok) throw new Error(`answered ${response.status}`)
  return response.json()
}

export function fromWikimedia(data) {
  return Object.values(data?.query?.pages ?? {}).flatMap((page) => {
    const info = page?.imageinfo?.[0]
    const rights = readLicence(info?.extmetadata?.LicenseShortName?.value)
    const mime = String(info?.mime ?? "")
    const kind = mime.startsWith("image/") ? "image" : mime.startsWith("video/") ? "video" : null
    if (!info || !rights || !kind) return []
    if (kind === "video" && !(Number(info.size) > 0 && Number(info.size) <= MAX_VIDEO_BYTES)) return []
    const url = kind === "image" ? (info.thumburl ?? info.url) : info.url
    const thumb = info.thumburl ?? info.url
    if (!onAllowedHost(url) || !onAllowedHost(thumb)) return []
    if (kind === "image" && /\.gif(?:$|\?|\/)/i.test(String(url))) return []
    return [{ id: `wikimedia:${page.pageid}`, source: "wikimedia", kind, title: clean(String(page.title ?? "").replace(/^File:/, "")), url, thumb, width: Number(info.thumbwidth ?? info.width) || null, height: Number(info.thumbheight ?? info.height) || null, ...rights, creator: clean(info.extmetadata?.Artist?.value) || "Unknown", page: String(info.descriptionurl ?? "") }]
  })
}

export function fromNasa(data) {
  return (data?.collection?.items ?? []).flatMap((item) => {
    const meta = item?.data?.[0]
    const thumb = item?.links?.find((l) => l?.render === "image")?.href
    if (!meta?.nasa_id || !onAllowedHost(thumb)) return []
    const url = String(thumb).replace(/~thumb\.(jpg|png)$/i, "~large.$1")
    return [{ id: `nasa:${meta.nasa_id}`, source: "nasa", kind: "image", title: clean(meta.title), url, thumb, width: null, height: null, licence: "Public domain", rights: "public_domain", creator: clean(meta.secondary_creator ?? meta.center) || "NASA", page: `https://images.nasa.gov/details/${encodeURIComponent(meta.nasa_id)}` }]
  })
}

// NASA video (public domain, as its pictures): a result names its file list, read for a 720p-or-smaller MP4
const NASA_VIDEOS = 3
export function nasaVideoFile(list) {
  const files = (Array.isArray(list) ? list : []).map((url) => String(url).replace(/^http:\/\//, "https://")).filter(onAllowedHost)
  return ["~medium.mp4", "~mobile.mp4", "~small.mp4"].map((end) => files.find((url) => url.endsWith(end))).find(Boolean) ?? null
}
export function fromNasaVideos(data) {
  return (data?.collection?.items ?? []).flatMap((item) => {
    const meta = item?.data?.[0]
    const thumb = item?.links?.find((l) => l?.render === "image")?.href
    const list = String(item?.href ?? "")
    if (!meta?.nasa_id || meta.media_type !== "video" || !onAllowedHost(thumb) || !onAllowedHost(list) || !list.endsWith("/collection.json")) return []
    return [{ id: `nasa:${meta.nasa_id}`, source: "nasa", kind: "video", title: clean(meta.title), list, thumb, width: null, height: null, licence: "Public domain", rights: "public_domain", creator: clean(meta.secondary_creator ?? meta.center) || "NASA", page: `https://images.nasa.gov/details/${encodeURIComponent(meta.nasa_id)}` }]
  }).slice(0, NASA_VIDEOS)
}
async function withFiles(found, options) {
  const settled = await Promise.allSettled(found.map(async ({ list, ...item }) => ({ ...item, url: nasaVideoFile(await getJson(list, options)) })))
  return settled.flatMap((s) => (s.status === "fulfilled" && s.value.url ? [s.value] : []))
}

export function fromOpenverse(data) {
  return (data?.results ?? []).flatMap((item) => {
    const rights = readLicence(`${item?.license === "by" ? "cc by" : item?.license === "pdm" ? "pdm" : item?.license} ${item?.license_version ?? ""}`.trim())
    if (!rights || !onAllowedHost(item?.url)) return []
    return [{ id: `openverse:${item.id}`, source: "openverse", kind: "image", title: clean(item.title), url: item.url, thumb: item.url, width: Number(item.width) || null, height: Number(item.height) || null, ...rights, creator: clean(item.creator) || "Unknown", page: String(item.foreign_landing_url ?? "") }]
  })
}

async function searchOne(query, options) {
  const q = encodeURIComponent(query)
  const settled = await Promise.allSettled([
    getJson(`https://commons.wikimedia.org/w/api.php?action=query&format=json&generator=search&gsrnamespace=6&gsrlimit=50&gsrsearch=${q}&prop=imageinfo&iiprop=url%7Cmime%7Csize%7Cextmetadata&iiurlwidth=1920&iiextmetadatafilter=LicenseShortName%7CArtist`, options).then(fromWikimedia),
    getJson(`https://images-api.nasa.gov/search?media_type=image&page_size=${PER_SOURCE}&q=${q}`, options).then(fromNasa),
    getJson(`https://api.openverse.org/v1/images/?page_size=${PER_SOURCE}&license=cc0,pdm,by&q=${q}`, options).then(fromOpenverse),
    getJson(`https://images-api.nasa.gov/search?media_type=video&page_size=${PER_SOURCE}&q=${q}`, options).then((data) => withFiles(fromNasaVideos(data), options)),
  ])
  const all = settled.flatMap((s) => (s.status === "fulfilled" ? s.value : []))
  // Clips keep their room: pictures alone could fill the list
  const clips = all.filter((i) => i.kind === "video").slice(0, PER_SOURCE)
  return { query, items: [...all.filter((i) => i.kind !== "video").slice(0, PER_SOURCE * 2 - clips.length), ...clips] }
}

/** Licensed pictures for these words; nothing found on any failure, as with Kriya's search. */
export async function searchMediaLocal(queries, options = {}) {
  try {
    return await Promise.all((Array.isArray(queries) ? queries : []).slice(0, 8).map((query) => searchOne(clean(query, 80), options)))
  } catch {
    return []
  }
}

export function firstSentence(extract) {
  const text = clean(extract, 600)
  const sentence = /^.+?[.!?](?=\s|$)/.exec(text)?.[0] ?? ""
  if (sentence.length < 12) return null
  if (sentence.length <= MAX_QUOTE) return sentence
  const cut = sentence.slice(0, MAX_QUOTE - 1)
  return `${cut.slice(0, cut.lastIndexOf(" "))}…`
}

export function fromWikipedia(term, data) {
  if (data?.type !== "standard") return null
  const quote = firstSentence(data.extract)
  const page = data?.content_urls?.desktop?.page
  if (!quote || typeof page !== "string" || !page.startsWith("https://en.wikipedia.org/")) return null
  return { term, title: clean(data.title, 80), quote, source: "Wikipedia", page, licence: "CC BY-SA 4.0" }
}

/** Cited definitions; a term with no clear article is left out. */
export async function defineTermsLocal(terms, options = {}) {
  const settled = await Promise.allSettled((Array.isArray(terms) ? terms : []).slice(0, 8).map((term) => getJson(`https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(clean(term, 80).replace(/ /g, "_"))}`, options).then((data) => fromWikipedia(term, data))))
  return settled.flatMap((s) => (s.status === "fulfilled" && s.value ? [s.value] : []))
}
