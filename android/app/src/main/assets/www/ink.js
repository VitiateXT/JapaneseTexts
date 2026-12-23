"use strict";
// Drawing with the S Pen (or a finger), and the stroke-by-stroke writing trainer.
const Ink = (() => {
  const SVG = "http://www.w3.org/2000/svg", BOX = Strokes.BOX;
  let data, lastPen = 0;
  const load = () => data ??= fetch("strokes.json").then(r => r.json());

  // Once a pen has been used, touches on the pad are the resting hand, unless finger drawing is switched on.
  const finger = () => localStorage.getItem("finger") === "1" || localStorage.getItem("pen") !== "1";

  // Kanji only, or everything there are strokes for (kana too).
  const writable = (all, c, kanjiOnly) => !!all[c] && (!kanjiOnly || /\p{Script=Han}/u.test(c));

  /** A square canvas. onStroke(points in the 109 box) is called after each stroke, onStart before it. */
  function pad(onStroke, onStart) {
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
      size(); onStart?.(); id = e.pointerId; cv.setPointerCapture(id); pts = [at(e)]; last = { pen };
      segment(pts[0], pts[0], pen); e.preventDefault();
    });
    cv.addEventListener("pointermove", e => {
      if (e.pointerType === "pen") lastPen = Date.now(); // hovering counts too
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
  /** The stroke numbers, each just before the point where its stroke starts, turned aside if another number is there. */
  function numbers(strokes) {
    const taken = [];
    return strokes.map((p, i) => {
      const x = p[0] / 2, y = p[1] / 2, a = Math.atan2(y - p[5] / 2, x - p[4] / 2);
      const spots = [0, 0.8, -0.8, 1.6, -1.6].map(turn => [Math.max(4, Math.min(BOX - 4, x + Math.cos(a + turn) * 6)), Math.max(4, Math.min(BOX - 4, y + Math.sin(a + turn) * 6))]);
      const spot = spots.find(q => taken.every(t => Math.abs(t[0] - q[0]) > 7 || Math.abs(t[1] - q[1]) > 5.5)) ?? spots[0], t = document.createElementNS(SVG, "text");
      taken.push(spot); t.setAttribute("x", spot[0]); t.setAttribute("y", spot[1] + 2.4); t.textContent = i + 1;
      return t;
    });
  }
  function animate(p, ms = 450) {
    const len = p.getTotalLength();
    return p.animate([{ strokeDasharray: `${len} ${len}`, strokeDashoffset: len }, { strokeDasharray: `${len} ${len}`, strokeDashoffset: 0 }], { duration: ms, easing: "ease-in-out" }).finished;
  }

  /**
   * Write a word one character at a time. Each stroke is compared with the correct one.
   * options.guide shows the character in grey with numbered strokes. options.train first plays the strokes
   * and lets you tap a character to go to it. options.kanjiOnly skips the kana.
   * onDone({mistakes, strokes}) is called at the end; elements it returns take the place of the buttons.
   */
  async function writer(word, { guide = false, train = false, kanjiOnly = false, onDone } = {}) {
    const all = await load(), chars = [...word], el = document.createElement("div"), row = document.createElement("div"), msg = document.createElement("p");
    row.className = "chars"; msg.className = "soft small"; msg.style.cssText = "text-align:center;min-height:22px";
    let at = -1, n = 0, misses = 0, mistakes = 0, total = 0, run = 0, busy = false, finished = false, playing = false;
    const p = pad(stroke, () => { if (playing) { run++; playing = false; over.replaceChildren(); count(); } }), under = svg("guide"), done = svg("done"), over = svg("");
    p.el.prepend(under, done); p.el.append(over); p.redraw = p.clear;
    const can = c => writable(all, c, kanjiOnly), cur = () => can(chars[at]) ? all[chars[at]] : null;
    const label = c => can(c) && !guide ? "\u3000" : c;
    const slots = chars.map((c, i) => {
      const s = document.createElement(train && can(c) ? "button" : "span");
      s.textContent = label(c); s.classList.toggle("kana", !can(c)); row.append(s);
      if (train && can(c)) { s.type = "button"; s.addEventListener("click", () => go(i)); }
      return s;
    });
    row.hidden = train && chars.length === 1;
    function show() { under.replaceChildren(...(guide && cur() ? [...cur().d.map(d => path(d)), ...numbers(cur().p)] : [])); }
    const count = () => { msg.textContent = `Stroke ${n + 1} of ${cur().d.length}`; };
    /** Draw all strokes in order. Starting to write stops it. */
    async function play() {
      const mine = ++run, d = cur().d, ms = Math.max(180, Math.min(400, 4800 / d.length));
      playing = true; over.replaceChildren(); msg.textContent = "Watch, or start writing.";
      for (const x of d) { const q = path(x, "hint"); over.append(q); try { await animate(q, ms); } catch { return; } if (mine !== run || !el.isConnected) return; }
      await new Promise(r => setTimeout(r, 600));
      if (mine === run) { playing = false; over.replaceChildren(); count(); }
    }
    /** Go to one character. */
    function go(i) { run++; n = 0; busy = finished = playing = false; slots.forEach(s => s.classList.remove("now")); p.clear(); at = i - 1; next(); }
    function next() {
      if (at >= 0 && n) { slots[at].textContent = chars[at]; slots[at].classList.remove("now"); }
      do at++; while (at < chars.length && !cur());
      n = misses = 0;
      if (at >= chars.length) {
        finished = true; msg.textContent = "";
        const instead = onDone?.({ mistakes, strokes: total });
        if (instead) { tools.hidden = true; end.replaceChildren(...instead); }
        return;
      }
      tools.hidden = false; end.replaceChildren();
      slots[at].classList.add("now"); done.replaceChildren(); over.replaceChildren(); show(); count();
      if (train && guide) { const mine = run; requestAnimationFrame(() => { if (mine === run) play(); }); }
    }
    function hint(i = n) { const q = path(cur().d[i], "hint"); over.replaceChildren(q); animate(q).then(() => setTimeout(() => q.remove(), 500), () => {}); }
    function stroke(pts) {
      p.clear();
      if (busy || finished) return;
      const c = cur(), want = c.d[n], r = Strokes.check(pts, c.p[n]);
      if (r === "ok") {
        done.append(path(want)); over.replaceChildren(); n++; total++; misses = 0;
        if (n < c.d.length) count();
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
    const tools = document.createElement("div"), end = document.createElement("div"); tools.className = "row"; tools.style.justifyContent = "center";
    tools.append(btn("Hint", () => { if (busy || finished) return; mistakes++; slots[at].classList.add("bad"); hint(); }),
      btn("Show me", () => {
        if (busy || finished) return;
        mistakes++; slots[at].classList.add("bad"); done.replaceChildren(); n = 0; play();
      }),
      btn("Start over", () => { mistakes = total = 0; slots.forEach((s, i) => { s.classList.remove("bad"); s.textContent = label(chars[i]); }); go(0); }));
    el.append(row, p.el, msg, tools, end); next();
    /** Go to this character, if it is part of the word. */
    el.pick = c => { const i = chars.indexOf(c); if (i < 0 || !can(c)) return false; go(i); return true; };
    return el;
  }

  return { recogniser, writer, preload: () => setTimeout(load, 1500), finger, penNear: () => Date.now() - lastPen < 700,
    canWrite: async (word, kanjiOnly) => { const all = await load(); return [...word].some(c => writable(all, c, kanjiOnly)); } };
})();
