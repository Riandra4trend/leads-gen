// Linear-time replacement for the Rust pattern
//   [A-Za-z0-9][A-Za-z0-9._%+-]*@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,24}
// Rust's regex engine is linear, but a JavaScript backtracking regex is quadratic on long runs
// without '@' (for example a base64 data: image). The scan is anchored on each '@': it walks back
// over at most 64 local-part characters and matches the domain with a deterministic parser that
// reproduces the regex's greedy choices (labels capped at 63 characters, at most 9 dotted labels).
// Every character is visited a bounded number of times, so the work is at most about 4n.

const MAX_LOCAL_PART = 64
const MAX_LABEL = 63
const MAX_DOTTED_LABELS = 9
const MAX_REPEATED_LABELS = 8
const MAX_TLD = 24

function isAlnum(code: number): boolean {
  return (
    (code >= 0x30 && code <= 0x39) ||
    (code >= 0x41 && code <= 0x5a) ||
    (code >= 0x61 && code <= 0x7a)
  )
}

function isLocalChar(code: number): boolean {
  // [A-Za-z0-9._%+-]
  return (
    isAlnum(code) ||
    code === 0x2e ||
    code === 0x5f ||
    code === 0x25 ||
    code === 0x2b ||
    code === 0x2d
  )
}

function isLabelChar(code: number): boolean {
  return isAlnum(code) || code === 0x2d
}

function isLetter(code: number): boolean {
  return (code >= 0x41 && code <= 0x5a) || (code >= 0x61 && code <= 0x7a)
}

type Counter = { steps: number }

// `[A-Za-z0-9-]{1,63}(?:\.[A-Za-z0-9-]{1,63}){0,8}\.[A-Za-z]{2,24}` anchored at `start`. Returns
// the exclusive end of the match or -1. A shorter label prefix can never help the regex (the next
// token always needs a '.'), so the only real choice is how many dotted labels to repeat before
// the final `\.[A-Za-z]{2,24}`, which the regex tries from the most repetitions down.
function matchDomain(text: string, start: number, counter: Counter): number {
  let i = start
  while (i < text.length && i - start <= MAX_LABEL && isLabelChar(text.charCodeAt(i))) i += 1
  counter.steps += i - start
  const firstLength = i - start
  if (firstLength === 0 || firstLength > MAX_LABEL) return -1

  const dotStarts: number[] = []
  const letterRuns: number[] = []
  let fullLabels = 0
  while (dotStarts.length < MAX_DOTTED_LABELS && text.charCodeAt(i) === 0x2e) {
    const labelStart = i + 1
    let j = labelStart
    let letters = 0
    let lettersOpen = true
    while (j < text.length && j - labelStart <= MAX_LABEL && isLabelChar(text.charCodeAt(j))) {
      const code = text.charCodeAt(j)
      if (lettersOpen && isLetter(code) && letters < MAX_TLD) letters += 1
      else lettersOpen = false
      j += 1
    }
    counter.steps += j - i
    dotStarts.push(i)
    letterRuns.push(letters)
    const length = j - labelStart
    if (length === 0 || length > MAX_LABEL) break
    fullLabels += 1
    i = j
  }

  for (let repeats = Math.min(MAX_REPEATED_LABELS, fullLabels); repeats >= 0; repeats -= 1) {
    if (repeats < dotStarts.length && letterRuns[repeats] >= 2) {
      return dotStarts[repeats] + 1 + letterRuns[repeats]
    }
  }
  return -1
}

export type EmailScan = { matches: string[]; steps: number }

export function scanEmailsCounted(text: string): EmailScan {
  const matches: string[] = []
  const counter: Counter = { steps: 0 }
  let lastEnd = 0
  let scanFrom = 0
  for (let at = text.indexOf('@'); at !== -1; at = text.indexOf('@', at + 1)) {
    counter.steps += at - scanFrom + 1
    scanFrom = at + 1
    let start = at
    while (
      start > lastEnd &&
      at - start < MAX_LOCAL_PART &&
      isLocalChar(text.charCodeAt(start - 1))
    ) {
      start -= 1
    }
    counter.steps += at - start
    if (
      at - start === MAX_LOCAL_PART &&
      start > lastEnd &&
      isLocalChar(text.charCodeAt(start - 1))
    ) {
      continue
    }
    let first = start
    while (first < at && !isAlnum(text.charCodeAt(first))) first += 1
    counter.steps += first - start
    if (first === at) continue
    const end = matchDomain(text, at + 1, counter)
    if (end === -1) continue
    matches.push(text.slice(first, end))
    lastEnd = end
  }
  counter.steps += text.length - scanFrom
  return { matches, steps: counter.steps }
}

export function scanEmails(text: string): string[] {
  return scanEmailsCounted(text).matches
}
