// Shared by both scripts
function autofillClean(text) {
  return String(text).replace(/\*/g, "").replace(/\s+/g, " ").trim().toLowerCase();
}

// Returns the index of the one matching option, or -1
// strict = no typo guessing
function autofillMatch(answer, texts, strict) {
  const wanted = autofillClean(answer);
  const options = texts.map(autofillClean);
  const loose = (t) => t.replace(/['’]/g, "").replace(/ degree$/, "");
  const synonym = { male: "man", female: "woman", "he/him": "he/him/his" }[wanted];
  const date = wanted.match(/^([a-z]+) (\d{4})$/);
  const tests = [
    (t) => t === wanted,
    (t) => t.replace(/ ?\+\d+$/, "") === wanted,
    (t) => loose(t) === loose(wanted), // "bachelors" = "Bachelor's Degree"
    (t) => t === synonym,
    (t) => date && t.includes(date[2]) && new RegExp(`\\b${date[1]}\\b`).test(t),
  ];
  for (const test of tests) {
    const hits = options.flatMap((t, i) => (test(t) ? [i] : []));
    if (hits.length === 1) return hits[0];
  }
  return strict ? -1 : autofillGuess(wanted, options);
}

// Unfinished words ("septemb") and small typos ("setpember"), never numbers or short words
function autofillGuess(wanted, options) {
  if (/\d/.test(wanted)) return -1;
  // "jun" or "sept" can only be finished into a month name
  if (wanted.length >= 3 && wanted.length < 5) {
    const months = ["january", "february", "march", "april", "june", "july", "august", "september", "october", "november", "december"];
    return options.findIndex((t) => months.includes(t) && t.startsWith(wanted));
  }
  if (wanted.length < 5) return -1;
  const starts = options.flatMap((t, i) => (t.startsWith(wanted) && /[a-z]/.test(t[wanted.length] || "") ? [i] : []));
  if (starts.length === 1) return starts[0];
  const limit = wanted.length > 7 ? 2 : 1;
  const scores = options.map((t) => autofillDistance(wanted, t));
  const best = Math.min(...scores);
  return best <= limit && scores.indexOf(best) === scores.lastIndexOf(best) ? scores.indexOf(best) : -1;
}

function autofillDistance(a, b) {
  let row = [...Array(b.length + 1).keys()];
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) {
      next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] !== b[j - 1]));
    }
    row = next;
  }
  return row[b.length];
}
