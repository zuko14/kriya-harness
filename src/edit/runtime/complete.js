// One setup for everything the Studio needs: the Media Runtime's core, then the speech model when the
// signed manifest offers it as a pack (EB-11). setup.js and manifest.js stay as released (ET-TY-REG-02).

import { install, installPack, platformId } from "./setup.js"

export const SPEECH_PACK = "pack-speech"

/** @param {{ text: string, data: object }} manifest from openManifest */
export async function installAll(manifest, options = {}) {
  const runtime = await install(manifest, options)
  if (manifest.data.platforms[options.platform ?? platformId()]?.packs?.[SPEECH_PACK]) await installPack(manifest, SPEECH_PACK, options)
  return runtime
}
