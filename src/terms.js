// How Kriya compares texts by their words, in any script: one splitter and one weight for the map of the code
// (src/repo-map.js), memory (src/memory-local.js) and the journal (src/journal.js). No model, nothing stored.

/** Words of a path, a name or a request: camelCase and separators split, plural and verb endings trimmed, vowel signs kept */
export const terms = (text) =>
  new Set(
    String(text)
      .normalize("NFC")
      .replace(/[\u200c\u200d]/g, "")
      .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
      .toLowerCase()
      .split(/[^\p{L}\p{M}\p{N}]+/u)
      .filter((w) => w.length > (/^[\p{sc=Latin}\p{N}]+$/u.test(w) ? 2 : 1))
      .map((w) => (w.length > 4 ? w.replace(/ies$/, "y").replace(/(?:es|s|ing|ed)$/, "") : w)),
  )

/** The same word, or one that begins with the other: "test" is in "testing", never in "latest" */
export function near(a, b) {
  if (a === b) return true
  const [short, long] = a.length < b.length ? [a, b] : [b, a]
  return short.length >= (/^[\p{sc=Latin}\p{N}]+$/u.test(short) ? 4 : 3) && long.startsWith(short)
}

/** Only words that are used, each worth more the fewer have it: `count(word)` of `total` things */
export const weigh = (words, total, count) =>
  [...words]
    .map((w) => ({ w, n: count(w) }))
    .filter((x) => x.n)
    .map(({ w, n }) => ({ w, weight: Math.log(total / n) }))

// Among a handful of texts even these look rare
const SMALL = new Set(["the", "and", "for", "are", "was", "with", "this", "that", "not", "you", "our", "from", "have", "has", "but", "can", "all"])

/** How much each text is about `message`, by its rare words, the same word counting twice one that only begins alike; 0 for none */
export function relevance(texts, message) {
  const own = texts.map((t) => terms(t))
  const fit = (words, w) => (words.has(w) ? 1 : [...words].some((x) => near(x, w)) ? 0.5 : 0)
  const words = weigh([...terms(message)].filter((w) => !SMALL.has(w)), texts.length, (w) => own.filter((o) => fit(o, w)).length)
  return own.map((o) => words.reduce((n, { w, weight }) => n + fit(o, w) * weight, 0))
}
