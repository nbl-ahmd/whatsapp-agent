import { brand } from "./config.js";
const tl = await (await fetch("timeline.json")).json();
const L = Object.fromEntries(tl.lines.map((l) => [l.id, l]));
const lang = new URLSearchParams(location.search).get("lang") ?? "en";
const own = lang === "en" ? null : await (await fetch(`${lang}/timeline.json`)).json(); // another language's timing
const words = lang === "en" ? {} : (await import(`./${lang}/words.js`)).words;
const W = (s) => words[s] ?? s;
export const DUR = (own ?? tl).duration;
document.documentElement.lang = lang;
for (const f of ["800 100px Figtree", "500 100px Figtree", "800 100px Anek", "500 100px Anek"]) await document.fonts.load(f, "A₹അ");

/* ---------- small maths ---------- */
const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v));
const mix = (a, b, k) => a + (b - a) * k;
const E = {
  lin: (k) => k,
  out: (k) => (k >= 1 ? 1 : 1 - 2 ** (-10 * k)),
  io: (k) => (k < 0.5 ? 16 * k ** 5 : 1 - (-2 * k + 2) ** 5 / 2),
  in: (k) => k ** 4,
  back: (k) => 1 + 2.2 * (k - 1) ** 3 + 1.2 * (k - 1) ** 2,
  spring: (k) => (k <= 0 ? 0 : k >= 1 ? 1 : 1 - Math.exp(-7 * k) * Math.cos(11 * k)),
};
const P = (t, at, d, e = E.out) => e(clamp((t - at) / d));
const hex = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
const mixHex = (a, b, k) => { const x = hex(a), y = hex(b); return `rgb(${x.map((v, i) => Math.round(mix(v, y[i], k))).join()})`; };
const rnd = (n) => { const x = Math.sin(n * 127.1 + 311.7) * 43758.5453; return x - Math.floor(x); };

/* ---------- DOM ---------- */
const world = document.getElementById("world");
const el = (parent, cls, html = "", style = "") => { const d = document.createElement("div"); d.className = cls; d.innerHTML = html; d.style.cssText = style; parent.append(d); return d; };
const scene = (z) => el(world, "scene", "", `z-index:${z};visibility:hidden`);
const show = (s, on) => { s.style.visibility = on ? "visible" : "hidden"; return on; };
/** Place by centre (or left edge when `l`), so scenes read as coordinates on the frame. */
function put(d, { x = 0, y = 0, s = 1, sx, sy, r = 0, o = 1, l = false, extra = "" }) {
  d.style.transform = `translate(${x}px,${y}px) translate(${l ? 0 : -50}%,-50%) ${extra} rotate(${r}deg) scale(${sx ?? s},${sy ?? s})`;
  d.style.opacity = o;
}
const title = (parent, text, size, color = "#fff") => {
  if (W(text) !== text) { // keep a translation inside the space the English line has
    const a = el(parent, "h", text.replace("|", "<br>"), `font-size:${size}px`), b = el(parent, "h", W(text).replace("|", "<br>"), `font-size:${size}px`);
    size *= Math.min(0.86, (Math.max(a.offsetWidth, text.includes("|") || text === "Booked." ? 0 : 900) * 0.95) / b.offsetWidth); a.remove(); b.remove(); text = W(text);
  }
  const d = el(parent, "h", text.split("|").map((line) => `<div>${line.split(" ").map((w) => `<span class="w"><i>${w}</i></span>`).join(" ")}</div>`).join(""), `font-size:${size}px;color:${color}`);
  d.words = [...d.querySelectorAll("i")]; return d;
};
function say(d, t, at, out, pos, gap = 0.06) {
  put(d, { ...pos, o: t < at - 0.05 || t > out + 0.5 ? 0 : 1 });
  d.words.forEach((w, i) => { w.style.transform = `translateY(${(1 - P(t, at + i * gap, 0.75)) * 118 - P(t, out + i * 0.02, 0.35, E.in) * 125}%) rotate(${(1 - P(t, at + i * gap, 0.8)) * 7}deg)`; });
}
const sub = (parent, text, size, color = "#fff") => el(parent, "sub", text, `font-size:${size}px;color:${color}`);
const fade = (d, t, at, out, pos) => put(d, { ...pos, y: pos.y + (1 - P(t, at, 0.6)) * 26, o: P(t, at, 0.4, E.lin) * (1 - P(t, out, 0.25, E.lin)) * (pos.o ?? 1) });
const pop = (d, t, at, pos, d2 = 0.75) => put(d, { ...pos, s: (pos.s ?? 1) * mix(0.55, 1, P(t, at, d2, E.spring)), o: P(t, at, 0.1, E.lin) * (pos.o ?? 1) });
const markSvg = (s) => `<svg width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M7.9 20A9 9 0 1 0 4 16.1L2 22Z"/></svg>`;
const tick = (s, c = "#fff", w = 3) => `<svg width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" stroke="${c}" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round"><path pathLength="1" stroke-dasharray="1" d="M5 12.8l4.6 4.6L19.5 7"/></svg>`;

/* ---------- sky: one night, start to finish ---------- */
const cv = document.getElementById("sky"), c = cv.getContext("2d");
const SKY = [ // top, middle, horizon, far hill, near land, water
  ["#060416", "#120d3a", "#2a2070", "#140e40", "#080519", "#0d0930"], // 0 night
  ["#17106b", "#3024b4", "#6a55f2", "#1f1684", "#100a4a", "#2a1fa0"], // 1 awake
  ["#25107a", "#5a28c0", "#a562f2", "#36178f", "#1c0b58", "#4a22a8"], // 2 rooms
  ["#3a1070", "#8a2c9c", "#ea6a9c", "#541a80", "#2a0c52", "#7a2a90"], // 3 voice
  ["#5a1d78", "#c4457e", "#ff936c", "#7c2b78", "#3f124f", "#b04a7c"], // 4 instagram
  ["#8a3f86", "#ee7565", "#ffc479", "#a8486f", "#5c2050", "#e07a68"], // 5 first light
  ["#ffb98a", "#ffd9a0", "#fff1cf", "#e79a74", "#a4573f", "#ffcf9a"], // 6 morning
  ["#2b2c44", "#5d5f7c", "#a9a5b4", "#3d3e58", "#20213a", "#6d6e88"], // 7 the lost morning
];
const stars = Array.from({ length: 170 }, (_, i) => [rnd(i) * 1920, rnd(i + 500) * 700, 0.6 + rnd(i + 900) * 1.7, rnd(i + 1300) * 6.3]);
const noise = document.createElement("canvas"); noise.width = noise.height = 256;
{ const n = noise.getContext("2d"), d = n.createImageData(256, 256); for (let i = 0; i < 65536; i++) { const v = rnd(i * 1.37) * 255; d.data.set([v, v, v, 9], i * 4); } n.putImageData(d, 0, 0); }
function palm(x, y, h, lean, col, sway) {
  c.strokeStyle = c.fillStyle = col; c.lineWidth = h * 0.045; c.lineCap = "round";
  const tx = x + lean + sway, ty = y - h;
  c.beginPath(); c.moveTo(x, y); c.quadraticCurveTo(x + lean * 0.1, y - h * 0.5, tx, ty); c.stroke();
  for (let i = 0; i < 8; i++) {
    const a = -Math.PI * 1.12 + (i / 7) * Math.PI * 1.24, r = h * 0.44, ex = tx + Math.cos(a) * r + sway * 0.8, ey = ty + Math.sin(a) * r * 0.62 + r * 0.26, mx = tx + Math.cos(a) * r * 0.55, my = ty + Math.sin(a) * r * 0.8 - r * 0.12;
    c.beginPath(); c.moveTo(tx, ty); c.quadraticCurveTo(mx, my - r * 0.1, ex, ey); c.quadraticCurveTo(mx, my + r * 0.13, tx, ty); c.fill();
  }
}
function sky(t, k, { drop = 0, light = 1, sun = null, moon = 1, alt = null }) {
  const i = Math.floor(clamp(k, 0, 6)), f = k - i;
  let col = SKY[i].map((h, n) => (f > 0 ? mixHex(h, SKY[Math.min(6, i + 1)][n], f) : mixHex(h, h, 0)));
  if (alt) col = SKY[0].map((h, n) => mixHex(h, SKY[7][n], alt));
  const hy = 800 + drop;
  let g = c.createLinearGradient(0, 0, 0, hy); g.addColorStop(0, col[0]); g.addColorStop(0.55, col[1]); g.addColorStop(1, col[2]);
  c.fillStyle = g; c.fillRect(0, 0, 1920, 1080);
  const night = clamp(1 - k / 4.2) * (alt ? 1 - alt : 1);
  c.fillStyle = "#fff";
  for (const [x, y, r, p] of stars) { c.globalAlpha = night * (0.35 + 0.45 * Math.sin(t * 1.3 + p) ** 2); c.beginPath(); c.arc((x - t * 2.2 + 1920) % 1920, y, r, 0, 7); c.fill(); }
  c.globalAlpha = 1;
  if (moon > 0 && night > 0) {
    c.globalAlpha = moon * clamp(night * 1.6); const mx = 1570, my = 190 + t * 1.2;
    g = c.createRadialGradient(mx, my, 40, mx, my, 280); g.addColorStop(0, "rgba(255,244,214,.28)"); g.addColorStop(1, "rgba(255,244,214,0)"); c.fillStyle = g; c.fillRect(mx - 300, my - 300, 600, 600);
    c.fillStyle = "#fff3d6"; c.beginPath(); c.arc(mx, my, 58, 0, 7); c.fill(); c.globalAlpha = 1;
  }
  if (sun) {
    g = c.createRadialGradient(sun.x, sun.y, sun.r * 0.6, sun.x, sun.y, sun.r * 3.4); g.addColorStop(0, "rgba(255,250,225,.75)"); g.addColorStop(1, "rgba(255,240,200,0)");
    c.fillStyle = g; c.fillRect(0, 0, 1920, 1080); c.fillStyle = "#fffbe9"; c.beginPath(); c.arc(sun.x, sun.y, sun.r, 0, 7); c.fill();
  }
  const hills = (base, amp, seed, color, shift) => { c.fillStyle = color; c.beginPath(); c.moveTo(0, hy + 2); for (let x = 0; x <= 1920; x += 16) { const u = (x + shift) / 300; c.lineTo(x, hy - base - amp * (Math.sin(u + seed) * 0.6 + Math.sin(u * 2.3 + seed * 2) * 0.28)); } c.lineTo(1920, hy + 2); c.fill(); };
  hills(62, 46, 1.1, col[3], t * 5);
  g = c.createLinearGradient(0, hy, 0, 1080); g.addColorStop(0, col[2]); g.addColorStop(0.22, col[5]); g.addColorStop(1, col[4]); c.fillStyle = g; c.fillRect(0, hy, 1920, 1080 - hy + 1);
  for (let n = 0; n < 26; n++) { const y = hy + 14 + n * n * 0.5 + n * 5, w = 60 + rnd(n) * 220 + n * 6, x = ((rnd(n + 40) * 2300 + Math.sin(t * 0.7 + n) * 26 + t * 7) % 2300) - 200; c.globalAlpha = 0.16; c.fillStyle = "#fff"; c.fillRect(x, y, w, 2 + n * 0.1); }
  if (sun && sun.y < hy + sun.r) for (let n = 0; n < 9; n++) { c.globalAlpha = 0.5 - n * 0.045; c.fillStyle = "#fffbe9"; const w = sun.r * (1.7 - n * 0.12) + Math.sin(t * 2 + n) * 18; c.fillRect(sun.x - w / 2, hy + 10 + n * 24, w, 7); }
  c.globalAlpha = 1;
  // our bank, the cottage and its window
  const bx = 1920 + 0, land = col[4];
  c.fillStyle = land; c.beginPath(); c.moveTo(1180, 1090); c.quadraticCurveTo(1300, hy + 95, 1560, hy + 84); c.lineTo(bx, hy + 74); c.lineTo(bx, 1090); c.fill();
  c.beginPath(); c.moveTo(0, hy + 150); c.quadraticCurveTo(260, hy + 150, 420, 1090); c.lineTo(0, 1090); c.fill();
  palm(1450, hy + 100, 330, 46, land, Math.sin(t * 0.9) * 5); palm(1880, hy + 90, 400, -60, land, Math.sin(t * 0.8 + 1) * 6); palm(90, hy + 170, 380, 70, land, Math.sin(t * 0.85 + 2) * 6);
  c.fillRect(1600, hy - 26, 190, 116); c.beginPath(); c.moveTo(1572, hy - 20); c.lineTo(1695, hy - 104); c.lineTo(1818, hy - 20); c.fill();
  if (light > 0) { c.globalAlpha = light; g = c.createRadialGradient(1660, hy + 22, 4, 1660, hy + 22, 130); g.addColorStop(0, "rgba(255,196,92,.6)"); g.addColorStop(1, "rgba(255,196,92,0)"); c.fillStyle = g; c.fillRect(1520, hy - 120, 280, 280); c.fillStyle = "#ffc95c"; c.fillRect(1640, hy + 4, 40, 38); c.globalAlpha = 1; }
  c.fillStyle = c.createPattern(noise, "repeat"); c.fillRect(0, 0, 1920, 1080);
}

/* ---------- clock ---------- */
const clock = el(world, "h num", "", "z-index:50;font-size:250px;line-height:1;transform-origin:0 50%");
const fmt = (m) => { m = ((Math.round(m) % 1440) + 1440) % 1440; const h = Math.floor(m / 60); return `${h % 12 || 12}:${String(m % 60).padStart(2, "0")}<span style="font-size:.42em;letter-spacing:-.01em;margin-left:.22em;opacity:.8">${h < 12 ? "AM" : "PM"}</span>`; };
const N = 23 * 60 + 47;

/* ---------- 1. the night nobody answered (and the rewind) ---------- */
const s1 = scene(10);
const b1 = el(s1, "bub in shadow", "Hi! Any room for two this Saturday?", "font-size:60px;padding:34px 48px;border-radius:52px;border-bottom-left-radius:14px;transform-origin:0 100%");
const who = sub(s1, "Meera", 32);
const b2 = el(s1, "bub in shadow", "Never mind, we found another place.", "font-size:60px;padding:34px 48px;border-radius:52px;border-bottom-left-radius:14px;transform-origin:0 100%");
const h1a = title(s1, "You’re asleep.", 84), h1b = title(s1, "They booked somewhere else.", 84), h1c = title(s1, "Same night. Again.", 120);
const R0 = L.again.start - 0.15, R1 = L.again.end + 0.25, U1 = L.lost.end + 0.5;

/* ---------- 2. it answers ---------- */
const s2 = scene(12);
const phone = el(s2, "phone shadow", `<div class="screen"><div class="ph-head"><div class="av">HB</div><div><b>Heron Bay Resort</b><small>AI front desk</small></div></div></div>`);
const scr = phone.firstChild;
const m1 = el(scr, "m g", "Hi! Any room for two this Saturday?", "top:200px;max-width:340px"), dots = el(scr, "m a dots", "<i></i><i></i><i></i>", "top:330px");
const m2 = el(scr, "m a", "Hi Meera! Yes, two cottages are free this Saturday. Which one would you like to see?", "top:330px");
const qs = ["Lake View Cottage", "Garden Cottage", "Find us"].map((q, i) => el(scr, "qb", q, `top:${500 + i * 76}px`));
const h2a = title(s2, "This time,|it’s awake.", 168), h2b = title(s2, "Answers|in seconds.", 168), s2b = sub(s2, "On WhatsApp, with buttons to tap", 46);
const tap2 = el(s2, "tap");

/* ---------- 3. the pin ---------- */
const s3 = scene(14);
const map = el(s3, "", `<svg width="1920" height="1080" viewBox="0 0 1920 1080"><rect width="1920" height="1080" fill="#f4ead6"/><path d="M0 0H820C760 160 900 260 850 420S640 640 700 820 560 1000 600 1080H0Z" fill="#6fc3ee"/><path d="M0 0H760C700 160 840 260 790 420S580 640 640 820 500 1000 540 1080H0Z" fill="#8fd2f5"/><g fill="#cfe3b4"><path d="M1010 90q180-70 300 30t60 200-240 60-120-290"/><path d="M1380 640q200-60 330 60t-20 260-330-40 20-280"/></g><g fill="none" stroke="#fff" stroke-linecap="round" stroke-width="26"><path d="M900 -20C960 260 1080 420 1020 620S980 940 1040 1100"/><path d="M1020 620C1240 560 1500 540 1940 420"/><path d="M1040 480C1200 300 1500 260 1940 180" stroke-width="16"/><path d="M1000 860C1200 900 1300 980 1400 1100" stroke-width="16"/></g><path id="route" d="M1940 420C1500 540 1240 560 1020 620C980 640 950 640 905 640" pathLength="1" stroke-dasharray="1" fill="none" stroke="#4f46e5" stroke-width="16" stroke-linecap="round"/></svg>`, "width:1920px;height:1080px");
const ring = el(s3, "", "", "width:200px;height:200px;border-radius:50%;border:10px solid #ff5a45");
const pin = el(s3, "", `<svg width="190" height="250" viewBox="0 0 38 50"><path d="M19 49C19 49 36 31 36 18.5A17 17 0 1 0 2 18.5C2 31 19 49 19 49Z" fill="#ff5a45"/><circle cx="19" cy="18.5" r="7" fill="#fff"/></svg>`, "transform-origin:50% 100%");
const place = el(s3, "shadow", `<b style="font-size:44px;font-weight:780;letter-spacing:-.03em;display:block">Heron Bay Resort</b><span style="font-size:31px;color:#6a6a75;font-weight:500">Kumarakom, Kerala</span>`, "background:#fff;color:#18181b;border-radius:34px;padding:30px 42px;white-space:nowrap;line-height:1.3");
const q3 = el(s3, "bub out shadow", "Where are you?", "font-size:62px;padding:34px 50px;border-radius:52px;border-bottom-right-radius:14px");

/* ---------- 4. rooms ---------- */
const s4 = scene(13);
const rooms = [["garden-cottage", "Garden Cottage", "₹5,500 a night", "2 free", 1], ["lake-view-cottage", "Lake View Cottage", "₹7,500 a night", "1 free", 1], ["family-pool-villa", "Family Pool Villa", "₹14,000 a night", "Full", 0]].map(([f, n, p, chip, ok]) => {
  const d = el(s4, "room shadow", `<div class="pic" style="background-image:url(../../public/demo/${f}.png)"></div><div class="t"><b>${n}</b><div class="p">${p}</div></div>`);
  d.chip = el(d, `chip ${ok ? "free" : "full"}`, chip); d.ok = ok; return d;
});
const scan = el(s4, "", "", "width:8px;height:640px;border-radius:8px;background:#fff;box-shadow:0 0 60px 20px rgba(255,255,255,.55)");
const h4a = title(s4, "What’s really free?", 120), h4b = title(s4, "The one with|the sunset.", 150);

/* ---------- 5. the yes ---------- */
const s5 = scene(15);
const conf = el(s5, "conf shadow", `<div class="r"><span>Room</span><b>Lake View Cottage</b></div><div class="r"><span>Dates</span><b>Sat 9 Jan → Sun 10 Jan</b></div><div class="r"><span>Guests</span><b>2</b></div><div class="tot"><span>Total</span><b class="num">₹0</b></div><div class="yes">Yes, book it</div>`);
const cr = [...conf.querySelectorAll(".r")], tot = conf.querySelector(".tot"), totB = tot.lastChild, yes = conf.querySelector(".yes");
const pulse = el(s5, "", "", "width:648px;height:112px;border-radius:32px;border:6px solid #fff");
const h5a = title(s5, "Dates. Total.|Then it asks.", 140), h5b = title(s5, "It waits|for a yes.", 160), tap5 = el(s5, "tap");
const s5b = scene(30);
const okBg = el(s5b, "", "", "width:200px;height:200px;border-radius:50%;background:#0fb57f");
const okT = el(s5b, "", tick(300, "#fff", 2.6)), okH = title(s5b, "Booked.", 330), okS = sub(s5b, "Reference KH7M2Q", 50);
const bits = Array.from({ length: 34 }, (_, i) => el(s5b, "", "", `width:${18 + rnd(i) * 18}px;height:${18 + rnd(i) * 18}px;border-radius:${i % 2 ? 50 : 22}%;background:${["#ffb627", "#fff", "#ff7a5c", "#c8bfff"][i % 4]}`));

/* ---------- 6. your list ---------- */
const s6 = scene(16);
const row = (n, d, g, r) => `<div><b>${n}</b><span>${d}</span></div><div class="g"><b>${g}</b><span style="font-size:16px">${r}</span></div><span class="badge">Confirmed</span>`;
const win = el(s6, "win shadow", `<div class="side"><div class="org"><span class="mark" style="width:38px;height:38px;border-radius:12px">${markSvg(20)}</span>Heron Bay</div><p>Dashboard</p><p>Inbox</p><p class="on">Bookings</p><p>Contacts</p><p>Campaigns</p><p>Knowledge</p></div><div class="main"><h3>Bookings</h3><div class="tabs"><span class="on">Upcoming</span><span>Past</span><span>Cancelled</span></div><div class="rows"></div></div>`);
const rowsBox = win.querySelector(".rows");
const rA = el(rowsBox, "row", row("Overnight Houseboat", "Fri, 8 Jan to Sat, 9 Jan · 4 guests · ₹12,000", "Arjun", "KH4PXD")), rN = el(rowsBox, "row", row("Lake View Cottage", "Sat, 9 Jan to Sun, 10 Jan · 2 guests · ₹7,500", "Meera", "KH7M2Q")), rB = el(rowsBox, "row", row("Sunset Cruise", "Sat, 9 Jan, 17:00 · 3 guests · ₹2,400", "Fatima", "NF8W3T")), rC = el(rowsBox, "row", row("Garden Cottage", "Sun, 10 Jan to Tue, 12 Jan · 2 guests · ₹11,000", "Joseph", "XK2R7M"), "border-bottom:0");
const g6 = el(s6, "bub in shadow", "Lake View for Saturday?", "transform-origin:0 100%"), a6 = el(s6, "bub out shadow", "It’s full on Saturday. The Garden<br>Cottage is free. Want to see it?", "transform-origin:100% 100%");
const h6a = title(s6, "Already on your list.", 104), h6b = title(s6, "Never sold twice.", 104);

/* ---------- 7. voice ---------- */
const s7 = scene(17);
const vn = (bg, fg, dim, icon) => { const d = el(s7, "vn shadow", `<div class="pl" style="background:${fg}">${icon}</div><div class="bars">${"<i></i>".repeat(46)}</div>`, `background:${bg}`); d.bars = [...d.querySelectorAll(".bars i")]; d.fg = fg; d.dim = dim; return d; };
const play = (col) => `<svg width="50" height="50" viewBox="0 0 24 24" fill="${col}"><path d="M7 4.5v15a1 1 0 0 0 1.5.86l12-7.5a1 1 0 0 0 0-1.72l-12-7.5A1 1 0 0 0 7 4.5Z"/></svg>`;
const v1 = vn("#fff", "#8a2c9c", "#e5cfe9", play("#fff")), v2 = vn("#4f46e5", "#ffffff", "#8d87f2", play("#4f46e5"));
const ml1 = el(s7, "ml", "“ബ്രേക്ക്ഫാസ്റ്റ് ഉണ്ടോ?”"), en1 = el(s7, "en", "Is there breakfast?"), ml2 = el(s7, "ml", "“ഉണ്ട്, താമസത്തിന്റെ കൂടെ ഫ്രീ ആണ്.”"), en2 = el(s7, "en", "Yes, it’s free with your stay.");
const h7a = title(s7, "It listens.", 130), h7b = title(s7, "It answers out loud.", 130);

/* ---------- 8. one assistant ---------- */
const s8 = scene(18);
const wires = el(s8, "", `<svg width="1920" height="1080" fill="none" stroke="rgba(255,255,255,.55)" stroke-width="7" stroke-linecap="round">${["M560 470C740 470 740 600 860 600", "M560 730C740 730 740 600 860 600", "M1060 600C1190 600 1190 430 1340 430", "M1060 600H1340", "M1060 600C1190 600 1190 770 1340 770"].map((d) => `<path d="${d}" pathLength="1" stroke-dasharray="1"/>`).join("")}</svg>`, "width:1920px;height:1080px");
const wp = [...wires.querySelectorAll("path")];
const nd = (txt, col) => el(s8, "node shadow", `<i style="background:${col}"></i>${txt}`);
const nW = nd("WhatsApp", "#0fb57f"), nI = nd("Instagram", "#ff5a7e"), nA = nd("Answers", "#4f46e5"), nB = nd("Bookings", "#ffb627"), nT = nd("Your team", "#ff7a5c"), mk8 = el(s8, "mark shadow", markSvg(116));
const balls = Array.from({ length: 10 }, () => el(s8, "", "", "width:30px;height:30px;border-radius:50%;background:#fff;box-shadow:0 0 30px 6px rgba(255,255,255,.6)"));
const h8 = title(s8, "Same assistant. Same answers.", 112);

/* ---------- 9. a person takes over ---------- */
const s9 = scene(19);
const g9 = el(s9, "bub in shadow", "We’d love to have our wedding<br>there. About 80 people!", "font-size:50px;padding:32px 44px;transform-origin:0 100%");
const a9 = el(s9, "bub out shadow", "Congratulations! I’m passing this to<br>our team. They’ll reply right here.", "font-size:46px;padding:30px 44px;transform-origin:100% 100%");
const sw = el(s9, "sw", `<div class="k"></div><span style="left:12px">AI</span><span style="left:300px">Your team</span>`), knob = sw.children[0], swA = sw.children[1], swH = sw.children[2];
const w9 = el(s9, "badge w", "Waiting for you", "font-size:34px;padding:18px 34px"), h9a = title(s9, "A wedding|for 80?", 150), h9 = title(s9, "Knows when|to step back.", 136);

/* ---------- 10. teach ---------- */
const s10 = scene(20);
const facts = [["Rooms", ["Garden Cottage", "Lake View Cottage", "Family Pool Villa"], "#fff"], ["Prices", ["Garden <b>₹5,500</b>", "Lake View <b>₹7,500</b>", "Pool Villa <b>₹14,000</b>"], "#ffe3a3"], ["Rules", ["Check-in from 2 pm", "Free to cancel until 48 hours before", "Pay on arrival"], "#ffd3c7"]].map(([h, p, bg]) => el(s10, "fact shadow", `<h4>${h}</h4>${p.map((x) => `<p>${x}</p>`).join("")}`, `background:${bg}`));
const mk10 = el(s10, "mark", markSvg(116)), h10a = title(s10, "You teach it.", 130), h10 = title(s10, "It works from|what you teach it.", 118);

/* ---------- 11 + 12. morning ---------- */
const INK = "#2b1408";
const s11 = scene(21);
const h11 = title(s11, "Good morning.", 200, INK);
const items = [["#0fb57f", "Room booked, ₹7,500", tick(36, "#fff", 4)], ["#8a2c9c", "Voice note answered in Malayalam", tick(36, "#fff", 4)], ["#ff7a3d", "Wedding for 80, waiting for you", `<span style="font-size:36px;font-weight:800;font-style:normal;color:#fff">1</span>`]].map(([bg, x, ic]) => el(s11, "item", `<i style="background:${bg}">${ic}</i>${x}`));
const s12 = scene(22);
const h12 = title(s12, "Your front desk,|awake all night.", 176, INK);
h12.style.textAlign = "center";
const cta = el(s12, "cta shadow", brand.cta), logo = el(s12, "", `<span class="mark" style="width:64px;height:64px;border-radius:20px">${markSvg(34)}</span><span style="font-size:40px;font-weight:750;letter-spacing:-.03em">${brand.name}</span>`, `display:flex;align-items:center;gap:20px;color:${INK};white-space:nowrap`);
const con = sub(s12, brand.contact, 40, INK), fine = el(s12, "fine", "Heron Bay is a demo business. Not affiliated with WhatsApp, Instagram or Meta.");

/* ---------- translate what is left; the product's own screens stay as they are ---------- */
if (own) {
  const walk = document.createTreeWalker(world, NodeFilter.SHOW_TEXT), found = [];
  while (walk.nextNode()) if (!walk.currentNode.parentElement.closest(".h,.win")) found.push(walk.currentNode);
  const wide = new Map([...world.querySelectorAll(".bub,.node,.badge,.item,.fine")].map((d) => [d, d.offsetWidth]));
  for (const n of found) n.nodeValue = W(n.nodeValue);
  for (const [d, w] of wide) if (d.offsetWidth > w && !d.closest(".win")) d.style.fontSize = `${(parseFloat(getComputedStyle(d).fontSize) * w) / d.offsetWidth}px`;
}

/* ---------- the film ---------- */
const bezier = (p, k) => { const len = p.getTotalLength(), q = p.getPointAtLength(len * clamp(k)); return [q.x, q.y]; };
const T = { pinIn: 19.02, roomsIn: L.pin.end + 0.42, confIn: L.rooms.end + 0.32, tap: L.booked.start - 0.3, ok: L.booked.start - 0.06, listIn: L.booked.end + 0.75, voiceIn: L.voice.start - 0.35, instaIn: L.insta.start - 0.35, wedIn: L.wedding.start - 0.35, teachIn: L.teach.start - 0.35, dawn: L.morning.start - 0.75, endIn: L.end.start - 0.35 };
export const CUES = T;

export function seek(real) {
  let t = real; // the film's own clock, stretched to fit another language's words
  if (own) { const p = own.warp; let i = 0; while (i < p.length - 2 && real >= p[i + 1][0]) i++; t = mix(p[i][1], p[i + 1][1], clamp((real - p[i][0]) / (p[i + 1][0] - p[i][0]))); }
  /* sky */
  const rew = t >= R0 && t < R1;
  const u = t < R0 ? Math.min(t, U1 + 0.6) : rew ? mix(U1, 2.2, E.io(clamp((t - R0) / (R1 - R0 - 0.1)))) : 2.2;
  const K = [[0, 0], [R1 - 0.2, 0], [R1 + 0.8, 1], [T.pinIn, 1], [T.roomsIn, 1.6], [T.confIn, 2], [T.listIn, 2.3], [T.voiceIn, 2.8], [T.voiceIn + 1, 3], [T.instaIn, 3.4], [T.instaIn + 1, 4], [T.wedIn, 4.2], [T.teachIn, 4.7], [T.teachIn + 1, 5], [T.dawn, 5.1], [T.dawn + 1.9, 6], [DUR, 6]];
  let k = 0; for (let i = 0; i < K.length - 1; i++) if (t >= K[i][0]) k = mix(K[i][1], K[i + 1][1], clamp((t - K[i][0]) / (K[i + 1][0] - K[i][0])));
  const lostK = t < R1 ? P(u, L.lost.start - 0.45, 1.5, E.io) : 0;
  const asleep = P(u, L.asleep.start + 0.3, 0.12, E.lin);
  const drop = 90 * P(t, R1, 1, E.io) * (1 - P(t, T.dawn - 0.1, 1.4, E.io)) + 120 * P(t, T.endIn, 1.2, E.io);
  const rise = P(t, T.dawn + 0.5, 2.3, (x) => 1 - (1 - x) ** 3);
  const toEnd = P(t, T.endIn, 1.2, E.io);
  sky(real, k, { drop, light: t < R1 ? 1 - asleep : t > T.dawn ? 0 : 0.0, alt: lostK > 0 ? lostK : null, moon: 1 - P(t, T.roomsIn, 1.5), sun: t > T.dawn + 0.5 ? { x: 960, y: mix(1010, mix(610, 560, toEnd), rise), r: mix(150, mix(230, 420, toEnd), rise) } : null });

  /* clock: big in the opening, a small companion through the night, big again at dawn */
  const m0 = N + 435 * P(u, L.lost.start - 0.45, 1.35, E.io);
  const steps = [[R1, 0], [T.pinIn, 1], [T.roomsIn, 2], [T.confIn, 3], [T.ok, 4], [T.voiceIn, 93], [T.instaIn, 198], [T.wedIn, 366], [T.teachIn, 372], [T.dawn, 433]];
  let mins = m0; if (t >= R1) { let a = 0; for (const [at, v] of steps) a = mix(a, v, P(t, at, 0.7, E.io)); mins = N + a; }
  const html = fmt(mins); if (clock.last !== html) clock.innerHTML = clock.last = html;
  const small = P(t, R1 - 0.15, 0.85, E.io); clock.style.color = mixHex("#ffffff", INK, P(t, T.dawn + 0.3, 0.8, E.lin));
  const jit = rew ? Math.sin(t * 90) * 5 : 0;
  put(clock, { l: true, x: mix(960 - clock.offsetWidth / 2, 96, small) + jit, y: mix(225, 98, small), s: mix(1, 0.24, small), o: P(t, 0.05, 0.6, E.lin) * (1 - P(t, T.endIn - 0.05, 0.3, E.lin)) * (t > T.pinIn && t < T.roomsIn + 0.45 ? 0 : 1) * (t > T.ok - 0.02 && t < T.listIn + 0.3 ? 0 : 1) });

  /* 1 */
  if (show(s1, t < R1 + 0.35)) {
    const away = P(t, R1 - 0.1, 0.4, E.in);
    const push = mix(1, 1.05, clamp(u / 7));
    s1.style.transform = `scale(${push})`;
    const bx = 480;
    put(who, { l: true, x: bx + 12, y: 418 + away * 500, o: 0.75 * P(u, 0.75, 0.3, E.lin) * (1 - away) });
    const shake = Math.sin(u * 60) * 9 * clamp(1 - (u - 0.75) / 0.45) * (u > 0.75 ? 1 : 0);
    put(b1, { l: true, x: bx + shake, y: 510 + away * 500, s: mix(0.4, 1, P(u, 0.7, 0.8, E.spring)), o: P(u, 0.7, 0.08, E.lin) * mix(1, 0.55, P(u, L.lost.start, 0.8)) * (1 - away) });
    put(b2, { l: true, x: bx, y: 662, s: mix(0.4, 1, P(u, L.lost.start + 0.95, 0.75, E.spring)), o: P(u, L.lost.start + 0.95, 0.08, E.lin) });
    say(h1a, t, L.asleep.start + 0.1, L.lost.start - 0.45, { l: true, x: 480, y: 900 });
    say(h1b, t, L.lost.start + 0.75, R0 - 0.1, { l: true, x: 480, y: 900 });
    say(h1c, t, L.again.start + 0.1, R1 - 0.2, { l: true, x: 480, y: 890 });
    s1.style.filter = rew ? `blur(${6 * Math.sin(clamp((t - R0) / (R1 - R0)) * Math.PI)}px)` : "none";
  }
  /* 2 */
  if (show(s2, t > R1 - 0.05 && t < T.pinIn + 0.75)) {
    const inn = P(t, R1, 1.1), z = P(t, L.answers.start + 1.9, 1.1, E.io);
    put(phone, { x: mix(1370, 1330, z), y: mix(1750, 690, inn) + Math.sin(t * 1.1) * 5 - z * 80, s: mix(1.14, 1.24, z), r: mix(9, mix(-3.5, 0, z), inn) });
    const bubble = (d, at) => { d.style.transform = `scale(${mix(0.4, 1, P(t, at, 0.6, E.spring))})`; d.style.opacity = P(t, at, 0.08, E.lin); };
    bubble(m1, R1 + 0.35);
    const ty = L.awake.start + 0.25, rep = L.awake.end - 0.55;
    dots.style.opacity = t > ty && t < rep ? 1 : 0; [...dots.children].forEach((d, i) => (d.style.transform = `translateY(${-9 * Math.max(0, Math.sin(t * 9 - i * 0.9))}px)`));
    bubble(m2, rep);
    qs.forEach((q, i) => { const p = P(t, L.answers.start + 2.25 + i * 0.13, 0.6, E.spring), hit = i === 2 ? P(t, T.pinIn - 0.12, 0.12, E.lin) : 0; q.style.transform = `translateY(${(1 - p) * 40}px) scale(${mix(0.8, 1, p) * (1 - hit * 0.05)})`; q.style.opacity = clamp(p * 3); q.style.background = hit ? "#4f46e5" : "#fff"; q.style.color = hit ? "#fff" : "#4f46e5"; });
    say(h2a, t, L.awake.start - 0.25, L.answers.start - 0.25, { l: true, x: 130, y: 540 });
    say(h2b, t, L.answers.start, T.pinIn, { l: true, x: 130, y: 500 });
    fade(s2b, t, L.answers.start + 1.2, T.pinIn, { l: true, x: 136, y: 730 });
    const tp = P(t, T.pinIn - 0.75, 0.6);
    put(tap2, { x: mix(1660, 1290, tp), y: mix(1050, 794, tp), s: 1 - 0.25 * P(t, T.pinIn - 0.12, 0.12, E.lin), o: clamp(tp * 3) });
  }
  /* 3 */
  if (show(s3, t > T.pinIn && t < T.roomsIn + 0.7)) {
    const open = P(t, T.pinIn, 0.7, E.io), out = P(t, T.roomsIn - 0.05, 0.65, E.io);
    s3.style.clipPath = `circle(${open * 1750}px at 1290px 794px)`;
    s3.style.transform = `translateX(${-1930 * out}px)`;
    const zoom = mix(1.18, 1, P(t, T.pinIn, 2.4));
    put(map, { x: 960, y: 540, s: zoom });
    map.querySelector("#route").style.strokeDashoffset = 1 - P(t, T.pinIn + 0.45, 1.1, E.io);
    const drop3 = L.pin.end - 0.75, d = P(t, drop3, 0.28, E.in), land = P(t, drop3 + 0.28, 0.5, E.spring);
    const X = 960 + (905 - 960) * zoom, Y = 540 + (640 - 540) * zoom;
    put(pin, { x: X, y: mix(-300, Y - 125, d), sx: t > drop3 + 0.28 ? mix(1.35, 1, land) : 1, sy: t > drop3 + 0.28 ? mix(0.6, 1, land) : 1.1 });
    const rg = clamp((t - drop3 - 0.28) / 0.8); put(ring, { x: X, y: Y, sx: rg * 2.6, sy: rg * 1.3, o: rg > 0 ? 1 - rg : 0 });
    pop(place, t, drop3 + 0.45, { x: 1290, y: 800 });
    pop(q3, t, L.pin.start - 0.05, { x: 1390, y: 210 });
  }
  /* 4 */
  if (show(s4, t > T.roomsIn - 0.05 && t < T.confIn + 0.6)) {
    const push = P(t, T.roomsIn - 0.05, 0.65, E.io), hero = P(t, L.rooms.start + 2.5, 0.95, E.io), out = P(t, T.confIn, 0.55, E.io);
    s4.style.transform = `translateX(${1930 * (1 - push)}px)`;
    const ck = L.rooms.start + 0.95;
    rooms.forEach((d, i) => {
      const inn = P(t, T.roomsIn + 0.12 + i * 0.09, 0.9), x0 = 400 + i * 560;
      if (i === 1) put(d, { x: mix(mix(x0 + 500, x0, inn), mix(1390, 1390, out), hero), y: mix(640, 560, hero) - 1150 * out, s: mix(1, 1.62, hero), r: mix(0, 2, hero) - 8 * out });
      else put(d, { x: mix(x0 + 500, x0, inn) + (i ? 1100 : -1100) * hero, y: 640, r: (i ? 10 : -10) * hero });
      const cp = P(t, ck + 0.2 + i * 0.32, 0.55, E.spring); d.chip.style.transform = `scale(${cp})`; d.chip.style.opacity = clamp(cp * 4);
      d.firstChild.style.filter = d.ok ? "none" : `grayscale(${P(t, ck + 0.2 + i * 0.32, 0.4)}) brightness(${mix(1, 0.8, P(t, ck + 0.2 + i * 0.32, 0.4))})`;
    });
    const sc = P(t, ck, 1.05, E.io); put(scan, { x: mix(110, 1810, sc), y: 640, o: sc > 0 && sc < 1 ? Math.sin(sc * Math.PI) : 0 });
    say(h4a, t, L.rooms.start + 0.1, L.rooms.start + 2.35, { x: 960, y: 225 });
    say(h4b, t, L.rooms.start + 2.75, T.confIn - 0.1, { l: true, x: 130, y: 540 });
  }
  /* 5 */
  if (show(s5, t > T.confIn - 0.05 && t < T.ok + 0.6)) {
    const inn = P(t, T.confIn + 0.26, 0.9), press = P(t, T.tap, 0.12, E.lin) * (1 - P(t, T.tap + 0.14, 0.2, E.lin));
    const zoom = mix(1, 1.13, P(t, L.total.start + 1.9, 2.2, E.io));
    put(conf, { x: 1350, y: mix(1500, 555, inn), s: zoom, r: mix(6, 0, inn) });
    cr.forEach((d, i) => { const p = P(t, L.total.start + 0.05 + i * 0.28, 0.6); d.style.opacity = p; d.style.transform = `translateX(${(1 - p) * 60}px)`; });
    const tp = P(t, L.total.start + 1.0, 0.7); tot.style.opacity = tp; totB.textContent = "₹" + (Math.round((7500 * P(t, L.total.start + 1.0, 0.95)) / 50) * 50).toLocaleString("en-IN");
    const yp = P(t, L.total.start + 1.75, 0.7, E.spring); yes.style.transform = `scale(${mix(0.7, 1, yp) * (1 - press * 0.06)})`; yes.style.opacity = clamp(yp * 3);
    const by = 555 + (conf.offsetHeight / 2 - 52 - 56) * zoom, w0 = L.total.start + 2.3;
    const pk = t > w0 && t < T.tap ? ((t - w0) % 0.95) / 0.95 : 1; pulse.style.borderColor = "#4f46e5"; put(pulse, { x: 1350, y: by, sx: zoom * (1 + pk * 0.09), sy: zoom * (1 + pk * 0.5), o: (1 - pk) * 0.8 });
    say(h5a, t, L.total.start - 0.05, L.total.start + 1.7, { l: true, x: 130, y: 520 });
    say(h5b, t, L.total.start + 2.0, T.ok, { l: true, x: 130, y: 520 });
    const mv = P(t, T.tap - 0.7, 0.62); put(tap5, { x: mix(1750, 1420, mv), y: mix(1120, by + 6, mv), s: 1 - 0.25 * press, o: clamp(mv * 3) });
    s5.by = by;
  }
  if (show(s5b, t > T.ok && t < T.listIn + 1.1)) {
    const g = P(t, T.ok, 0.42, E.io), back = P(t, T.listIn, 1, E.io);
    // the green closes onto the row's own Confirmed badge
    put(okBg, { x: mix(mix(1420, 960, g), 1518, back), y: mix(mix(870, 540, g), 654, back), s: mix(g * 11.6, 0.3, back), o: 1 - P(t, T.listIn + 0.92, 0.15, E.lin) });
    const tk = P(t, T.ok + 0.3, 0.45, E.io); okT.querySelector("path").style.strokeDashoffset = 1 - tk;
    const off = 1 - P(t, T.listIn - 0.02, 0.25, E.lin);
    put(okT, { x: 430, y: 520, s: mix(0.6, 1, P(t, T.ok + 0.26, 0.8, E.spring)), o: off * clamp(tk * 5) });
    say(okH, t, T.ok + 0.24, T.listIn - 0.1, { l: true, x: 620, y: 500 });
    fade(okS, t, T.ok + 0.6, T.listIn - 0.1, { l: true, x: 640, y: 735 });
    bits.forEach((b, i) => { const a = rnd(i + 7) * 6.283, v = 420 + rnd(i + 60) * 820, q = clamp((t - T.ok - 0.3) / 1.4), e = 1 - (1 - q) ** 3; put(b, { x: 960 + Math.cos(a) * v * e, y: 520 + Math.sin(a) * v * 0.72 * e + 260 * q * q, r: e * 400 * (i % 2 ? 1 : -1), s: 1 - q * 0.6, o: q > 0 ? (1 - q ** 3) * off : 0 }); });
  }
  /* 6 */
  if (show(s6, t > T.listIn - 0.05 && t < T.voiceIn + 0.6)) {
    const inn = P(t, T.listIn + 0.05, 1), two = P(t, L.list.start + 2.45, 0.95, E.io), out = P(t, T.voiceIn - 0.05, 0.6, E.io);
    s6.style.transform = `translateY(${-1100 * out}px)`;
    put(win, { x: mix(960, 760, two), y: mix(640, 660, two), s: mix(0.9, mix(1.12, 0.98, two), inn), extra: `perspective(2400px) rotateX(${mix(26, 0, inn)}deg) rotateY(${7 * two}deg)` });
    const ins = P(t, L.list.start + 0.5, 0.75, E.io);
    const set = (d, y, o = 1) => { d.style.transform = `translateY(${y}px)`; d.style.opacity = o; };
    set(rA, 0); set(rB, mix(124, 248, ins)); set(rC, mix(248, 372, ins), mix(1, 0.85, ins)); set(rN, 124, P(t, L.list.start + 0.85, 0.3, E.lin));
    rN.style.background = `rgba(15,181,127,${0.2 * (1 - P(t, L.list.start + 2.4, 1.2, E.lin)) * P(t, L.list.start + 0.8, 0.2, E.lin)})`;
    pop(g6, t, L.list.start + 2.95, { x: 1480, y: 470 }); pop(a6, t, L.list.start + 3.85, { x: 1410, y: 680 });
    say(h6a, t, L.list.start + 0.1, L.list.start + 2.3, { x: 960, y: 130 }); say(h6b, t, L.list.start + 2.65, T.voiceIn - 0.15, { x: 960, y: 130 });
  }
  /* 7 */
  if (show(s7, t > T.voiceIn - 0.05 && t < T.instaIn + 0.5)) {
    const inn = P(t, T.voiceIn - 0.05, 0.7, E.io), out = P(t, T.instaIn, 0.42, E.in), listen = L.voice.start + 1.95, ans = L.voice.start + 3.05;
    s7.style.transform = `translateY(${1100 * (1 - inn)}px)`;
    const up = P(t, ans - 0.15, 0.8, E.io);
    const wave = (d, from, dur, seed) => { const h = clamp((t - from) / dur); d.bars.forEach((b, i) => { const env = 0.25 + 0.75 * Math.abs(Math.sin(i * 0.37 + seed)) * (0.45 + 0.55 * rnd(i + seed * 20)), near = Math.exp(-(((i / 46 - h) * 9) ** 2)) * (h > 0 && h < 1 ? 1 : 0); b.style.height = `${(env * 104 + near * 34 * (0.6 + 0.4 * Math.sin(t * 30 + i))) * (1 - out) + 10}px`; b.style.background = i / 46 < h ? d.fg : d.dim; }); };
    wave(v1, L.voice.start + 0.1, 2.3, 1.3); wave(v2, ans + 0.1, 2.35, 2.1);
    put(v1, { x: 860, y: mix(500, 400, up), s: mix(mix(0.7, 1, P(t, T.voiceIn + 0.15, 0.9, E.spring)), 0.86, up) * (1 - out), o: 1 });
    fade(ml1, t, L.voice.start + 0.9, T.instaIn - 0.1, { x: 860, y: mix(690, 562, up) }); fade(en1, t, L.voice.start + 1.15, T.instaIn - 0.1, { x: 860, y: mix(762, 624, up), o: 0.85 });
    pop(v2, t, ans, { x: 1060, y: 780, s: 0.86 * (1 - out) }); fade(ml2, t, ans + 0.75, T.instaIn - 0.1, { x: 1060, y: 942 }); fade(en2, t, ans + 1, T.instaIn - 0.1, { x: 1060, y: 1004, o: 0.85 });
    say(h7a, t, listen, ans - 0.1, { x: 960, y: 205 }); say(h7b, t, ans + 0.05, T.instaIn - 0.15, { x: 960, y: 205 });
  }
  /* 8 */
  if (show(s8, t > T.instaIn && t < T.wedIn + 0.6)) {
    const out = P(t, T.wedIn - 0.05, 0.6, E.io), z = mix(1, 5, out ** 2);
    s8.style.transformOrigin = "1500px 770px"; s8.style.transform = `scale(${z})`; s8.style.opacity = 1 - P(t, T.wedIn + 0.12, 0.35, E.lin);
    const a = T.instaIn + 0.2;
    pop(mk8, t, a, { x: 960, y: 600, s: 1 + 0.05 * Math.max(0, Math.sin((t - a) * 7)) }); pop(nW, t, a + 0.15, { x: 400, y: 470 }); pop(nI, t, a + 0.3, { x: 400, y: 730 });
    [nA, nB, nT].forEach((n, i) => pop(n, t, a + 1.35 + i * 0.13, { x: 1500, y: [430, 600, 770][i] }));
    put(wires, { x: 960, y: 540 }); wp.forEach((p, i) => (p.style.strokeDashoffset = 1 - P(t, a + (i < 2 ? 0.35 : 1.05), 0.7, E.io)));
    balls.forEach((b, i) => { const inb = i % 2 === 0, at = a + 0.75 + Math.floor(i / 2) * 0.55 + (inb ? 0 : 0.62), q = (t - at) / 0.62, path = inb ? wp[(i / 2) % 2] : wp[2 + (((i - 1) / 2) % 3)], [x, y] = bezier(path, E.io(clamp(q))); put(b, { x, y, o: q > 0 && q < 1 ? 1 : 0 }); });
    say(h8, t, L.insta.start + 1.55, T.wedIn - 0.1, { x: 960, y: 215 });
  }
  /* 9 */
  if (show(s9, t > T.wedIn && t < T.teachIn + 0.6)) {
    const out = P(t, T.teachIn - 0.05, 0.6, E.io), step = L.wedding.start + 3.05; s9.style.transform = `translateY(${-1100 * out}px)`;
    pop(g9, t, T.wedIn + 0.45, { x: 1410, y: 320 }); pop(a9, t, step + 0.75, { x: 1440, y: 575 });
    const sl = P(t, step, 0.7, E.spring); knob.style.transform = `translateX(${288 * sl}px)`; knob.style.background = mixHex("#ffffff", "#ffb627", clamp(sl)); swA.style.color = mixHex("#4f46e5", "#d9c9e6", clamp(sl)); swH.style.color = mixHex("#d9c9e6", "#3a2200", clamp(sl));
    pop(sw, t, T.wedIn + 0.9, { x: 1360, y: 840 });
    pop(w9, t, L.wedding.end - 0.45, { x: 1360, y: 965 });
    say(h9a, t, L.wedding.start + 0.75, step - 0.4, { l: true, x: 130, y: 540 });
    say(h9, t, step - 0.15, T.teachIn - 0.15, { l: true, x: 130, y: 540 });
  }
  /* 10 */
  if (show(s10, t > T.teachIn - 0.05 && t < T.dawn + 1)) {
    const mg = L.teach.end - 1.55, merge = P(t, mg, 0.75, E.io), inn = P(t, T.teachIn - 0.05, 0.6, E.io), sunk = P(t, T.dawn, 0.75, E.io);
    s10.style.transform = `translateY(${1100 * (1 - inn)}px)`;
    facts.forEach((d, i) => { const p = P(t, L.teach.start + 0.75 + i * 0.62, 0.85); put(d, { x: mix(430 + i * 530, 960, merge), y: mix(mix(1500, 600, p), 420, merge), r: mix(mix(14, (i - 1) * 3, p), 0, merge), s: mix(1, 0.12, merge), o: 1 - P(t, mg + 0.6, 0.12, E.lin) }); });
    const mp = P(t, mg + 0.5, 0.7, E.spring);
    put(mk10, { x: 960, y: mix(420, 1290, sunk), s: mp * mix(1.15, 1.36, sunk), o: t > mg + 0.5 ? 1 : 0 }); mk10.style.borderRadius = `${mix(68, 110, sunk)}px`; mk10.style.background = mixHex("#4f46e5", "#fffbe9", sunk);
    say(h10a, t, L.teach.start - 0.1, mg - 0.05, { x: 960, y: 165 });
    say(h10, t, mg + 0.6, T.dawn - 0.15, { x: 960, y: 715 }); h10.style.textAlign = "center";
    if (t > T.dawn + 0.75) mk10.style.opacity = 0;
  }
  /* 11 */
  if (show(s11, t > T.dawn + 0.3 && t < T.endIn + 0.5)) {
    say(h11, t, L.morning.start - 0.05, T.endIn - 0.1, { x: 960, y: 215 });
    items.forEach((d, i) => { const at = L.morning.end - 0.35 + i * 0.5, o = 1 - P(t, T.endIn - 0.05 + i * 0.04, 0.25, E.lin); put(d, { l: true, x: 560 + (1 - P(t, at, 0.7)) * 90, y: 420 + i * 112, o: P(t, at, 0.2, E.lin) * o }); d.firstChild.style.transform = `scale(${P(t, at + 0.08, 0.6, E.spring)})`; const p = d.querySelector("path"); if (p) p.style.strokeDashoffset = 1 - P(t, at + 0.18, 0.4, E.io); });
  }
  /* 12 */
  if (show(s12, t > T.endIn)) {
    say(h12, t, T.endIn + 0.25, DUR + 9, { x: 960, y: 370 });
    const at = L.end.start + 2.05; pop(cta, t, at, { x: 960, y: 660, s: 1 + 0.018 * Math.sin(Math.max(0, t - at) * 3.2) });
    fade(con, t, at + 0.35, DUR + 9, { x: 960, y: 772 }); fade(logo, t, at + 0.5, DUR + 9, { x: 960, y: brand.contact ? 852 : 815 }); fade(fine, t, at + 0.8, DUR + 9, { x: 960, y: 915 });
  }
}

await document.fonts.ready;
await Promise.all(["garden-cottage", "lake-view-cottage", "family-pool-villa"].map((f) => { const i = new Image(); i.src = `../../public/demo/${f}.png`; return i.decode(); }));
window.film = { seek, DUR, CUES }; seek(0); window.ready = true;
if (location.hash === "#play") { const s = performance.now(); (function f() { seek(((performance.now() - s) / 1000) % DUR); requestAnimationFrame(f); })(); }
