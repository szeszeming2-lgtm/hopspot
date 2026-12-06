'use strict';
/* Reads OpenStreetMap opening hours like "Mo-Fr 08:00-20:00; Sa 09:00-17:00; Su off"
   and says if a place is open right now. Handles the common forms. Anything unusual
   (months, sunrise, holidays only...) gives open:null and we just show the text. */
const OH = (() => {
  const DAYS = ['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su'];
  const NAMES = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
  const DAYSEL = /^(?:(?:Mo|Tu|We|Th|Fr|Sa|Su)(?:-(?:Mo|Tu|We|Th|Fr|Sa|Su))?|PH|SH)(?:,(?:(?:Mo|Tu|We|Th|Fr|Sa|Su)(?:-(?:Mo|Tu|We|Th|Fr|Sa|Su))?|PH|SH))*$/;
  const cache = new Map();

  function tmin(s) {
    const m = /^(\d{1,2}):(\d{2})$/.exec(s); if (!m) return null;
    const v = +m[1] * 60 + +m[2]; return +m[2] < 60 && v <= 48 * 60 ? v : null;
  }
  function daySet(sel) {
    const out = new Set();
    for (const part of sel.split(',')) {
      if (part === 'PH' || part === 'SH') continue; // public / school holidays: ignored
      const [a, b] = part.split('-').map(d => DAYS.indexOf(d));
      const end = b == null ? a : b;
      for (let i = a; ; i = (i + 1) % 7) { out.add(i); if (i === end) break; }
    }
    return out;
  }
  function spans(spec) { // "08:00-12:00,13:00-16:00" -> [[480,720],[780,960]]
    const out = [];
    for (const p of spec.split(',')) {
      if (!p) continue;
      let m = /^(\d{1,2}:\d{2})\+$/.exec(p);
      if (m) { const s = tmin(m[1]); if (s == null) return null; out.push([s, 1440]); continue; }
      m = /^(\d{1,2}:\d{2})-(\d{1,2}:\d{2})\+?$/.exec(p); if (!m) return null;
      const s = tmin(m[1]); let e = tmin(m[2]); if (s == null || e == null) return null;
      if (e <= s) e += 1440; // goes past midnight
      out.push([s, e]);
    }
    return out;
  }
  function parse0(raw) {
    let s = String(raw || '').trim(); if (!s) return null;
    if (s === '24/7' || /^Mo-Su 00:00-(24|00):00$/.test(s)) return { always: true };
    s = s.replace(/"[^"]*"/g, '').replace(/\[[^\]]*\]/g, '')
      .replace(/(\d|\+)\s*,\s*(?=(Mo|Tu|We|Th|Fr|Sa|Su|PH)\b)/g, '$1;') // "…24:00, Th 11:00-01:00" = new rule
      .replace(/\s*,\s*/g, ',').replace(/\s*-\s*/g, '-');
    const week = [[], [], [], [], [], [], []]; let any = false;
    for (let rule of s.split(';')) {
      rule = rule.trim(); if (!rule) continue;
      const tok = rule.split(/\s+/);
      let days = null;
      if (DAYSEL.test(tok[0])) { const only = tok[0].split(',').every(p => p === 'PH' || p === 'SH'); if (only) continue; days = daySet(tok.shift()); }
      else if (/^[A-Z][a-z]/.test(tok[0])) return null; // months, "sunrise", "easter"...: too fancy
      let rest = tok.join(',').toLowerCase();
      if (!rest) rest = '00:00-24:00';
      const ds = days || new Set([0, 1, 2, 3, 4, 5, 6]);
      if (rest === 'off' || rest === 'closed') { ds.forEach(d => { week[d] = []; }); any = true; continue; }
      rest = rest.replace(/,?(open)$/, '');
      const sp = spans(rest); if (!sp || !sp.length) return null;
      ds.forEach(d => { week[d] = sp.map(x => x.slice()); }); any = true;
    }
    return any ? { week } : null;
  }
  function parse(raw) {
    if (cache.has(raw)) return cache.get(raw);
    let r = null; try { r = parse0(raw); } catch (e) { r = null; }
    cache.set(raw, r); return r;
  }
  function fmt(min) {
    min = ((min % 1440) + 1440) % 1440;
    if (min === 0) return 'midnight';
    if (min === 720) return 'noon';
    const hh = Math.floor(min / 60), mm = min % 60, h12 = hh % 12 || 12;
    return h12 + (mm ? ':' + String(mm).padStart(2, '0') : '') + (hh < 12 ? ' AM' : ' PM');
  }
  /** { open: true|false|null, text, soon } for a time (default: now) */
  function status(raw, now = new Date()) {
    const p = parse(raw); if (!p) return { open: null, text: '' };
    if (p.always) return { open: true, text: 'Open 24 hours' };
    const d = (now.getDay() + 6) % 7, m = now.getHours() * 60 + now.getMinutes(), y = (d + 6) % 7;
    let close = null;
    for (const [s, e] of p.week[d]) if (s <= m && m < e) close = Math.max(close == null ? 0 : close, e);
    for (const [, e] of p.week[y]) if (e > 1440 && m < e - 1440) close = Math.max(close == null ? 0 : close, e - 1440);
    if (close != null) {
      if (close >= 1440 && p.week[(d + 1) % 7].some(x => x[0] === 0 && x[1] >= 1440)) return { open: true, text: 'Open now · all night' };
      const left = close - m;
      return { open: true, soon: left <= 45, text: left <= 45 ? 'Open · closes soon (' + fmt(close) + ')' : 'Open · until ' + fmt(close) };
    }
    for (let k = 0; k < 8; k++) {
      const dd = (d + k) % 7, starts = p.week[dd].map(x => x[0]).filter(s => k > 0 || s > m).sort((a, b) => a - b);
      if (starts.length) return { open: false, text: 'Closed · opens ' + (k === 0 ? '' : k === 1 ? 'tomorrow ' : NAMES[dd] + ' ') + fmt(starts[0]) };
    }
    return { open: false, text: 'Closed' };
  }
  return { parse, status, fmt };
})();
