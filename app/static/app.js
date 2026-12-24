"use strict";
// ---------------------------------------------------------------- helpers
const $ = (s, r = document) => r.querySelector(s);
const main = $("#main"), panel = $("#panel");
// h("a.cls", {href}, child, ...) builds elements; strings always become text, never markup.
function h(spec, props, ...kids) {
  const [tag, ...cls] = spec.split(".");
  const el = document.createElement(tag);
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
async function api(path, method = "GET", body) {
  const r = await fetch(path, { method, headers: body ? { "Content-Type": "application/json" } : {}, body: body && JSON.stringify(body) });
  const j = await r.json().catch(() => ({ error: "The app did not answer properly." }));
  if (!r.ok) throw new Error(j.error || r.statusText);
  return j;
}
let toastTimer;
function toast(msg) {
  const t = $("#toast");
  t.textContent = msg; t.classList.add("on");
  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove("on"), 3800);
}
const store = {
  get: (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } },
  set: (k, v) => localStorage.setItem(k, JSON.stringify(v)),
};
const jishoUrl = (q, kanji) => "https://jisho.org/search/" + encodeURIComponent(q + (kanji ? " #kanji" : ""));
const jishoLink = (q, kanji, label) => h("a", { href: jishoUrl(q, kanji), target: "_blank", rel: "noreferrer noopener" }, label);
const furigana = furi => furi.map(([t, r]) => r ? h("ruby", {}, t, h("rt", {}, r)) : t);

let cards = [];
const savedWords = () => new Set(cards.filter(c => c.kind === "word").map(c => c.word));
async function loadCards() {
  cards = await api("/api/cards");
  const n = cards.filter(c => c.status === "waiting").length;
  $("#waiting").textContent = n || "";
}

// ---------------------------------------------------------------- library
const LEVELS = {
  0: ["Your texts", ""],
  1: ["Level 1: first steps", "A1 readers with furigana and recordings"],
  2: ["Level 2: short readers", "A2 readers: culture, ghosts and pop idols"],
  3: ["Level 3: first real stories", "Short tales by Niimi Nankichi, some without any kanji"],
  4: ["Level 4: folk and fairy tales", "Long, simple です/ます Japanese with repeating patterns"],
  5: ["Level 5: long reads", "From 5,500 characters to a complete novel"],
};
async function library() {
  const texts = await api("/api/texts");
  const places = store.get("places", {}), last = texts.find(t => t.id === store.get("last"));
  const err = h("div", { role: "alert" });
  const title = h("input", { id: "new-title", placeholder: "Title (optional)" });
  const body = h("textarea", { id: "new-text", rows: 8, lang: "ja", placeholder: "日本語のテキスト" });
  const add = h("details.add", {}, h("summary", {}, "Add your own text"),
    h("form", { onsubmit: async e => {
      e.preventDefault(); err.textContent = "";
      try { const r = await api("/api/texts", "POST", { title: title.value, text: body.value }); location.hash = "#/read/" + r.id; }
      catch (x) { err.textContent = x.message; }
    } }, h("p.soft.small", { style: "margin:0" }, "Paste any Japanese text. Aozora Bunko files work too, including their 《furigana》."),
      title, body, h("div", {}, h("button.main", { type: "submit" }, "Add and read")), err));
  main.replaceChildren(...[h("h1", {}, "What do you want to read?"),
    h("p.soft", { style: "margin:0" }, "Start at level 1 and move down as it gets easy."),
    last && h("a.resume", { href: "#/read/" + last.id }, "Continue reading ", ja("b", last.title), ` · page ${(places[last.id] || 0) + 1} of ${last.pages}`),
    add,
    ...Object.entries(LEVELS).map(([lv, [name, sub]]) => {
      const mine = texts.filter(t => t.level == lv);
      return mine.length && h("section.level", {}, h("header", {}, h("h2", {}, name), h("span.soft", {}, sub)),
        mine.map(t => h("a.text", { href: "#/read/" + t.id },
          h("div", {}, ja("strong", t.title), h("span.soft.small", {}, t.title_en)),
          h("div.desc", {}, t.description),
          h("div.len", {}, t.audio.length ? h("b", {}, "with audio · ") : "", t.chars.toLocaleString("en") + " characters",
            places[t.id] ? h("div", {}, `page ${places[t.id] + 1} of ${t.pages}`) : ""))));
    })].filter(Boolean));
}

// ---------------------------------------------------------------- reader
let voice = null;
const findVoice = () => { voice = window.speechSynthesis?.getVoices().find(v => v.lang.replace("_", "-").toLowerCase().startsWith("ja")) || null; };
if (window.speechSynthesis) { findVoice(); speechSynthesis.addEventListener("voiceschanged", findVoice); }
function say(text) {
  speechSynthesis.cancel();
  const u = new SpeechSynthesisUtterance(text);
  u.voice = voice; u.lang = "ja-JP"; u.rate = 0.8; speechSynthesis.speak(u);
}
let current = null; // the text on screen
const sentenceText = s => s.map(p => p.s).join("").trim();

function piece(p, sentence) {
  if (p.type === "space") return h("span.sp", {});
  if (p.type === "punct") return ja("span.p", p.s);
  const el = h("button.w." + p.type, { type: "button", onclick: () => { if (!String(getSelection())) openPiece(p, sentence, el); } },
    ja("span.ja", furigana(p.furi)), h("span.g", {}, p.gloss || "·"));
  el.classList.toggle("join", !!p.join); el.classList.toggle("own", !!p.own);
  el.dataset.lemma = p.lemma;
  return el;
}
function markSaved() {
  const s = savedWords();
  document.querySelectorAll(".w.word").forEach(e => e.classList.toggle("saved", s.has(e.dataset.lemma)));
}
function toggle(name, label, fallback) {
  const box = h("input", { type: "checkbox", id: "t-" + name, checked: store.get(name, fallback) });
  const apply = () => { store.set(name, box.checked); main.classList.toggle("no" + name, !box.checked); };
  box.addEventListener("change", apply); apply();
  return h("label", {}, box, label);
}
function player(t) {
  if (!t.audio.length) return null;
  const a = h("audio", { controls: true, preload: "none", src: "/audio/" + t.audio[0].file });
  const speed = h("select", { id: "speed", "aria-label": "Speed", onchange: () => { a.defaultPlaybackRate = a.playbackRate = +speed.value; store.set("speed", speed.value); } },
    [["0.6", "60% speed"], ["0.75", "75% speed"], ["0.9", "90% speed"], ["1", "Full speed"]].map(([v, l]) => h("option", { value: v }, l)));
  speed.value = store.get("speed", "0.75"); a.defaultPlaybackRate = a.playbackRate = +speed.value;
  const loop = h("input", { type: "checkbox", id: "loop", onchange: () => { a.loop = loop.checked; } });
  const part = t.audio.length > 1 && h("select", { id: "part", "aria-label": "Recording", onchange: () => { a.src = "/audio/" + part.value; a.play(); } },
    t.audio.map(x => h("option", { value: x.file }, x.title)));
  return h("div.row", {}, part, a, speed, h("label", {}, loop, "Repeat"));
}
async function reader(id, page) {
  const places = store.get("places", {});
  const t = await api(`/api/texts/${encodeURIComponent(id)}?page=${page ?? places[id] ?? 0}`);
  const same = current?.id === id && $(".bar");
  current = t; places[id] = t.page; store.set("places", places); store.set("last", id);
  const go = n => { reader(id, n).catch(fail); };
  const pager = cls => h(cls, {}, h("button", { type: "button", disabled: t.page === 0, onclick: () => go(t.page - 1) }, "← Previous"),
    h("span.soft", {}, `Page ${t.page + 1} of ${t.pages}`),
    h("button", { type: "button", disabled: t.page + 1 >= t.pages, onclick: () => go(t.page + 1) }, "Next →"));
  const body = h("article", { id: "body" }, t.paragraphs.map(p => h("div.para" + (p.heading ? ".head" : ""), {},
    p.sentences.map((s, i) => [h("div.sent", {}, voice && s.some(x => x.furi) && h("button.say", { type: "button", title: "Read this sentence aloud", onclick: () => say(sentenceText(s)) }, "Say"),
      s.map(x => piece(x, s))), p.english?.[i] && h("div.english", {}, p.english[i])]))), pager("div.foot"));
  if (same) { // keep the recording playing while turning pages
    $("#body").replaceWith(body); $(".bar .pager").replaceWith(pager("div.pager"));
    $(".bar").scrollIntoView();
  } else {
    main.replaceChildren(ja("h1", t.title), h("p.soft", { style: "margin:0" }, [t.title_en, t.author].filter(Boolean).join(" · "),
      t.source && [" · ", h("a", { href: t.source, target: "_blank", rel: "noreferrer noopener" }, "source")], t.license && ` · ${t.license}`),
      h("div.bar", {}, player(t), toggle("furi", "Furigana", true), toggle("gloss", "Word-for-word", true), t.translated && toggle("english", "Translation", false),
        id.startsWith("own-") && h("button.plain", { type: "button", onclick: async () => {
          if (confirm(`Delete “${t.title}”? This cannot be undone.`)) { await api("/api/texts/" + id, "DELETE"); location.hash = "#/"; } } }, "Delete text"),
        pager("div.pager")), body);
    scrollTo(0, 0);
  }
  markSaved();
}
// Select any stretch of text to look it up as a whole.
document.addEventListener("mouseup", e => {
  if (!e.target.closest?.("#body")) return;
  setTimeout(() => {
    const sel = getSelection();
    if (sel.isCollapsed || !sel.rangeCount) return;
    const hit = [...document.querySelectorAll("#body .w .ja, #body .p")].filter(x => sel.containsNode(x, true));
    const text = hit.map(x => [...x.childNodes].map(n => n.nodeName === "RUBY" ? n.firstChild.textContent : n.textContent).join("")).join("");
    if (hit.length > 1 && text.length <= 30) { sel.removeAllRanges(); openLookup(text); }
  }, 0);
});

// ---------------------------------------------------------------- lookup panel
let ticket = 0;
function closePanel() { panel.hidden = true; document.body.classList.remove("open"); document.querySelector(".w.sel")?.classList.remove("sel"); ticket++; }
function openPanel(...kids) {
  panel.hidden = false; document.body.classList.add("open"); panel.scrollTop = 0;
  panel.replaceChildren(h("button.close", { type: "button", onclick: closePanel }, "Close"), ...kids.filter(Boolean));
}
function openPiece(p, sentence, el) {
  $(".w.sel")?.classList.remove("sel"); el.classList.add("sel");
  const input = h("input", { id: "gloss", value: p.gloss, "aria-label": "Word-for-word translation", maxLength: 80 });
  const word = `${p.lemma}|${p.lemmaKana}|${p.pos}`, id = current.id;
  const save = async value => {
    await api("/api/gloss", "POST", { text: id, word, gloss: value });
    toast(value ? "Changed everywhere in this text." : "Back to the automatic translation.");
    const y = scrollY;
    await reader(id, current.page); scrollTo(0, y);
  };
  const changed = p.lemma !== p.s;
  openPanel(ja("p.word", furigana(p.furi)),
    changed && h("div", {}, "Dictionary form: ", ja("b", p.lemma), p.lemmaKana !== p.lemma && ja("span.soft", ` (${p.lemmaKana})`)),
    p.note && h("div.note", {}, p.note),
    h("label.cap", { htmlFor: "gloss" }, "Word-for-word translation"),
    h("form.gform", { onsubmit: e => { e.preventDefault(); save(input.value.trim()).catch(fail); } }, input, h("button", { type: "submit" }, "Change"),
      p.own && h("button", { type: "button", onclick: () => save("").catch(fail) }, "Reset")),
    results(p.lemma, p.lemmaKana, { sentence, surface: p }));
}
function openLookup(q) {
  $(".w.sel")?.classList.remove("sel");
  openPanel(ja("p.word", q), results(q, "", {}));
}
function results(q, reading, ctx) {
  const mine = ++ticket, box = h("div", {}, h("p.soft", {}, "Looking up on Jisho…"));
  const search = h("input", { id: "q", value: q, lang: "ja", "aria-label": "Look up another word" });
  const form = h("form.gform", { onsubmit: e => { e.preventDefault(); if (search.value.trim()) openLookup(search.value.trim()); } }, search, h("button", { type: "submit" }, "Look up"));
  api(`/api/lookup?q=${encodeURIComponent(q)}&reading=${encodeURIComponent(reading)}`).then(r => {
    if (mine !== ticket) return;
    box.replaceChildren(
      h("div.row.section", {}, h("h2", {}, r.source === "jisho" ? "Jisho" : "Local dictionary"), jishoLink(q, false, "Open on jisho.org")),
      r.source === "local" ? h("p.soft.small", {}, "Jisho can’t be reached, so this comes from the dictionary stored on this computer.") : "",
      ...(r.results.length ? r.results.map((e, i) => entry(e, q, ctx, i)) : [h("p.soft", {}, "No entry found. Try selecting a shorter piece, or change the word above.")]),
      ...(r.kanji.length ? [h("h2.section", {}, "Kanji"), ...r.kanji.map(k => kanji(k, ctx))] : []));
  }).catch(e => { if (mine === ticket) box.replaceChildren(h("p", { role: "alert" }, e.message)); });
  return h("div", {}, h("label.cap", { htmlFor: "q" }, "Dictionary"), form, box);
}
function entry(e, q, ctx, index) {
  const f = e.forms.find(f => f.word === q) || (e.forms.find(f => f.reading === q) || e.forms[0]);
  // Words such as ところ are normally written in kana, so the card should not show a rare kanji.
  const front = e.senses[0].tags.includes("Usually written using kana alone") ? f.reading : f.word;
  const others = e.forms.filter(x => x !== f && x.word !== f.word).slice(0, 4).map(x => x.word);
  const rest = e.senses.length > 5 && index < 3;
  const li = s => h("li", {}, s.defs.join("; "), s.tags.length ? h("span.tag", {}, " " + s.tags.join(", ")) : "");
  const list = h("ol", {}, e.senses.slice(0, 5).map(li));
  const box = h("section.entry", {}, h("div.hd", {}, ja("b", f.word), f.reading !== f.word && ja("span", f.reading),
    h("button", { type: "button", onclick: () => cardForm(box, { kind: "word", word: front, reading: f.reading, meaning: e.senses.slice(0, 4).map((s, i, a) => (a.length > 1 ? `${i + 1}. ` : "") + s.defs.join("; ")).join("\n") }, ctx) }, "Add to Anki")),
    h("div.tag", {}, [e.common && "common word", ...e.jlpt.slice(-1), e.senses[0].pos.join(", ")].filter(Boolean).join(" · ")), list,
    rest && h("button.plain", { type: "button", onclick: ev => { list.replaceChildren(...e.senses.map(li)); ev.target.remove(); } }, `Show all ${e.senses.length} meanings`),
    others.length ? h("div.tag", {}, "Also written ", ja("span", others.join("、"))) : "");
  return box;
}
function kanji(k, ctx) {
  const on = k.on.join("、"), kun = k.kun.join("、");
  const box = h("section.kan", {}, h("div.hd", {}, ja("span.ch", k.ch), h("div", {}, k.meanings.join(", ")),
    h("button", { type: "button", onclick: () => cardForm(box, { kind: "kanji", word: k.ch, reading: [on && "On: " + on, kun && "Kun: " + kun].filter(Boolean).join("\n"), meaning: k.meanings.join(", ") }, ctx) }, "Add to Anki")),
    h("dl", {}, kun && [h("dt", {}, "Kun"), ja("dd", kun)], on && [h("dt", {}, "On"), ja("dd", on)], h("dt", {}, "Strokes"), h("dd", {}, String(k.strokes))),
    jishoLink(k.ch, true, "Kanji page on jisho.org"));
  return box;
}
function cardForm(box, c, ctx) {
  $(".card", panel)?.remove();
  // Mark the word inside its sentence with 【 】 so the card can show it in bold.
  const sentence = ctx.sentence ? ctx.sentence.map(p => p === ctx.surface ? `【${p.s}】` : p.s).join("").trim() : "";
  const word = h("input", { id: "c-word", value: c.word, lang: "ja" });
  const reading = h("textarea", { id: "c-reading", value: c.reading, rows: c.kind === "kanji" ? 2 : 1, lang: "ja" });
  const meaning = h("textarea", { id: "c-meaning", value: c.meaning, rows: 4 });
  const withS = h("input", { type: "checkbox", id: "c-sentence", checked: c.kind === "word" });
  const form = h("form.card", { onsubmit: async e => {
    e.preventDefault(); const btn = $("button", form); btn.disabled = true;
    try {
      const r = await api("/api/cards", "POST", { kind: c.kind, word: word.value, reading: reading.value, meaning: meaning.value,
        sentence: sentence && withS.checked ? sentence : "", source: current?.title || "" });
      toast(r.errors?.length ? "Anki refused it: " + r.errors[0] : r.status === "anki" ? (r.sent ? "Added to Anki." : "This card is already in Anki.")
        : r.status === "file" ? "This card was already exported." : "Saved. It goes to Anki as soon as Anki is connected (see Cards).");
      form.remove(); await loadCards(); markSaved();
    } catch (x) { toast(x.message); btn.disabled = false; }
  } }, h("label", {}, "Front", word), h("label", {}, "Reading", reading), h("label", {}, "Meaning", meaning),
    sentence && h("label.row", {}, withS, h("span", {}, "Include the sentence: ", ja("span", sentence))), h("button.main", { type: "submit" }, "Add card"));
  box.append(form); form.scrollIntoView({ block: "nearest" }); $("button", form).focus();
}

// ---------------------------------------------------------------- cards
const STATUS = { waiting: "Waiting", anki: "In Anki", file: "Exported" };
async function cardsPage() {
  const [state] = await Promise.all([api("/api/anki"), loadCards()]);
  if (state.online && cards.some(c => c.status === "waiting")) {
    const r = await api("/api/cards/sync", "POST", {});
    if (r.sent) toast(`${r.sent} waiting ${r.sent === 1 ? "card" : "cards"} sent to Anki.`);
    if (r.errors.length) toast("Anki refused: " + r.errors[0]);
    await loadCards();
  }
  const waiting = cards.filter(c => c.status === "waiting").length;
  const deck = h("input", { id: "deck", value: state.deck, list: "decks", "aria-label": "Deck" });
  main.replaceChildren(h("h1", {}, "Your cards"),
    h("div.status", {}, h("strong", {}, state.online ? "Anki is connected. New cards go straight into your deck." : "Anki is not connected. Cards are kept here until it is."),
      !state.online && h("div", {}, "Start Anki. The first time, also install the AnkiConnect add-on: in Anki choose Tools → Add-ons → Get Add-ons, enter the code ",
        h("b", {}, "2055492159"), ", then restart Anki."),
      h("form", { onsubmit: async e => { e.preventDefault(); try { await api("/api/anki", "POST", { deck: deck.value }); toast("New cards go to “" + deck.value.trim() + "”."); } catch (x) { toast(x.message); } } },
        h("label", { htmlFor: "deck" }, "Deck"), deck, h("datalist", { id: "decks" }, state.decks.map(d => h("option", { value: d }))), h("button", { type: "submit" }, "Save")),
      h("div.row", {}, !state.online && h("button", { type: "button", onclick: () => cardsPage().catch(fail) }, "Check again"),
        waiting > 0 && h("button", { type: "button", onclick: exportFile }, `Export ${waiting} waiting as an Anki file`))),
    cards.length ? h("table", {}, h("thead", {}, h("tr", {}, ["Card", "Reading", "Meaning"].map(x => h("th", {}, x)), h("th.opt", {}, "From"), h("th", {}, "Status"), h("th", {}))),
      h("tbody", {}, cards.map(c => h("tr", {}, ja("td.w1", c.word), ja("td", c.reading), h("td", {}, c.meaning), ja("td.opt.soft", c.source), h("td", {}, STATUS[c.status]),
        h("td", {}, h("button.plain", { type: "button", title: c.status === "waiting" ? "" : "Removes it from this list only, not from Anki",
          onclick: async () => { await api("/api/cards/" + c.id, "DELETE"); cardsPage().catch(fail); } }, "Remove"))))))
      : h("p.soft", {}, "No cards yet. Click a word while reading, then choose “Add to Anki”."));
}
async function exportFile() {
  try {
    const r = await fetch("/api/cards/export.apkg");
    if (!r.ok) throw new Error((await r.json()).error);
    const url = URL.createObjectURL(await r.blob());
    h("a", { href: url, download: "japanese-reader.apkg" }).click();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
    await api("/api/cards/exported", "POST", {});
    toast("Exported. In Anki, choose File → Import and pick japanese-reader.apkg.");
    cardsPage();
  } catch (x) { fail(x); }
}

// ---------------------------------------------------------------- routing
function fail(e) { toast(e.message); }
async function route() {
  const [, view, id] = location.hash.split("/");
  closePanel(); if (window.speechSynthesis) speechSynthesis.cancel();
  document.querySelectorAll("[data-nav]").forEach(a => a.classList.toggle("on", a.dataset.nav === (view === "cards" ? "cards" : "library")));
  main.className = ""; if (view !== "read") current = null;
  try {
    if (view === "cards") await cardsPage();
    else if (view === "read") { current = null; await reader(decodeURIComponent(id)); }
    else await library();
  } catch (e) { main.replaceChildren(h("h1", {}, "That did not work"), h("p", {}, e.message), h("a", { href: "#/" }, "Back to the texts")); }
}
addEventListener("hashchange", route);
addEventListener("keydown", e => {
  if (e.key === "Escape") closePanel();
  if (/INPUT|TEXTAREA|SELECT|AUDIO/.test(e.target.tagName) || e.ctrlKey || e.metaKey || e.altKey || !current) return;
  if (e.key === "ArrowRight" && current.page + 1 < current.pages) reader(current.id, current.page + 1).catch(fail);
  if (e.key === "ArrowLeft" && current.page > 0) reader(current.id, current.page - 1).catch(fail);
});
loadCards().catch(fail).then(route);
