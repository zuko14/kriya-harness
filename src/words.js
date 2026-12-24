// Words, for every part that judges a text by them (H4-25, H4-27): the belt, the map of the code, memory and the journal.

// Three letters or more of a script other than Latin
const OTHER_SCRIPT = /(?:[^\p{sc=Latin}\P{L}][^\p{L}]*){3}/u

/** Whether a text has words an English word list can't judge */
export const otherScript = (text) => OTHER_SCRIPT.test(String(text ?? ""))
