---
id: legacy
label: Legacy
description: Pin what old code does today with tests, before anyone moves it
base: test
effort: high
hide: [kriya_swarm]
paths: ["**/test/**", "**/tests/**", "**/__tests__/**", "**/spec/**", "*.test.*", "*.spec.*", "test_*.py", "*_test.py", "*_test.go"]
verify: required
exit: [pins]
---
Write tests that say what the code does today, odd behaviour included. Change no code: only tests.
1. Read the code and its callers. List what a change could break: results at the edges, rounding, order,
   errors thrown, what happens with nothing or too much.
2. Call it through code that is already there and write down what it really returns, even where that looks
   wrong. Say so in your answer; don't correct it.
3. Run the tests. Kriya also runs them on the code as it was: they must hold there.
4. These tests may still pin nothing about lines that matter. Where the person will move code, say which
   behaviour no test holds (`kriya verify mutants` after the change shows gaps on the lines moved).
The refactoring itself is a separate message, in Refactor mode.
