"""Counts the words of a poem."""
import collections
import pathlib

words = pathlib.Path("poem.txt").read_text(encoding="utf-8").lower().split()
for word, times in sorted(collections.Counter(words).items()):
    if times > 1:
        print(f"{word} {times}")
