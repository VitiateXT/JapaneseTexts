"use strict";
// ---------------------------------------------------------------- helpers
const $ = (s, r = document) => r.querySelector(s), main = $("#main"), panel = $("#panel"), view = $("#view");
// h("a.cls", {href}, child, ...) builds elements; strings always become text, never markup.
function h(spec, props, ...kids) {
  const [tag, ...cls] = spec.split("."), el = document.createElement(tag);
  if (cls.length) el.className = cls.join(" ");
  for (const [k, v] of Object.entries(props || {})) {
    if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else if (k in el && k !== "list" && k !== "lang") el[k] = v;
    else if (v != null) el.setAttribute(k, v);
  }
  el.append(...kids.flat(9).filter(k => k != null && k !== false));
  return el;
}
const ja = (spec, text, props) => h(spec, { lang: "ja", ...props }, text);
const btn = (label, onclick, cls = "") => h("button" + cls, { type: "button", onclick }, label);
const icon = d => { const s = document.createElementNS("http://www.w3.org/2000/svg", "svg"), p = document.createElementNS(s.namespaceURI, "path"); s.setAttribute("viewBox", "0 0 24 24"); p.setAttribute("d", d); s.append(p); return s; };
// Requests go to Backend.kt through the "Native" bridge.
const calls = new Map(); let callId = 0;
Native.onmessage = e => { const m = JSON.parse(e.data), c = calls.get(m.id); calls.delete(m.id); if (c) "error" in m ? c[1](new Error(m.error)) : c[0](m.ok); };
const api = (url, method = "GET", body) => new Promise((ok, no) => { calls.set(++callId, [ok, no]); Native.postMessage(JSON.stringify({ id: callId, url, method, body })); });
let toastTimer;
function toast(msg) { const t = $("#toast"); t.textContent = msg; t.classList.add("on"); clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove("on"), 3500); }
const fail = e => toast(e.message);
const store = { get: (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } }, set: (k, v) => localStorage.setItem(k, JSON.stringify(v)) };
const link = (q, kanji, label) => h("a", { href: "https://jisho.org/search/" + encodeURIComponent(q + (kanji ? " #kanji" : "")) }, label);
const furigana = furi => furi.map(([t, r]) => r ? h("ruby", {}, t, h("rt", {}, r)) : t);
const strip = s => s.replace(/[【】]/g, "");
const marked = s => s.split(/(【.*?】)/).map(x => x.startsWith("【") ? h("b", {}, x.slice(1, -1)) : x);

let cards = [], speech = false;
async function loadCards() { cards = await api("/api/cards"); await badge(); }
async function badge() { const s = await api("/api/study"); $("#due").textContent = s.read.due.length + s.write.due.length || ""; return s; }
const say = text => api("/api/say", "POST", { text }).catch(fail);
const speaker = text => speech && h("button.say", { type: "button", "aria-label": "Read aloud", onclick: () => say(text) }, icon("M4 9v6h4l5 5V4L8 9zM16 8a5 5 0 010 8z"));

// ---------------------------------------------------------------- library
const LEVELS = {
  0: ["Your texts", ""], 1: ["Level 1: first steps", "A1 readers with furigana and recordings"],
  2: ["Level 2: short readers", "A2 readers: culture, ghosts and pop idols"],
  3: ["Level 3: first real stories", "Short tales by Niimi Nankichi, some without kanji"],
  4: ["Level 4: folk and fairy tales", "Long, simple です/ます Japanese"], 5: ["Level 5: long reads", "Up to a complete novel"],
};
async function library() {
  const texts = await api("/api/texts"), places = store.get("places", {}), last = texts.find(t => t.id === store.get("last"));
  const title = h("input", { id: "new-title", placeholder: "Title (optional)" }), body = h("textarea", { id: "new-text", rows: 6, lang: "ja", placeholder: "日本語のテキスト" });
  main.replaceChildren(...[h("h1", {}, "What do you want to read?"),
    last && h("a.resume", { href: "#/read/" + last.id }, "Continue: ", ja("b", last.title), ` · page ${(places[last.id] || 0) + 1} of ${last.pages}`),
    h("details", {}, h("summary", {}, "Add your own text"), h("form.stack", { onsubmit: async e => {
      e.preventDefault();
      try { location.hash = "#/read/" + (await api("/api/texts", "POST", { title: title.value, text: body.value })).id; } catch (x) { fail(x); }
    } }, title, body, h("button.main", { type: "submit" }, "Add and read"))),
    ...Object.entries(LEVELS).map(([lv, [name, sub]]) => {
      const mine = texts.filter(t => t.level == lv);
      return mine.length > 0 && h("section.level", {}, h("header", {}, h("h2", {}, name), h("div.soft.small", {}, sub)),
        mine.map(t => h("a.text", { href: "#/read/" + t.id }, ja("strong", t.title), h("div", {}, [t.title_en, t.description].filter(Boolean).join(". ")),
          h("div.meta", {}, t.audio.length > 0 && h("b", {}, "Audio · "), t.chars.toLocaleString("en"), " characters", places[t.id] ? ` · page ${places[t.id] + 1} of ${t.pages}` : ""))));
    })].filter(Boolean));
}

// ---------------------------------------------------------------- reader
let current = null, sound = null;
const sentenceText = s => s.map(p => p.s).join("").trim();
function piece(p, sentence) {
  if (p.type === "space") return h("span.sp");
  if (p.type === "punct") return ja("span.p", p.s);
  const el = h("div.w." + p.type, { role: "button", tabIndex: 0 }, ja("span.ja", furigana(p.furi)), h("span.g", {}, p.gloss || "·"));
  el.classList.toggle("join", !!p.join); el.classList.toggle("own", !!p.own);
  el.piece = p; el.sentence = sentence;
  return el;
}
function markSaved() { const s = new Set(cards.filter(c => c.kind === "word").map(c => c.word)); document.querySelectorAll(".w.word").forEach(e => e.classList.toggle("saved", s.has(e.piece.lemma))); }
function toggle(name, label, on = true) {
  const box = h("input", { type: "checkbox", id: "t-" + name, checked: store.get(name, on) });
  const apply = () => { store.set(name, box.checked); main.classList.toggle("no" + name, !box.checked); };
  box.addEventListener("change", apply); apply();
  return h("label", {}, box, label);
}
function stopSound() { if (sound) { sound.pause(); URL.revokeObjectURL(sound.src); sound = null; } }
function player(t) {
  const PLAY = "M7 4v16l13-8z", PAUSE = "M6 4h4v16H6zM14 4h4v16h-4z", a = sound = new Audio();
  const play = h("button.main", { type: "button", id: "play", "aria-label": "Play or pause", style: "padding:8px 12px" }), set = d => { const i = icon(d); i.style.cssText = "width:22px;height:22px;fill:currentColor;display:block"; play.replaceChildren(i); }; set(PLAY);
  const seek = h("input", { type: "range", id: "seek", min: 0, max: 1000, value: 0, "aria-label": "Position" });
  const speed = h("select", { id: "speed", "aria-label": "Speed" }, [["0.6", "60%"], ["0.75", "75%"], ["0.9", "90%"], ["1", "100%"]].map(([v, l]) => h("option", { value: v }, l)));
  const part = t.audio.length > 1 && h("select", { id: "part", "aria-label": "Recording" }, t.audio.map((x, i) => h("option", { value: i }, x.title)));
  const loop = h("input", { type: "checkbox", id: "loop" });
  const rate = () => { a.defaultPlaybackRate = a.playbackRate = +speed.value; };
  const open = async i => { // assets cannot be streamed with seeking, so load the file first
    const b = await (await fetch("/audio/" + t.audio[i].file)).blob();
    if (sound !== a) return;
    if (a.src) URL.revokeObjectURL(a.src);
    a.src = URL.createObjectURL(b); rate();
  };
  speed.value = store.get("speed", "0.75");
  speed.onchange = () => { store.set("speed", speed.value); rate(); };
  loop.onchange = () => { a.loop = loop.checked; };
  play.onclick = async () => { try { if (!a.src) await open(part ? +part.value : 0); a.paused ? await a.play() : a.pause(); } catch (e) { fail(e); } };
  if (part) part.onchange = async () => { await open(+part.value); a.play(); };
  a.onplay = () => set(PAUSE); a.onpause = a.onended = () => set(PLAY);
  a.ontimeupdate = () => { if (a.duration) seek.value = a.currentTime / a.duration * 1000; };
  seek.oninput = () => { if (a.duration) a.currentTime = seek.value / 1000 * a.duration; };
  return h("div.play", {}, play, seek, part, speed, h("label", {}, loop, "Repeat"));
}
async function reader(id, page) {
  const places = store.get("places", {}), t = await api(`/api/texts/${id}?page=${page ?? places[id] ?? 0}`);
  const same = current?.id === id && $(".bar");
  current = t; places[id] = t.page; store.set("places", places); store.set("last", id);
  const pager = h("div.foot", {}, h("button", { type: "button", disabled: t.page === 0, onclick: () => reader(id, t.page - 1).catch(fail) }, "← Previous"), h("span.soft", { id: "page" }, `Page ${t.page + 1} of ${t.pages}`),
    h("button", { type: "button", disabled: t.page + 1 >= t.pages, onclick: () => reader(id, t.page + 1).catch(fail) }, "Next →"));
  const body = h("article", { id: "body" }, t.paragraphs.map(p => h("div.para" + (p.heading ? ".head" : ""), {},
    p.sentences.map((s, i) => [h("div.sent", {}, s.some(x => x.furi) && speaker(sentenceText(s)), s.map(x => piece(x, s))), p.english?.[i] && h("div.english", {}, p.english[i])]))), pager);
  if (same) { // keep the recording playing while turning pages
    $("#body").replaceWith(body);
    if (page !== undefined) view.scrollTop = $(".bar").previousElementSibling.offsetTop + $(".bar").previousElementSibling.offsetHeight;
  } else {
    main.replaceChildren(ja("h1", t.title), h("div.soft.small", {}, [t.title_en, t.author, t.license].filter(Boolean).join(" · "), t.source && [" · ", h("a", { href: t.source }, "source")]),
      h("div.bar", {}, t.audio.length > 0 && player(t), h("div.row", {}, toggle("furi", "Furigana"), toggle("gloss", "Word-for-word"), t.translated && toggle("english", "Translation", false),
        id.startsWith("own-") && btn("Delete text", async () => { if (confirm(`Delete “${t.title}”? This cannot be undone.`)) { await api("/api/texts/" + id, "DELETE"); location.hash = "#/"; } }, ".plain"))), body);
    view.scrollTop = 0;
  }
  markSaved();
}
// S Pen in the text: hover shows a word's meaning, a tap opens it, dragging across words looks them up together.
{
  const at = e => document.elementFromPoint(e.clientX, e.clientY)?.closest("#body .w, #body .p");
  let near = null, drag = null, pen = false;
  const hover = el => { if (el === near) return; near?.classList.remove("near"); near = el?.piece ? el : null; near?.classList.add("near"); };
  const range = b => { const all = [...document.querySelectorAll("#body .w, #body .p")], i = all.indexOf(drag.from), j = all.indexOf(b); return i < 0 || j < 0 ? [] : all.slice(Math.min(i, j), Math.max(i, j) + 1); };
  const paint = els => { document.querySelectorAll(".w.sel").forEach(x => x.classList.remove("sel")); els.forEach(x => x.piece && x.classList.add("sel")); };
  view.addEventListener("pointerdown", e => { pen = e.pointerType === "pen"; drag = null; if (pen) { hover(null); const el = at(e); if (el) drag = { from: el, els: [el] }; } });
  view.addEventListener("touchstart", e => { if (pen && drag) e.preventDefault(); }, { passive: false }); // the pen marks, the finger scrolls
  view.addEventListener("pointermove", e => {
    if (e.pointerType !== "pen") return;
    if (e.buttons === 0) return hover(at(e));
    if (drag) { const el = at(e); if (el) { drag.els = range(el); if (drag.els.length > 1) paint(drag.els); } }
  });
  view.addEventListener("pointerleave", () => hover(null));
  view.addEventListener("pointerup", e => {
    if (e.pointerType !== "pen" || !drag) return;
    const { from, els } = drag; drag = null;
    if (els.length === 1) { if (from.piece) openPiece(from); }
    else { const text = els.map(x => x.piece ? x.piece.s : x.textContent).join(""); if (text.length <= 30) openLookup(text, true); else { paint([]); toast("Mark a shorter piece."); } }
  });
  view.addEventListener("pointercancel", () => { drag = null; });
  view.addEventListener("click", e => { const el = e.target.closest?.("#body .w"); if (el && e.pointerType !== "pen") openPiece(el); });
}

// ---------------------------------------------------------------- lookup panel
let ticket = 0;
function closePanel() { panel.hidden = true; panel.replaceChildren(); document.querySelectorAll(".w.sel").forEach(x => x.classList.remove("sel")); ticket++; }
function openPanel(word, ...kids) { // it lies on top of the text, so the text never moves
  panel.hidden = false; panel.className = "";
  panel.replaceChildren(h("div.head", {}, ja("div.word", word), speaker(typeof word === "string" ? word : [...word].map(x => typeof x === "string" ? x : x.firstChild.textContent).join("")), btn("Close", closePanel)), h("div.scroll", {}, ...kids));
}
function openPiece(el) {
  const p = el.piece, id = current.id, word = `${p.lemma}|${p.lemmaKana}|${p.pos}`, input = h("input", { id: "gloss", value: p.gloss, maxLength: 80 });
  document.querySelectorAll(".w.sel").forEach(x => x.classList.remove("sel")); el.classList.add("sel");
  const save = async value => { await api("/api/gloss", "POST", { text: id, word, gloss: value }); closePanel(); await reader(id); toast(value ? "Changed everywhere in this text." : "Back to the automatic translation."); };
  const strokes = kanjiTrainer(p.s);
  openPanel(furigana(p.furi), h("div.soft", {}, h("b", { style: "color:var(--ink)" }, p.gloss || "—"), p.lemma !== p.s && [" · from ", ja("b", p.lemma), p.lemmaKana !== p.lemma && ja("span", ` (${p.lemmaKana})`)]),
    strokes, p.note && h("div.note", {}, p.note), results(p.lemma, p.lemmaKana, { sentence: el.sentence, surface: p, strokes }),
    h("div.section", {}, h("label.cap", { htmlFor: "gloss" }, "Change the word-for-word translation"),
      h("form.line", { onsubmit: e => { e.preventDefault(); save(input.value.trim()).catch(fail); } }, input, h("button", { type: "submit" }, "Change"), p.own && btn("Reset", () => save("").catch(fail)))));
  panel.classList.toggle("tall", !!strokes);
}
function openLookup(q, keep) { if (!keep) document.querySelectorAll(".w.sel").forEach(x => x.classList.remove("sel")); const strokes = kanjiTrainer(q); openPanel(q, strokes, results(q, "", { strokes })); panel.classList.toggle("tall", !!strokes); }
function results(q, reading, ctx) {
  const mine = ++ticket, box = h("div", { id: "results" }, h("p.soft", {}, "Looking up on Jisho…"));
  api(`/api/lookup?q=${encodeURIComponent(q)}&reading=${encodeURIComponent(reading)}`).then(r => {
    if (mine !== ticket) return;
    box.replaceChildren(...[h("div.row.section", {}, h("h2", {}, r.source === "jisho" ? "Jisho" : "Dictionary on this phone"), link(q, false, "Open on jisho.org")),
      r.source === "local" && h("p.soft.small", {}, "Jisho can’t be reached at the moment."),
      ...(r.results.length ? r.results.map((e, i) => entry(e, q, ctx, i)) : [h("p.soft", {}, "No entry found. Try a shorter piece.")]),
      ...(r.kanji.length ? [h("h2.section", {}, "Kanji"), ...r.kanji.map(k => kanji(k, ctx))] : [])].filter(Boolean));
  }).catch(e => { if (mine === ticket) box.replaceChildren(h("p", {}, e.message)); });
  return box;
}
function entry(e, q, ctx, index) {
  const f = e.forms.find(f => f.word === q) || e.forms.find(f => f.reading === q) || e.forms[0];
  // Words such as ところ are normally written in kana, so the card should not show a rare kanji.
  const front = e.senses[0].tags.includes("Usually written using kana alone") ? f.reading : f.word;
  const others = [...new Set(e.forms.map(x => x.word))].filter(x => x !== f.word).slice(0, 4);
  const li = s => h("li", {}, s.defs.join("; "), s.tags.length > 0 && h("span.tag", {}, " " + s.tags.join(", "))), list = h("ol", {}, e.senses.slice(0, 5).map(li));
  const box = h("section.entry", {}, h("div.hd", {}, ja("b", f.word), f.reading !== f.word && ja("span", f.reading),
    btn("Add card", () => cardForm(box, { kind: "word", word: front, reading: f.reading, meaning: e.senses.slice(0, 4).map((s, i, a) => (a.length > 1 ? `${i + 1}. ` : "") + s.defs.join("; ")).join("\n") }, ctx))),
    h("div.tag", {}, [e.common && "common word", ...e.jlpt.slice(-1), e.senses[0].pos.join(", ")].filter(Boolean).join(" · ")), list,
    e.senses.length > 5 && index < 3 && h("button.plain", { type: "button", onclick: ev => { list.replaceChildren(...e.senses.map(li)); ev.target.remove(); } }, `Show all ${e.senses.length} meanings`),
    others.length > 0 && h("div.tag", {}, "Also written ", ja("span", others.join("、"))));
  return box;
}
function kanji(k, ctx) {
  const on = k.on.join("、"), kun = k.kun.join("、");
  const box = h("section.kan", {}, h("div.hd", {}, ja("span.ch", k.ch), h("div.grow", {}, k.meanings.join(", "))),
    h("dl", {}, kun && [h("dt", {}, "Kun"), ja("dd", kun)], on && [h("dt", {}, "On"), ja("dd", on)], h("dt", {}, "Strokes"), h("dd", {}, String(k.strokes))),
    h("div.row", {}, btn("Practise writing", () => { if (ctx.strokes?.pick(k.ch)) $(".scroll", panel).scrollTop = 0; else practise(k.ch); }), btn("Add card", () => cardForm(box, { kind: "kanji", word: k.ch, reading: [on && "On: " + on, kun && "Kun: " + kun].filter(Boolean).join("\n"), meaning: k.meanings.join(", ") }, ctx)), link(k.ch, true, "Jisho")));
  return box;
}
/** Shows how a word is written and checks your strokes. */
function trainer(word, kanjiOnly) {
  const holder = h("div.trainer"); let guide = true, writer = null;
  const start = async () => {
    if (!await Ink.canWrite(word, kanjiOnly)) return holder.replaceChildren(h("p.soft.small", {}, "There is no stroke data for this."));
    writer = await Ink.writer(word, { guide, train: true, kanjiOnly, onDone: r => [h("div.row", { style: "justify-content:center" },
      h("span.small", {}, r.mistakes ? `${r.mistakes} ${r.mistakes === 1 ? "slip" : "slips"}` : "Perfect"), btn("Once more", start), btn(guide ? "From memory" : "With the outline", () => { guide = !guide; start(); }, ".main"))] });
    holder.replaceChildren(writer);
  };
  holder.pick = c => !!writer?.pick(c);
  start().catch(fail);
  return holder;
}
const kanjiTrainer = word => /\p{Script=Han}/u.test(word) && trainer(word, true);
function practise(word) { openPanel(word, trainer(word)); panel.classList.add("tall"); }
{ // a hand resting below the pad must not scroll the panel while the pen is writing
  let resting = false;
  panel.addEventListener("pointerdown", e => { resting = e.pointerType !== "pen" && Ink.penNear(); }, true);
  panel.addEventListener("touchmove", e => { if (resting && e.cancelable) e.preventDefault(); }, { passive: false });
}

function cardForm(box, c, ctx = {}, done) {
  $(".form", box.parentElement || box)?.remove();
  const sentence = c.sentence ?? (ctx.sentence ? ctx.sentence.map(p => p === ctx.surface ? `【${p.s}】` : p.s).join("").trim() : "");
  const word = h("input", { id: "c-word", value: c.word, lang: "ja" }), reading = h("textarea", { id: "c-reading", value: c.reading, rows: c.kind === "kanji" ? 2 : 1, lang: "ja" });
  const meaning = h("textarea", { id: "c-meaning", value: c.meaning, rows: 3 }), withS = h("input", { type: "checkbox", id: "c-sentence", checked: c.id ? true : c.kind === "word" });
  const form = h("form.form", { onsubmit: async e => {
    e.preventDefault();
    try {
      const r = await api("/api/cards" + (c.id ? "/" + c.id : ""), "POST", { kind: c.kind, word: word.value, reading: reading.value, meaning: meaning.value, sentence: withS.checked ? sentence : "", source: c.source ?? current?.title ?? "" });
      toast(r.existed ? "You already have this card." : c.id ? "Card changed." : "Added to your cards."); form.remove(); await loadCards(); markSaved(); done?.();
    } catch (x) { fail(x); }
  } }, h("label", {}, "Front", word), h("label", {}, "Reading", reading), h("label", {}, "Meaning", meaning),
    sentence && h("label.check", {}, withS, h("span", {}, "With the sentence: ", ja("span", marked(sentence)))), h("button.main", { type: "submit" }, c.id ? "Save changes" : "Add card"));
  box.append(form); form.scrollIntoView({ block: "nearest" });
  return form;
}

// ---------------------------------------------------------------- draw
function drawPage() {
  const word = h("input", { id: "q", lang: "ja", placeholder: "Draw below or type", "aria-label": "Word to look up" }), guess = h("div.guess", { id: "guess" }), out = h("div");
  const look = () => { const q = word.value.trim(); out.replaceChildren(...(q ? [results(q, "", {})] : [])); };
  const pad = Ink.recogniser(list => guess.replaceChildren(...list.map(c => ja("button", c, { type: "button", onclick: () => { word.value += c; pad.clear(); look(); } }))));
  const fingers = h("input", { type: "checkbox", id: "finger", checked: Ink.finger(), onchange: () => { localStorage.setItem("finger", fingers.checked ? "1" : "0"); if (!fingers.checked) localStorage.setItem("pen", "1"); } });
  main.replaceChildren(h("form.line", { onsubmit: e => { e.preventDefault(); word.blur(); look(); } }, word, btn("⌫", () => { word.value = [...word.value].slice(0, -1).join(""); look(); }), h("button.main", { type: "submit" }, "Look up")),
    guess, pad.el, h("div.row", { style: "justify-content:center" }, btn("Undo stroke", () => pad.undo()), btn("Clear", () => pad.clear()), h("label.row", {}, fingers, "Draw with finger")), out);
  main.classList.add("drawing"); view.scrollTop = 0;
}

addEventListener("pen-found", () => { const b = $("#finger"); if (b) b.checked = Ink.finger(); });
addEventListener("finger-ignored", () => toast("Finger drawing is off because you use the S Pen. Turn it on under Draw."));

// ---------------------------------------------------------------- cards
async function cardsPage() {
  await loadCards();
  const s = await badge(), n = m => s[m].due.length + s[m].fresh.length;
  const when = m => { if (n(m)) return `${s[m].due.length} due, ${s[m].fresh.length} new`; if (!s[m].next) return s[m].waiting ? "Today’s new cards are done" : "Nothing yet"; const d = new Date(s[m].next); return "Next: " + d.toLocaleDateString("en", { weekday: "short", day: "numeric", month: "short" }); };
  const search = h("input", { id: "find", placeholder: "Search your cards" }), list = h("div", { id: "list" }), form = h("div");
  const show = () => { const q = search.value.trim().toLowerCase(); list.replaceChildren(...cards.filter(c => !q || [c.word, c.reading, c.meaning].some(x => x.toLowerCase().includes(q))).slice(0, 300).map(c =>
    h("button.item", { type: "button", onclick: () => editCard(c) }, ja("b", c.word), h("span.soft", {}, c.meaning.replace(/\n/g, " "))))); };
  search.addEventListener("input", show); show();
  const perDay = h("select", { id: "perday", style: "width:auto", onchange: async () => { await api("/api/settings", "POST", { newPerDay: perDay.value }); cardsPage().catch(fail); } }, [5, 10, 20, 40, 1000].map(x => h("option", { value: x }, x === 1000 ? "No limit" : String(x)))); perDay.value = s.newPerDay;
  const file = (url, msg) => async () => { try { const r = await api(url, "POST", {}); if (!r.cancelled) { toast(msg(r)); await cardsPage(); } } catch (x) { fail(x); } };
  main.replaceChildren(...[h("h1", {}, "Flashcards"),
    cards.length ? h("div.go", {},
      h("button" + (n("read") ? ".main" : ""), { type: "button", id: "go-read", disabled: !n("read"), onclick: () => session("read", s.read) }, h("b", {}, "Read"), h("span.n", {}, String(n("read"))), h("span.soft.small", {}, "Japanese to meaning"), h("span.soft.small", {}, when("read"))),
      h("button" + (n("write") ? ".main" : ""), { type: "button", id: "go-write", disabled: !n("write"), onclick: () => session("write", s.write) }, h("b", {}, "Write"), h("span.n", {}, String(n("write"))), h("span.soft.small", {}, "Draw it with the S Pen"), h("span.soft.small", {}, when("write"))),
      h("button.wide", { type: "button", id: "go-all", onclick: () => browse() }, h("b", {}, "Go through all cards"), h("span.soft.small", {}, `${cards.length} in random order, without changing your schedule`)))
      : h("p", {}, "No cards yet. Tap a word while reading, or draw one, then choose “Add card”."),
    h("div.row.section", {}, h("h2.grow", {}, `Your cards (${cards.length})`), btn("New card", () => { form.replaceChildren(); cardForm(form, { kind: "word", word: "", reading: "", meaning: "", source: "" }, {}, () => cardsPage().catch(fail)); })), form,
    cards.length > 5 && search, list,
    h("div.section", {}, h("h2", {}, "Settings"), h("label.row", { style: "margin:8px 0" }, "New cards per day", perDay),
      h("div.row", {}, btn("Save a backup", file("/api/backup", () => "Backup saved.")), btn("Restore a backup", async () => { if (!cards.length || confirm("Restoring replaces all cards, progress and texts you added. Continue?")) await file("/api/restore", r => `Restored ${r.cards} cards.`)(); }),
        cards.length > 0 && btn("Export for Anki", file("/api/anki", () => "Saved. Import the file in Anki or AnkiDroid.")))),
    h("p.soft.small.section", {}, "Stroke data: KanjiVG by Ulrich Apel, CC BY-SA 3.0. Dictionaries: JMdict and KANJIDIC2, EDRDG, CC BY-SA 4.0. Word lookups: jisho.org.")].filter(Boolean));
}
function editCard(c) {
  const box = h("div");
  openPanel(c.word, box, h("div.row.section", {}, btn("Practise writing", () => practise(c.word)), btn("Look up", () => openLookup(c.word)),
    btn("Delete card", async () => { if (confirm(`Delete the card “${c.word}” and its progress?`)) { await api("/api/cards/" + c.id, "DELETE"); closePanel(); cardsPage().catch(fail); } }, ".plain")));
  cardForm(box, c, {}, () => { closePanel(); cardsPage().catch(fail); });
}

// ---------------------------------------------------------------- study
let leave = null; // set while a session is on screen
function studyScreen() {
  document.body.classList.add("study"); closePanel();
  const bar = h("i"), face = h("div.face", { id: "face" }), foot = h("div", { id: "foot" }), undo = btn("Undo", () => {}, ".plain"), count = h("span.soft.small");
  main.replaceChildren(h("div", { id: "study" }, h("div.row", { style: "flex-wrap:nowrap" }, btn("End", () => leave?.(), ".plain"), h("div.prog", {}, bar), count, undo), face, foot));
  undo.hidden = true;
  leave = () => { leave = null; document.body.classList.remove("study"); cardsPage().catch(fail); };
  return { bar, face, foot, undo, count };
}
const back = c => [h("hr"), ja("div.read", c.reading), h("div.mean", {}, c.meaning)];
const context = c => c.sentence && ja("div.ctx", marked(c.sentence));
function finish(ui, text) { ui.face.replaceChildren(h("h1", {}, "Done for now"), h("p", {}, text)); ui.bar.style.width = "100%"; ui.foot.replaceChildren(h("button.main", { type: "button", style: "width:100%", onclick: () => leave?.() }, "Back to your cards")); }

/** A scheduled session. Cards answered “Again” come back until they sit. */
function session(mode, plan) {
  const ui = studyScreen(), queue = [...plan.due, ...plan.fresh], total = queue.length, passed = new Set(); let done = 0, last = null, turn = 0;
  const grade = async (c, g) => {
    ui.foot.querySelectorAll("button").forEach(b => { b.disabled = true; });
    try {
      const r = await api("/api/study", "POST", { card: c.id, mode, grade: g });
      last = { c, before: r.before, queue: [...queue], passed: new Set(passed), done }; queue.shift(); done++;
      if (r.again) { c.choices = r.choices; queue.splice(Math.min(queue.length, g === 0 ? 3 : 8), 0, c); } else passed.add(c.id);
      next();
    } catch (x) { fail(x); ui.foot.querySelectorAll("button").forEach(b => { b.disabled = false; }); }
  };
  ui.undo.onclick = async () => {
    if (!last) return;
    try { const r = await api("/api/study/undo", "POST", { card: last.c.id, mode, before: last.before }); last.c.choices = r.choices; queue.splice(0, queue.length, ...last.queue); passed.clear(); last.passed.forEach(x => passed.add(x)); done = last.done; last = null; next(); } catch (x) { fail(x); }
  };
  const grades = (c, suggest) => h("div.grades", {}, [["Again", "again"], ["Hard", ""], ["Good", ""], ["Easy", "easy"]].map(([l, k], i) =>
    h("button", { type: "button", className: k + (suggest === i ? " sug" : ""), onclick: () => grade(c, i) }, l, h("small", {}, c.choices[i]))));
  async function next() {
    const mine = ++turn, c = queue[0];
    ui.undo.hidden = !last; ui.bar.style.width = passed.size / total * 100 + "%"; ui.count.textContent = `${passed.size}/${total}`; ui.face.scrollTop = 0;
    if (!c) return finish(ui, `${total} ${total === 1 ? "card" : "cards"} learned in ${done} ${done === 1 ? "answer" : "answers"}.`);
    if (mode === "read") {
      ui.face.replaceChildren(...[ja("div.big", c.word), context(c)].filter(Boolean));
      ui.foot.replaceChildren(h("button.main", { type: "button", id: "show", style: "width:100%;min-height:58px", onclick: () => {
        ui.face.replaceChildren(...[ja("div.big", c.word), context(c), ...back(c), h("div.row", { style: "justify-content:center" }, speaker(c.kind === "kanji" ? c.word : c.reading || c.word), btn("Practise writing", () => practise(c.word), ".plain"))].filter(Boolean));
        ui.foot.replaceChildren(grades(c));
      } }, "Show answer"));
      return;
    }
    const top = [h("div.mean", { style: "text-align:center;margin-bottom:0" }, c.meaning), ja("div.read", c.reading), c.sentence && ja("div.ctx", c.sentence.replace(/【.*?】/, "＿＿"))].filter(Boolean);
    const give = h("button", { type: "button", style: "width:100%", onclick: () => { ui.face.replaceChildren(ja("div.big", c.word), ...back(c)); ui.foot.replaceChildren(grades(c, 0)); } }, "I don’t know it");
    ui.face.replaceChildren(...top); ui.foot.replaceChildren(give);
    if (!await Ink.canWrite(c.word)) { give.textContent = "Show answer"; return; }
    const w = await Ink.writer(c.word, { onDone: r => { // suggest a grade from how it went
      if (mine === turn) { ui.foot.replaceChildren(h("p", { style: "text-align:center" }, r.mistakes ? `${r.mistakes} ${r.mistakes === 1 ? "slip" : "slips"} in ${r.strokes} strokes` : "Written perfectly"), grades(c, r.mistakes === 0 ? 2 : r.mistakes <= Math.max(1, r.strokes * 0.15) ? 1 : 0)); }
    } });
    if (mine === turn && ui.foot.contains(give)) ui.face.append(w);
  }
  next();
}
/** Flip through every card without touching the schedule. */
function browse() {
  const ui = studyScreen(), deck = [...cards]; let i = 0, open = false;
  for (let k = deck.length - 1; k > 0; k--) { const j = Math.floor(Math.random() * (k + 1)); [deck[k], deck[j]] = [deck[j], deck[k]]; }
  const go = d => { i = Math.max(0, i + d); open = false; draw(); };
  function draw() {
    if (i >= deck.length) return finish(ui, `You went through all ${deck.length} cards.`);
    const c = deck[i]; ui.bar.style.width = i / deck.length * 100 + "%"; ui.count.textContent = `${i + 1}/${deck.length}`; ui.face.scrollTop = 0;
    ui.face.replaceChildren(...[ja("div.big", c.word), context(c), ...(open ? [...back(c), h("div.row", { style: "justify-content:center" }, speaker(c.kind === "kanji" ? c.word : c.reading || c.word), btn("Practise writing", () => practise(c.word), ".plain"))] : [h("p.soft", {}, "Tap to turn over")])].filter(Boolean));
    ui.foot.replaceChildren(h("div.row", { style: "flex-wrap:nowrap" }, h("button.grow", { type: "button", disabled: i === 0, onclick: () => go(-1) }, "← Back"), h("button.main.grow", { type: "button", id: "next", onclick: () => go(1) }, "Next →")));
  }
  let x0 = null;
  ui.face.addEventListener("click", e => { if (i < deck.length && !e.target.closest("button")) { open = !open; draw(); } });
  ui.face.addEventListener("touchstart", e => { x0 = e.touches[0].clientX; }, { passive: true });
  ui.face.addEventListener("touchend", e => { const d = e.changedTouches[0].clientX - x0; if (i < deck.length && Math.abs(d) > 70 && !(d > 0 && i === 0)) { e.preventDefault(); go(d < 0 ? 1 : -1); } });
  draw();
}

// ---------------------------------------------------------------- routing
async function route() {
  const [, where, id] = location.hash.split("/");
  closePanel(); stopSound(); leave = null; document.body.classList.remove("study"); main.className = ""; current = null;
  document.querySelectorAll("[data-nav]").forEach(a => a.classList.toggle("on", a.dataset.nav === ({ draw: "draw", cards: "cards" }[where] || "library")));
  try { await (where === "cards" ? cardsPage() : where === "draw" ? drawPage() : where === "read" ? reader(id) : library()); }
  catch (e) { main.replaceChildren(h("h1", {}, "That did not work"), h("p", {}, e.message), h("a", { href: "#/" }, "Back to the texts")); }
}
/** Called by the phone's back gesture. Returns false when there is nothing left to close. */
window.goBack = () => {
  if (!panel.hidden) closePanel(); else if (leave) leave(); else if (location.hash && location.hash !== "#/") location.hash = "#/"; else return false;
  return true;
};
async function start() {
  const box = $("#setup");
  for (;;) { // first start: the dictionaries are being unpacked
    const s = await api("/api/status"); speech = s.speech;
    if (s.error) { box.hidden = false; box.replaceChildren(h("h1", {}, "The app can’t start"), h("p", {}, s.error)); return; }
    if (s.progress >= 100) break;
    box.hidden = false; box.replaceChildren(ja("h1", "読む"), h("p", {}, "Unpacking the dictionaries. This happens only once."), h("progress", { max: 100, value: s.progress }));
    await new Promise(r => setTimeout(r, 300));
  }
  box.hidden = true; Ink.preload(); await loadCards(); addEventListener("hashchange", route); await route();
  setTimeout(async () => { speech = (await api("/api/status")).speech; }, 3000); // the voice engine can take a moment
}
start().catch(fail);
