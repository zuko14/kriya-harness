---
id: performance
label: Performance
description: Make a measured path faster without changing what it does
base: refactor
effort: high
verify: required
---
Measure before you change anything: name the path, the input and the number (time, memory, requests) from
a real run. Change one thing at a time and measure again with the same input. Keep behaviour the same:
the project's check must pass before and after. Report the numbers, not adjectives; if it isn't faster,
say so and undo it.
