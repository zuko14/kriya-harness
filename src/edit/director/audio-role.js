// What a person's own sound file is, said by code from what the index heard (owner, 2026-12-10: "the
// user adding audio files … where each should be used, the classification"): music has a beat, a
// voice-over is mostly speech, a sound effect is short, ambience is long with neither. A file name
// that says what it is wins over a guess. Only an asset with no role gets one; the person's own stays.

const FLICKS = 705_600_000
const NAMED = [
  [/\b(?:sfx|fx|whoosh|swoosh|swish|hit|boom|impact|click|pop|riser|stinger|transition|ding|zap)\b/i, "sfx"],
  [/\b(?:ambien(?:ce|t)|room ?tone|atmos|rain|crowd|nature|wind|traffic|forest|cafe|city)\b/i, "ambience"],
  [/\b(?:vo|voice ?over|voiceover|narration|narrator|voice)\b/i, "voiceover"],
  [/\b(?:music|song|track|beat|bgm|instrumental|theme|score|lofi|lo-fi)\b/i, "music"],
]
export const AUDIO_ROLES = ["music", "voiceover", "sfx", "ambience"]

/**
 * @param {{ id: string, path: string, facts?: { duration?: number } }} asset
 * @param {{ words?: object[], beats?: object[] }} index
 * @returns {{ role: string, why: string } | null}
 */
export function audioRole(asset, index) {
  const name = String(asset.path ?? "").split(/[\\/]/).at(-1).replace(/\.[a-z0-9]{1,5}$/i, "").replace(/[_.-]+/g, " ")
  for (const [pattern, role] of NAMED) if (pattern.test(name)) return { role, why: "its file name says so" }
  const duration = asset.facts?.duration ?? 0
  if (!duration) return null
  const spoken = (index.words ?? []).filter((w) => w.asset === asset.id).reduce((sum, w) => sum + Math.max(0, w.end - w.start), 0)
  const beats = (index.beats ?? []).filter((b) => b.asset === asset.id).length
  if (spoken / duration >= 0.3) return { role: "voiceover", why: "it's mostly speech" }
  if (duration <= 8 * FLICKS) return { role: "sfx", why: "it's a short sound" }
  if (beats >= 16) return { role: "music", why: "it has a steady beat" }
  return { role: "ambience", why: "it's a long sound with no speech or beat" }
}
