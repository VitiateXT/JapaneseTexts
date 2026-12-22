"use strict";
// Handwriting: recognise a drawn character, and check single strokes against the correct ones.
// A stroke is a list of [x, y]. Reference strokes come from KanjiVG (strokes.json, 109×109 box).
const Strokes = (() => {
  const N = 12, BOX = 109;

  function resample(pts, n = N) {
    const d = [0];
    for (let i = 1; i < pts.length; i++) d.push(d[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
    const len = d[d.length - 1], out = [];
    for (let k = 0, j = 0; k < n; k++) {
      const t = len * k / (n - 1);
      while (j < d.length - 2 && d[j + 1] < t) j++;
      const a = pts[j], b = pts[Math.min(j + 1, pts.length - 1)], s = (d[j + 1] ?? d[j]) - d[j], f = s ? (t - d[j]) / s : 0;
      out.push([a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f]);
    }
    return out;
  }

  // Centre a character and scale it to unit size. Flat ones (一) are not stretched into squares.
  function normalise(strokes) {
    let x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9;
    for (const s of strokes) for (const [x, y] of s) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
    const w = x1 - x0, h = y1 - y0, big = Math.max(w, h, 1e-6);
    const sx = Math.max(w, big * 0.55), sy = Math.max(h, big * 0.55), cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
    const out = new Float32Array(strokes.length * N * 2);
    let i = 0;
    for (const s of strokes) for (const [x, y] of s) { out[i++] = (x - cx) / sx; out[i++] = (y - cy) / sy; }
    return out;
  }

  const unpack = p => Array.from({ length: N }, (_, i) => [p[2 * i] / 2, p[2 * i + 1] / 2]);

  function prepare(data) {
    const all = [];
    for (const [ch, c] of Object.entries(data)) all.push({ ch, n: c.p.length, f: c.f, v: normalise(c.p.map(unpack)) });
    return all;
  }

  // Distance of two strokes: position and shape. Drawing it backwards costs a little extra.
  function cost(a, i, b, j) {
    let fwd = 0, back = 0;
    const p = i * N * 2, q = j * N * 2, e = (N - 1) * 2;
    for (let k = 0; k < N * 2; k += 2) {
      const x = a[p + k], y = a[p + k + 1];
      let dx = x - b[q + k], dy = y - b[q + k + 1];
      fwd += Math.sqrt(dx * dx + dy * dy);
      dx = x - b[q + e - k]; dy = y - b[q + e - k + 1];
      back += Math.sqrt(dx * dx + dy * dy);
    }
    let dx = (a[p + e] - a[p]) - (b[q + e] - b[q]), dy = (a[p + e + 1] - a[p + 1]) - (b[q + e + 1] - b[q + 1]);
    const f = fwd / N + 0.35 * Math.sqrt(dx * dx + dy * dy);
    dx = (a[p] - a[p + e]) - (b[q + e] - b[q]); dy = (a[p + 1] - a[p + e + 1]) - (b[q + e + 1] - b[q + 1]);
    return Math.min(f, back / N + 0.35 * Math.sqrt(dx * dx + dy * dy) + 0.12);
  }

  const MISSING = 0.42; // price of a stroke without a partner
  function score(a, m, ref, limit) {
    const n = ref.n, C = [];
    for (let i = 0; i < m; i++) { const row = new Float32Array(n); for (let j = 0; j < n; j++) row[j] = cost(a, i, ref.v, j) + 0.015 * Math.abs(i / m - j / n) * m; C.push(row); }
    // Greedy pairing, then swaps while they help. Close to optimal and fast.
    const pair = new Int16Array(m).fill(-1), used = new Int16Array(n).fill(-1), order = [];
    for (let i = 0; i < m; i++) for (let j = 0; j < n; j++) if (C[i][j] < 2 * MISSING) order.push([C[i][j], i, j]);
    order.sort((x, y) => x[0] - y[0]);
    let left = Math.min(m, n);
    for (const [, i, j] of order) if (pair[i] < 0 && used[j] < 0) { pair[i] = j; used[j] = i; if (!--left) break; }
    for (let again = true, r = 0; again && r < 4; r++) {
      again = false;
      for (let i = 0; i < m; i++) for (let k = i + 1; k < m; k++) {
        const a1 = pair[i], a2 = pair[k];
        const now = (a1 < 0 ? 0 : C[i][a1]) + (a2 < 0 ? 0 : C[k][a2]), then = (a2 < 0 ? 0 : C[i][a2]) + (a1 < 0 ? 0 : C[k][a1]);
        if (then < now - 1e-6) { pair[i] = a2; pair[k] = a1; again = true; }
      }
    }
    let sum = 0, matched = 0;
    for (let i = 0; i < m; i++) if (pair[i] >= 0) { sum += C[i][pair[i]]; matched++; }
    sum += (m - matched + n - matched) * MISSING;
    return sum / Math.max(m, n) + ref.f * 0.000006;
  }

  /** Best matches for the drawn strokes, best first. */
  function recognise(all, strokes, limit = 12) {
    const drawn = strokes.filter(s => s.length);
    if (!drawn.length) return [];
    const m = drawn.length, a = normalise(drawn.map(s => resample(s)));
    const slack = m < 4 ? 1 : m < 9 ? 2 : 3, out = [];
    for (const ref of all) if (Math.abs(ref.n - m) <= slack) out.push([score(a, m, ref), ref.ch]);
    return out.sort((x, y) => x[0] - y[0]).slice(0, limit).map(x => x[1]);
  }

  /** Compare one drawn stroke (in the 109 box) with the expected one: "ok", "reversed" or "wrong". */
  function check(stroke, expected) {
    const a = resample(stroke), b = unpack(expected);
    const mean = q => a.reduce((s, p, i) => s + Math.hypot(p[0] - q[i][0], p[1] - q[i][1]), 0) / N;
    const len = p => p.slice(1).reduce((s, q, i) => s + Math.hypot(q[0] - p[i][0], q[1] - p[i][1]), 0);
    const turn = q => { // angle between overall directions
      const u = [a[N - 1][0] - a[0][0], a[N - 1][1] - a[0][1]], v = [q[N - 1][0] - q[0][0], q[N - 1][1] - q[0][1]];
      const l = Math.hypot(...u) * Math.hypot(...v);
      return l < 40 ? 0 : Math.acos(Math.max(-1, Math.min(1, (u[0] * v[0] + u[1] * v[1]) / l)));
    };
    const la = len(a), lb = len(b), tol = 13 + 0.09 * lb;
    const good = q => mean(q) < tol && turn(q) < 0.95 && la > lb * 0.4 - 4 && la < lb * 1.9 + 12;
    if (good(b)) return "ok";
    return good([...b].reverse()) ? "reversed" : "wrong";
  }

  return { N, BOX, resample, prepare, recognise, check, unpack };
})();
if (typeof module !== "undefined") module.exports = Strokes;
