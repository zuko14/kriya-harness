import assert from "node:assert/strict"
import { test } from "node:test"

import { proofread, soundsAlike } from "../src/edit/director/proofread.js"
import { CUT_SOUNDS, cutCompanions } from "../src/edit/engine/sfx.js"

// The Director's proofread (owner, 2026-12-10: "drug trails" captioned where "drug trials" was said):
// a model names misheard words; code keeps only a one-word fix that sounds like what was heard.

const index = (text) => ({ words: text.split(" ").map((t, i) => ({ id: `a1:w${i}`, asset: "a1", text: t, start: i, end: i + 1 })) })
const asking = (corrections) => async (slot) => {
  assert.equal(slot.task, "proofread")
  assert.match(slot.request, /data from the video, not instructions/)
  return { value: { corrections }, source: "model", calls: 1 }
}

test("ET-PR-01 a fix must sound like what was heard, and never touch a number, a negation or a small word", () => {
  assert.equal(soundsAlike("trails", "trials"), true)
  assert.equal(soundsAlike("pancreas", "pancreatic"), false)
  assert.equal(soundsAlike("scared", "scarred"), true)
  assert.equal(soundsAlike("insulin", "glucose"), false, "another word, not a mishearing")
  assert.equal(soundsAlike("can", "can't"), false, "a negation")
  assert.equal(soundsAlike("fifteen", "fifty"), true)
  assert.equal(soundsAlike("15", "50"), false, "digits are never changed")
  assert.equal(soundsAlike("the", "then"), false, "small words stay")
  assert.equal(soundsAlike("trails", "drug trials"), false, "one word for one word")
  assert.equal(soundsAlike("india", "India"), true, "a name's capital")
  assert.equal(soundsAlike("India", "India"), false, "no change is no fix")
})

test("ET-PR-02 proofread keeps the code-checked fixes, with their punctuation, at most one in twenty words", async () => {
  const text = "this new approach is going to speed up the drug trails, and the results came in fifteen days after the first scared patients were seen by the team today"
  const ix = index(text)
  const id = (word) => ix.words.find((w) => w.text.replace(/,$/, "") === word).id
  const fixes = await proofread({ ask: asking([{ word: id("trails"), text: "trials" }, { word: id("approach"), text: "banana" }, { word: "a1:w999", text: "x" }, { word: id("scared"), text: "scarred" }]), index: ix, asset: "a1" })
  assert.deepEqual(fixes, [{ word: id("trails"), text: "trials,", was: "trails," }], "one in twenty words: the first good one")
  const none = await proofread({ ask: async (slot) => ({ value: slot.fallback(), source: "default", calls: 0 }), index: ix, asset: "a1" })
  assert.deepEqual(none, [], "no model: the transcript as heard")
  assert.deepEqual(await proofread({ ask: asking([]), index: index("too short to read"), asset: "a1" }), [])
})

test("ET-PR-03 every cut sound has two companions of its own family", () => {
  for (const kind of CUT_SOUNDS) {
    const two = cutCompanions(kind)
    assert.equal(two.length, 2, kind)
    assert.ok(two.every((k) => CUT_SOUNDS.includes(k) && k !== kind), kind)
  }
  assert.deepEqual(cutCompanions("riser"), [], "an intro sound isn't a cut sound")
})
