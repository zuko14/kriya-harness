/** A changed file whose every line is added (a new file), unless `added` lists line numbers. */
export const file = (path, content, { added, isNew = true, siblings = [], others = [], tenant = false, licensed = false, project = [] } = {}) => {
  const lines = content.split("\n").map((text, i) => ({ line: i + 1, text }))
  const f = { path, content, isNew, siblings, added: lines.filter(({ line }) => !added || added.includes(line)), tenantTables: () => tenant, assetLicensed: () => licensed, inProject: (text) => project.includes(text) }
  f.others = [f, ...others]
  return f
}
