'use strict';
/* Hopspot — get online for free when your SIM has no data (no eSIM needed).
   Finds free Wi-Fi (OpenStreetMap data, saved on the phone so it works with no internet),
   tells you the moment you're online, and keeps messages ready to send. */

/* ================= kinds of places ================= */
const KIND = {
  wifi: { label: 'Free Wi-Fi', chip: 'Free Wi-Fi', emoji: '📶', color: '#12B886' },
  lib: { label: 'Library', chip: 'Libraries', emoji: '📚', color: '#3D7BFF' },
  chain: { label: 'Chain with Wi-Fi', chip: 'Cafés & chains', emoji: '☕', color: '#F08C00' },
  mall: { label: 'Mall', chip: 'Malls', emoji: '🛍️', color: '#9C5CF6' },
  mine: { label: 'My spot', chip: 'My spots', emoji: '⭐', color: '#F0457A' },
  paid: { label: 'Paid Wi-Fi', chip: 'Paid Wi-Fi', emoji: '💲', color: '#7B8496' },
};
// Big chains that usually have free Wi-Fi for everyone (or for customers).
const CHAINS = ["McDonald's", 'Starbucks', 'Tim Hortons', 'Second Cup', 'A&W', 'Panera Bread', 'Chick-fil-A', 'Burger King', "Wendy's", 'KFC',
  'Taco Bell', 'Subway', "Dunkin'", "Dunkin' Donuts", 'Costa Coffee', 'Costa', 'Pret A Manger', 'Caffè Nero', 'Caffe Nero', 'Greggs', 'Wetherspoon',
  'J D Wetherspoon', 'Apple', 'Target', 'Best Buy', 'Barnes & Noble', 'Indigo', 'Chapters', 'IKEA', 'Whole Foods Market', 'Staples', 'The Home Depot', 'Home Depot'];
const normName = s => String(s || '').toLowerCase().normalize('NFD').replace(/[^a-z0-9]/g, '');
const CHAIN_KEYS = new Set(CHAINS.map(normName));
const CHAIN_RE = CHAINS.map(n => n.replace(/[^A-Za-z0-9 &-]/g, '.')).join('|');
const TYPE = {
  cafe: 'Café', fast_food: 'Fast food', restaurant: 'Restaurant', library: 'Library', hotel: 'Hotel', hostel: 'Hostel', motel: 'Motel',
  guest_house: 'Guest house', bar: 'Bar', pub: 'Pub', university: 'University', college: 'College', school: 'School',
  community_centre: 'Community centre', coworking_space: 'Coworking space', internet_cafe: 'Internet café', food_court: 'Food court',
  mall: 'Mall', books: 'Bookstore', supermarket: 'Supermarket', convenience: 'Convenience store', electronics: 'Electronics store',
  department_store: 'Department store', museum: 'Museum', bank: 'Bank', station: 'Station', bus_station: 'Bus station', ice_cream: 'Ice cream',
  bakery: 'Bakery', fuel: 'Gas station', townhall: 'Town hall', arts_centre: 'Arts centre', hospital: 'Hospital', marketplace: 'Market',
  cinema: 'Cinema', theatre: 'Theatre', park: 'Park', information: 'Info point', attraction: 'Attraction', mobile_phone: 'Phone store',
};
const cap = s => s.charAt(0).toUpperCase() + s.slice(1);
function typeOf(t) {
  const v = t.amenity || t.shop || t.tourism || t.leisure || t.office || t.railway || t.public_transport || '';
  return TYPE[v] || (v && v !== 'yes' ? cap(v.replace(/_/g, ' ')) : 'Place');
}

/* ================= saved state (all on this phone) ================= */
const S = {
  pos: store.get('lastPos', null),
  geoErr: '',
  areas: store.get('areas', []),
  mine: store.get('mine', []),
  pw: store.get('pw', {}),
  votes: store.get('votes', {}),
  outbox: store.get('outbox', []),
  filters: Object.assign({ wifi: true, lib: true, chain: true, mall: true, mine: true, paid: false, hideClosed: false }, store.get('filters', {})),
  watch: store.get('watch', true),
  speed: store.get('speed', null),
  offlineReady: false,
};
if (S.pos) S.pos.old = true;

/* ================= the spots ================= */
const Spots = {
  _all: null,
  dirty() { this._all = null; emit('spots'); },
  all() {
    if (this._all) return this._all;
    const m = new Map();
    for (const a of S.areas) for (const s of a.spots) if (!m.has(s.id)) m.set(s.id, s);
    for (const s of S.mine) m.set(s.id, s);
    return (this._all = [...m.values()]);
  },
  get(id) { return this.all().find(s => s.id === id) || null; },
  dist(s) { return S.pos ? distM(S.pos.lat, S.pos.lon, s.la, s.lo) : null; },
  visible() {
    const f = S.filters;
    return this.all().filter(s => f[s.k] !== false && !(f.hideClosed && s.oh && OH.status(s.oh).open === false));
  },
  /** [{s, d}] nearest first (or A–Z when we don't know where you are) */
  near(list = this.visible()) {
    const out = list.map(s => ({ s, d: this.dist(s) }));
    if (S.pos) out.sort((a, b) => (S.votes[a.s.id] && S.votes[a.s.id].v < 0) - (S.votes[b.s.id] && S.votes[b.s.id].v < 0) || a.d - b.d);
    else out.sort((a, b) => a.s.n.localeCompare(b.s.n));
    return out;
  },
};

/** OpenStreetMap answer -> our small spot records */
function parseSpots(json) {
  const out = [], seen = new Set();
  for (const e of json.elements || []) {
    const t = e.tags || {}, la = e.lat != null ? e.lat : e.center && e.center.lat, lo = e.lon != null ? e.lon : e.center && e.center.lon;
    if (la == null || lo == null) continue;
    const ia = String(t.internet_access || '').toLowerCase(), fee = String(t['internet_access:fee'] || '').toLowerCase();
    if (ia === 'no') continue;
    const wifiTag = /wlan|wifi|wi-fi|yes|public/.test(ia);
    if (ia && !wifiTag && t.amenity !== 'library') continue; // only wired / computers: no Wi-Fi
    const brand = t.brand || '', chain = CHAIN_KEYS.has(normName(brand)) || CHAIN_KEYS.has(normName(t.name));
    let k;
    if (t.amenity === 'library') k = 'lib';
    else if (wifiTag && fee === 'yes') k = 'paid';
    else if (wifiTag) k = 'wifi';
    else if (chain) k = 'chain';
    else if (t.shop === 'mall') k = 'mall';
    else continue;
    const id = e.type[0] + e.id; if (seen.has(id)) continue; seen.add(id);
    const ad = [[t['addr:housenumber'], t['addr:street']].filter(Boolean).join(' '), t['addr:city']].filter(Boolean).join(', ');
    const s = { id, la: +(+la).toFixed(6), lo: +(+lo).toFixed(6), n: t.name || brand || typeOf(t), k, ty: typeOf(t) };
    if (wifiTag) s.c = 1;
    if (fee === 'customers') s.fee = 'customers';
    if (t['internet_access:ssid']) s.ss = t['internet_access:ssid'];
    if (t.opening_hours) s.oh = t.opening_hours;
    if (ad) s.ad = ad;
    if (brand && brand !== s.n) s.b = brand;
    out.push(s);
  }
  return out;
}

/* ================= talking to the internet ================= */
const OVERPASS = ['https://overpass-api.de/api/interpreter', 'https://overpass.openstreetmap.fr/api/interpreter',
  'https://maps.mail.ru/osm/tools/overpass/api/interpreter', 'https://overpass.kumi.systems/api/interpreter', 'https://overpass.private.coffee/api/interpreter'];
function overpassQuery(lat, lon, r) {
  const A = 'around:' + Math.round(r) + ',' + lat.toFixed(5) + ',' + lon.toFixed(5);
  return '[out:json][timeout:45];(nwr["internet_access"]["internet_access"!="no"](' + A + ');nwr["amenity"="library"](' + A + ');' +
    'nwr["brand"~"^(' + CHAIN_RE + ')$"](' + A + ');nwr["shop"="mall"](' + A + '););out center tags qt 2500;';
}
async function getJSON(url, opt = {}, ms = 15000) {
  const mock = window.__hsMock && window.__hsMock.json ? window.__hsMock.json(url, opt) : null;
  if (mock) { await sleep(mock.delay || 60); if (mock.error) throw new Error(mock.error); return JSON.parse(JSON.stringify(mock.data)); }
  const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), ms);
  if (opt.signal) { if (opt.signal.aborted) ctl.abort(); else opt.signal.addEventListener('abort', () => ctl.abort()); }
  try {
    const r = await fetch(url, Object.assign({}, opt, { signal: ctl.signal }));
    if (!r.ok) throw new Error('HTTP ' + r.status);
    return await r.json();
  } finally { clearTimeout(t); }
}
/** Try the free OpenStreetMap servers one after another (a 2nd one starts if the 1st is slow). */
function raceServers(urls, body, cancel, onStep) {
  return new Promise((resolve, reject) => {
    let next = 0, running = 0, done = false, timer = null, lastErr = null; const ctls = new Set();
    const finish = (err, j) => { if (done) return; done = true; clearTimeout(timer); ctls.forEach(c => c.abort()); if (err) reject(err); else resolve(j); };
    if (cancel) { if (cancel.aborted) return finish(new Error('cancelled')); cancel.addEventListener('abort', () => finish(new Error('cancelled'))); }
    const launch = () => {
      if (done) return;
      if (next >= urls.length) { if (!running) finish(lastErr || new Error('no server')); return; }
      const u = urls[next++], c = new AbortController(); running++; ctls.add(c);
      if (onStep) onStep(next);
      clearTimeout(timer); timer = setTimeout(() => { if (running < 2) launch(); }, 8000);
      getJSON(u, { method: 'POST', body, headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, signal: c.signal }, 40000).then(j => {
        if (!j || !Array.isArray(j.elements)) throw new Error('bad answer');
        if (!j.elements.length && j.remark && /error|timed out|out of memory/i.test(j.remark)) throw new Error(j.remark);
        finish(null, j);
      }).catch(err => { running--; ctls.delete(c); lastErr = err; launch(); });
    };
    launch();
  });
}
async function overpass(q, cancel, onStep) {
  const body = 'data=' + encodeURIComponent(q); let last = null;
  for (let round = 0; round < 2; round++) {
    if (round) { if (onStep) onStep('retry'); await sleep(2500); }
    if (cancel && cancel.aborted) throw new Error('cancelled');
    try { return await raceServers(OVERPASS, body, cancel, onStep); }
    catch (e) { if (e.message === 'cancelled') throw e; last = e; }
  }
  throw last || new Error('no server');
}
/** Backup when every map server is busy: the OpenStreetMap place search, a few searches 1 second apart. */
const BASIC_Q = ['library', 'mall', 'cafe', "McDonald's", 'Starbucks', 'Tim Hortons'];
async function basicSpots(lat, lon, r, cancel, onStep) {
  const dLat = r / 111320, dLon = r / (111320 * Math.cos(lat * Math.PI / 180));
  const vb = [lon - dLon, lat + dLat, lon + dLon, lat - dLat].map(v => v.toFixed(5)).join(',');
  const els = []; let ok = 0;
  for (let i = 0; i < BASIC_Q.length; i++) {
    const q = BASIC_Q[i];
    if (cancel && cancel.aborted) throw new Error('cancelled');
    if (onStep) onStep('basic', i);
    if (i) await sleep(1100); // the search server allows 1 request a second
    try {
      const j = await getJSON('https://nominatim.openstreetmap.org/search?format=jsonv2&bounded=1&limit=40&extratags=1&viewbox=' + vb + '&q=' + encodeURIComponent(q), { signal: cancel }, 12000);
      ok++;
      for (const x of j || []) {
        const la = +x.lat, lo = +x.lon; if (!isFinite(la) || distM(lat, lon, la, lo) > r) continue;
        const tags = Object.assign({}, x.extratags || {});
        if (x.name) tags.name = x.name;
        if (x.category && x.type) tags[x.category] = x.type;
        if (i >= 3 && !tags.brand && normName(x.name).includes(normName(q))) tags.brand = q;
        els.push({ type: x.osm_type || 'node', id: x.osm_id || x.place_id, lat: la, lon: lo, tags });
      }
    } catch (e) { if (cancel && cancel.aborted) throw new Error('cancelled'); }
  }
  if (!ok) throw new Error('no server');
  return { elements: els };
}
async function placeName(lat, lon) {
  const j = await getJSON('https://nominatim.openstreetmap.org/reverse?format=jsonv2&zoom=16&lat=' + lat.toFixed(5) + '&lon=' + lon.toFixed(5), {}, 8000);
  const a = (j && j.address) || {};
  return a.neighbourhood || a.suburb || a.quarter || a.city_district || a.town || a.city || a.village || (j && j.name) || '';
}
async function searchPlaces(q) {
  const j = await getJSON('https://nominatim.openstreetmap.org/search?format=jsonv2&limit=6&q=' + encodeURIComponent(q), {}, 12000);
  return (j || []).map(r => ({ name: r.name || String(r.display_name || '').split(',')[0], full: r.display_name || '', lat: +r.lat, lon: +r.lon }));
}

/* ================= saved areas ================= */
const Areas = {
  busy: null,
  async download({ lat, lon, r, name }, onStep) {
    const ctl = new AbortController(); this.busy = ctl;
    try {
      let json, basic = false;
      try { json = await overpass(overpassQuery(lat, lon, r), ctl.signal, onStep); }
      catch (e) { if (e.message === 'cancelled') throw e; json = await basicSpots(lat, lon, r, ctl.signal, onStep); basic = true; }
      const spots = parseSpots(json);
      const same = S.areas.find(x => distM(x.lat, x.lon, lat, lon) < Math.max(300, r * 0.3) && x.r <= r);
      if (basic && same && !same.basic) { const er = new Error('The map servers are busy right now, so I kept your full list for ' + same.name + '. Try updating later.'); er.user = true; throw er; }
      if (basic && !spots.length) throw new Error('no server');
      if (!name) name = await placeName(lat, lon).catch(() => '') || 'Around me';
      const area = { id: 'a' + Date.now().toString(36), name, lat: +lat.toFixed(5), lon: +lon.toFixed(5), r, at: Date.now(), spots };
      if (basic) area.basic = 1;
      const keep = S.areas.filter(a => !(distM(a.lat, a.lon, lat, lon) < Math.max(300, r * 0.3) && a.r <= r));
      if (!store.set('areas', [area, ...keep])) throw new Error('Phone storage is full. Delete an old area in Help, then try again.');
      S.areas = [area, ...keep]; Spots.dirty();
      return area;
    } finally { this.busy = null; }
  },
  remove(id) { S.areas = S.areas.filter(a => a.id !== id); store.set('areas', S.areas); Spots.dirty(); },
};

/* ================= where you are (GPS works with no internet) ================= */
const Geo = {
  watch: null, want: false,
  start(ask) {
    if (!navigator.geolocation) { S.geoErr = 'none'; emit('pos'); return; }
    if (ask) this.want = true;
    if (this.watch != null) return;
    this.watch = navigator.geolocation.watchPosition(p => this.onPos({ lat: p.coords.latitude, lon: p.coords.longitude, acc: p.coords.accuracy || 50, t: Date.now() }),
      e => { S.geoErr = e.code === 1 ? 'denied' : 'wait'; if (e.code === 1) { store.del('geoOK'); this.stop(); } emit('pos'); },
      { enableHighAccuracy: true, maximumAge: 8000, timeout: 30000 });
  },
  stop() { if (this.watch != null) try { navigator.geolocation.clearWatch(this.watch); } catch (e) { } this.watch = null; },
  onPos(p) {
    const first = !S.pos || S.pos.old;
    S.pos = p; S.geoErr = '';
    if (!this.savedAt || Date.now() - this.savedAt > 60000) { this.savedAt = Date.now(); store.set('lastPos', { lat: +p.lat.toFixed(4), lon: +p.lon.toFixed(4), t: p.t }); store.set('geoOK', 1); }
    emit('pos', { first });
  },
};

/* compass (phones only) */
const Compass = {
  heading: null, on: false, last: 0,
  async start() {
    try {
      if (typeof DeviceOrientationEvent !== 'undefined' && typeof DeviceOrientationEvent.requestPermission === 'function') {
        if (await DeviceOrientationEvent.requestPermission() !== 'granted') return false;
      }
    } catch (e) { return false; }
    if (this.on) return true;
    this.on = true;
    addEventListener('deviceorientationabsolute', e => { if (e.alpha != null) this.set(360 - e.alpha); }, true);
    addEventListener('deviceorientation', e => { if (e.webkitCompassHeading != null) this.set(e.webkitCompassHeading); else if (e.absolute && e.alpha != null) this.set(360 - e.alpha); }, true);
    await sleep(1200);
    return this.heading != null;
  },
  set(v) {
    if (this.heading == null) this.heading = v;
    else { const d = ((v - this.heading + 540) % 360) - 180; this.heading = (this.heading + d * 0.35 + 360) % 360; }
    const now = performance.now(); if (now - this.last > 90) { this.last = now; emit('heading'); }
  },
};

/* ================= are we online? ================= */
const Net = {
  state: 'checking', at: 0, timer: null, seenOff: false,
  start() {
    addEventListener('online', () => this.check());
    addEventListener('offline', () => { this.set('offline'); this.schedule(); });
    document.addEventListener('visibilitychange', () => { if (!document.hidden) this.check(); });
    this.check();
  },
  schedule() { clearTimeout(this.timer); this.timer = setTimeout(() => this.check(), this.state === 'online' ? 45000 : 7000); },
  async check() {
    let st;
    const mock = window.__hsMock && window.__hsMock.ping;
    if (mock) st = mock;
    else if (navigator.onLine === false) st = 'offline';
    else {
      const ctl = new AbortController(), to = setTimeout(() => ctl.abort(), 7000);
      try {
        const r = await fetch('ping.txt?t=' + Date.now(), { cache: 'no-store', redirect: 'manual', signal: ctl.signal });
        if (r.type === 'opaqueredirect' || (r.status >= 300 && r.status < 400) || r.status === 511) st = 'portal';
        else if (r.ok) st = (await r.text()).trim().startsWith('hopspot-ok') ? 'online' : 'portal';
        else st = 'online';
      } catch (e) { st = 'offline'; }
      clearTimeout(to);
    }
    this.set(st); this.schedule(); return st;
  },
  set(st) {
    const was = this.state; this.state = st; this.at = Date.now();
    if (st === 'offline' || st === 'portal') this.seenOff = true;
    if (was === st) { emit('net-tick'); return; }
    if (st === 'online') Tiles.forgetMisses();
    emit('net', { was, now: st });
    if (st === 'online' && (was === 'offline' || was === 'portal') && this.seenOff) Alert.online();
  },
};

/* "You're online!" alarm */
const Alert = {
  ctx: null,
  unlock() { try { if (!this.ctx) this.ctx = new (window.AudioContext || window.webkitAudioContext)(); if (this.ctx.state === 'suspended') this.ctx.resume(); } catch (e) { } },
  chime() {
    try {
      this.unlock(); const c = this.ctx; if (!c) return; const t0 = c.currentTime + 0.02;
      [[784, 0], [988, 0.14], [1319, 0.28]].forEach(([f, d]) => {
        const o = c.createOscillator(), g = c.createGain(); o.type = 'sine'; o.frequency.value = f;
        g.gain.setValueAtTime(0, t0 + d); g.gain.linearRampToValueAtTime(0.3, t0 + d + 0.02); g.gain.exponentialRampToValueAtTime(0.001, t0 + d + 0.5);
        o.connect(g); g.connect(c.destination); o.start(t0 + d); o.stop(t0 + d + 0.55);
      });
    } catch (e) { }
  },
  online() {
    window.__hsAlerts = (window.__hsAlerts || 0) + 1;
    if (!S.watch) return;
    const waiting = S.outbox.filter(m => !m.sent && !APPS[m.app].sim).length;
    this.chime(); try { navigator.vibrate && navigator.vibrate([120, 80, 120]); } catch (e) { }
    if (document.hidden && 'Notification' in window && Notification.permission === 'granted' && navigator.serviceWorker) {
      navigator.serviceWorker.ready.then(r => r.showNotification("You're online!", { body: waiting ? waiting + ' message' + (waiting > 1 ? 's' : '') + ' waiting to send.' : 'Internet works now.', icon: 'icons/icon-192.png', tag: 'online' })).catch(() => { });
    }
    banner("🎉 You're online!", waiting ? waiting + ' message' + (waiting > 1 ? 's are' : ' is') + ' waiting to send.' : 'Internet works right now.',
      waiting ? ['Send now', () => go('outbox')] : null);
  },
};
function banner(title, text, act) {
  const old = $('.banner'); if (old) old.remove();
  const b = h('div', { class: 'banner', role: 'alert' },
    h('div', { class: 'btx' }, h('b', null, title), h('span', null, text)),
    act ? h('button', { class: 'btn sm light', onclick: () => { b.remove(); act[1](); } }, act[0]) : null,
    h('button', { class: 'x', 'aria-label': 'Close', onclick: () => b.remove() }, '✕'));
  document.body.append(b); setTimeout(() => b.remove(), 12000);
}

/* ================= speed test ================= */
async function speedTest(onProg) {
  const pings = [];
  for (let i = 0; i < 4; i++) { const t0 = performance.now(); await fetch('ping.txt?s=' + Date.now() + i, { cache: 'no-store' }); pings.push(performance.now() - t0); }
  const ms = pings.slice(1).sort((a, b) => a - b)[1];
  let bytes = 0; const t0 = performance.now(), stopAt = t0 + 8000;
  for (let i = 0; i < 6 && performance.now() < stopAt; i++) {
    const ctl = new AbortController(), to = setTimeout(() => ctl.abort(), Math.max(500, stopAt - performance.now()));
    try {
      const r = await fetch('speed.bin?s=' + Date.now() + i, { cache: 'no-store', signal: ctl.signal });
      const rd = r.body.getReader();
      for (;;) { const { done, value } = await rd.read(); if (done) break; bytes += value.byteLength; if (onProg) onProg(bytes * 8 / ((performance.now() - t0) / 1000) / 1e6); }
    } catch (e) { if (!bytes) throw e; }
    clearTimeout(to);
    if (performance.now() - t0 > 3000) break;
  }
  const secs = (performance.now() - t0) / 1000;
  return { mbps: bytes * 8 / secs / 1e6, ms: Math.round(ms), at: Date.now() };
}
const CAN = [['💬', 'Messages', 0.1], ['🗺️', 'Maps', 0.5], ['🎵', 'Music', 1], ['📞', 'Video calls', 2], ['📺', 'Videos', 3], ['🎬', 'HD video', 6]];

/* ================= sheets (pop-up cards) ================= */
const Sheet = {
  cur: null,
  open(title, body, { onClose } = {}) {
    this.close();
    const sh = h('div', { class: 'sheet', role: 'dialog', 'aria-modal': 'true', 'aria-label': title },
      h('div', { class: 'grab' }),
      h('div', { class: 'shead' }, h('h2', null, title), h('button', { class: 'x', 'aria-label': 'Close', onclick: () => this.close() }, '✕')),
      body);
    const scrim = h('div', { class: 'scrim', onclick: e => { if (e.target === scrim) this.close(); } }, sh);
    document.body.append(scrim); this.cur = { scrim, onClose, sh };
    const f = sh.querySelector('input,textarea'); if (f && !isIOS) setTimeout(() => f.focus(), 50);
    return sh;
  },
  close() { if (!this.cur) return; const c = this.cur; this.cur = null; c.scrim.remove(); if (c.onClose) c.onClose(); },
};
addEventListener('keydown', e => { if (e.key === 'Escape') { if (Walk.el) Walk.close(); else Sheet.close(); } });

/* ================= small UI bits ================= */
const kindBadge = s => { const K = KIND[s.k]; return h('span', { class: 'kb', style: { background: K.color + '22', color: K.color } }, K.emoji + ' ' + (s.k === 'wifi' || s.k === 'paid' || s.k === 'mine' ? K.label : s.ty || K.label)); };
function arrowFor(s) {
  if (!S.pos) return null;
  const b = bearing(S.pos.lat, S.pos.lon, s.la, s.lo), rel = Compass.heading == null ? b : b - Compass.heading;
  return h('span', { class: 'arrow', style: { transform: 'rotate(' + rel.toFixed(0) + 'deg)' }, html: ARROW_SVG, title: 'Go ' + dirWord(b) });
}
function spotRow(s, d) {
  const K = KIND[s.k], st = s.oh ? OH.status(s.oh) : null, v = S.votes[s.id], saved = S.pw[s.id] || (s.k === 'mine' && s.pw);
  const bits = [[s.k === 'mine' ? 'My spot' : s.ty || '', ''], [st && st.text ? st.text.split(' · ')[0] : '', st ? (st.open ? 'open' : st.open === false ? 'closed' : '') : ''], [s.fee === 'customers' ? 'customers' : '', '']].filter(b => b[0]);
  return h('button', { class: 'row spotrow', 'data-id': s.id, onclick: () => openSpot(s) },
    h('span', { class: 'ic', style: { background: K.color + '26', color: K.color } }, K.emoji),
    h('span', { class: 'tx' }, h('b', null, s.n),
      h('small', null, bits.map(([b, c], i) => [i ? ' · ' : '', h('span', { class: c }, b)]),
        saved ? ' 🔑' : '', v ? (v.v > 0 ? ' 👍' : ' 👎') : '')),
    h('span', { class: 'go' }, arrowFor(s), h('small', null, d != null ? fmtDist(d) : '')));
}
function filterChips(onChange) {
  const keys = ['wifi', 'lib', 'chain', 'mall', 'mine', 'paid'];
  const wrap = h('div', { class: 'chips', role: 'group', 'aria-label': 'Show these kinds of places' });
  const paint = () => {
    fill(wrap, ...keys.map(k => h('button', { class: 'chip' + (S.filters[k] ? ' on' : ''), 'aria-pressed': String(!!S.filters[k]), onclick: () => { S.filters[k] = !S.filters[k]; store.set('filters', S.filters); paint(); onChange(); } },
      h('i', { class: 'dot', style: { background: KIND[k].color } }), KIND[k].chip)),
      h('button', { class: 'chip' + (S.filters.hideClosed ? ' on' : ''), 'aria-pressed': String(!!S.filters.hideClosed), onclick: () => { S.filters.hideClosed = !S.filters.hideClosed; store.set('filters', S.filters); paint(); onChange(); } }, '🕒 Open now'));
  };
  paint(); return wrap;
}
async function copy(text, what) {
  try { await navigator.clipboard.writeText(text); toast(what + ' copied'); }
  catch (e) { const ta = h('textarea', { value: text, style: { position: 'fixed', opacity: '0' } }); document.body.append(ta); ta.select(); try { document.execCommand('copy'); toast(what + ' copied'); } catch (er) { toast('Could not copy'); } ta.remove(); }
}
function openOut(url) {
  if (window.__hsMock && window.__hsMock.open) return window.__hsMock.open(url);
  const a = h('a', { href: url, target: url.startsWith('http') ? '_blank' : null, rel: 'noopener' }); document.body.append(a); a.click(); a.remove();
}
function directionsUrl(s, apple = isApple) {
  return apple ? 'https://maps.apple.com/?daddr=' + s.la + ',' + s.lo + '&dirflg=w'
    : 'https://www.google.com/maps/dir/?api=1&destination=' + s.la + ',' + s.lo + '&travelmode=walking';
}
function whyText(s) {
  switch (s.k) {
    case 'wifi': return s.fee === 'customers' ? 'Free Wi-Fi for customers. Buy something small, or ask nicely if you can use it.' : 'Free Wi-Fi is listed for this place.';
    case 'lib': return 'Libraries almost always have free Wi-Fi and a place to sit. Ask at the desk for the network name.';
    case 'chain': return (s.b || s.n) + ' places usually have free Wi-Fi. Look for the network name on a sign, a sticker or your receipt.';
    case 'mall': return 'Most malls have free Wi-Fi in the halls. Look for the mall’s name in your Wi-Fi list.';
    case 'paid': return 'Wi-Fi here costs money.';
    default: return s.note || 'A spot you saved.';
  }
}
function wifiQR(ss, pw) {
  const e = v => String(v).replace(/([\\;,:"])/g, '\\$1');
  return pw ? 'WIFI:T:WPA;S:' + e(ss) + ';P:' + e(pw) + ';;' : 'WIFI:T:nopass;S:' + e(ss) + ';;';
}

/* ================= one place, in a pop-up ================= */
function openSpot(s, onClose) {
  s = Spots.get(s.id) || s;
  const d = Spots.dist(s), st = s.oh ? OH.status(s.oh) : null, vote = S.votes[s.id];
  const voteBtn = (v, txt) => h('button', { class: 'btn sm' + (vote && vote.v === v ? ' on' : ''), 'aria-pressed': String(!!(vote && vote.v === v)), onclick: () => {
    if (vote && vote.v === v) delete S.votes[s.id]; else S.votes[s.id] = { v, at: Date.now() };
    store.set('votes', S.votes); emit('spots'); toast(v > 0 ? 'Saved: the Wi-Fi worked 👍' : 'Saved: no Wi-Fi here 👎'); openSpot(s, onClose);
  } }, txt);
  const body = h('div', { class: 'spot' },
    h('div', { class: 'kbrow' }, kindBadge(s), s.c ? h('span', { class: 'kb ok' }, '✓ Wi-Fi listed') : null, s.fee === 'customers' ? h('span', { class: 'kb' }, 'For customers') : null),
    h('p', { class: 'why' }, whyText(s)),
    d != null ? h('div', { class: 'bigd' }, h('b', null, fmtDist(d)), h('span', null, 'about ' + walkMin(d) + ' min walk · go ' + dirWord(bearing(S.pos.lat, S.pos.lon, s.la, s.lo)))) : null,
    st ? h('p', { class: 'hrs' }, h('span', { class: st.open ? 'open' : st.open === false ? 'closed' : '' }, '🕒 ' + (st.text || 'Hours')), h('small', null, s.oh)) : null,
    s.ss ? h('p', null, '📶 Wi-Fi name: ', h('b', null, s.ss)) : null,
    s.ad ? h('p', null, '📍 ' + s.ad) : null,
    h('div', { class: 'btns' },
      h('button', { class: 'btn pri', onclick: () => { Sheet.close(); Walk.open(s); } }, '🧭 Walk there'),
      h('button', { class: 'btn', onclick: () => openOut(directionsUrl(s)) }, '🗺️ ' + (isApple ? 'Apple Maps' : 'Google Maps'))),
    pwBlock(s, () => openSpot(s, onClose)),
    h('div', { class: 'vote' }, h('span', null, 'Did the Wi-Fi work?'), voteBtn(1, '👍 Yes'), voteBtn(-1, '👎 No')),
    s.k === 'mine' ? h('button', { class: 'btn ghost danger', onclick: () => { if (confirm('Delete "' + s.n + '"?')) { S.mine = S.mine.filter(m => m.id !== s.id); store.set('mine', S.mine); Spots.dirty(); Sheet.close(); toast('Deleted'); } } }, '🗑️ Delete this spot') : null,
    h('p', { class: 'src' }, s.k === 'mine' ? 'Added by you. Saved only on this phone.' : 'Info from OpenStreetMap volunteers — it can be out of date.'));
  Sheet.open(s.n, body, { onClose });
}
function pwBlock(s, back) {
  const p = s.k === 'mine' ? (s.pw || s.ss ? { ss: s.ss, pw: s.pw } : null) : S.pw[s.id];
  if (!p) return h('button', { class: 'btn ghost wide', onclick: () => editPw(s, back) }, '🔑 Save the Wi-Fi password for here');
  const pwEl = h('code', { class: 'pw' }, p.pw ? '••••••••' : '(no password)');
  let shown = false;
  return h('div', { class: 'pwbox' },
    h('div', { class: 'pwl' }, h('span', null, 'Wi-Fi'), h('b', null, p.ss || s.n)),
    h('div', { class: 'pwl' }, h('span', null, 'Password'), pwEl,
      p.pw ? h('button', { class: 'btn sm', onclick: e => { shown = !shown; pwEl.textContent = shown ? p.pw : '••••••••'; e.target.textContent = shown ? 'Hide' : 'Show'; } }, 'Show') : null),
    h('div', { class: 'btns' },
      p.pw ? h('button', { class: 'btn sm', onclick: () => copy(p.pw, 'Password') }, '📋 Copy password') : null,
      p.ss ? h('button', { class: 'btn sm', onclick: () => showQR(p.ss, p.pw, back) }, '🔳 QR to share') : null,
      h('button', { class: 'btn sm', onclick: () => editPw(s, back) }, '✏️ Change')));
}
function editPw(s, back) {
  const p = s.k === 'mine' ? s : (S.pw[s.id] || {});
  const ss = h('input', { value: p.ss || s.ss || '', placeholder: 'Wi-Fi name (like "Library_Free")', autocomplete: 'off', autocapitalize: 'off', 'aria-label': 'Wi-Fi name' });
  const pw = h('input', { value: p.pw || '', placeholder: 'Password (leave empty if none)', autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false', 'aria-label': 'Password' });
  Sheet.open('Wi-Fi password', h('div', null,
    h('p', { class: 'mut' }, 'For ', h('b', null, s.n), '. Saved only on this phone.'),
    h('label', { class: 'f' }, 'Wi-Fi name'), ss, h('label', { class: 'f' }, 'Password'), pw,
    h('div', { class: 'btns' },
      h('button', { class: 'btn pri', onclick: () => {
        const v = { ss: ss.value.trim(), pw: pw.value, at: Date.now() };
        if (s.k === 'mine') { Object.assign(s, v); store.set('mine', S.mine); Spots.dirty(); }
        else { if (!v.ss && !v.pw) delete S.pw[s.id]; else S.pw[s.id] = v; store.set('pw', S.pw); emit('spots'); }
        toast('Saved 🔑'); back ? back() : Sheet.close();
      } }, 'Save'),
      S.pw[s.id] ? h('button', { class: 'btn ghost', onclick: () => { delete S.pw[s.id]; store.set('pw', S.pw); emit('spots'); toast('Password removed'); back ? back() : Sheet.close(); } }, 'Remove') : null)));
}
function showQR(ss, pw, back) {
  let svg = ''; try { svg = qrSvg(wifiQR(ss, pw)); } catch (e) { svg = ''; }
  Sheet.open('Join "' + ss + '"', h('div', { class: 'qrwrap' },
    svg ? h('div', { class: 'qrbox', html: svg }) : h('p', null, 'This name or password is too long for a QR code.'),
    h('p', { class: 'mut' }, 'A friend points their phone camera here and taps the Wi-Fi message to join.'),
    back ? h('button', { class: 'btn', onclick: back }, '← Back') : null));
}

/* ================= walk there (arrow + distance, no internet needed) ================= */
const Walk = {
  el: null,
  open(s) {
    if (this.el) this.close();
    this.s = s; Geo.start(true);
    this.arrow = h('div', { class: 'warrow', html: ARROW_SVG });
    this.nw = h('div', { class: 'nwrap' }, h('span', { class: 'n' }, 'N'));
    this.distEl = h('div', { class: 'wdist' }); this.say = h('div', { class: 'wsay' }); this.sub = h('div', { class: 'wsub' });
    this.done = h('div', { class: 'wdone', hidden: true });
    this.cbtn = h('button', { class: 'btn sm', onclick: async () => { this.cbtn.textContent = '🧭 Starting…'; const ok = await Compass.start(); this.cbtn.textContent = ok ? '🧭 Compass on' : '🧭 No compass here'; if (!ok) toast('No compass — follow the red N (north) instead.'); this.paint(); } }, '🧭 Turn on compass');
    if (Compass.heading != null) this.cbtn.textContent = '🧭 Compass on';
    this.el = h('div', { class: 'walk', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Walk to ' + s.n },
      h('div', { class: 'whead' }, h('button', { class: 'x', 'aria-label': 'Close', onclick: () => this.close() }, '✕'),
        h('div', { class: 'wt' }, h('b', null, s.n), h('small', null, KIND[s.k].emoji + ' ' + (s.ty || KIND[s.k].label)))),
      h('div', { class: 'wmid' }, h('div', { class: 'rose' }, this.nw, this.arrow), this.distEl, this.say, this.sub),
      this.done,
      h('div', { class: 'wbtns' }, this.cbtn, h('button', { class: 'btn sm', onclick: () => openOut(directionsUrl(s)) }, '🗺️ Maps app')));
    document.body.append(this.el);
    this.offs = [onEv('pos', () => this.paint()), onEv('heading', () => this.paint())];
    this.wake();
    this.paint();
  },
  async wake() { try { this.lock = await navigator.wakeLock.request('screen'); } catch (e) { this.lock = null; } },
  paint() {
    if (!this.el) return;
    const s = this.s;
    if (!S.pos || S.pos.old) {
      this.distEl.textContent = S.pos ? fmtDist(distM(S.pos.lat, S.pos.lon, s.la, s.lo)) : '…';
      this.say.textContent = S.geoErr === 'denied' ? 'Location is off for this app.' : 'Finding where you are…';
      this.sub.textContent = S.geoErr === 'denied' ? (isIOS ? 'iPhone: Settings → Privacy & Security → Location Services → Safari Websites → While Using.' : 'Allow location for this site in your browser settings.') : 'GPS works even with no internet. Stand outside if it takes long.';
      if (!S.pos) return;
    }
    const d = distM(S.pos.lat, S.pos.lon, s.la, s.lo), b = bearing(S.pos.lat, S.pos.lon, s.la, s.lo), hd = Compass.heading;
    const rel = hd == null ? b : b - hd;
    this.arrow.style.transform = 'rotate(' + rel.toFixed(1) + 'deg)';
    this.nw.style.transform = 'rotate(' + (hd == null ? 0 : -hd).toFixed(1) + 'deg)';
    this.distEl.textContent = fmtDist(d);
    const here = d <= Math.max(30, Math.min(S.pos.acc || 0, 60));
    this.el.classList.toggle('arrived', here);
    if (S.pos.old) return;
    if (here) {
      this.say.textContent = "You're there! 🎉"; this.sub.textContent = '';
      if (this.done.hidden) {
        const ss = (S.pw[s.id] && S.pw[s.id].ss) || s.ss;
        fill(this.done, h('ol', null,
          h('li', null, 'Go inside or stand close to the door.'),
          h('li', null, 'Open ', h('b', null, 'Settings → Wi-Fi'), '.'),
          h('li', null, 'Tap ', h('b', null, ss || 'the network with the place’s name'), '.'),
          h('li', null, 'If a page pops up, tap ', h('b', null, 'Accept'), ' or ', h('b', null, 'Connect'), '.')),
          h('button', { class: 'btn sm', onclick: () => openOut('http://captive.apple.com/') }, '🔓 Open Wi-Fi sign-in page'));
        this.done.hidden = false;
      }
      return;
    }
    this.done.hidden = true;
    if (hd != null) {
      const a = ((rel % 360) + 540) % 360 - 180;
      this.say.textContent = Math.abs(a) < 20 ? 'Walk straight ahead' : Math.abs(a) < 60 ? (a > 0 ? 'Turn a little right' : 'Turn a little left') : Math.abs(a) < 140 ? (a > 0 ? 'Turn right' : 'Turn left') : 'Turn around';
    } else this.say.textContent = 'Head ' + dirWord(b);
    this.sub.textContent = 'About ' + walkMin(d) + ' min walk' + (hd == null ? ' · red N = north' : '') + (S.pos.acc > 60 ? ' · GPS is fuzzy (±' + Math.round(S.pos.acc) + ' m)' : '');
  },
  close() {
    if (!this.el) return;
    this.el.remove(); this.el = null; (this.offs || []).forEach(f => f());
    try { this.lock && this.lock.release(); } catch (e) { } this.lock = null;
  },
};

/* ================= save free Wi-Fi spots for an area ================= */
const RADII = [[1000, '1 km'], [3000, '3 km'], [5000, '5 km'], [10000, '10 km']];
function openSaveArea(preset) {
  let r = store.get('radius', 3000), place = preset || null, results = [];
  const body = h('div', { class: 'savearea' });
  const radios = () => h('div', { class: 'chips', role: 'group', 'aria-label': 'How far around' }, RADII.map(([m, t]) => h('button', { class: 'chip' + (r === m ? ' on' : ''), 'aria-pressed': String(r === m), onclick: () => { r = m; store.set('radius', m); paint(); } }, t)));
  const q = h('input', { type: 'search', placeholder: 'School, street, town, station…', 'aria-label': 'Search for a place', enterkeyhint: 'search', onkeydown: e => { if (e.key === 'Enter') find(); } });
  let msg = '';
  async function find() {
    const v = q.value.trim(); if (!v) return;
    msg = 'Searching…'; results = []; paint();
    try { results = await searchPlaces(v); msg = results.length ? '' : 'Nothing found. Try another name.'; }
    catch (e) { msg = Net.state === 'online' ? 'Search did not work. Try again.' : 'You need internet to search.'; }
    paint();
  }
  function paint() {
    const off = Net.state !== 'online';
    fill(body, 
      off ? h('div', { class: 'note warn' }, '📵 You need internet once to save spots. Connect to any Wi-Fi, then come back here.') : null,
      h('h3', null, 'How far around?'), radios(),
      h('h3', null, '📍 Around me now'),
      h('button', { class: 'btn pri wide', disabled: off || !S.pos || S.pos.old, onclick: () => run({ lat: S.pos.lat, lon: S.pos.lon, r }) },
        S.pos && !S.pos.old ? 'Save spots around me' : (S.geoErr === 'denied' ? 'Location is off' : 'Finding where you are…')),
      h('h3', null, '🔎 Somewhere else (like where you’re going)'),
      h('div', { class: 'srch' }, q, h('button', { class: 'btn', disabled: off, onclick: find }, 'Search')),
      msg ? h('p', { class: 'mut' }, msg) : null,
      results.length ? h('div', { class: 'results' }, results.map(p => h('button', { class: 'row', onclick: () => run({ lat: p.lat, lon: p.lon, r, name: p.name }) },
        h('span', { class: 'ic' }, '📍'), h('span', { class: 'tx' }, h('b', null, p.name), h('small', null, p.full)), h('span', { class: 'go' }, 'Save')))) : null,
      place ? h('button', { class: 'btn wide', disabled: off, onclick: () => run({ lat: place.lat, lon: place.lon, r, name: place.name }) }, '🔄 Update “' + place.name + '”') : null,
      h('p', { class: 'src' }, 'Spots come from OpenStreetMap. Saving uses about 0.1–0.5 MB of internet. After that it all works with no internet.'));
  }
  const offs = [onEv('net', paint), onEv('pos', e => { if (e && e.first) paint(); })];
  Geo.start(true);
  paint();
  Sheet.open('Save free Wi-Fi spots', body, { onClose: () => offs.forEach(f => f()) });

  async function run(a) {
    const st = h('p', { class: 'mut' }, 'Asking the map server…');
    const step = (k, i) => { st.textContent = k === 'retry' ? 'Map servers are busy — trying again…' : k === 'basic' ? 'Servers are busy — using the backup search (' + (i + 1) + ' of ' + BASIC_Q.length + ')…' : k > 1 ? 'Asking map server ' + k + ' of ' + OVERPASS.length + '…' : 'Asking the map server…'; };
    const prog = h('div', { class: 'saving' }, h('div', { class: 'spin', 'aria-hidden': 'true' }), h('h3', null, 'Getting free Wi-Fi spots…'), st,
      h('p', { class: 'src' }, 'This can take up to 30 seconds.'),
      h('button', { class: 'btn ghost', onclick: () => { if (Areas.busy) Areas.busy.abort(); } }, 'Cancel'));
    Sheet.open('Saving…', prog);
    try {
      const area = await Areas.download(a, step);
      Sheet.close();
      const n = area.spots.length;
      toast(n ? 'Saved ' + n + ' spots in ' + area.name + ' ✓' : 'Saved — but no spots were found there', 3500);
      if (area.basic) banner('Saved the basics', 'The map servers were busy, so I saved libraries, malls and big chains. Tap 🔄 on Home later for the full list.');
      if (MapTab.map) MapTab.map.fit([{ lat: area.lat, lon: area.lon }], 14);
      render();
    } catch (e) {
      Sheet.close();
      if (e.message !== 'cancelled') banner('Could not save spots', e.user || String(e.message || '').includes('storage') ? e.message : 'The free map servers are busy or you lost internet. Try again in a minute.', ['Try again', () => openSaveArea(preset)]);
    }
  }
}

/* ================= messages to send when you're online ================= */
const APPS = { sms: { name: 'Text (SMS)', app: 'Messages', emoji: '💬', sim: true }, wa: { name: 'WhatsApp', app: 'WhatsApp', emoji: '🟢' }, mail: { name: 'Email', app: 'Mail', emoji: '✉️' } };
const canSend = m => APPS[m.app].sim || Net.state === 'online'; // texts go through your SIM card — no data needed
function sendUrl(m) {
  const t = encodeURIComponent(m.text || '');
  if (m.app === 'wa') { const d = String(m.to || '').replace(/[^\d]/g, ''); return 'https://wa.me/' + d + '?text=' + t; }
  if (m.app === 'mail') return 'mailto:' + encodeURIComponent(m.to || '').replace(/%40/g, '@') + '?subject=' + encodeURIComponent(m.subject || 'Hi') + '&body=' + t;
  return 'sms:' + String(m.to || '').replace(/[^\d+]/g, '') + (isIOS ? '&' : '?') + 'body=' + t;
}
function saveOutbox() { store.set('outbox', S.outbox); emit('outbox'); }
function editMsg(m) {
  const isNew = !m; m = m || { id: 'm' + Date.now().toString(36), app: store.get('lastApp', 'sms'), to: '', text: '', at: Date.now() };
  let app = m.app;
  const to = h('input', { value: m.to, 'aria-label': 'To' });
  const text = h('textarea', { rows: 5, value: m.text, placeholder: 'Type your message…', 'aria-label': 'Message' });
  const seg = h('div', { class: 'seg' });
  const paint = () => {
    fill(seg, ...Object.entries(APPS).map(([k, a]) => h('button', { class: app === k ? 'on' : '', 'aria-pressed': String(app === k), onclick: () => { app = k; paint(); } }, a.emoji + ' ' + a.name)));
    to.type = app === 'mail' ? 'email' : 'tel';
    to.placeholder = app === 'mail' ? 'their@email.com' : app === 'wa' ? 'Phone with country code (or leave empty)' : 'Phone number (or leave empty)';
    simNote.textContent = app === 'sms' ? '💬 Texts use your SIM card, not data — you can send this one right now, even with no internet.' : '📶 This one needs internet. Hopspot rings when you’re online.';
  };
  const simNote = h('p', { class: 'note' });
  paint();
  Sheet.open(isNew ? 'New message' : 'Edit message', h('div', null,
    h('p', { class: 'mut' }, 'Write it now, even with no internet. When you’re online, tap Send and it opens ready to go.'),
    seg, simNote, h('label', { class: 'f' }, 'To'), to, h('label', { class: 'f' }, 'Message'), text,
    h('div', { class: 'btns' }, h('button', { class: 'btn pri', onclick: () => {
      if (!text.value.trim()) { toast('Type a message first'); return; }
      Object.assign(m, { app, to: to.value.trim(), text: text.value.trim() }); store.set('lastApp', app);
      if (isNew) S.outbox.unshift(m); saveOutbox(); Sheet.close(); toast(canSend(m) ? 'Saved — you can send it now' : 'Saved — I’ll tell you when you’re online');
    } }, 'Save message'))));
}

/* ================= screens ================= */
const main = () => $('main');
const TABS = [['home', 'Home'], ['map', 'Map'], ['spots', 'Spots'], ['outbox', 'Outbox'], ['help', 'Help']];
let tab = 'home';
function go(t) { if (location.hash !== '#' + t) location.hash = t; else route(); }
function route() {
  const t = (location.hash || '#home').slice(1).split('/')[0];
  tab = TABS.some(x => x[0] === t) ? t : 'home';
  Sheet.close();
  document.body.dataset.tab = tab;
  document.querySelectorAll('nav.tabs a').forEach(a => { const on = a.dataset.t === tab; a.classList.toggle('on', on); if (on) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current'); });
  render(true);
  if (tab !== 'map') scrollTo(0, 0);
}
function render(fresh) {
  paintHeader();
  const m = main(); if (!m) return;
  if (tab === 'home') Home.render(m);
  else if (tab === 'map') { if (fresh || !m.querySelector('.mapwrap')) MapTab.mount(m); else MapTab.sync(); }
  else if (tab === 'spots') { if (fresh || !m.querySelector('.spotstab')) SpotsTab.mount(m); else SpotsTab.update(); }
  else if (tab === 'outbox') Outbox.render(m);
  else if (tab === 'help') Help.render(m);
}
function paintHeader() {
  const p = $('#netpill'); if (!p) return;
  const st = Net.state, txt = { online: 'Online', offline: 'No internet', portal: 'Wi-Fi sign-in', checking: 'Checking…' }[st];
  p.className = 'pill net-' + st; fill(p, h('i', { class: 'dot' }), txt);
  const b = $('#obadge'), n = S.outbox.filter(m => !m.sent).length; if (b) { b.textContent = n || ''; b.hidden = !n; }
}

/* ---------- Home ---------- */
const Home = {
  render(el) {
    fill(el, this.status(), this.nearest(), this.inbox(), this.install(), this.areas());
  },
  status() {
    const st = Net.state;
    const C = {
      online: ['ok', 'wifi', "You're online", 'Internet works right now.'],
      offline: ['bad', 'wifiOff', 'No internet', Spots.all().length ? 'No problem — your saved Wi-Fi spots work without internet.' : 'Find free Wi-Fi — save spots next time you have internet.'],
      portal: ['warn', 'lock', 'Wi-Fi wants you to sign in', 'You joined a Wi-Fi that needs you to tap Accept or log in first.'],
      checking: ['mut', 'wifi', 'Checking your internet…', ''],
    }[st];
    const sp = S.speed && Date.now() - S.speed.at < 15 * 60000 ? S.speed : null;
    const spEl = h('div', { class: 'speed' });
    const paintSpeed = (v, live) => {
      fill(spEl, h('div', { class: 'num' }, (v.mbps < 10 ? v.mbps.toFixed(1) : Math.round(v.mbps)) + '', h('small', null, ' Mbps' + (v.ms != null && !live ? ' · ' + v.ms + ' ms' : ''))),
        live ? h('small', { class: 'mut' }, 'Testing…') : h('div', { class: 'can' }, CAN.map(([e, n, need]) => h('span', { class: v.mbps >= need ? 'y' : 'n' }, (v.mbps >= need ? '✓ ' : '✗ ') + e + ' ' + n))));
    };
    if (sp) paintSpeed(sp);
    const btns = [];
    if (st === 'online') btns.push(h('button', { class: 'btn', onclick: async e => {
      const b = e.currentTarget; b.disabled = true; b.textContent = 'Testing…';
      try { S.speed = await speedTest(v => paintSpeed({ mbps: v }, true)); store.set('speed', S.speed); paintSpeed(S.speed); b.textContent = '⚡ Test again'; }
      catch (er) { toast('Speed test stopped — the internet dropped'); b.textContent = '⚡ Test speed'; }
      b.disabled = false;
    } }, sp ? '⚡ Test again' : '⚡ Test speed'));
    if (st === 'portal') btns.push(h('button', { class: 'btn pri', onclick: () => openOut('http://captive.apple.com/') }, '🔓 Open the sign-in page'));
    if (st !== 'online') btns.push(h('button', { class: 'btn' + (st === 'offline' ? ' pri' : ''), onclick: () => go('spots') }, '📶 Find free Wi-Fi'));
    btns.push(h('button', { class: 'btn ghost', onclick: () => { Net.check(); toast('Checking…', 1200); } }, '↻ Check again'));
    const sw = h('input', { type: 'checkbox', role: 'switch', checked: S.watch, 'aria-label': 'Tell me when I’m online', onchange: e => {
      S.watch = e.target.checked; store.set('watch', S.watch); Alert.unlock();
      if (S.watch && 'Notification' in window && Notification.permission === 'default' && standalone()) Notification.requestPermission().catch(() => { });
      toast(S.watch ? 'I’ll ring when you get internet (keep Hopspot open)' : 'Online alert off');
    } });
    return h('section', { class: 'hero st-' + C[0], 'aria-live': 'polite' },
      h('div', { class: 'htop' }, h('div', { class: 'orb' }, icon(C[1])), h('div', { class: 'htx' }, h('h1', null, C[2]), h('p', null, C[3]))),
      spEl,
      h('div', { class: 'btns' }, btns),
      h('label', { class: 'sw' }, sw, h('span', null, h('b', null, '🔔 Tell me when I’m online'), h('small', null, 'Rings the moment Wi-Fi works. Keep Hopspot open.'))));
  },
  nearest() {
    const all = Spots.all();
    if (!all.length) return h('section', { class: 'card cta' },
      h('div', { class: 'em' }, '📶'), h('h2', null, 'Save free Wi-Fi spots near you'),
      h('p', { class: 'mut' }, 'Libraries, cafés, fast food and malls with free Wi-Fi. Save them once with internet — then they work with no data at all.'),
      h('button', { class: 'btn pri big', onclick: () => openSaveArea() }, '⬇️ Save spots near me'));
    const near = Spots.near(), openish = near.filter(x => !(x.s.oh && OH.status(x.s.oh).open === false));
    const list = (openish.length ? openish : near).slice(0, 4), hid = openish.length && openish.length < near.length && near.indexOf(openish[0]) > 0;
    return h('section', { class: 'card' },
      h('div', { class: 'chead' }, h('h2', null, S.pos ? 'Closest free Wi-Fi' : 'Your free Wi-Fi spots'), h('button', { class: 'link', onclick: () => go('map') }, 'Map →')),
      !S.pos ? h('div', { class: 'note' }, S.geoErr === 'denied' ? '📍 Location is off, so I can’t sort by distance.' : '📍 Turn on location to see the closest ones.',
        S.geoErr === 'denied' ? null : h('button', { class: 'btn sm', onclick: () => Geo.start(true) }, 'Turn on')) : null,
      S.pos && S.pos.old ? h('p', { class: 'src' }, 'Using where you were ' + ago(S.pos.t) + ' — finding you now…') : null,
      hid ? h('p', { class: 'src' }, 'Skipping places that are closed right now.') : null,
      list.length ? list.map(x => spotRow(x.s, x.d)) : h('p', { class: 'mut' }, 'No spots match your filters.'),
      h('button', { class: 'btn wide', onclick: () => go('spots') }, 'See all ' + Spots.visible().length + ' spots'));
  },
  inbox() {
    const w = S.outbox.filter(m => !m.sent), n = w.length; if (!n) return null;
    const ready = w.filter(canSend).length;
    return h('section', { class: 'card row2' }, h('span', { class: 'em' }, '✉️'),
      h('div', { class: 'tx' }, h('b', null, n + ' message' + (n > 1 ? 's' : '') + ' waiting'), h('small', null, ready === n ? 'You can send them now!' : ready ? ready + ' can go now by text (SMS) — the rest need Wi-Fi.' : 'They’ll be ready when you get Wi-Fi.')),
      h('button', { class: 'btn sm' + (ready ? ' pri' : ''), onclick: () => go('outbox') }, ready ? 'Send' : 'Open'));
  },
  install() {
    if (standalone() || store.get('hideInstall')) return null;
    return h('section', { class: 'card tip' },
      h('div', { class: 'chead' }, h('h2', null, '📲 Put Hopspot on your Home Screen'), h('button', { class: 'x', 'aria-label': 'Hide', onclick: e => { store.set('hideInstall', 1); e.target.closest('section').remove(); } }, '✕')),
      h('p', { class: 'mut' }, 'Then it opens even with no internet, like a real app.'),
      isIOS ? h('ol', null, h('li', null, 'In Safari, tap the ', h('b', null, 'Share'), ' button (square with an arrow).'), h('li', null, 'Tap ', h('b', null, 'Add to Home Screen'), '.'), h('li', null, 'Tap ', h('b', null, 'Add'), '.'))
        : h('p', { class: 'mut' }, 'In your browser menu, choose “Install app” or “Add to Home screen”.'),
      h('p', { class: 'src' }, S.offlineReady ? '✓ Ready to work offline on this device.' : 'Getting ready for offline…'));
  },
  areas() {
    if (!S.areas.length) return null;
    return h('section', { class: 'card' },
      h('div', { class: 'chead' }, h('h2', null, 'Saved places'), h('button', { class: 'link', onclick: () => openSaveArea() }, '+ Add')),
      S.areas.map(a => h('div', { class: 'arow' }, h('span', { class: 'tx' }, h('b', null, a.name), h('small', null, a.spots.length + ' spots · ' + (a.r / 1000) + ' km around · saved ' + ago(a.at) + (a.basic ? ' · basic list' : ''))),
        h('button', { class: 'btn sm ghost', disabled: Net.state !== 'online', onclick: () => openSaveArea({ lat: a.lat, lon: a.lon, name: a.name }) }, '🔄'))),
      h('button', { class: 'btn wide', onclick: () => openSaveArea() }, '⬇️ Save another place (like where you’re going)'));
  },
};

/* ---------- Map ---------- */
const MapTab = {
  map: null, fitted: false,
  mount(m) {
    if (!this.map) this.map = WifiMap({
      onPick: s => { this.map.set({ sel: s.id }); openSpot(s, () => setTimeout(() => { if (!Sheet.cur) this.map.set({ sel: null }); }, 0)); },
      onTap: () => this.map.set({ sel: null }),
    });
    const empty = !Spots.all().length;
    fill(m, h('div', { class: 'mapwrap' }, this.map.el,
      h('div', { class: 'mapchips' }, filterChips(() => this.sync())),
      empty ? h('div', { class: 'mapempty card' }, h('b', null, 'No Wi-Fi spots saved yet'), h('button', { class: 'btn pri sm', onclick: () => openSaveArea() }, '⬇️ Save spots')) : null));
    this.sync();
    if (!this.fitted) {
      this.fitted = true;
      if (S.pos) this.map.center(S.pos.lat, S.pos.lon, 15);
      else if (S.areas.length) this.map.center(S.areas[0].lat, S.areas[0].lon, 14);
      else this.map.center(30, 0, 2);
    }
    Geo.start();
  },
  sync() { if (this.map) this.map.set({ spots: Spots.visible(), me: S.pos, heading: Compass.heading }); },
};

/* ---------- Spots list ---------- */
const SpotsTab = {
  seg: 'near', q: '', limit: 60,
  mount(m) {
    this.limit = 60;
    const search = h('input', { type: 'search', value: this.q, placeholder: 'Search spots…', 'aria-label': 'Search spots', oninput: e => { this.q = e.target.value; this.limit = 60; this.update(); } });
    this.listEl = h('div', { class: 'list' });
    this.topEl = h('div');
    fill(m, h('div', { class: 'spotstab' },
      h('div', { class: 'seg' },
        h('button', { class: this.seg === 'near' ? 'on' : '', onclick: () => { this.seg = 'near'; this.mount(m); } }, '📶 Nearby'),
        h('button', { class: this.seg === 'mine' ? 'on' : '', onclick: () => { this.seg = 'mine'; this.mount(m); } }, '⭐ My spots & passwords')),
      this.seg === 'near' ? [h('div', { class: 'srch' }, search), filterChips(() => this.update())] : this.topEl,
      this.listEl));
    if (this.seg === 'mine') fill(this.topEl, h('div', { class: 'btns' },
      h('button', { class: 'btn pri', onclick: () => addMine() }, '＋ Add a spot where I am'),
      h('button', { class: 'btn', onclick: () => openSaveArea() }, '⬇️ Save an area')));
    this.update();
    Geo.start();
  },
  update() {
    const el = this.listEl; if (!el) return;
    if (this.seg === 'mine') {
      const items = [...S.mine, ...Object.keys(S.pw).map(id => Spots.get(id)).filter(Boolean)];
      const list = Spots.near(items);
      fill(el, list.length ? list.map(x => spotRow(x.s, x.d)) : h('div', { class: 'empty' }, h('div', { class: 'em' }, '🔑'),
        h('p', null, 'Save Wi-Fi passwords and your own secret spots here.'), h('p', { class: 'mut' }, 'Tip: open any spot and tap “Save the Wi-Fi password”.')));
      return;
    }
    if (!Spots.all().length) {
      fill(el, h('div', { class: 'empty' }, h('div', { class: 'em' }, '📶'), h('p', null, 'No spots saved yet.'),
        h('button', { class: 'btn pri', onclick: () => openSaveArea() }, '⬇️ Save spots near me')));
      return;
    }
    const q = normName(this.q);
    const list = Spots.near(Spots.visible().filter(s => !q || normName(s.n + ' ' + (s.ty || '') + ' ' + (s.b || '') + ' ' + (s.ad || '')).includes(q)));
    fill(el, 
      h('p', { class: 'src' }, list.length + ' spot' + (list.length === 1 ? '' : 's') + (S.pos ? ', closest first' : '') + (S.pos && S.pos.old ? ' (from where you were ' + ago(S.pos.t) + ')' : '')),
      list.slice(0, this.limit).map(x => spotRow(x.s, x.d)),
      list.length > this.limit ? h('button', { class: 'btn wide', onclick: () => { this.limit += 100; this.update(); } }, 'Show more') : null,
      !list.length ? h('div', { class: 'empty' }, h('p', null, 'Nothing matches.'), h('p', { class: 'mut' }, 'Try turning on more kinds of places above.')) : null);
  },
};
function addMine() {
  const name = h('input', { placeholder: 'Name (like “Grandma’s house” or “Bus station”)', 'aria-label': 'Name' });
  const ss = h('input', { placeholder: 'Wi-Fi name', autocapitalize: 'off', autocomplete: 'off', 'aria-label': 'Wi-Fi name' });
  const pw = h('input', { placeholder: 'Password (if any)', autocapitalize: 'off', autocomplete: 'off', spellcheck: 'false', 'aria-label': 'Password' });
  const note = h('input', { placeholder: 'Note (like “ask at the desk”)', 'aria-label': 'Note' });
  const where = h('p', { class: 'mut' });
  const paintWhere = () => {
    const mv = MapTab.map && MapTab.map.view;
    where.textContent = S.pos && !S.pos.old ? '📍 Saved where you are now (±' + Math.round(S.pos.acc) + ' m).' : mv && mv.z > 10 ? '📍 No GPS yet — it will use the middle of the map.' : '📍 Finding where you are…';
  };
  const off = onEv('pos', paintWhere); Geo.start(true); paintWhere();
  Sheet.open('Add my own spot', h('div', null, where, h('label', { class: 'f' }, 'Name'), name, h('label', { class: 'f' }, 'Wi-Fi name'), ss, h('label', { class: 'f' }, 'Password'), pw, h('label', { class: 'f' }, 'Note'), note,
    h('div', { class: 'btns' }, h('button', { class: 'btn pri', onclick: () => {
      const mv = MapTab.map && MapTab.map.view;
      const at = S.pos && !S.pos.old ? S.pos : (mv && mv.z > 10 ? mv : null);
      if (!at) { toast('Still finding where you are…'); return; }
      if (!name.value.trim()) { toast('Give it a name'); return; }
      S.mine.unshift({ id: 'u' + Date.now().toString(36), la: +at.lat.toFixed(6), lo: +at.lon.toFixed(6), n: name.value.trim(), k: 'mine', ty: 'My spot', ss: ss.value.trim(), pw: pw.value, note: note.value.trim(), at: Date.now() });
      store.set('mine', S.mine); Spots.dirty(); Sheet.close(); toast('Spot saved ⭐');
    } }, 'Save spot'))), { onClose: off });
}

/* ---------- Outbox ---------- */
const Outbox = {
  render(el) {
    const wait = S.outbox.filter(m => !m.sent), sent = S.outbox.filter(m => m.sent).slice(0, 10);
    const card = m => h('div', { class: 'card msg' + (m.sent ? ' sent' : '') },
      h('div', { class: 'mtop' }, h('span', { class: 'kb' }, APPS[m.app].emoji + ' ' + APPS[m.app].name), h('b', null, m.to || 'Choose who in the app'), h('small', null, ago(m.sentAt || m.at))),
      h('p', { class: 'mtext' }, m.text),
      h('div', { class: 'btns' },
        !m.sent ? h('button', { class: 'btn sm' + (canSend(m) ? ' pri' : ''), onclick: () => {
          if (!canSend(m) && !confirm('You look offline. Try anyway?')) return;
          openOut(sendUrl(m)); m.sent = true; m.sentAt = Date.now(); saveOutbox(); toast('Opened in ' + APPS[m.app].app + ' — tap send there', 3500);
        } }, canSend(m) ? (APPS[m.app].sim && Net.state !== 'online' ? '➤ Send (uses your SIM)' : '➤ Send') : '⏳ Waiting for internet') : h('span', { class: 'mut' }, '✓ Opened in ' + APPS[m.app].app),
        !m.sent ? h('button', { class: 'btn sm ghost', onclick: () => editMsg(m) }, 'Edit') : h('button', { class: 'btn sm ghost', onclick: () => { m.sent = false; delete m.sentAt; saveOutbox(); } }, 'Send again'),
        h('button', { class: 'btn sm ghost', 'aria-label': 'Delete message', onclick: () => { S.outbox = S.outbox.filter(x => x !== m); saveOutbox(); } }, '🗑️')));
    fill(el, 
      h('section', { class: 'card intro' }, h('h1', null, '✉️ Messages'),
        h('p', { class: 'mut' }, 'No data? Texts (SMS) go through your SIM card, so you can send those any time. WhatsApp and email need internet — write them now and Hopspot rings when you get Wi-Fi.'),
        h('button', { class: 'btn pri big', onclick: () => editMsg() }, '✏️ New message')),
      wait.length ? h('h2', { class: 'sub' }, 'Waiting (' + wait.length + ')') : null, wait.map(card),
      !wait.length ? h('div', { class: 'empty' }, h('div', { class: 'em' }, '📭'), h('p', { class: 'mut' }, 'Nothing waiting.')) : null,
      sent.length ? h('h2', { class: 'sub' }, 'Sent') : null, sent.map(card));
  },
};

/* ---------- Help ---------- */
const TIPS = [
  ['❓', 'Why no app can add free data to your SIM card', [
    'The mobile data on your SIM card comes from your phone company’s plan. If the plan has no data, no app can add free data to it.',
    'Apps like Firsty work by putting their OWN eSIM (a second, digital SIM) on your phone. That’s where their free data comes from.',
    'Wi-Fi doesn’t need data on your SIM at all — and free Wi-Fi is almost everywhere. That’s what Hopspot finds.']],
  ['📱', 'Your SIM card still works with no data', [
    'Calls and texts (SMS) go through your SIM, not the internet — they work with no data if your plan has calls and texts.',
    'iPhone: Settings → Apps → Messages → turn on “Send as Text Message”. Then if iMessage can’t send, it goes as a normal text.',
    'In Hopspot’s Outbox, texts (SMS) can be sent any time. WhatsApp and email wait for Wi-Fi.',
    'Ask your phone company about a small data add-on — some are cheap for a day or a week.',
    'Can your phone hold an eSIM next to your SIM card? iPhone XS / XR and newer can, if the phone isn’t locked to one phone company — then Firsty itself could work too, without taking out your SIM.']],
  ['📶', 'Find free Wi-Fi', [
    'Libraries are the best: free, no buying needed, and somewhere to sit.',
    'Cafés and fast food (McDonald’s, Starbucks, Tim Hortons…) — sometimes the Wi-Fi is for customers.',
    'Malls, big stores, train and bus stations often have free Wi-Fi too.',
    'Save your area and where you’re going BEFORE you leave, while you still have Wi-Fi.']],
  ['🚌', 'Wi-Fi on buses and trains', [
    'Lots of city buses, coaches and trains have free Wi-Fi. Look for a Wi-Fi sticker near the door or driver.',
    'Open Settings → Wi-Fi and look for the bus company’s name.',
    'Turn on “Tell me when I’m online” — Hopspot rings when it connects.']],
  ['🤝', 'Borrow a hotspot from a friend or family', [
    'Ask them to turn on Personal Hotspot (iPhone: Settings → Personal Hotspot → Allow Others to Join).',
    'On your phone: Settings → Wi-Fi → tap their phone’s name → type the password.',
    'In the same Family Sharing group? It shows up with no password (Instant Hotspot).']],
  ['🔑', 'Get Wi-Fi passwords the easy way', [
    'iPhone to iPhone: hold your phone near a friend’s iPhone that’s already on the Wi-Fi, tap the network — their phone offers “Share Password”.',
    'In Hopspot, save passwords for any spot. Tap “QR to share” so friends can join by pointing their camera.']],
  ['💬', 'Text and call with Wi-Fi only', [
    'iMessage, FaceTime and WhatsApp all work on Wi-Fi, even when your SIM has no data.',
    'Write messages early in the Outbox. When you’re online, send them in one tap.']],
  ['⬇️', 'Download before you go', [
    'Apple Maps: tap your picture → Offline Maps → Download New Map.',
    'Google Maps: tap your picture → Offline maps → Select your own map.',
    'Download songs, shows and podcasts in their apps.',
    'In Hopspot, scroll around the map while on Wi-Fi — map pieces you look at are kept.']],
  ['🔓', 'Wi-Fi sign-in pages', [
    'Free Wi-Fi often shows a page where you tap “Accept” or “Connect”.',
    'If it doesn’t pop up, Hopspot says “Wi-Fi wants you to sign in” — tap “Open the sign-in page”.']],
  ['🛡️', 'Stay safe on free Wi-Fi', [
    'Check the Wi-Fi name with staff. Fake ones copy real names (like “Free_Cafe_WiFi_2”).',
    'Don’t type bank details or important passwords on public Wi-Fi.',
    'Never put card details into a Wi-Fi sign-in page you don’t trust.',
    'Forget the network when you leave (tap ⓘ next to it → Forget This Network).']],
  ['💡', 'If you really need mobile data', [
    'Mobile data has to come from a SIM plan: a data add-on on your own SIM, or a prepaid SIM card with data.',
    'Or ask a family member if you can join their phone plan.']],
];
const Help = {
  render(el) {
    fill(el, 
      h('section', { class: 'card intro' }, h('h1', null, 'Get online without an eSIM'), h('p', { class: 'mut' }, 'Free ways to stay connected when your SIM card has no data.')),
      TIPS.map(([e, t, lines], i) => h('details', { class: 'card tipd', open: i === 0 ? true : null },
        h('summary', null, h('span', { class: 'em' }, e), h('b', null, t)), h('ul', null, lines.map(l => h('li', null, l))))),
      this.data(),
      h('p', { class: 'src center' }, 'Hopspot ' + (window.HS_VERSION || '') + ' · Wi-Fi spots and map © OpenStreetMap contributors (ODbL) · Place search by Nominatim. Everything you save stays on this device.'));
  },
  data() {
    const tiles = h('span', null, '…'); Tiles.count().then(n => { tiles.textContent = n + ' map pieces'; });
    return h('section', { class: 'card' }, h('h2', null, '🗂️ Saved on this phone'),
      S.areas.length ? S.areas.map(a => h('div', { class: 'arow' }, h('span', { class: 'tx' }, h('b', null, a.name), h('small', null, a.spots.length + ' spots · saved ' + ago(a.at))),
        h('button', { class: 'btn sm ghost', 'aria-label': 'Delete ' + a.name, onclick: () => { if (confirm('Delete the saved spots for "' + a.name + '"?')) { Areas.remove(a.id); render(); } } }, '🗑️'))) : h('p', { class: 'mut' }, 'No saved places yet.'),
      h('p', { class: 'mut' }, 'Map: ', tiles, ' · ', S.offlineReady ? '✓ App works offline' : 'Getting ready for offline…'),
      h('div', { class: 'btns' },
        h('button', { class: 'btn sm ghost', onclick: async () => { if (confirm('Delete the saved map pieces? (Wi-Fi spots stay.)')) { await Tiles.clear(); render(); } } }, 'Clear map pieces'),
        h('button', { class: 'btn sm ghost danger', onclick: () => {
          if (!confirm('Delete EVERYTHING Hopspot saved (spots, passwords, messages)? This cannot be undone.')) return;
          Object.keys(localStorage).filter(k => k.startsWith('hs.')).forEach(k => localStorage.removeItem(k)); Tiles.clear().then(() => location.reload());
        } }, 'Delete everything')));
  },
};

/* ================= start ================= */
function shell() {
  const app = $('#app');
  fill(app, 
    h('header', { class: 'top' },
      h('a', { class: 'brand', href: '#home', 'aria-label': 'Hopspot home' }, h('img', { src: 'icons/icon-192.png', alt: '', width: 30, height: 30 }), h('span', null, 'Hopspot')),
      h('button', { id: 'netpill', class: 'pill', onclick: () => { Net.check(); go('home'); } })),
    h('main', { id: 'main', tabindex: '-1' }),
    h('nav', { class: 'tabs', 'aria-label': 'Sections' }, h('div', { class: 'in' }, TABS.map(([t, n]) =>
      h('a', { href: '#' + t, 'data-t': t }, icon(t === 'spots' ? 'spots' : t), h('span', null, n), t === 'outbox' ? h('i', { id: 'obadge', class: 'badge', hidden: true }) : null)))));
}
let posT = 0;
function boot() {
  shell();
  addEventListener('hashchange', route);
  addEventListener('pointerdown', () => Alert.unlock(), { once: true, capture: true });
  onEv('net', () => { if (tab === 'map') { paintHeader(); MapTab.sync(); } else render(); });
  onEv('net-tick', () => { if (tab === 'home') paintHeader(); });
  onEv('spots', () => { if (tab === 'map') MapTab.sync(); else if (tab === 'spots') SpotsTab.update(); else if (tab === 'home') Home.render(main()); });
  onEv('outbox', () => { paintHeader(); if (tab === 'outbox') Outbox.render(main()); else if (tab === 'home') Home.render(main()); });
  onEv('pos', e => {
    if (tab === 'map') { MapTab.sync(); if (e && e.first && MapTab.map) MapTab.map.center(S.pos.lat, S.pos.lon, Math.max(MapTab.map.V.z, 15)); return; }
    const now = Date.now(); if (!(e && e.first) && now - posT < 4000) return; posT = now;
    if (tab === 'spots') SpotsTab.update(); else if (tab === 'home') Home.render(main());
  });
  onEv('heading', () => { if (tab === 'map') MapTab.sync(); });
  document.addEventListener('visibilitychange', () => { if (document.hidden) { if (!Walk.el) Geo.stop(); } else if (store.get('geoOK') || Geo.want) Geo.start(); });
  route();
  Net.start();
  if (store.get('geoOK')) Geo.start();
  if ('serviceWorker' in navigator && location.protocol !== 'file:') {
    navigator.serviceWorker.register('sw.js').then(reg => {
      const ready = async () => { try { S.offlineReady = (await caches.keys()).some(k => k.startsWith('hs-core-')) && !!(await caches.match('index.html')); } catch (e) { } if (tab === 'home' || tab === 'help') render(); };
      navigator.serviceWorker.ready.then(ready);
      navigator.serviceWorker.addEventListener('message', e => { if (e.data === 'core-ready') ready(); });
      reg.addEventListener('updatefound', () => {
        const w = reg.installing; if (!w) return;
        w.addEventListener('statechange', () => {
          if (w.state === 'installed' && navigator.serviceWorker.controller) banner('New version ready', 'Restart Hopspot to get it.', ['Restart', () => { window.__hsSkipped = true; w.postMessage('skip'); }]);
        });
      });
      let reloaded = false;
      navigator.serviceWorker.addEventListener('controllerchange', () => { if (!reloaded && window.__hsSkipped) { reloaded = true; location.reload(); } });
    }).catch(() => { });
  }
}
window.HS = { S, Spots, Areas, basicSpots, OVERPASS, Net, Geo, Compass, Walk, OH, Tiles, parseSpots, overpassQuery, speedTest, sendUrl, wifiQR, go, render, openSpot, openSaveArea, editMsg, addMine, MapTab, SpotsTab, Alert, ready: () => !!$('nav.tabs') };
boot();
