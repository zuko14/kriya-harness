import assert from "node:assert/strict"
import { test } from "node:test"

import { defineTermsLocal, readLicence, searchMediaLocal } from "../src/edit/runtime/media-search.js"

// Standalone's own licensed search: the same rules as Kriya's lib/editing/media.ts (EDD-52), no network in tests.

const json = (body) => ({ ok: true, json: async () => body })
const WIKI = { query: { pages: {
  1: { pageid: 1, title: "File:Lab.jpg", imageinfo: [{ mime: "image/jpeg", url: "https://upload.wikimedia.org/a/Lab.jpg", thumburl: "https://upload.wikimedia.org/t/Lab.jpg", thumbwidth: 1920, thumbheight: 1080, descriptionurl: "https://commons.wikimedia.org/wiki/File:Lab.jpg", extmetadata: { LicenseShortName: { value: "CC BY 4.0" }, Artist: { value: "<b>Ana</b>" } } }] },
  2: { pageid: 2, title: "File:Shared.jpg", imageinfo: [{ mime: "image/jpeg", url: "https://upload.wikimedia.org/a/S.jpg", extmetadata: { LicenseShortName: { value: "CC BY-SA 4.0" } } }] },
  3: { pageid: 3, title: "File:Elsewhere.jpg", imageinfo: [{ mime: "image/jpeg", url: "https://evil.example/x.jpg", extmetadata: { LicenseShortName: { value: "CC0" } } }] },
} } }

test("ET-MS-L01 licences: CC0, public domain and CC BY pass; share-alike, non-commercial and unknown don't", () => {
  assert.equal(readLicence("CC0")?.rights, "public_domain")
  assert.equal(readLicence("Public domain")?.rights, "public_domain")
  assert.equal(readLicence("CC BY 4.0")?.licence, "CC BY 4.0")
  for (const bad of ["CC BY-SA 4.0", "CC BY-NC 2.0", "CC BY-ND", "GFDL", "", "All rights reserved"]) assert.equal(readLicence(bad), null, bad)
})

test("ET-MS-L02 Standalone search keeps only allowed licences on allowed hosts, and a failing source is left out", async () => {
  const get = async (url) => {
    if (url.startsWith("https://commons.wikimedia.org/")) return json(WIKI)
    if (url.startsWith("https://images-api.nasa.gov/")) throw new Error("down")
    return json({ results: [{ id: "o1", license: "by-nc", url: "https://live.staticflickr.com/x.jpg" }] })
  }
  const [result] = await searchMediaLocal(["drug trial lab"], { get })
  assert.equal(result.query, "drug trial lab")
  assert.deepEqual(result.items.map((i) => [i.id, i.licence, i.creator]), [["wikimedia:1", "CC BY 4.0", "Ana"]])
  assert.deepEqual(await searchMediaLocal("not a list", { get }), [])
})

test("ET-MS-L03 definitions are quoted from English Wikipedia only", async () => {
  const get = async (url) => json(url.includes("Insulin") ? { type: "standard", title: "Insulin", extract: "Insulin is a peptide hormone produced by beta cells. More.", content_urls: { desktop: { page: "https://en.wikipedia.org/wiki/Insulin" } } } : { type: "disambiguation" })
  const found = await defineTermsLocal(["Insulin", "Mercury"], { get })
  assert.deepEqual(found.map((d) => [d.term, d.quote]), [["Insulin", "Insulin is a peptide hormone produced by beta cells."]])
})

test("ET-MS-L04 NASA video: public domain clips, a 720p-or-smaller MP4 from its own host, at most three a search", async () => {
  const item = (id, extra = {}) => ({ href: `https://images-assets.nasa.gov/video/${id}/collection.json`, data: [{ nasa_id: id, media_type: "video", title: `Launch ${id}`, center: "KSC" }], links: [{ render: "image", href: `https://images-assets.nasa.gov/video/${id}/${id}~thumb.jpg` }], ...extra })
  const get = async (url) => {
    if (url.startsWith("https://images-api.nasa.gov/search?media_type=video")) return json({ collection: { items: [item("v1"), item("v2"), item("v3"), item("v4"), item("bad", { href: "https://evil.example/c.json" })] } })
    if (url.includes("/video/v2/")) return json(["http://images-assets.nasa.gov/video/v2/v2~orig.mp4"])
    if (url.includes("/collection.json")) { const id = url.split("/")[4]; return json([`http://images-assets.nasa.gov/video/${id}/${id}~orig.mp4`, `http://images-assets.nasa.gov/video/${id}/${id}~medium.mp4`, `http://images-assets.nasa.gov/video/${id}/${id}~mobile.mp4`]) }
    return json({})
  }
  const [result] = await searchMediaLocal(["rocket launch"], { get })
  const clips = result.items.filter((i) => i.kind === "video")
  assert.deepEqual(clips.map((c) => [c.id, c.url, c.rights]), [["nasa:v1", "https://images-assets.nasa.gov/video/v1/v1~medium.mp4", "public_domain"], ["nasa:v3", "https://images-assets.nasa.gov/video/v3/v3~medium.mp4", "public_domain"]], "no original-size file, nothing off NASA's host")
  assert.ok(clips.every((c) => !("list" in c)))
})
