"use strict";
// Drawing with the S Pen (or a finger), and the stroke-by-stroke writing trainer.
const Ink = (() => {
  const SVG = "http://www.w3.org/2000/svg", BOX = Strokes.BOX;
  let data, lastPen = 0;
  const load = () => data ??= fetch("strokes.json").then(r => r.json());

  // Once a pen has been used, touches on the pad are the resting hand, unless finger drawing is switched on.
  const finger = () => localStorage.getItem("finger") === "1" || localStorage.getItem("pen") !== "1";

  /** A square canvas. onStroke(points in the 109 box) is called after each stroke. */
  function pad(onStroke) {
    const box = document.createElement("div"), cv = document.createElement("canvas");
    box.className = "pad"; box.append(cv);
    const g = cv.getContext("2d", { desynchronized: true });
    let id = null, pts = [], last = null, k = 1;
    const size = () => {
      const r = cv.getBoundingClientRect(), d = devicePixelRatio;
      if (r.width && Math.round(r.width * d) !== cv.width) { cv.width = cv.height = Math.round(r.width * d); if (api.redraw) api.redraw(); }
      k = cv.width / BOX;
    };
    const at = e => { const r = cv.getBoundingClientRect(); return [(e.clientX - r.left) / r.width * BOX, (e.clientY - r.top) / r.height * BOX, e.pressure]; };
    const width = (p, pen) => (pen ? 1.4 + 4.6 * Math.min(1, p) : 4) * k;
    function segment(a, b, pen) {
      g.strokeStyle = getComputedStyle(box).color; g.lineCap = "round"; g.lineWidth = width((a[2] + b[2]) / 2, pen);
      g.beginPath(); g.moveTo(a[0] * k, a[1] * k); g.lineTo(b[0] * k, b[1] * k); g.stroke();
    }
    cv.addEventListener("pointerdown", e => {
      const pen = e.pointerType === "pen";
      if (pen) { lastPen = Date.now(); if (localStorage.getItem("pen") !== "1") { localStorage.setItem("pen", "1"); dispatchEvent(new Event("pen-found")); } }
      if (!pen && !finger()) { if (Date.now() - lastPen > 8000) dispatchEvent(new Event("finger-ignored")); return; }
      if (id !== null) { if (!pen || last?.pen) return; api.redraw?.(); } // the pen takes over from a palm
      size(); id = e.pointerId; cv.setPointerCapture(id); pts = [at(e)]; last = { pen };
      segment(pts[0], pts[0], pen); e.preventDefault();
    });
    cv.addEventListener("pointermove", e => {
      if (e.pointerId !== id) return;
      const all = e.getCoalescedEvents?.() ?? [];
      for (const c of all.length ? all : [e]) {
        const p = at(c), q = pts[pts.length - 1];
        if (Math.hypot(p[0] - q[0], p[1] - q[1]) < 0.4) continue;
        segment(q, p, last.pen); pts.push(p);
      }
    });
    cv.addEventListener("pointerup", e => {
      if (e.pointerId !== id) return;
      const pen = last.pen; id = null; onStroke(pts, pen);
    });
    cv.addEventListener("pointercancel", e => { if (e.pointerId === id) { id = null; api.redraw?.(); } });
    const api = {
      el: box, redraw: null,
      clear() { g.clearRect(0, 0, cv.width, cv.height); },
      draw(strokes) { size(); api.clear(); for (const s of strokes) for (let i = 0; i < Math.max(1, s.pts.length - 1); i++) segment(s.pts[i], s.pts[i + 1] ?? s.pts[i], s.pen); },
    };
    new ResizeObserver(size).observe(cv);
    return api;
  }

  let worker, ask = 0;
  /** Free drawing with recognition. onGuess(list of characters) follows every stroke. */
  function recogniser(onGuess) {
    worker ??= new Worker("ink-worker.js");
    let strokes = [];
    const p = pad((pts, pen) => { strokes.push({ pts, pen }); update(); });
    p.redraw = () => p.draw(strokes);
    function update() {
      const mine = ++ask;
      if (!strokes.length) return onGuess([]);
      worker.onmessage = e => { if (e.data.id === mine) onGuess(e.data.found); };
      worker.postMessage({ id: mine, strokes: strokes.map(s => s.pts) });
    }
    return { el: p.el, clear() { strokes = []; p.clear(); update(); }, undo() { strokes.pop(); p.redraw(); update(); } };
  }

  const svg = cls => { const s = document.createElementNS(SVG, "svg"); s.setAttribute("viewBox", `0 0 ${BOX} ${BOX}`); s.setAttribute("class", cls); return s; };
  const path = (d, cls) => { const p = document.createElementNS(SVG, "path"); p.setAttribute("d", d); if (cls) p.setAttribute("class", cls); return p; };
  function animate(p, ms = 450) {
    const len = p.getTotalLength();
    return p.animate([{ strokeDasharray: `${len} ${len}`, strokeDashoffset: len }, { strokeDasharray: `${len} ${len}`, strokeDashoffset: 0 }], { duration: ms, easing: "ease-in-out" }).finished;
  }

  /**
   * Write a word one character at a time. Each stroke is compared with the correct one.
   * options.guide shows the character in grey. onDone({mistakes, strokes}) is called at the end.
   */
  async function writer(word, { guide = false, onDone } = {}) {
    const all = await load(), chars = [...word], el = document.createElement("div"), row = document.createElement("div"), msg = document.createElement("p");
    row.className = "chars"; msg.className = "soft small"; msg.style.cssText = "text-align:center;min-height:22px";
    let at = -1, n = 0, misses = 0, mistakes = 0, total = 0, run = 0, busy = false, finished = false;
    const p = pad(stroke), under = svg("guide"), done = svg("done"), over = svg("");
    p.el.prepend(under, done); p.el.append(over); p.redraw = p.clear;
    const cur = () => all[chars[at]];
    const slots = chars.map(c => { const s = document.createElement("span"); s.textContent = all[c] && !guide ? "\u3000" : c; row.append(s); return s; });
    function show() { under.replaceChildren(...(guide && cur() ? cur().d.map(d => path(d)) : [])); }
    function next() {
      if (at >= 0) { slots[at].textContent = chars[at]; slots[at].classList.remove("now"); }
      do at++; while (at < chars.length && !cur());
      n = misses = 0;
      if (at >= chars.length) { finished = true; msg.textContent = ""; onDone?.({ mistakes, strokes: total }); return; }
      slots[at].classList.add("now"); done.replaceChildren(); over.replaceChildren(); show();
      msg.textContent = `Stroke 1 of ${cur().d.length}`;
    }
    function hint(i = n) { const q = path(cur().d[i], "hint"); over.replaceChildren(q); animate(q).then(() => setTimeout(() => q.remove(), 500), () => {}); }
    function stroke(pts) {
      p.clear();
      if (busy || finished) return;
      const c = cur(), want = c.d[n], r = Strokes.check(pts, c.p[n]);
      if (r === "ok") {
        done.append(path(want)); over.replaceChildren(); n++; total++; misses = 0;
        if (n < c.d.length) msg.textContent = `Stroke ${n + 1} of ${c.d.length}`;
        else { busy = true; const mine = run; msg.textContent = chars[at]; setTimeout(() => { if (mine !== run) return; busy = false; next(); }, 550); }
        return;
      }
      misses++; mistakes++; slots[at].classList.add("bad");
      over.replaceChildren(path("M" + pts.map(q => q[0].toFixed(1) + "," + q[1].toFixed(1)).join("L"), "miss"));
      const later = c.p.some((q, i) => i > n && Strokes.check(pts, q) === "ok");
      msg.textContent = r === "reversed" ? "Right stroke, but from the other end." : later ? "That stroke comes later." : misses > 1 ? "Watch this stroke." : "Not quite. Try again.";
      if (misses > 1) hint();
    }
    const btn = (label, f) => { const b = document.createElement("button"); b.type = "button"; b.textContent = label; b.addEventListener("click", f); return b; };
    const tools = document.createElement("div"); tools.className = "row"; tools.style.justifyContent = "center";
    tools.append(btn("Hint", () => { if (busy || finished) return; mistakes++; slots[at].classList.add("bad"); hint(); }),
      btn("Show me", async () => {
        if (busy || finished) return;
        busy = true; const mine = run; mistakes++; slots[at].classList.add("bad"); over.replaceChildren(); done.replaceChildren();
        for (const d of cur().d) { const q = path(d, "hint"); over.append(q); try { await animate(q, 380); } catch { break; } if (mine !== run || !el.isConnected) return; }
        setTimeout(() => { if (mine !== run) return; over.replaceChildren(); n = 0; busy = false; msg.textContent = "Now you, from the first stroke."; }, 700);
      }),
      btn("Start over", () => { run++; busy = finished = false; at = -1; mistakes = total = 0; slots.forEach((s, i) => { s.className = ""; s.textContent = all[chars[i]] && !guide ? "\u3000" : chars[i]; }); next(); }));
    el.append(row, p.el, msg, tools); next();
    return el;
  }

  return { recogniser, writer, preload: () => setTimeout(load, 1500), finger, canWrite: async word => { const all = await load(); return [...word].some(c => all[c]); } };
})();
