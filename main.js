// Last-Line Deduper: keep each distinct line once, at its last occurrence.
// Reads /input, writes /output. Byte-exact: lines are bytes between 0x0A,
// no normalisation. Output order = order of last occurrences; trailing
// newline iff the input ends with one; empty input -> empty output.
import { readFileSync, writeFileSync } from 'node:fs';

// Assemble output from kept line ranges (starts/lens ascending), merging
// runs that are adjacent in the input into single copies.
function assemble(buf, starts, lens) {
  const k = starts.length;
  if (k === 0) return Buffer.alloc(0);
  const trailing = buf[buf.length - 1] === 10;
  let total = trailing ? 1 : 0;
  for (let i = 0; i < k; i++) total += lens[i] + (i ? 1 : 0);
  const out = Buffer.allocUnsafe(total);
  let pos = 0;
  let runStart = starts[0], runEnd = starts[0] + lens[0];
  for (let i = 1; i < k; i++) {
    const s = starts[i];
    if (s === runEnd + 1) { runEnd = s + lens[i]; continue; }
    buf.copy(out, pos, runStart, runEnd); pos += runEnd - runStart;
    out[pos++] = 10;
    runStart = s; runEnd = s + lens[i];
  }
  buf.copy(out, pos, runStart, runEnd); pos += runEnd - runStart;
  if (trailing) out[pos] = 10;
  return out;
}

function finish(buf, starts, lens, totalLines) {
  if (starts.length === totalLines) return buf; // all unique: output == input
  starts.reverse(); lens.reverse();
  return assemble(buf, starts, lens);
}

// Backward scan over one latin1 string (byte-preserving). Keys are sliced
// strings (no copy in V8); lines of <=6 bytes pack into an exact number key.
function dedupString(buf) {
  const n = buf.length;
  const s = buf.toString('latin1');
  const seenNum = new Set(), seenStr = new Set();
  const starts = [], lens = [];
  let lineEnd = buf[n - 1] === 10 ? n - 1 : n, total = 0;
  for (;;) {
    const nl = lineEnd > 0 ? s.lastIndexOf('\n', lineEnd - 1) : -1;
    const st = nl + 1, len = lineEnd - st; total++;
    let dup;
    if (len <= 6) {
      let key = len;
      for (let i = st; i < lineEnd; i++) key = key * 256 + s.charCodeAt(i);
      dup = seenNum.has(key);
      if (!dup) seenNum.add(key);
    } else {
      const key = s.slice(st, lineEnd);
      dup = seenStr.has(key);
      if (!dup) seenStr.add(key);
    }
    if (!dup) { starts.push(st); lens.push(len); }
    if (nl === -1) break;
    lineEnd = nl;
  }
  return finish(buf, starts, lens, total);
}

// Backward scan over the Buffer for long lines: <=6B packed number,
// 7..64B latin1 key, >64B sampled hash (head/mid/tail) with exact
// byte-compare verification on hash hit, so collisions cannot corrupt
// output; true collisions fall back to an exact string set.
function dedupBuffer(buf) {
  const n = buf.length;
  const seenNum = new Set(), seenStr = new Set(), seenHash = new Map(), overflow = new Set();
  const starts = [], lens = [];
  let lineEnd = buf[n - 1] === 10 ? n - 1 : n, total = 0;
  for (;;) {
    const nl = lineEnd > 0 ? buf.lastIndexOf(10, lineEnd - 1) : -1;
    const st = nl + 1, len = lineEnd - st; total++;
    let dup;
    if (len <= 6) {
      let key = len;
      for (let i = st; i < lineEnd; i++) key = key * 256 + buf[i];
      dup = seenNum.has(key);
      if (!dup) seenNum.add(key);
    } else if (len <= 64) {
      const key = buf.toString('latin1', st, lineEnd);
      dup = seenStr.has(key);
      if (!dup) seenStr.add(key);
    } else {
      let h = 2166136261 ^ len;
      const a = st + 16;
      for (let i = st; i < a; i++) h = Math.imul(h ^ buf[i], 16777619);
      for (let i = lineEnd - 16; i < lineEnd; i++) h = Math.imul(h ^ buf[i], 16777619);
      const m = (st + lineEnd) >> 1;
      for (let i = m; i < m + 8; i++) h = Math.imul(h ^ buf[i], 16777619);
      h >>>= 0;
      const cand = seenHash.get(h);
      if (cand === undefined) {
        seenHash.set(h, st); dup = false;
      } else {
        const cNl = buf.indexOf(10, cand);
        const candEnd = cNl === -1 ? n : cNl;
        if (candEnd - cand === len && buf.compare(buf, st, lineEnd, cand, candEnd) === 0) {
          dup = true;
        } else {
          const key = buf.toString('latin1', st, lineEnd);
          dup = overflow.has(key);
          if (!dup) overflow.add(key);
        }
      }
    }
    if (!dup) { starts.push(st); lens.push(len); }
    if (nl === -1) break;
    lineEnd = nl;
  }
  return finish(buf, starts, lens, total);
}

export function dedup(buf) {
  const n = buf.length;
  if (n === 0) return buf;
  if (n >= 65536) {
    // Sample average line length (start/middle/end) to pick the scan.
    let nlCount = 0;
    for (const off of [0, (n >> 1) - 8192, n - 16384]) {
      let p = off; const end = off + 16384;
      while ((p = buf.indexOf(10, p)) !== -1 && p < end) { nlCount++; p++; }
    }
    if (49152 / Math.max(1, nlCount) > 40) return dedupBuffer(buf);
  }
  return dedupString(buf);
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  const input = readFileSync(process.env.DEDUP_IN || '/input');
  writeFileSync(process.env.DEDUP_OUT || '/output', dedup(input));
}
