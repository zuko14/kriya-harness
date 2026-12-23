// A preload for tests: sends one https address to a provider on this computer, so no certificate tool is needed.
// Here and not in a test's own folder, because Linux's sandbox shows an agent's shell no other folder in /tmp.
const [from, to] = (process.env.KRIYA_TEST_PROVIDER ?? "").split(" ")
const real = globalThis.fetch
if (to) globalThis.fetch = (url, init) => real(String(url).startsWith(from) ? to + String(url).slice(from.length) : url, init)
