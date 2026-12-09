// The Director's route to a model: the person's own Kriya gateway, with the device the
// Edit Host reads itself (STUDIO_APP §2). Tier aliases only; Kriya maps them to models
// and meters the spend. Signed out, or Kriya unreachable (network, timeout, 5xx), the call
// goes to the person's own or local model (./local.js); a refusal (401, 403, 426, any other
// 4xx) stays a refusal. With no model at all, every call fails plainly and slots take defaults.

import { call, unreachable } from "../../api.js"
import { readDevice } from "../../store.js"
import { sharedLocal } from "./local.js"

/** @returns {(body: object, signal?: AbortSignal) => Promise<object>} */
export function gatewaySend({ device = readDevice, timeoutMs = 120_000, local = sharedLocal() } = {}) {
  return async (body, signal) => {
    const limit = AbortSignal.timeout(timeoutMs)
    const both = signal ? AbortSignal.any([signal, limit]) : limit
    const signedIn = device()
    // The person chose their own model in the Studio's Director picker: their key, their spend, even with Kriya up
    const ownFirst = local.prefersOwn?.() === true && (await local.routes()).balanced
    if (signedIn && !local.isDown() && !ownFirst) {
      try {
        return await call(signedIn.url, "POST", "/chat/completions", { token: signedIn.token, body: { ...body, stream: false }, signal: both })
      } catch (error) {
        // The person stopped it, or Kriya answered and refused: as before
        if (signal?.aborted || !unreachable(error)) throw error
        local.markDown()
      }
    }
    return local.send(body, both)
  }
}
