// The one place the runtime talks to Kriya, kept apart from manifest.js so the
// Engine can use the rest with no path to the API client (ARCHITECTURE §6).

import { call, KriyaError, unreachable } from "../../api.js"
import { readFileSync } from "node:fs"

import { openManifest, RuntimeError, TRUSTED_KEYS } from "./manifest.js"

/**
 * What this Kriya has switched on for editing (EH-01). Any failure, a server with no such
 * route among them, means off: the server ships first, and a client never assumes (track E rule 17).
 * @returns {Promise<{ visuals: boolean, playbooks: boolean, mediaSearch: boolean, motion: boolean, customMotion: boolean, assembly: boolean }>}
 */
const OFF = { visuals: false, playbooks: false, mediaSearch: false, motion: false, customMotion: false, assembly: false, livePreview: false, intent: false, craft: false, typeKit: false, referenceIntent: false, directorLoop: false, taviOrder: false }

/**
 * Standalone Mode (signed out, or Kriya unreachable): everything that runs on this computer
 * with the person's own or local model, and licensed pictures and definitions this computer
 * looks up itself (runtime/media-search.js). Phone orders (taviOrder) are Kriya's own, so off.
 */
export const LOCAL_FEATURES = Object.freeze({ ...OFF, mediaSearch: true, visuals: true, playbooks: true, motion: true, customMotion: true, assembly: true, livePreview: true, intent: true, craft: true, typeKit: true, referenceIntent: true, directorLoop: true })

// onDown: Standalone Mode's opt-in (host/projects.js askServer). Without it, any failure means off,
// as track E rule 17 has it; with it, a Kriya that can't be asked at all gives LOCAL_FEATURES
export async function fetchFeatures(device, { onDown } = {}) {
  try {
    const found = await call(device.url, "GET", "/editing/features", { token: device.token })
    // motion, customMotion, assembly, livePreview, intent, craft, typeKit, referenceIntent, directorLoop, taviOrder: a server from before them says nothing, which is off
    return { visuals: found?.visuals === true, playbooks: found?.playbooks === true, mediaSearch: found?.mediaSearch === true, motion: found?.motion === true, customMotion: found?.customMotion === true, assembly: found?.assembly === true, livePreview: found?.livePreview === true, intent: found?.intent === true, craft: found?.craft === true, typeKit: found?.typeKit === true, referenceIntent: found?.referenceIntent === true, directorLoop: found?.directorLoop === true, taviOrder: found?.taviOrder === true }
  } catch (error) {
    // Kriya can't be asked: this computer's own features. Kriya answered and refused, or an older Kriya: off
    if (onDown && unreachable(error)) {
      onDown()
      return { ...LOCAL_FEATURES }
    }
    return { ...OFF }
  }
}

/** Licensed pictures for these words; nothing found on any failure, so a plan never fails on a search. */
export async function searchMedia(device, queries) {
  try {
    return (await call(device.url, "POST", "/editing/media", { token: device.token, body: { queries } }))?.results ?? []
  } catch {
    return []
  }
}

/** Cited definitions for these terms; none on any failure. */
export async function defineTerms(device, terms) {
  try {
    return (await call(device.url, "POST", "/editing/define", { token: device.token, body: { terms } }))?.definitions ?? []
  } catch {
    return []
  }
}

/** The manifest for this device. A 404 is how a client learns this Kriya has no editing (EH-01). */
export async function fetchManifest(device, trusted = TRUSTED_KEYS) {
  try {
    return openManifest(await call(device.url, "GET", "/editing/manifest", { token: device.token }), trusted)
  } catch (error) {
    if (error instanceof KriyaError && error.status === 404) throw new RuntimeError("Editing isn't available on your Kriya yet.")
    throw error
  }
}

/** The manifest shipped in this package: signed offline with the same pinned key and verified like Kriya's, so it installs without an account */
export function bundledManifest(trusted = TRUSTED_KEYS) {
  return openManifest(JSON.parse(readFileSync(new URL("./manifest.signed.json", import.meta.url), "utf8")), trusted)
}

/**
 * Kriya's manifest when this computer is signed in and Kriya answers (it may be newer); the bundled one when
 * signed out or Kriya can't be reached. A Kriya that answers and refuses (editing off: 404, 401) is never
 * worked around (track E rule 2, ES-03), and a manifest that fails its signature is refused, never replaced.
 */
export async function runtimeManifest(device, { trusted = TRUSTED_KEYS, say = () => {}, fetchImpl = fetchManifest } = {}) {
  if (device) {
    try {
      return await fetchImpl(device, trusted)
    } catch (error) {
      if (!unreachable(error)) throw error
      say(`Kriya can't send it right now (${error.message}), so it comes from the signed manifest in this package.`)
    }
  }
  return bundledManifest(trusted)
}
