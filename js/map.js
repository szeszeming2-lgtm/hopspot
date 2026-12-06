'use strict';
/* A small OpenStreetMap map drawn on a canvas. Every map piece you look at while you have
   internet is kept on the phone, so the same streets still show later with no internet.
   (No bulk downloading — the OpenStreetMap tile rules don't allow it.) */

const TILE_URL = (z, x, y) => 'https://tile.openstreetmap.org/' + z + '/' + x + '/' + y + '.png';
const mX = lon => (lon + 180) / 360;
const mY = lat => { const s = Math.sin(clamp(lat, -85.05, 85.05) * Math.PI / 180); return 0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI); };
const mLon = x => x * 360 - 180;
const mLat = y => Math.atan(Math.sinh(Math.PI * (1 - 2 * y))) * 180 / Math.PI;

const Tiles = {
  CACHE: 'hs-tiles', MAXZ: 18, mem: new Map(), st: new Map(), q: [], active: 0, subs: new Set(),
  ok() { return 'caches' in window && 'createImageBitmap' in window; },
  /** the picture if ready, else starts loading it (phone first, then internet) */
  peek(z, x, y, net = true) {
    const k = z + '/' + x + '/' + y, m = this.mem.get(k);
    if (m) { this.mem.delete(k); this.mem.set(k, m); return m; }
    const s = this.st.get(k);
    if (s === 'loading') return null;
    if (s === 'nocache') { if (net && Net.state === 'online') { this.st.set(k, 'loading'); this.q.push([z, x, y, k]); this.pump(); } return null; }
    if (s && s.fail) { if (Date.now() - s.fail > 30000 && net && Net.state === 'online') this.load(z, x, y, k, true); return null; }
    this.load(z, x, y, k, net); return null;
  },
  async load(z, x, y, k, net) {
    this.st.set(k, 'loading');
    try { if (this.ok()) { const r = await (await caches.open(this.CACHE)).match(TILE_URL(z, x, y)); if (r) { this.put(k, await createImageBitmap(await r.blob())); return; } } } catch (e) { }
    if (net && Net.state === 'online') { this.q.push([z, x, y, k]); this.pump(); } else this.st.set(k, 'nocache');
  },
  pump() {
    while (this.q.length > 48) { const [, , , k] = this.q.shift(); this.st.delete(k); } // drop old asks when you pan fast
    while (this.active < 4 && this.q.length) {
      const [z, x, y, k] = this.q.pop(); this.active++;
      (async () => {
        try {
          const url = TILE_URL(z, x, y); let b;
          const mock = window.__hsMock && window.__hsMock.tile;
          if (mock) b = await mock(z, x, y);
          else { const r = await fetch(url, { mode: 'cors' }); if (!r.ok) throw new Error(String(r.status)); b = await r.blob(); }
          if (this.ok()) try { await (await caches.open(this.CACHE)).put(url, new Response(b, { headers: { 'Content-Type': 'image/png' } })); } catch (e) { }
          this.put(k, await createImageBitmap(b));
        } catch (e) { this.st.set(k, { fail: Date.now() }); }
        this.active--; this.pump();
      })();
    }
  },
  put(k, bm) {
    this.st.set(k, 'ok'); this.mem.set(k, bm);
    if (this.mem.size > 260) { const [ok, ob] = this.mem.entries().next().value; this.mem.delete(ok); this.st.delete(ok); try { ob.close(); } catch (e) { } }
    this.subs.forEach(f => f());
  },
  forgetMisses() { for (const [k, v] of this.st) if (v === 'nocache' || (v && v.fail)) this.st.delete(k); this.subs.forEach(f => f()); },
  async count() { try { return (await (await caches.open(this.CACHE)).keys()).length; } catch (e) { return 0; } },
  async clear() { try { await caches.delete(this.CACHE); } catch (e) { } this.mem.clear(); this.st.clear(); },
};

/**
 * WifiMap({ onPick(spot), onTap(lat, lon) }) -> { el, set({spots, me, sel, heading}), center(lat, lon, z), fit(points), view, destroy }
 */
function WifiMap({ onPick, onTap } = {}) {
  const cv = h('canvas', { role: 'img', 'aria-label': 'Map of free Wi-Fi spots. Drag to move, pinch or use + and − to zoom.' });
  const g = cv.getContext('2d'), note = h('div', { class: 'mnote' });
  const V = { cx: 0.5, cy: 0.42, z: 2, me: null, spots: [], sel: null, heading: null, follow: false };
  let W = 0, H = 0, dirty = false, dead = false, pending = null;
  const ask = () => { if (!dirty && !dead) { dirty = true; requestAnimationFrame(draw); } };
  const meB = h('button', { class: 'mb', 'aria-label': 'Show me', title: 'Show me', onclick: () => { if (V.me) { api.center(V.me.lat, V.me.lon, Math.max(V.z, 16)); } else { Geo.start(true); toast('Finding where you are…'); } } }, '◎');
  const wrap = h('div', { class: 'wmap' }, cv, note,
    h('div', { class: 'ctl' },
      h('button', { class: 'mb', 'aria-label': 'Zoom in', onclick: () => zoomAt(V.z + 1, W / 2, H / 2) }, '+'),
      h('button', { class: 'mb', 'aria-label': 'Zoom out', onclick: () => zoomAt(V.z - 1, W / 2, H / 2) }, '−'), meB),
    h('div', { class: 'attr' }, '© OpenStreetMap contributors'));
  Tiles.subs.add(ask);
  const ro = new ResizeObserver(ask); ro.observe(wrap);

  function zoomAt(z2, px, py, cx0 = V.cx, cy0 = V.cy, z0 = V.z) {
    z2 = clamp(z2, 2, 19); const S0 = 256 * 2 ** z0, S1 = 256 * 2 ** z2, nx = cx0 + (px - W / 2) / S0, ny = cy0 + (py - H / 2) / S0;
    V.cx = nx - (px - W / 2) / S1; V.cy = clamp(ny - (py - H / 2) / S1, 0, 1); V.z = z2; ask();
  }
  function fitNow(pts, maxZ) {
    pts = pts.filter(p => p && p.lat != null); if (!pts.length) return;
    const xs = pts.map(p => mX(p.lon)), ys = pts.map(p => mY(p.lat)), x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
    V.cx = (x0 + x1) / 2; V.cy = (y0 + y1) / 2;
    const dx = Math.max(x1 - x0, 1e-9), dy = Math.max(y1 - y0, 1e-9), z = Math.log2(Math.min((W - 60) / (dx * 256), (H - 60) / (dy * 256)));
    V.z = clamp(pts.length === 1 ? maxZ : Math.floor(z * 4) / 4, 3, maxZ);
  }
  const big = s => V.z >= 17 || s.id === V.sel;
  const P = (la, lo) => { const S = 256 * 2 ** V.z; return [(mX(lo) - V.cx) * S + W / 2, (mY(la) - V.cy) * S + H / 2]; };

  function draw() {
    dirty = false; if (dead) return;
    const r = cv.getBoundingClientRect(); if (!r.width || !r.height) return;
    const dpr = Math.min(devicePixelRatio || 1, 2); W = r.width; H = r.height;
    if (cv.width !== Math.round(W * dpr) || cv.height !== Math.round(H * dpr)) { cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr); }
    if (pending) { const [p, m] = pending; pending = null; fitNow(p, m); }
    g.setTransform(dpr, 0, 0, dpr, 0, 0); g.fillStyle = '#E6E2D9'; g.fillRect(0, 0, W, H);
    const zt = clamp(Math.round(V.z), 2, Tiles.MAXZ), n = 2 ** zt, S = 256 * 2 ** V.z, ts = S / n, ox = W / 2 - V.cx * S, oy = H / 2 - V.cy * S;
    const x0 = Math.floor(-ox / ts), x1 = Math.floor((W - ox) / ts), y0 = Math.max(0, Math.floor(-oy / ts)), y1 = Math.min(n - 1, Math.floor((H - oy) / ts));
    let have = 0, want = 0;
    for (let ty = y0; ty <= y1; ty++) for (let tx = x0; tx <= x1; tx++) {
      const xm = ((tx % n) + n) % n, dx = ox + tx * ts, dy = oy + ty * ts; want++;
      const bm = Tiles.peek(zt, xm, ty);
      if (bm) { g.drawImage(bm, dx, dy, ts + 0.6, ts + 0.6); have++; continue; }
      let done = false; // no picture yet: stretch a bigger saved piece if there is one
      for (let k = 1; k <= 6 && zt - k >= 0 && !done; k++) {
        const pb = Tiles.peek(zt - k, xm >> k, ty >> k, false);
        if (pb) { const sub = 256 / 2 ** k; g.drawImage(pb, (xm - ((xm >> k) << k)) * sub, (ty - ((ty >> k) << k)) * sub, sub, sub, dx, dy, ts + 0.6, ts + 0.6); done = true; have += 0.5; }
      }
      if (!done) { g.strokeStyle = 'rgba(110,100,85,.18)'; g.lineWidth = 1; g.strokeRect(dx + 0.5, dy + 0.5, ts, ts); }
    }
    // line to the chosen spot
    const sel = V.sel ? V.spots.find(s => s.id === V.sel) : null;
    if (V.me && sel) { const [a, b] = P(V.me.lat, V.me.lon), [c, d] = P(sel.la, sel.lo); g.beginPath(); g.moveTo(a, b); g.lineTo(c, d); g.setLineDash([7, 7]); g.lineWidth = 3; g.strokeStyle = 'rgba(20,24,40,.55)'; g.stroke(); g.setLineDash([]); }
    // spots: little dots when far away, pins when close
    g.textAlign = 'center'; g.textBaseline = 'middle';
    const pins = [];
    for (const s of V.spots) {
      const [x, y] = P(s.la, s.lo); if (x < -40 || x > W + 40 || y < -50 || y > H + 40) continue;
      const K = KIND[s.k] || KIND.wifi;
      if (big(s)) { pins.push([s, x, y, K]); continue; }
      const rr = V.z < 12 ? 4 : V.z < 15 ? 6.5 : 9;
      g.beginPath(); g.arc(x, y, rr, 0, 6.2832); g.fillStyle = K.color; g.fill(); g.lineWidth = V.z < 12 ? 1.2 : 2; g.strokeStyle = '#fff'; g.stroke();
    }
    pins.sort((a, b) => (a[0].id === V.sel) - (b[0].id === V.sel) || a[2] - b[2]);
    for (const [s, x, y, K] of pins) {
      const on = s.id === V.sel, R = on ? 19 : 15, cy = y - R - 4;
      g.beginPath(); g.moveTo(x - 6, cy + R - 3); g.lineTo(x + 6, cy + R - 3); g.lineTo(x, y); g.closePath(); g.fillStyle = K.color; g.fill();
      g.beginPath(); g.arc(x, cy, R, 0, 6.2832); g.fillStyle = K.color; g.fill(); g.lineWidth = on ? 4 : 3; g.strokeStyle = '#fff'; g.stroke();
      g.font = (on ? 19 : 15) + 'px system-ui'; g.fillStyle = '#fff'; g.fillText(K.emoji, x, cy + 1);
      if (on || V.z >= 17) {
        const label = s.n.length > 26 ? s.n.slice(0, 25) + '…' : s.n;
        g.font = '700 13px system-ui'; const tw = g.measureText(label).width + 14;
        g.fillStyle = 'rgba(255,255,255,.95)'; g.beginPath(); if (g.roundRect) g.roundRect(x - tw / 2, y + 5, tw, 22, 7); else g.rect(x - tw / 2, y + 5, tw, 22); g.fill();
        g.fillStyle = '#14182A'; g.fillText(label, x, y + 16.5);
      }
    }
    // you
    if (V.me) {
      const [x, y] = P(V.me.lat, V.me.lon), mpp = 40075016.686 * Math.cos(V.me.lat * Math.PI / 180) / S, ar = (V.me.acc || 0) / mpp;
      if (ar > 12) { g.beginPath(); g.arc(x, y, Math.min(ar, 2000), 0, 6.2832); g.fillStyle = 'rgba(47,128,237,.13)'; g.fill(); g.lineWidth = 1; g.strokeStyle = 'rgba(47,128,237,.4)'; g.stroke(); }
      if (V.heading != null) {
        const a = (V.heading - 90) * Math.PI / 180;
        g.beginPath(); g.moveTo(x, y); g.arc(x, y, 34, a - 0.45, a + 0.45); g.closePath();
        const gr = g.createRadialGradient(x, y, 4, x, y, 34); gr.addColorStop(0, 'rgba(47,128,237,.55)'); gr.addColorStop(1, 'rgba(47,128,237,0)'); g.fillStyle = gr; g.fill();
      }
      g.beginPath(); g.arc(x, y, 9, 0, 6.2832); g.fillStyle = V.me.old ? '#8A93A6' : '#2F80ED'; g.fill(); g.lineWidth = 3.5; g.strokeStyle = '#fff'; g.stroke();
    }
    note.textContent = want && !have ? (Net.state === 'online' ? 'Loading map…' : 'No saved map pieces here — the Wi-Fi dots still work') : '';
    wrap.dataset.have = String(Math.round(have)); wrap.dataset.want = String(want); wrap.dataset.pins = String(pins.length);
  }

  function pick(x, y) {
    let best = null, bd = 28;
    for (const s of V.spots) {
      const [sx, sy] = P(s.la, s.lo), b = big(s), dd = Math.hypot(sx - x, (b ? sy - (s.id === V.sel ? 23 : 19) : sy) - y);
      if (dd < bd) { bd = dd; best = s; }
    }
    return best;
  }

  // dragging, pinching, mouse wheel
  const ptr = new Map(); let drag = null;
  const pos = e => { const r = cv.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
  cv.addEventListener('pointerdown', e => {
    try { cv.setPointerCapture(e.pointerId); } catch (er) { } ptr.set(e.pointerId, pos(e));
    if (ptr.size === 1) { const [x, y] = pos(e); drag = { x, y, cx: V.cx, cy: V.cy, moved: 0 }; }
    else if (ptr.size === 2) { const [a, b] = [...ptr.values()]; drag = { pinch: Math.hypot(a[0] - b[0], a[1] - b[1]) || 1, z: V.z, mid: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], cx: V.cx, cy: V.cy }; }
  });
  cv.addEventListener('pointermove', e => {
    if (!ptr.has(e.pointerId) || !drag) return; ptr.set(e.pointerId, pos(e));
    if (drag.pinch) { if (ptr.size < 2) return; const [a, b] = [...ptr.values()]; zoomAt(drag.z + Math.log2(Math.hypot(a[0] - b[0], a[1] - b[1]) / drag.pinch), drag.mid[0], drag.mid[1], drag.cx, drag.cy, drag.z); return; }
    const [x, y] = pos(e), S = 256 * 2 ** V.z, dx = x - drag.x, dy = y - drag.y; drag.moved = Math.max(drag.moved, Math.hypot(dx, dy));
    if (drag.moved > 6) { V.cx = drag.cx - dx / S; V.cy = clamp(drag.cy - dy / S, 0, 1); ask(); }
  });
  const up = e => {
    if (!ptr.has(e.pointerId)) return; ptr.delete(e.pointerId);
    if (drag && !drag.pinch && drag.moved <= 6 && !ptr.size) {
      const [x, y] = pos(e), s = pick(x, y);
      if (s) { if (onPick) onPick(s); }
      else if (onTap) { const S = 256 * 2 ** V.z; onTap(mLat(V.cy + (y - H / 2) / S), mLon(V.cx + (x - W / 2) / S)); }
    }
    if (!ptr.size || (drag && drag.pinch)) drag = null;
  };
  cv.addEventListener('pointerup', up);
  cv.addEventListener('pointercancel', e => { ptr.delete(e.pointerId); drag = null; });
  cv.addEventListener('wheel', e => { e.preventDefault(); const [x, y] = pos(e); zoomAt(V.z - e.deltaY * 0.0025, x, y); }, { passive: false });

  const api = {
    el: wrap, V,
    center(lat, lon, z) { V.cx = mX(lon); V.cy = mY(lat); if (z != null) V.z = z; ask(); },
    fit(pts, maxZ = 16) { if (W) fitNow(pts, maxZ); else pending = [pts, maxZ]; ask(); },
    set(o) { Object.assign(V, o); ask(); },
    get view() { return { lat: mLat(V.cy), lon: mLon(V.cx), z: V.z }; },
    point: P, redraw: ask,
    destroy() { dead = true; Tiles.subs.delete(ask); ro.disconnect(); },
  };
  ask(); return api;
}
