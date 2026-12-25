/* energyflow – moderne Ansicht für aktuelle Browser (iPad, iPhone, Desktop; ab Safari/iOS 15.4).
 * Eigenständig: teilt sich mit der klassischen Ansicht (energyflow.js) nur die Datenquelle.
 * Änderungen hier wirken sich nie auf alte Wand-Tablets aus. */
(() => {
  'use strict';

  // ---------------------------------------------------------------- Grundlagen
  const BASE = { pv: '#f7b928', imp: '#f26464', exp: '#2fcf7a', bat: '#35c6e8', house: '#8b93ff', wb: '#e07ce8', hp: '#ff8c42' };
  const NAME = { grid: 'Netz', wb: 'Wallbox', hp: 'Wärmepumpe', pv: 'Photovoltaik', bat: 'Heimspeicher', house: 'Haus' };
  const ORDER = ['grid', 'wb', 'hp', 'pv', 'bat', 'house'];
  const SOURCES = ['pv', 'bat', 'wb', 'grid'];
  const SRC_COLOR = { pv: 'pv', bat: 'bat', wb: 'wb', grid: 'imp' };
  const IDLE = 8; // W – darunter gilt ein Wert als Null
  const ICON = {
    pv: '<circle r="5.5"/><path d="M9 0H12.5M-9 0H-12.5M0 9V12.5M0-9V-12.5M6.4 6.4 8.8 8.8M-6.4 6.4-8.8 8.8M6.4-6.4 8.8-8.8M-6.4-6.4-8.8-8.8"/>',
    grid: '<path d="M-8 12-2.5-11H2.5L8 12M-11-5H11M-7 3H7M-4.5-5 4.5 3M4.5-5-4.5 3"/>',
    house: '<path d="M-12 1 0-10 12 1M-8.5-2V11H8.5V-2M-3 11V4H3V11"/>',
    bat: '<rect x="-7.5" y="-10" width="15" height="22" rx="2.5"/><path d="M-3-13H3"/><rect class="lvl" x="-4.5" y="-7.5" width="9" height="17" rx="1"/>',
    wb: '<path d="M-10 12V-9Q-10-12-7-12H2Q5-12 5-9V12M-12.5 12H7.5M5-3H8Q10-3 10-1V6Q10 8.5 12 8.5T14 6V-4"/><path class="fill" d="M-1.5-8-5-1H-1L-3.5 5 2-2.5H-2Z"/>',
    hp: '<rect x="-13" y="-10" width="26" height="20" rx="3"/><circle cx="-4" r="6.5"/><path d="M-4 0V-4.5M-4 0-.1 2.2M-4 0-7.9 2.2M5.5-5.5H9.5M5.5-1.8H9.5M5.5 1.8H9.5M5.5 5.5H9.5"/>'
  };

  const $ = (sel, root = document) => root.querySelector(sel);
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
  const fmts = {};
  const num = (v, d = 0) => {
    if (v == null || Number.isNaN(+v)) return '–';
    fmts[d] ??= new Intl.NumberFormat('de-DE', { minimumFractionDigits: d, maximumFractionDigits: d });
    return fmts[d].format(+v || 0);
  };
  const power = w => w == null || Number.isNaN(+w) ? ['–', ''] : Math.abs(w) >= 1000 ? [num(w / 1000, 2), 'kW'] : [num(Math.round(w)), 'W'];
  const powerText = w => power(w).join('\u00a0').trim();
  const store = {
    get(k) { try { return localStorage.getItem('ef.' + k); } catch { return null; } },
    set(k, v) { try { localStorage.setItem('ef.' + k, v); } catch { /* privater Modus */ } }
  };

  // ---------------------------------------------------------------- Farben & Hell/Dunkel
  const mqDark = matchMedia('(prefers-color-scheme: dark)');
  const mqCalm = matchMedia('(prefers-reduced-motion: reduce)');
  let colors = { ...BASE }, C = { ...BASE }, theme = store.get('theme') || 'auto', isDark = true;
  const rgb = hex => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16));
  const lum = c => c.map(v => (v /= 255) <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4).reduce((s, v, i) => s + v * [0.2126, 0.7152, 0.0722][i], 0);
  // Eingestellte Farben sind für dunklen Grund gewählt: auf hellem Grund so weit abdunkeln, bis sie sich abheben
  const forLight = hex => {
    let c = rgb(hex);
    for (let i = 0; i < 30 && 1.0 / (lum(c) + 0.05) < 2.4; i++) c = c.map(v => v * 0.96);
    return '#' + c.map(v => Math.round(v).toString(16).padStart(2, '0')).join('');
  };
  function applyTheme() {
    isDark = theme === 'dark' || (theme === 'auto' && mqDark.matches);
    document.documentElement.dataset.theme = isDark ? 'dark' : 'light';
    $('meta[name=theme-color]')?.setAttribute('content', isDark ? '#0c1720' : '#edf2f4');
    for (const k in colors) {
      C[k] = isDark ? colors[k] : forLight(colors[k]);
      document.documentElement.style.setProperty('--' + k, C[k]);
    }
  }

  // ---------------------------------------------------------------- Aus dem Status abgeleitet
  // Alle Quellen fließen zusammen; jeder Verbraucher erhält sie im Verhältnis ihrer Leistung
  // (gleiche Rechnung wie in der klassischen Ansicht).
  function balance(fl) {
    const pos = v => Math.max(0, v || 0);
    const src = { pv: pos(fl.pv), bat: pos(fl.battery), wb: pos(-fl.wallbox), grid: pos(fl.grid?.import) };
    const need = { house: pos(fl.house), hp: pos(fl.heatpump), wb: pos(fl.wallbox), bat: pos(-fl.battery), grid: pos(fl.grid?.export) };
    const pairs = [];
    if (fl.house == null) return pairs;
    const s = Object.values(src).reduce((a, b) => a + b, 0), d = Object.values(need).reduce((a, b) => a + b, 0);
    if (!s || !d) return pairs;
    for (const q of SOURCES) for (const t in need) {
      const w = q === t ? 0 : src[q] / s * need[t] / d * Math.min(s, d);
      if (w > 0) pairs.push({ from: q, to: t, w });
    }
    return pairs;
  }
  const activeKeys = cfg => ORDER.filter(k => (k !== 'wb' || (cfg.wallbox ?? 'none') !== 'none') && (k !== 'hp' || (cfg.heatpump ?? 'none') !== 'none'));

  function nodeState(k, st, pairs) {
    const fl = st.flow || {}, cfg = st.config || {}, max = st.visu?.max_power || 10000;
    const none = sub => ({ w: null, sub, ring: [], off: true });
    if (!fl.valid) return none('keine Daten');
    const shares = total => total > 1 ? pairs.filter(p => p.to === k).map(p => [p.w / total, SRC_COLOR[p.from]]) : [];
    const soc = v => v != null ? num(v) + ' % ' : '';
    switch (k) {
      case 'pv': return fl.pv == null ? none(cfg.pv === 'none' ? 'nicht eingerichtet' : 'keine Daten')
        : { w: fl.pv, sub: fl.pv > IDLE ? 'Erzeugung' : 'Ruhe', ring: [[fl.pv / max, 'pv']] };
      case 'grid': {
        const g = (fl.grid?.import || 0) - (fl.grid?.export || 0), c = g < -IDLE ? 'exp' : 'imp';
        return { w: Math.abs(g), sub: g > IDLE ? 'Bezug' : g < -IDLE ? 'Einspeisung' : 'ausgeglichen', ring: [[Math.abs(g) / max, c]], color: c };
      }
      case 'house': return fl.house == null ? none('unbekannt') : { w: fl.house, sub: 'Verbrauch', ring: shares(fl.house) };
      case 'bat': return fl.battery == null ? none(cfg.battery === 'none' ? 'nicht eingerichtet' : 'keine Daten')
        : { w: Math.abs(fl.battery), sub: soc(fl.soc) + (fl.battery > IDLE ? 'entlädt' : fl.battery < -IDLE ? 'lädt' : fl.soc != null ? '' : 'Ruhe'),
            ring: fl.soc != null ? [[fl.soc / 100, 'bat']] : [], level: fl.soc };
      case 'wb': return fl.wallbox == null ? none('keine Daten')
        : { w: Math.abs(fl.wallbox), sub: soc(fl.wallbox_soc) + (fl.wallbox > IDLE ? 'lädt' : fl.wallbox < -IDLE ? 'entlädt' : 'bereit'),
            ring: [[fl.wallbox_soc != null ? fl.wallbox_soc / 100 : Math.abs(fl.wallbox) / max, 'wb']] };
      default: return fl.heatpump == null ? none('keine Daten')
        : { w: fl.heatpump, sub: fl.heatpump > IDLE ? 'Verbrauch' : 'aus', ring: shares(fl.heatpump) };
    }
  }

  // Ein Satz, der die Lage zusammenfasst
  function headline(st, pairs) {
    const fl = st.flow || {};
    if (!fl.valid) return 'Zurzeit kommen keine Messwerte an.';
    const to = pairs.filter(p => p.to === 'house'), total = to.reduce((s, p) => s + p.w, 0);
    if (total < 1) return 'Das Haus braucht gerade fast keinen Strom.';
    const txt = { pv: 'mit Sonne', bat: 'aus dem Speicher', wb: 'aus dem Auto', grid: 'aus dem Netz' };
    const parts = to.map(p => [Math.round(p.w / total * 100), p.from]).filter(p => p[0] >= 3).sort((a, b) => b[0] - a[0]);
    if (parts.length === 1) return `Das Haus läuft gerade komplett ${txt[parts[0][1]]}.`;
    const list = parts.map(([n, k]) => `${n}\u00a0% ${txt[k]}`);
    return `Das Haus läuft gerade zu ${list.slice(0, -1).join(', ')} und ${list.at(-1)}.`;
  }

  // ---------------------------------------------------------------- Energiefluss
  class Flow {
    constructor(stage, onPick) {
      this.stage = stage; this.onPick = onPick;
      this.cv = document.createElement('canvas'); this.cv.setAttribute('aria-hidden', 'true');
      stage.append(this.cv);
      this.ctx = this.cv.getContext('2d');
      this.nodes = {}; this.keys = []; this.flows = new Map(); this.phase = 0; this.last = 0; this.max = 10000; this.lite = false;
      new ResizeObserver(() => this.layout()).observe(stage);
      const loop = t => { this.frame(t); requestAnimationFrame(loop); };
      requestAnimationFrame(loop);
    }
    build(keys) {
      Object.values(this.nodes).forEach(n => n.el.remove());
      this.nodes = {}; this.keys = keys; this.flows.clear();
      for (const k of keys) {
        const b = document.createElement('button');
        b.type = 'button'; b.className = 'node'; b.style.setProperty('--c', `var(--${k === 'grid' ? 'imp' : k})`);
        b.innerHTML = `<svg viewBox="-60 -60 120 120" aria-hidden="true"><circle class="disc" r="50"/><circle class="track" r="56"/><g class="ring"></g>` +
          `<g class="icon" transform="translate(0 -23) scale(1.05)">${ICON[k]}</g></svg><span class="val"><b></b><small></small></span><span class="sub"></span><span class="name">${NAME[k]}</span>`;
        b.addEventListener('click', () => this.onPick(k));
        this.stage.append(b);
        this.nodes[k] = { el: b, ring: $('.ring', b), num: $('.val b', b), unit: $('.val small', b), sub: $('.sub', b), lvl: $('.lvl', b), segs: [] };
      }
      this.layout();
    }
    layout() {
      const w = this.stage.clientWidth, h = this.stage.clientHeight, n = this.keys.length;
      if (!w || !h || !n) return;
      const dpr = Math.min(devicePixelRatio || 1, 3);
      this.cv.width = Math.round(w * dpr); this.cv.height = Math.round(h * dpr);
      this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      this.w = w; this.h = h;
      const R = clamp(Math.min(w / 6.6, h / 7.4), 42, 92), pad = 24;   // R = Außenradius inkl. Ring
      this.stage.style.setProperty('--r', R + 'px');
      const reach = Math.max(0.5, ...this.keys.map((_, i) => Math.abs(Math.sin(i * 2 * Math.PI / n))));
      const rx = Math.min((w / 2 - R - 4) / reach, (h / 2) * 1.55), ry = h / 2 - R - pad;
      this.R = R; this.cx = w / 2; this.cy = h / 2;
      this.keys.forEach((k, i) => {
        const a = i * 2 * Math.PI / n, nd = this.nodes[k];
        nd.x = this.cx + rx * Math.sin(a); nd.y = this.cy - ry * Math.cos(a);
        nd.el.style.transform = `translate(${nd.x - R}px, ${nd.y - R}px)`;
        nd.el.classList.toggle('up', nd.y < this.cy - 4);
      });
      this.draw();
    }
    update(st, pairs) {
      const keys = activeKeys(st.config || {});
      if (keys.join() !== this.keys.join()) this.build(keys);
      this.max = st.visu?.max_power || 10000;
      for (const k of keys) {
        const s = nodeState(k, st, pairs), n = this.nodes[k], [v, u] = power(s.w);
        n.num.textContent = v; n.unit.textContent = u; n.sub.textContent = s.sub;
        n.el.classList.toggle('off', !!s.off);
        n.el.setAttribute('aria-label', `${NAME[k]}: ${v} ${u}, ${s.sub}. Details anzeigen`);
        if (s.color) n.el.style.setProperty('--c', `var(--${s.color})`);
        if (n.lvl) n.lvl.style.transform = `scaleY(${clamp((s.level || 0) / 100, 0, 1)})`;
        // Ringsegmente nach Farbe wiederverwenden, damit sie weich ineinander übergehen
        let off = 0;
        for (const key of [...new Set([...n.segs.map(x => x.key), ...s.ring.map(x => x[1])])]) {
          let sg = n.segs.find(x => x.key === key);
          if (!sg) {
            const c = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
            c.setAttribute('r', 56); c.setAttribute('pathLength', 100); c.style.stroke = `var(--${key})`;
            c.style.strokeDasharray = '0 100';
            n.ring.append(c); n.segs.push(sg = { key, c });
            c.getBoundingClientRect();
          }
          const len = clamp(s.ring.find(x => x[1] === key)?.[0] || 0, 0, 1) * 100;
          sg.c.style.opacity = len > 0.3 ? 1 : 0;
          sg.c.style.strokeDasharray = `${len} ${100 - len}`;
          sg.c.style.strokeDashoffset = -off;
          off += len;
        }
      }
      for (const f of this.flows.values()) f.tgt = 0;
      for (const p of pairs) {
        if (!this.nodes[p.from] || !this.nodes[p.to]) continue;
        const id = p.from + '>' + p.to;
        let f = this.flows.get(id);
        if (!f) this.flows.set(id, f = { ...p, cur: 0 });
        f.tgt = p.w > IDLE ? p.w : 0;
      }
    }
    frame(t) {
      const dt = (t - this.last) / 1000;
      if (this.lite && dt < 0.032) return;
      this.last = t;
      if (document.hidden || !this.w) return;
      const step = Math.min(dt, 0.1), a = 1 - Math.exp(-step * 3);
      let moving = false;
      for (const [id, f] of this.flows) {
        if (Math.abs(f.tgt - f.cur) > 0.5) { f.cur += (f.tgt - f.cur) * a; moving = true; } else f.cur = f.tgt;
        if (!f.cur && !f.tgt) { this.flows.delete(id); moving = true; }
      }
      if (!mqCalm.matches) { this.phase += step * 46; if (this.flows.size) moving = true; }
      if (moving) this.draw();
    }
    // Jeder Strom ist ein Band von der Quelle zum Verbraucher. Die Gesamtbreite wächst mit der Leistung,
    // die einzelnen Bänder teilen sie sich im Verhältnis ihrer Watt.
    draw() {
      const { ctx, cx, cy, R } = this, list = [...this.flows.values()].filter(f => f.cur > 1);
      ctx.clearRect(0, 0, this.w, this.h);
      if (!list.length) return;
      const total = list.reduce((s, f) => s + f.cur, 0);
      const perW = (R * 0.09 + R * 0.52 * Math.sqrt(Math.min(1, total / this.max))) / total;
      for (const f of list) f.width = Math.max(1.6, f.cur * perW);
      // An jedem Knoten die Bänder nebeneinander auffächern, sortiert nach Richtung des Gegenübers
      for (const k of this.keys) {
        const n = this.nodes[k], ux = cx - n.x, uy = cy - n.y, d = Math.hypot(ux, uy), ex = ux / d, ey = uy / d;
        const mine = list.filter(f => f.from === k || f.to === k).map(f => {
          const o = this.nodes[f.from === k ? f.to : f.from], ox = o.x - n.x, oy = o.y - n.y;
          return { f, side: Math.atan2(ex * oy - ey * ox, ex * ox + ey * oy) };
        }).sort((p, q) => p.side - q.side);
        const gap = 1.5, sum = mine.reduce((s, m) => s + m.f.width + gap, -gap);
        let off = -sum / 2;
        for (const m of mine) {
          const o = off + m.f.width / 2; off += m.f.width + gap;
          const pt = [n.x + ex * (R - 2) - ey * o, n.y + ey * (R - 2) + ex * o];
          if (m.f.from === k) m.f.a = pt; else m.f.b = pt;
        }
      }
      const path = f => { ctx.beginPath(); ctx.moveTo(...f.a); ctx.bezierCurveTo((f.a[0] + 2 * cx) / 3, (f.a[1] + 2 * cy) / 3, (f.b[0] + 2 * cx) / 3, (f.b[1] + 2 * cy) / 3, ...f.b); };
      list.sort((p, q) => q.width - p.width);
      ctx.lineCap = 'butt'; ctx.setLineDash([]);
      for (const f of list) {
        ctx.strokeStyle = C[SRC_COLOR[f.from]]; ctx.lineWidth = f.width; ctx.globalAlpha = isDark ? 0.3 : 0.34;
        path(f); ctx.stroke();
      }
      ctx.lineCap = 'round';
      for (const f of list) {
        const lw = clamp(f.width * 0.42, 2.2, 7);
        ctx.strokeStyle = C[SRC_COLOR[f.from]]; path(f);
        ctx.setLineDash([lw * 1.6, 44 - lw * 1.6]); ctx.lineDashOffset = -this.phase;
        if (isDark && !this.lite) { ctx.globalAlpha = 0.22; ctx.lineWidth = lw * 2.6; ctx.stroke(); }
        ctx.globalAlpha = 1; ctx.lineWidth = lw; ctx.stroke();
      }
      ctx.globalAlpha = 1; ctx.setLineDash([]);
    }
  }

  // ---------------------------------------------------------------- Verlauf 24 Stunden
  // Zeile der Datenquelle: [Zeit, Netz, PV, Haus, Speicher, Wallbox, Wärmepumpe]
  // Reihenfolge so gewählt, dass benachbarte Farben auch bei Farbfehlsichtigkeit unterscheidbar sind
  const UP = [['pv', 'PV', r => r[2]], ['bat', 'Speicher', r => r[4]], ['imp', 'Netz', r => r[1]], ['wb', 'Wallbox', r => -r[5]]];
  const DOWN = [['house', 'Haus', r => r[3]], ['hp', 'Wärmepumpe', r => r[6]], ['bat', 'Speicher', r => -r[4]], ['exp', 'Netz', r => -r[1]], ['wb', 'Wallbox', r => r[5]]];
  class Balance {
    constructor(box, readout, only) {
      this.box = box; this.readout = readout; this.up = only ? only.up : UP; this.down = only ? only.down : DOWN;
      this.rows = []; this.buckets = []; this.pick = null; this.now = () => Date.now() / 1000;
      this.cv = document.createElement('canvas'); this.cv.setAttribute('role', 'img');
      this.cv.setAttribute('aria-label', 'Verlauf der letzten 24 Stunden: oben Herkunft, unten Verwendung des Stroms');
      box.append(this.cv);
      this.ro = new ResizeObserver(() => this.prepare()); this.ro.observe(box);
      const move = e => { this.pick = e.clientX - this.cv.getBoundingClientRect().left; this.draw(); };
      box.addEventListener('pointerdown', move);
      box.addEventListener('pointermove', move);
      for (const ev of ['pointerleave', 'pointercancel']) box.addEventListener(ev, () => { this.pick = null; this.draw(); });
    }
    set(rows) { this.rows = Array.isArray(rows) ? rows : []; this.prepare(); }
    prepare() {
      this.w = this.box.clientWidth; this.h = this.box.clientHeight;
      if (!this.w || !this.h) return;
      this.L = 44; this.pw = this.w - this.L - 6;
      const size = Math.max(120, Math.ceil(86400 / (this.pw / 2) / 60) * 60), map = new Map();
      for (const r of this.rows) {
        const id = Math.floor(r[0] / size), b = map.get(id) || map.set(id, { t: (id + 0.5) * size, n: 0, u: this.up.map(() => 0), d: this.down.map(() => 0) }).get(id);
        b.n++;
        this.up.forEach((s, i) => { b.u[i] += Math.max(0, s[2](r) || 0); });
        this.down.forEach((s, i) => { b.d[i] += Math.max(0, s[2](r) || 0); });
      }
      this.size = size;
      this.buckets = [...map.values()].sort((a, b) => a.t - b.t).map(b => ({ t: b.t, u: b.u.map(v => v / b.n), d: b.d.map(v => v / b.n) }));
      this.draw();
    }
    draw() {
      const { cv, w, h, L, pw, buckets: B } = this;
      if (!w || !h) return;
      const dpr = Math.min(devicePixelRatio || 1, 3), c = cv.getContext('2d'), css = getComputedStyle(document.documentElement);
      const ink = css.getPropertyValue('--ink2'), line = css.getPropertyValue('--line'), surf = css.getPropertyValue('--bg');
      if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) { cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr); }
      c.setTransform(dpr, 0, 0, dpr, 0, 0); c.clearRect(0, 0, w, h);
      c.font = '12px ui-rounded, -apple-system, system-ui, sans-serif'; c.fillStyle = ink; c.textBaseline = 'middle';
      if (B.length < 2) {
        c.textAlign = 'center'; c.fillText('Der Verlauf füllt sich ab jetzt im Minutentakt.', w / 2, h / 2);
        this.show(null); return;
      }
      const T = 8, bot = 22, ph = h - T - bot, sum = a => a.reduce((s, v) => s + v, 0);
      const hiRaw = Math.max(300, ...B.map(b => sum(b.u))), loRaw = this.down.length ? Math.max(300, ...B.map(b => sum(b.d))) : 0;
      const want = clamp(ph / 34, 2, 7), step = [100, 200, 500, 1000, 2000, 5000, 10000, 20000].find(s => (hiRaw + loRaw) / s <= want) || 50000;
      const span = hiRaw + loRaw, Y = v => T + (hiRaw - v) / span * ph;
      const t1 = this.now(), t0 = t1 - 86400, X = t => L + (t - t0) / 86400 * pw;
      c.lineWidth = 1; c.textAlign = 'right';
      for (let v = -Math.floor(loRaw / step) * step; v <= hiRaw; v += step) {
        c.strokeStyle = line; c.beginPath(); c.moveTo(L, Math.round(Y(v)) + 0.5); c.lineTo(L + pw, Math.round(Y(v)) + 0.5); c.stroke();
        c.fillText(v ? num(Math.abs(v) / 1000, step < 1000 ? 1 : 0) : 'kW', L - 8, Y(v));
      }
      c.textAlign = 'center';
      const h0 = new Date(t0 * 1000); h0.setMinutes(0, 0, 0);
      for (let i = 1; i <= 24; i++) {
        const d = new Date(h0); d.setHours(h0.getHours() + i);
        if (d.getHours() % (pw < 520 ? 6 : 3) || X(d / 1000) > L + pw - 14 || X(d / 1000) < L + 14) continue;
        c.fillText(d.getHours() + ' Uhr', X(d / 1000), h - 8);
      }
      // Zusammenhängende Abschnitte als gestapelte Flächen, getrennt durch eine Linie in Grundfarbe
      const runs = []; let run = [];
      B.forEach((b, i) => { if (i && b.t - B[i - 1].t > Math.max(420, this.size * 2.5)) { runs.push(run); run = []; } run.push(b); });
      runs.push(run);
      c.save(); c.beginPath(); c.rect(L, 0, pw, h); c.clip();
      const stack = (series, key, sign) => {
        for (const rn of runs) {
          const acc = rn.map(() => 0);
          series.forEach((s, i) => {
            const lower = acc.slice();
            rn.forEach((b, j) => { acc[j] += b[key][i]; });
            if (!rn.some(b => b[key][i] > IDLE)) return;
            c.beginPath();
            rn.forEach((b, j) => c[j ? 'lineTo' : 'moveTo'](X(b.t), Y(sign * acc[j])));
            for (let j = rn.length - 1; j >= 0; j--) c.lineTo(X(rn[j].t), Y(sign * lower[j]));
            c.closePath(); c.fillStyle = C[s[0]]; c.globalAlpha = isDark ? 0.86 : 0.92; c.fill(); c.globalAlpha = 1;
            c.beginPath(); rn.forEach((b, j) => c[j ? 'lineTo' : 'moveTo'](X(b.t), Y(sign * acc[j])));
            c.strokeStyle = surf; c.lineWidth = 1; c.stroke();
          });
        }
      };
      stack(this.up, 'u', 1); stack(this.down, 'd', -1);
      c.restore();
      c.strokeStyle = surf; c.lineWidth = 3; c.beginPath(); c.moveTo(L, Y(0)); c.lineTo(L + pw, Y(0)); c.stroke();
      c.strokeStyle = ink; c.lineWidth = 1; c.beginPath(); c.moveTo(L, Y(0)); c.lineTo(L + pw, Y(0)); c.stroke();
      if (this.pick != null) {
        const t = t0 + (this.pick - L) / pw * 86400, b = B.reduce((p, q) => Math.abs(q.t - t) < Math.abs(p.t - t) ? q : p);
        if (Math.abs(b.t - t) < 900) {
          c.strokeStyle = css.getPropertyValue('--ink'); c.lineWidth = 1.5;
          c.beginPath(); c.moveTo(X(b.t), T); c.lineTo(X(b.t), T + ph); c.stroke();
          this.show(b); return;
        }
      }
      this.show(null);
    }
    // Legende; beim Berühren des Verlaufs zeigt sie zusätzlich Uhrzeit und Werte
    show(b) {
      const used = (list, key) => list.map((s, i) => ({ s, i })).filter(({ i }) => this.buckets.some(x => x[key][i] > IDLE));
      const part = (title, list, key) => list.length ? `<div><span class="lt">${title}</span>` + used(list, key).map(({ s, i }) =>
        `<span class="li"><i style="background:var(--${s[0]})"></i>${s[1]}${b ? ` <b>${powerText(b[key][i])}</b>` : ''}</span>`).join('') + '</div>' : '';
      const tm = b ? new Date(b.t * 1000).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' }) + ' Uhr' : 'Letzte 24 Stunden';
      const html = `<h2>${tm}</h2>` + part(this.up === UP ? 'Kommt von' : '', this.up, 'u') + part(this.up === UP ? 'Geht an' : '', this.down, 'd');
      if (html !== this.html) this.readout.innerHTML = this.html = html;
    }
    destroy() { this.ro.disconnect(); }
  }

  // ---------------------------------------------------------------- Heute
  function renderToday(box, st) {
    const td = st.flow?.today || {}, cfg = st.config || {}, hasPv = cfg.pv && cfg.pv !== 'none';
    const meter = (label, v, c, hint) => `<div class="meter" title="${hint}"><span>${label}</span><strong>${num(v)}<small>%</small></strong>` +
      `<div class="bar"><i style="width:${clamp(v || 0, 0, 100)}%;background:var(--${c})"></i></div></div>`;
    const rows = [hasPv && ['Erzeugt', td.pv_energy, 'pv'], ['Verbraucht', td.house_energy, 'house'], ['Aus dem Netz', td.energy_import, 'imp'],
      ['Eingespeist', td.energy_export, 'exp'], td.heatpump_energy != null && ['Wärmepumpe', td.heatpump_energy, 'hp'],
      td.wallbox_charge_energy != null && ['Auto geladen', td.wallbox_charge_energy, 'wb'],
      td.wallbox_discharge_energy > 0 && ['Vom Auto zurück', td.wallbox_discharge_energy, 'wb']].filter(Boolean);
    const max = Math.max(0.1, ...rows.map(r => r[1] || 0));
    const html = '<h2>Heute</h2><div class="meters">' + meter('Autarkie', td.autarky, 'exp', 'Anteil des Verbrauchs ohne Netzstrom') +
      (hasPv ? meter('Eigenverbrauch', td.selfconsumption, 'pv', 'Selbst genutzter Anteil des Solarstroms') : '') + '</div><dl>' +
      rows.map(([n, v, c]) => `<div><dt>${n}</dt><dd>${num(v, 1)}<small>kWh</small></dd><div class="bar"><i style="width:${(v || 0) / max * 100}%;background:var(--${c})"></i></div></div>`).join('') + '</dl>';
    if (box.efHtml !== html) box.innerHTML = box.efHtml = html;
  }

  // ---------------------------------------------------------------- Detailblatt zu einem Knoten
  const DETAIL = {
    pv: { up: [UP[0]], down: [] }, house: { up: [DOWN[0]], down: [] }, hp: { up: [DOWN[1]], down: [] },
    bat: { up: [['bat', 'Entladen', r => r[4]]], down: [['bat', 'Laden', r => -r[4]]] },
    wb: { up: [['wb', 'Laden', r => r[5]]], down: [['wb', 'Rückspeisen', r => -r[5]]] },
    grid: { up: [['imp', 'Bezug', r => r[1]]], down: [['exp', 'Einspeisung', r => -r[1]]] }
  };
  const TODAY = { pv: [['pv_energy', 'erzeugt']], house: [['house_energy', 'verbraucht']], hp: [['heatpump_energy', 'verbraucht']],
    grid: [['energy_import', 'bezogen'], ['energy_export', 'eingespeist']], wb: [['wallbox_charge_energy', 'geladen'], ['wallbox_discharge_energy', 'zurückgespeist']], bat: [] };

  // ---------------------------------------------------------------- Anwendung
  function init(opt) {
    const root = document.getElementById('ef-app');
    root.className = 'app';
    root.innerHTML = `
      <header><div class="when"><time class="clock"></time><span class="date"></span></div><p class="headline" aria-live="off"></p>
        <span class="state" role="status"></span>
        <button type="button" class="gear" aria-label="Ansicht einstellen"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h9M19 7h1M4 17h1M11 17h9"/><circle cx="16" cy="7" r="2.6"/><circle cx="8" cy="17" r="2.6"/></svg></button></header>
      <section class="stage" aria-label="Energiefluss"></section>
      <section class="today" aria-label="Heute"></section>
      <section class="history" aria-label="Verlauf"><div class="readout"></div><div class="plot"></div></section>`;
    const sheet = document.createElement('dialog'), night = document.createElement('div');
    sheet.className = 'sheet'; night.className = 'night';
    document.body.append(sheet, night);
    const ui = { clock: $('.clock'), date: $('.date'), head: $('.headline'), state: $('.state'), today: $('.today') };

    let st = null, pairs = [], rows = [], lastOk = 0, skew = 0, detail = null, wakeUntil = 0, busy = false;
    const serverNow = () => Date.now() / 1000 - skew;
    // Tablets hängen eher an der Wand als Telefone; am Gerät umschaltbar
    let wall = store.get('wall') != null ? store.get('wall') === '1' : Math.min(screen.width, screen.height) >= 700 && matchMedia('(pointer: coarse)').matches;

    const flow = new Flow($('.stage'), openDetail);
    const chart = new Balance($('.plot'), $('.readout')); chart.now = serverNow;

    const load = async url => {
      const ctl = new AbortController(), to = setTimeout(() => ctl.abort(), 8000);
      try {
        const r = await fetch(url, { cache: 'no-store', credentials: 'same-origin', signal: ctl.signal });
        if (!r.ok) throw new Error('HTTP ' + r.status);
        return await r.json();
      } finally { clearTimeout(to); }
    };

    async function poll() {
      if (busy || document.hidden) return;
      busy = true;
      try {
        const s = await load(opt.state);
        lastOk = Date.now(); st = s;
        if (typeof s.age === 'number' && s.ts) skew = Date.now() / 1000 - (s.ts + s.age);
        const next = { ...BASE };
        for (const k in BASE) if (/^#[0-9a-f]{6}$/i.test(s.visu?.colors?.[k] ?? '')) next[k] = s.visu.colors[k];
        if (JSON.stringify(next) !== JSON.stringify(colors)) { colors = next; applyTheme(); chart.draw(); }
        flow.lite = s.visu?.kiosk?.lite === 'on';
        pairs = s.flow?.valid ? balance(s.flow) : [];
        flow.update(s, pairs); renderToday(ui.today, s);
        ui.head.textContent = headline(s, pairs);
        detail?.refresh();
      } catch { /* Anzeige der Störung übernimmt tick() */ } finally { busy = false; tick(); }
    }
    async function pollHistory() {
      if (document.hidden) return;
      try { rows = await load(opt.history); chart.set(rows); detail?.chart.set(rows); } catch { /* nächster Versuch in einer Minute */ }
    }

    function tick() {
      const d = new Date(), t = d.getTime();
      ui.clock.textContent = d.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });
      ui.date.textContent = d.toLocaleDateString('de-DE', { weekday: 'long', day: 'numeric', month: 'long' });
      const offline = t - lastOk > 20000, stale = !offline && st && !(st.age <= 15);
      ui.state.textContent = !lastOk ? 'Verbinde mit dem LoxBerry …' : offline ? 'Keine Verbindung zum LoxBerry' : stale ? 'Der Dienst liefert keine neuen Werte' : '';
      root.classList.toggle('stale', !!lastOk && (offline || stale));
      const k = st?.visu?.kiosk || {};
      const dark = wall && (k.dim === 1 || (k.dim == null && inNight(k, d))) && t > wakeUntil;
      night.classList.toggle('on', dark);
      night.style.opacity = dark ? 1 - clamp(k.night_level ?? 15, 0, 100) / 100 : 0;
    }
    function inNight(k, d) {
      if (!k.night) return false;
      const m = s => { const [h, n] = String(s).split(':').map(Number); return h * 60 + n; };
      const now = d.getHours() * 60 + d.getMinutes(), a = m(k.night_from), b = m(k.night_to);
      return a === b || Number.isNaN(a + b) ? false : a < b ? now >= a && now < b : now >= a || now < b;
    }
    night.addEventListener('click', () => { wakeUntil = Date.now() + 60000; tick(); });

    // Blätter: schließen über Knopf, Antippen des Hintergrunds oder Esc
    const CLOSE = '<button type="button" class="close" aria-label="Schließen"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6 18 18M18 6 6 18"/></svg></button>';
    sheet.addEventListener('click', e => { if (e.target === sheet || e.target.closest('.close')) sheet.close(); });
    sheet.addEventListener('close', () => { detail?.chart.destroy(); detail = null; sheet.innerHTML = ''; });

    function openDetail(k) {
      if (!st) return;
      sheet.innerHTML = `<div class="in"><div class="sh"><h2>${NAME[k]}</h2>${CLOSE}</div><div class="now"></div><div class="mix"></div><div class="readout"></div><div class="plot"></div></div>`;
      sheet.showModal();
      const c = new Balance($('.plot', sheet), $('.readout', sheet), DETAIL[k]); c.now = serverNow;
      const refresh = () => {
        const s = nodeState(k, st, pairs), [v, u] = power(s.w), td = st.flow?.today || {};
        const sums = TODAY[k].filter(([f]) => td[f] != null).map(([f, t]) => `${num(td[f], 1)}\u00a0kWh ${t}`).join(', ');
        $('.now', sheet).innerHTML = `<strong>${v}<small>${u}</small></strong><span>${esc(s.sub)}${sums ? `<br>Heute ${sums}` : ''}</span>`;
        const inn = pairs.filter(p => p.to === k && p.w > IDLE), out = pairs.filter(p => p.from === k && p.w > IDLE), list = inn.length ? inn : out;
        const sum = list.reduce((a, p) => a + p.w, 0);
        $('.mix', sheet).innerHTML = list.length ? `<h3>${inn.length ? 'Kommt gerade von' : 'Geht gerade an'}</h3>` + [...list].sort((a, b) => b.w - a.w).map(p => {
          const o = inn.length ? p.from : p.to, col = inn.length ? SRC_COLOR[p.from] : o === 'grid' ? 'exp' : o;
          return `<div class="mr"><span>${NAME[o]}</span><b>${powerText(p.w)}</b><div class="bar"><i style="width:${p.w / sum * 100}%;background:var(--${col})"></i></div></div>`;
        }).join('') : '';
      };
      detail = { chart: c, refresh }; refresh(); c.set(rows);
    }
    $('.gear').addEventListener('click', () => {
      const r = (v, l) => `<label><input type="radio" name="theme" value="${v}" ${theme === v ? 'checked' : ''}><span>${l}</span></label>`;
      sheet.innerHTML = `<div class="in"><div class="sh"><h2>Ansicht</h2>${CLOSE}</div>
        <fieldset class="seg"><legend>Darstellung</legend>${r('auto', 'Automatisch')}${r('light', 'Hell')}${r('dark', 'Dunkel')}</fieldset>
        <label class="sw"><span>Hängt an der Wand<small>Dunkelt nach Zeitplan oder Loxone-Signal ab und verschiebt das Bild unmerklich gegen Nachbilder.</small></span><input type="checkbox" role="switch" ${wall ? 'checked' : ''}></label>
        <p class="alt"><a href="?view=classic">Klassische Ansicht öffnen</a><br>Für alte Geräte wie das iPad 3. Die Einstellungen hier gelten nur auf diesem Gerät.</p></div>`;
      sheet.showModal();
    });
    sheet.addEventListener('change', e => {
      if (e.target.name === 'theme') { theme = e.target.value; store.set('theme', theme); applyTheme(); flow.draw(); chart.draw(); }
      if (e.target.type === 'checkbox') { wall = e.target.checked; store.set('wall', wall ? '1' : '0'); if (!wall) root.style.transform = ''; tick(); }
    });
    mqDark.addEventListener('change', () => { applyTheme(); flow.draw(); chart.draw(); });

    applyTheme(); tick(); poll(); pollHistory();
    setInterval(poll, 2000); setInterval(tick, 5000); setInterval(pollHistory, 60000);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) { poll(); pollHistory(); } });

    const SHIFT = [[0, 0], [4, 2], [-3, 4], [2, -4], [-4, -2], [3, 3], [-2, -4], [4, -1]]; let si = 0;
    setInterval(() => {
      if (!wall || st?.visu?.kiosk?.shift === false) { root.style.transform = ''; return; }
      const [x, y] = SHIFT[si = (si + 1) % SHIFT.length]; root.style.transform = `translate(${x}px,${y}px)`;
    }, 180000);
    // Wandanzeige alle 6 Stunden neu laden (übernimmt Updates) – nur wenn der LoxBerry gerade antwortet
    setInterval(() => { if (wall && !sheet.open && Date.now() - lastOk < 10000) location.reload(); }, 6 * 3600e3);
  }
  window.EFMODERN = { init };
})();
