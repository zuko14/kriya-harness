---
id: performance
label: Performance
description: Make a measured path faster without changing what it does
base: refactor
effort: high
verify: required
exit: [measured]
---
Measure before you change anything: name the path, the input and the number (time, memory, requests) from
a real run. Change one thing at a time and measure again with the same input. Keep behaviour the same:
the project's check must pass before and after. Report the numbers, not adjectives; if it isn't faster,
say so and undo it.
End with a line of its own, `Measure: <command>`: the one command, already run in the shell, that times the path.
Kriya runs it five times on the old code and five on yours, and a gain smaller than the runs differ among
themselves is "no measurable difference". Put the benchmark in a `bench/` folder, so the old code runs it too.
