import assert from "node:assert/strict"
import { test } from "node:test"

import { audioRole } from "../src/edit/director/audio-role.js"

// Owner, 2026-12-10: a person's own sound files say what they are, by code from what was heard
const F = 705_600_000
const asset = (path, seconds) => ({ id: "s1", path, facts: { duration: seconds * F } })
const words = (n) => Array.from({ length: n }, (_, i) => ({ asset: "s1", start: i * F, end: i * F + F / 2 }))
const beats = (n) => Array.from({ length: n }, (_, i) => ({ asset: "s1", t: i * F }))

test("ET-AR-01 a file name that says what it is wins; otherwise speech, length and beat decide", () => {
  assert.equal(audioRole(asset("/x/Big_Whoosh-02.wav", 90), {}).role, "sfx")
  assert.equal(audioRole(asset("/x/rain ambience.mp3", 3), {}).role, "ambience")
  assert.equal(audioRole(asset("C:\\x\\my-voiceover.m4a", 60), {}).role, "voiceover")
  assert.equal(audioRole(asset("/x/lofi_track.mp3", 4), {}).role, "music")
  assert.equal(audioRole(asset("/x/take3.wav", 60), { words: words(40) }).role, "voiceover", "mostly speech")
  assert.equal(audioRole(asset("/x/a.wav", 2), {}).role, "sfx", "short")
  assert.equal(audioRole(asset("/x/a.wav", 120), { beats: beats(200) }).role, "music", "a steady beat")
  assert.equal(audioRole(asset("/x/a.wav", 120), { beats: beats(3) }).role, "ambience")
  assert.equal(audioRole({ id: "s1", path: "/x/a.wav", facts: {} }, {}), null, "not probed yet: no guess")
})
