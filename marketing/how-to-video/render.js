import { decks, beatsOf } from "./decks.js";
const deck = decks[new URLSearchParams(location.search).get("deck")], { slides, chapters } = deck, beats = beatsOf(deck);
const shots = await (await fetch("shots.json")).json();
let whole = false;
const BOX = { w: 1070, h: 800 };
/** A cropped screenshot, enlarged to fill the space, with boxes around `marks`. */
function picture({ shot, view }, marks, box = BOX) {
  const s = shots[shot]; let [x, y, w, h] = view ?? [0, 0, s.w, s.h];
  // In the video, a tall screenshot is cropped around what is being explained.
  if (!view && !whole) { const tall = box.h / Math.min(box.w / w, 1.85); if (h > tall && h > 200) { const r = marks.map((m) => s.marks[m]).filter(Boolean); const mid = r.length ? (Math.min(...r.map((b) => b[1])) + Math.max(...r.map((b) => b[1] + b[3]))) / 2 : 0; y = Math.max(0, Math.min(h - tall, mid - tall / 2)); if (y < 40) y = 0; h = tall; } }
  const k = Math.min(box.w / w, box.h / h, 2.05);
  const inside = marks.filter((m) => { const r = s.marks[m]; return r && r[1] >= y - 2 && r[1] + r[3] <= y + h + 2; });
  return `<div class="shot" style="width:${w * k}px;height:${h * k}px"><img src="shots/${shot}.png" style="width:${s.w * k}px;left:${-x * k}px;top:${-y * k}px">${inside.map((m) => { const r = s.marks[m], p = 8; return `<u class="mark" style="left:${Math.max(3, (r[0] - x - p) * k)}px;top:${Math.max(3, (r[1] - y - p) * k)}px;width:${Math.min(w * k - 6, (r[2] + 2 * p) * k)}px;height:${(r[3] + 2 * p) * k}px"></u>`; }).join("")}</div>`;
}
function page(s, on, marks, v, extra, note, all) {
  const mark = (html) => marks.reduce((h, m) => h.replace(`data-m="${m}"`, `data-m="${m}" data-on`), html);
  if (s.kind === "cover") return `<article class="cover"><div class="logo">WhatsApp Agent</div><h1>${s.title}</h1><p>${s.sub}</p></article>`;
  const head = `<header><ol>${chapters.map((c, i) => `<li class="${i === s.ch ? "on" : i < s.ch ? "past" : ""}">${c}</li>`).join("")}</ol><span class="path ${s.tag?.[0] ?? "none"}">${s.tag?.[1] ?? ""}</span></header>`;
  if (s.kind === "wide") return `<article class="wide">${head}<h1>${s.title}</h1><div class="${marks.length && !all ? "dim" : ""}">${mark(s.html)}</div></article>`;
  const visual = v.html ? mark(v.html) : picture(v, marks, extra ? { w: BOX.w, h: BOX.h - 180 } : BOX) + (extra ? `<div class="then"><span>Then:</span>${picture({ shot: extra }, [], { w: 1070, h: 150 })}</div>` : "");
  return `<article>${head}<div class="body"><div class="text"><h1>${s.title}</h1>${s.link ? `<div class="link">${s.link}</div>` : ""}${s.where ? `<div class="link in">${s.where}</div>` : ""}<ol class="steps ${all ? "" : "focus"}">${s.steps.map((t, i) => `<li class="${on.includes(i) ? "on" : ""}"><i>${i + 1}</i><p>${t}</p></li>`).join("")}</ol>${s.note ? `<div class="note ${note ? "on" : ""}">${s.note}</div>` : ""}</div><div class="pic">${visual}${v.html ? `<small>Simplified picture. The real page may look different.</small>` : `<small>Example data</small>`}</div></div></article>`;
}
const list = (m) => (m ? m.split(",") : []);
const settle = async () => { await document.fonts.ready; await Promise.all([...document.images].map((i) => i.decode().catch(() => { throw new Error("no picture " + i.src); }))); };
window.count = beats.length;
window.show = async (n) => { const { s, b } = beats[n]; document.body.className = ""; document.body.innerHTML = page(s, b.on === undefined ? [] : [b.on], list(b.mark), b.v ?? s.v, b.extra, b.note, false); await settle(); return check(); };
/** One page per different picture, with everything that beat group points at. */
window.pdf = async () => {
  whole = true;
  const out = [];
  for (const s of slides) {
    const groups = new Map();
    for (const b of s.beats) { const v = b.v ?? s.v, k = s.html || s.kind === "cover" ? "x" : JSON.stringify(v); const g = groups.get(k) ?? { v, on: [], marks: [] }; if (b.on !== undefined) g.on.push(b.on); g.marks.push(...(s.html ? [] : list(b.mark))); g.extra ??= b.extra; groups.set(k, g); }
    for (const g of groups.values()) out.push(page(s, groups.size > 1 ? g.on : [], [...new Set(g.marks)], g.v, g.extra, false, groups.size === 1));
  }
  document.body.className = "print"; document.body.innerHTML = out.join(""); await settle(); return out.length;
};
/** Anything outside its slide or cut off is a mistake. */
function check() {
  const bad = [];
  for (const e of document.querySelectorAll("article *")) { if (e.closest(".shot")) continue; const r = e.getBoundingClientRect(); if (r.width && (r.left < 0 || r.right > 1921 || r.bottom > 1081)) bad.push("off slide: " + e.className + " " + e.textContent.slice(0, 40)); if (e.scrollWidth > e.clientWidth + 2 && getComputedStyle(e).overflow === "hidden") bad.push("cut: " + e.textContent.slice(0, 40)); }
  const t = document.querySelector(".text"); if (t && t.scrollHeight > 860) bad.push("text too tall " + t.scrollHeight);
  return bad;
}
window.ready = true;
