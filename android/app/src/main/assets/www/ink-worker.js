"use strict";
// Recognition runs here so that drawing stays smooth.
importScripts("strokes.js");
let all;
const ready = fetch("strokes.json").then(r => r.json()).then(d => { all = Strokes.prepare(d); });
onmessage = async e => {
  await ready;
  postMessage({ id: e.data.id, found: Strokes.recognise(all, e.data.strokes, 16) });
};
