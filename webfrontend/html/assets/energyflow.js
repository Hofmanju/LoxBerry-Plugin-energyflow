/* energyflow – Energiefluss-Visualisierung für LoxBerry (ohne externe Bibliotheken).
 * Bewusst in ES5 geschrieben, ohne fetch, Promise-Ketten, CSS-Variablen und CSS-Grid:
 * läuft so auch auf alten iPads mit iOS 9 als Vollbild-Anzeige an der Wand. */
(function () {
  'use strict';
  var NS = 'http://www.w3.org/2000/svg';
  var C = { pv: '#f7b928', imp: '#f26464', exp: '#2fcf7a', bat: '#35c6e8', house: '#8b93ff', wb: '#e07ce8', hp: '#ff8c42' };

  // ------------------------------------------------------------------ Helfer
  function each(o, fn) { var k = Object.keys(o); for (var i = 0; i < k.length; i++) fn(k[i], o[k[i]]); }
  function el(tag, attrs, parent) {
    var e = document.createElementNS(NS, tag);
    for (var k in attrs) if (attrs.hasOwnProperty(k)) e.setAttribute(k, attrs[k]);
    if (parent) parent.appendChild(e);
    return e;
  }
  function h(tag, cls, html) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (html != null) e.innerHTML = html;
    return e;
  }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }
  function pad2(n) { return (n < 10 ? '0' : '') + n; }
  // Zahl im deutschen Format (ohne Intl – das fehlt in alten Safari-Versionen)
  function num(v, d) {
    if (v == null || isNaN(v)) return '–';
    var s = Math.abs(Number(v)).toFixed(d), p = s.split('.');
    p[0] = p[0].replace(/\B(?=(\d{3})+(?!\d))/g, '.');
    return (Number(v) < 0 && Number(s) !== 0 ? '−' : '') + p[0] + (p[1] ? ',' + p[1] : '');
  }
  function fmtW(w) {
    if (w == null || isNaN(w)) return '–';
    return Math.abs(w) >= 1000 ? num(w / 1000, 2) + ' kW' : num(Math.round(w), 0) + ' W';
  }
  function getJSON(url, ok, fail) {
    var x = new XMLHttpRequest();
    x.open('GET', url + (url.indexOf('?') < 0 ? '?' : '&') + '_=' + new Date().getTime(), true);
    x.timeout = 8000;
    x.onreadystatechange = function () {
      if (x.readyState !== 4) return;
      if (x.status !== 200) { if (fail) fail(x.status ? 'HTTP ' + x.status : 'keine Verbindung'); return; }
      var d;
      try { d = JSON.parse(x.responseText); } catch (e) { if (fail) fail('ungültige Antwort'); return; }
      ok(d);
    };
    x.ontimeout = function () { if (fail) fail('Zeitüberschreitung'); };
    x.send();
  }
  function applyColors(cols) {
    var changed = false;
    each(C, function (k) {
      var v = cols && cols[k];
      if (typeof v === 'string' && /^#[0-9a-fA-F]{6}$/.test(v) && v.toLowerCase() !== C[k]) { C[k] = v.toLowerCase(); changed = true; }
    });
    return changed;
  }
  function rgba(hex, a) {
    var n = parseInt(hex.slice(1), 16);
    return 'rgba(' + (n >> 16 & 255) + ',' + (n >> 8 & 255) + ',' + (n & 255) + ',' + a + ')';
  }
  // Abweichung Browser-Uhr ↔ LoxBerry-Uhr (s)
  var clockSkew = 0;
  function serverNow() { return new Date().getTime() / 1000 - clockSkew; }
  function ago(ts) {
    if (!ts) return 'nie';
    var s = Math.max(0, serverNow() - ts);
    if (s < 2) return 'gerade eben';
    if (s < 90) return 'vor ' + Math.round(s) + ' s';
    if (s < 5400) return 'vor ' + Math.round(s / 60) + ' min';
    return 'vor ' + Math.round(s / 3600) + ' h';
  }
  // Ältere Geräte (iOS < 10.3, alte Android-Browser): sparsame Darstellung
  function oldDevice() {
    try { return !(window.CSS && window.CSS.supports && window.CSS.supports('display', 'grid')); } catch (e) { return true; }
  }

  var WARN = {
    smashm2_missing: 'Keine Netzwerte: Das Plugin smashm2 (SMA Sunny Home Manager 2.0) wurde auf diesem LoxBerry nicht gefunden. ' +
      'Bitte smashm2 ab Version 2.0 installieren oder unter Einstellungen → Netz eine andere Quelle wählen.',
    smashm2_old: 'Keine Netzwerte: smashm2 ist älter als Version 2.0 und liefert noch kein Live-Topic. Bitte smashm2 aktualisieren.',
    live_missing: 'Keine Netzwerte vom Live-Topic von smashm2. Läuft smashm2, ist „Live-Topic senden“ eingeschaltet und stimmt das Basis-Topic?',
    grid_missing: 'Keine aktuellen Netzwerte von der eingestellten Quelle (Einstellungen → Netz).',
    pv_missing: 'PV-Quelle ist eingerichtet, liefert aber keine aktuellen Werte.',
    battery_missing: 'Speicher-Quelle ist eingerichtet, liefert aber keine aktuellen Werte.',
    wallbox_missing: 'Wallbox-Quelle ist eingerichtet, liefert aber keine aktuellen Werte.',
    heatpump_missing: 'Wärmepumpen-Quelle ist eingerichtet, liefert aber keine aktuellen Werte.',
    compat_conflict: 'smashm2 läuft noch in einer Version vor 2.0 und veröffentlicht PV, Speicher, Haus usw. selbst unter dem gleichen Topic. ' +
      'Bitte smashm2 auf 2.0 aktualisieren oder hier „Unter dem smashm2-Topic veröffentlichen“ ausschalten.'
  };
  var SRC_NAME = { smashm2: 'smashm2 (Home Manager)', mqtt: 'MQTT', loxone: 'Loxone' };

  // ------------------------------------------------------------------ Energiefluss
  function FlowView(container, lite) {
    var R = 52, svg = null, nodes = null, spokes = null, gDots = null, layout = '';
    var ORDER = ['grid', 'wb', 'hp', 'pv', 'bat', 'house'];
    var LABEL = { grid: 'NETZ', wb: 'WALLBOX', hp: 'WÄRMEPUMPE', pv: 'PHOTOVOLTAIK', bat: 'HEIMSPEICHER', house: 'HAUS' };
    var CX = 320, RX = 235, RY = 200, TOP = 86, HUB = 9;
    // Punkte: Anzahl je Speiche, Tempo in px/s, Radius bei 0 W bzw. bei Maximalleistung
    var DOTS = 3, SPEED = 34, R_MIN = 2.2, R_MAX = 8.5, maxP = 10000;
    var RING_ORDER = ['pv', 'bat', 'wb', 'grid', 'imp', 'exp', 'hp', 'v'];
    var COLOR = {};

    function icon(g, kind, x, y, color) {
      var ig = el('g', { transform: 'translate(' + x + ',' + y + ')', 'class': 'icon', stroke: color }, g);
      if (kind === 'pv') {
        el('circle', { cx: 0, cy: 0, r: 5.5 }, ig);
        for (var i = 0; i < 8; i++) {
          var a = i * Math.PI / 4;
          el('line', { x1: Math.cos(a) * 9, y1: Math.sin(a) * 9, x2: Math.cos(a) * 12.5, y2: Math.sin(a) * 12.5 }, ig);
        }
      } else if (kind === 'grid') {
        el('path', { d: 'M-8 12 L-2.5 -11 H2.5 L8 12 M-11 -5 H11 M-7 3 H7 M-4.5 -5 L4.5 3 M4.5 -5 L-4.5 3' }, ig);
      } else if (kind === 'house') {
        el('path', { d: 'M-12 1 L0 -10 L12 1 M-8.5 -2 V11 H8.5 V-2 M-3 11 V4 H3 V11' }, ig);
      } else if (kind === 'bat') {
        el('rect', { x: -7.5, y: -10, width: 15, height: 22, rx: 2.5 }, ig);
        el('path', { d: 'M-3 -13 H3' }, ig);
        ig.fillRect = el('rect', { x: -4.5, y: 9, width: 9, height: 0, rx: 1, fill: color, stroke: 'none' }, ig);
      } else if (kind === 'wb') {
        el('path', { d: 'M-10 12 V-9 Q-10 -12 -7 -12 H2 Q5 -12 5 -9 V12 M-12.5 12 H7.5 M5 -3 H8 Q10 -3 10 -1 V6 Q10 8.5 12 8.5 Q14 8.5 14 6 V-4' }, ig);
        el('path', { d: 'M-1.5 -8 L-5 -1 H-1 L-3.5 5 L2 -2.5 H-2 Z', fill: color, 'stroke-width': 1 }, ig);
      } else if (kind === 'hp') {
        el('rect', { x: -13, y: -10, width: 26, height: 20, rx: 3 }, ig);
        el('circle', { cx: -4, cy: 0, r: 6.5 }, ig);
        el('path', { d: 'M-4 0 L-4 -4.5 M-4 0 L-0.1 2.2 M-4 0 L-7.9 2.2 M5.5 -5.5 H9.5 M5.5 -1.8 H9.5 M5.5 1.8 H9.5 M5.5 5.5 H9.5' }, ig);
      }
      return ig;
    }

    function build(keys) {
      layout = keys.join(',');
      COLOR = { grid: C.imp, wb: C.wb, hp: C.hp, pv: C.pv, bat: C.bat, house: C.house };
      var n = keys.length, pos = {}, maxDy = 0, i;
      for (i = 0; i < n; i++) {
        var a = i * 2 * Math.PI / n;
        pos[keys[i]] = [Math.round(CX + RX * Math.sin(a)), -RY * Math.cos(a)];
        maxDy = Math.max(maxDy, pos[keys[i]][1]);
      }
      var CY = TOP + RY, H = Math.round(CY + maxDy + R + 40);
      for (i = 0; i < n; i++) pos[keys[i]][1] = Math.round(CY + pos[keys[i]][1]);
      if (svg) container.removeChild(svg);
      svg = el('svg', { viewBox: '0 0 640 ' + H, role: 'img', 'aria-label': 'Energiefluss', preserveAspectRatio: 'xMidYMid meet' }, container);
      var gLines = el('g', {}, svg);
      if (!lite) {
        var defs = el('defs', {}, svg);
        var f = el('filter', { id: 'efGlow', x: '-50%', y: '-50%', width: '200%', height: '200%' }, defs);
        el('feGaussianBlur', { stdDeviation: '3', result: 'b' }, f);
        var m = el('feMerge', {}, f); el('feMergeNode', { 'in': 'b' }, m); el('feMergeNode', { 'in': 'SourceGraphic' }, m);
        gDots = el('g', { filter: 'url(#efGlow)' }, svg);
      } else {
        gDots = el('g', {}, svg);
      }
      var gNodes = el('g', {}, svg);
      // Speichen: vom Knoten zum Verteiler in der Mitte – gerade Linien, Punkte werden direkt berechnet
      spokes = {};
      keys.forEach(function (k) {
        var x = pos[k][0], y = pos[k][1], dx = CX - x, dy = CY - y, d = Math.sqrt(dx * dx + dy * dy);
        var ux = dx / d, uy = dy / d;
        var x1 = x + ux * (R + 9), y1 = y + uy * (R + 9), x2 = CX - ux * (HUB + 3), y2 = CY - uy * (HUB + 3);
        el('line', { x1: x1, y1: y1, x2: x2, y2: y2, 'class': 'track' }, gLines);
        var line = el('line', { x1: x1, y1: y1, x2: x2, y2: y2, 'class': 'line' }, gLines);
        spokes[k] = { line: line, x1: x1, y1: y1, x2: x2, y2: y2, len: Math.sqrt((x2 - x1) * (x2 - x1) + (y2 - y1) * (y2 - y1)),
          p: 0, dir: 1, dots: [], t: 0, r: 0, rT: 0 };
      });
      el('circle', { cx: CX, cy: CY, r: HUB, 'class': 'hub' }, gNodes);
      nodes = {};
      keys.forEach(function (key) {
        var x = pos[key][0], y = pos[key][1], color = COLOR[key], above = y < CY - RY / 2 && Math.abs(x - CX) < 5;
        var g = el('g', {}, gNodes);
        el('circle', { cx: x, cy: y, r: R + 7, 'class': 'ringbg' }, g);
        var gRing = el('g', {}, g);
        el('circle', { cx: x, cy: y, r: R, 'class': 'nodebg' }, g);
        var ic = icon(g, key, x, y - 20, color);
        var val = el('text', { x: x, y: y + 9, 'text-anchor': 'middle', 'class': 'val' }, g);
        var sub = el('text', { x: x, y: y + 27, 'text-anchor': 'middle', 'class': 'sub' }, g);
        var lbl = el('text', { x: x, y: above ? y - R - 18 : y + R + 26, 'text-anchor': 'middle', 'class': 'lbl' }, g);
        lbl.textContent = LABEL[key];
        nodes[key] = { g: g, gRing: gRing, x: x, y: y, seg: {}, circ: 2 * Math.PI * (R + 7), val: val, sub: sub, icon: ic };
      });
    }

    // Ringsegmente [[Anteil, Farbe, Schlüssel], …]: nur das Ziel wird gesetzt, frame() führt alle Anteile
    // gleichzeitig gedämpft nach – die Segmente bleiben dabei lückenlos aneinander.
    function setRing(n, segs) {
      each(n.seg, function (k, o) { o.tgt = 0; });
      segs.forEach(function (sg) {
        var key = sg[2] || 'v', o = n.seg[key];
        if (!o) {
          o = n.seg[key] = { cur: 0, tgt: 0, el: el('circle', {
            cx: n.x, cy: n.y, r: R + 7, 'class': 'ring', 'stroke-dasharray': '0 ' + n.circ,
            transform: 'rotate(-90 ' + n.x + ' ' + n.y + ')'
          }, n.gRing) };
        }
        o.tgt = clamp(sg[0] || 0, 0, 1);
        o.el.setAttribute('stroke', sg[1]);
      });
    }
    function drawRing(n, a) {
      var off = 0;
      RING_ORDER.forEach(function (k) {
        var o = n.seg[k];
        if (!o) return;
        o.cur += (o.tgt - o.cur) * a;
        if (Math.abs(o.tgt - o.cur) < 0.0005) o.cur = o.tgt;
        var vis = o.cur > 0.002, len = vis ? o.cur * n.circ : 0;
        // nur schreiben, was sich sichtbar ändert (spart Rechenzeit auf alten Tablets)
        if (vis !== o.vis) { o.el.style.display = vis ? '' : 'none'; o.vis = vis; }
        if (vis && (Math.abs(len - (o.len || 0)) > 0.05 || Math.abs(off - (o.off || 0)) > 0.05)) {
          o.el.setAttribute('stroke-dasharray', len.toFixed(2) + ' ' + (n.circ - len).toFixed(2));
          o.el.setAttribute('stroke-dashoffset', (-off).toFixed(2));
          o.len = len; o.off = off;
        }
        off += len;
      });
    }

    // Speiche k: Leistung p, Farbanteile mix [[W, Farbe], …], dir 1 = zur Mitte, -1 = zum Knoten
    function setSpoke(k, p, mix, dir) {
      var sp = spokes[k];
      if (!sp) return;
      sp.p = p > 8 ? p : 0; sp.dir = dir || 1;
      var main = '#ffffff', best = -1, tot = 0, i;
      for (i = 0; i < mix.length; i++) { tot += mix[i][0]; if (mix[i][0] > best) { best = mix[i][0]; main = mix[i][1]; } }
      sp.line.setAttribute('stroke', main);
      sp.line.style.opacity = sp.p ? 0.33 : 0;
      var n = sp.p ? DOTS : 0;
      while (sp.dots.length < n) sp.dots.push(el('circle', { r: 0 }, gDots));
      while (sp.dots.length > n) gDots.removeChild(sp.dots.pop());
      tot = tot || 1;
      // Punkte nach Herkunft einfärben (z. B. 2 gelb = PV, 1 rot = Netz)
      sp.dots.forEach(function (d, j) {
        var x = (j + 0.5) / n * tot, c = main, acc = 0;
        for (var q = 0; q < mix.length; q++) { acc += mix[q][0]; if (x <= acc) { c = mix[q][1]; break; } }
        d.setAttribute('fill', c);
      });
      // Leistung = Durchmesser der Punkte (Fläche ~ Leistung, daher Wurzel)
      sp.rT = sp.p ? R_MIN + (R_MAX - R_MIN) * Math.sqrt(clamp(sp.p / maxP, 0, 1)) : 0;
      if (!sp.r) sp.r = sp.rT;
    }

    var last = 0, minDt = lite ? 0.033 : 0;
    function frame(ts) {
      var now = ts || new Date().getTime();
      if (!last) last = now;
      var dt = (now - last) / 1000;
      if (dt < minDt) { requestAnimationFrame(frame); return; }
      dt = Math.min(0.1, dt); last = now;
      if (nodes) {
        var a = 1 - Math.exp(-dt * 3);   // Dämpfung der Ringe (ca. 1 s bis zum neuen Wert)
        each(nodes, function (k, n) { drawRing(n, a); });
      }
      if (spokes) each(spokes, function (k, sp) {
        if (!sp.dots.length) return;
        sp.t = (sp.t + dt * SPEED / sp.len) % 1;
        sp.r += (sp.rT - sp.r) * Math.min(1, dt * 2.5);
        var n = sp.dots.length;
        for (var i = 0; i < n; i++) {
          var t = (sp.t + i / n) % 1, u = sp.dir > 0 ? t : 1 - t, d = sp.dots[i];
          var fade = Math.min(1, Math.sin(t * Math.PI) * 2.2);
          d.setAttribute('cx', (sp.x1 + (sp.x2 - sp.x1) * u).toFixed(1));
          d.setAttribute('cy', (sp.y1 + (sp.y2 - sp.y1) * u).toFixed(1));
          d.setAttribute('r', (sp.r * (0.6 + 0.4 * fade)).toFixed(2));
          d.setAttribute('opacity', fade.toFixed(2));
        }
      });
      requestAnimationFrame(frame);
    }
    requestAnimationFrame(frame);

    this.reset = function () { layout = ''; };
    this.update = function (st) {
      var fl = st.flow || {}, max = (st.visu && st.visu.max_power) || 10000, cfg = st.config || {};
      maxP = max;
      var keys = ORDER.filter(function (k) {
        return (k !== 'wb' || (cfg.wallbox && cfg.wallbox !== 'none')) && (k !== 'hp' || (cfg.heatpump && cfg.heatpump !== 'none'));
      });
      if (keys.join(',') !== layout) build(keys);
      if (!fl.valid) {
        each(spokes, function (k) { setSpoke(k, 0, []); });
        each(nodes, function (k, n) { n.val.textContent = '–'; n.sub.textContent = 'keine Daten'; setRing(n, []); });
        return;
      }
      var gi = fl.grid.import || 0, ge = fl.grid.export || 0;
      var pv = fl.pv, bat = fl.battery, house = fl.house, wb = fl.wallbox, hp = fl.heatpump;
      var hasPv = pv != null, hasBat = bat != null, hasWb = wb != null && !!nodes.wb, hasHp = hp != null && !!nodes.hp;
      var chg = hasBat ? Math.max(0, -bat) : 0, dis = hasBat ? Math.max(0, bat) : 0;
      var wchg = hasWb ? Math.max(0, wb) : 0, wdis = hasWb ? Math.max(0, -wb) : 0;
      var hpw = hasHp ? Math.max(0, hp) : 0;
      var SRC_C = { pv: C.pv, bat: C.bat, wb: C.wb, grid: C.imp };
      var SRC_ORDER = ['pv', 'bat', 'wb', 'grid'];

      // Alle Quellen fließen im Verteiler zusammen; jeder Verbraucher erhält die Quellen im Verhältnis
      // ihrer Leistung (z. B. 75 % PV + 25 % Netz → jeder Verbraucher bekommt 75 % PV und 25 % Netz).
      var out = {}, inn = {};
      if (house != null) {
        var src = { pv: hasPv ? Math.max(0, pv) : 0, bat: dis, wb: wdis, grid: gi };
        var need = { house: house, hp: hpw, wb: wchg, bat: chg, grid: ge };
        var sTot = 0, dTot = 0;
        SRC_ORDER.forEach(function (q) { sTot += src[q]; });
        each(need, function (s, v) { dTot += v; });
        var kk = Math.min(sTot, dTot);   // bei zeitlichem Versatz der Werte nur den Teil zeigen, der aufgeht
        if (sTot > 0 && dTot > 0) {
          SRC_ORDER.forEach(function (q) {
            if (src[q] <= 0) return;
            each(need, function (s, v) {
              if (s === q || v <= 0) return;
              var p = src[q] / sTot * v / dTot * kk;
              if (p <= 0) return;
              out[q] = (out[q] || 0) + p;
              (inn[s] = inn[s] || []).push([p, SRC_C[q], q]);
            });
          });
        }
      } else {
        out = { grid: gi, bat: dis, wb: wdis };
        inn = { grid: [[ge, C.exp, 'exp']], bat: [[chg, C.bat, 'bat']], wb: [[wchg, C.wb, 'wb']], hp: [[hpw, C.hp, 'hp']] };
      }
      each(spokes, function (k) {
        var o = out[k] || 0, i = 0, list = inn[k] || [];
        for (var j = 0; j < list.length; j++) i += list[j][0];
        if (o >= i && o > 8) setSpoke(k, o, [[o, SRC_C[k] || COLOR[k]]], 1);
        else if (i > 8) setSpoke(k, i, list, -1);
        else setSpoke(k, 0, []);
      });
      function shares(k, total) {
        return total > 1 ? (inn[k] || []).map(function (x) { return [x[0] / total, x[1], x[2]]; }) : [];
      }

      var n = nodes.pv;
      n.g.setAttribute('class', hasPv ? '' : 'off');
      n.val.textContent = hasPv ? fmtW(pv) : '–';
      n.sub.textContent = hasPv ? (pv > 8 ? 'Erzeugung' : 'keine Erzeugung') : (cfg.pv === 'none' ? 'nicht eingerichtet' : 'keine Daten');
      setRing(n, hasPv ? [[pv / max, C.pv, 'v']] : []);

      n = nodes.grid;
      var gp = gi - ge;
      n.val.textContent = fmtW(Math.abs(gp));
      n.sub.textContent = gp > 8 ? 'Bezug' : (gp < -8 ? 'Einspeisung' : 'ausgeglichen');
      n.icon.setAttribute('stroke', gp < -8 ? C.exp : C.imp);
      setRing(n, [[Math.abs(gp) / max, gp < 0 ? C.exp : C.imp, gp < 0 ? 'exp' : 'imp']]);

      n = nodes.house;
      n.val.textContent = house != null ? fmtW(house) : '–';
      n.sub.textContent = house != null ? 'Verbrauch' : 'unbekannt';
      setRing(n, house != null ? shares('house', house) : []);

      n = nodes.bat;
      n.g.setAttribute('class', hasBat ? '' : 'off');
      n.val.textContent = hasBat ? fmtW(Math.abs(bat)) : '–';
      n.sub.textContent = hasBat ? ((fl.soc != null ? num(fl.soc, 0) + ' % · ' : '') +
        (bat > 8 ? 'entlädt' : (bat < -8 ? 'lädt' : 'Standby'))) : (cfg.battery === 'none' ? 'nicht eingerichtet' : 'keine Daten');
      setRing(n, hasBat && fl.soc != null ? [[fl.soc / 100, C.bat, 'v']] : []);
      if (n.icon.fillRect) {
        var lvl = hasBat && fl.soc != null ? clamp(fl.soc / 100, 0, 1) * 17 : 0;
        n.icon.fillRect.setAttribute('y', 9.5 - lvl); n.icon.fillRect.setAttribute('height', lvl);
      }

      n = nodes.wb;
      if (n) {
        var ws = fl.wallbox_soc;
        n.g.setAttribute('class', hasWb ? '' : 'off');
        n.val.textContent = hasWb ? fmtW(Math.abs(wb)) : '–';
        n.sub.textContent = hasWb ? ((ws != null ? num(ws, 0) + ' % · ' : '') +
          (wb > 8 ? 'lädt' : (wb < -8 ? 'entlädt' : 'bereit'))) : 'keine Daten';
        setRing(n, hasWb ? (ws != null ? [[ws / 100, C.wb, 'v']] : [[Math.abs(wb) / max, C.wb, 'v']]) : []);
      }
      n = nodes.hp;
      if (n) {
        n.g.setAttribute('class', hasHp ? '' : 'off');
        n.val.textContent = hasHp ? fmtW(hp) : '–';
        n.sub.textContent = hasHp ? (hp > 8 ? 'Verbrauch' : 'aus') : 'keine Daten';
        setRing(n, hasHp ? shares('hp', hpw) : []);
      }
    };
  }

  // ------------------------------------------------------------------ Kennzahlen
  function kpiList(st) {
    var fl = st.flow || {}, td = fl.today || {}, cfg = st.config || {}, L = [];
    L.push(['Autarkie heute', num(td.autarky, 0), '%', td.autarky, C.exp, 'aktuell ' + num(fl.autarky, 0) + ' %']);
    if (cfg.pv && cfg.pv !== 'none') {
      L.push(['Eigenverbrauch heute', num(td.selfconsumption, 0), '%', td.selfconsumption, C.pv,
        fl.selfconsumption != null ? 'aktuell ' + num(fl.selfconsumption, 0) + ' %' : 'aktuell keine PV-Erzeugung']);
      L.push(['PV heute', num(td.pv_energy, 1), 'kWh']);
    }
    L.push(['Verbrauch heute', num(td.house_energy, 1), 'kWh']);
    L.push(['Netzbezug heute', num(td.energy_import, 1), 'kWh']);
    L.push(['Einspeisung heute', num(td.energy_export, 1), 'kWh']);
    if (td.heatpump_energy != null) L.push(['Wärmepumpe heute', num(td.heatpump_energy, 1), 'kWh']);
    if (td.wallbox_charge_energy != null) {
      L.push(['Wallbox geladen heute', num(td.wallbox_charge_energy, 1), 'kWh']);
      if (td.wallbox_discharge_energy) L.push(['Wallbox zurück heute', num(td.wallbox_discharge_energy, 1), 'kWh']);
    }
    return L;
  }
  function renderKpis(box, st) {
    var html = '';
    kpiList(st).forEach(function (k) {
      html += '<div class="ef-kpi"><div class="k">' + k[0] + '</div><div class="v">' + k[1] + (k[2] ? '<small>' + k[2] + '</small>' : '') + '</div>' +
        (k[4] ? '<div class="bar"><i style="width:' + (k[3] != null ? clamp(k[3], 0, 100) : 0) + '%;background:' + k[4] + '"></i></div>' : '') +
        (k[5] ? '<div class="s">' + k[5] + '</div>' : '') + '</div>';
    });
    box.innerHTML = html;
  }

  // ------------------------------------------------------------------ 24-h-Verlauf
  function Chart(box) {
    var cv = h('canvas'), tip = h('div', 'ef-tip');
    box.appendChild(cv); box.appendChild(tip);
    var data = [], geo = null;
    function draw() {
      var dpr = window.devicePixelRatio || 1, w = cv.clientWidth, hh = cv.clientHeight;
      if (!w) return;
      cv.width = w * dpr; cv.height = hh * dpr;
      var c = cv.getContext('2d'); c.setTransform(dpr, 0, 0, dpr, 0, 0); c.clearRect(0, 0, w, hh);
      c.font = '11px -apple-system,Helvetica,Arial,sans-serif';
      if (data.length < 2) {
        c.fillStyle = '#93a0b8'; c.textAlign = 'center';
        c.fillText('Verlaufsdaten werden minütlich gesammelt …', w / 2, hh / 2); geo = null; return;
      }
      var L = 56, Rr = 10, T = 10, B = 22, pw = w - L - Rr, ph = hh - T - B;
      var t1 = serverNow(), t0 = t1 - 86400, lo = 0, hi = 500, i, v;
      data.forEach(function (d) { for (var j = 1; j < 7; j++) if (d[j] != null) { lo = Math.min(lo, d[j]); hi = Math.max(hi, d[j]); } });
      var steps = [100, 200, 500, 1000, 2000, 5000, 10000, 20000], step = 50000;
      for (i = 0; i < steps.length; i++) if ((hi - lo) / steps[i] <= 6) { step = steps[i]; break; }
      lo = Math.floor(lo / step) * step; hi = Math.ceil(hi / step) * step;
      function X(t) { return L + (t - t0) / 86400 * pw; }
      function Y(val) { return T + (hi - val) / (hi - lo) * ph; }
      c.strokeStyle = 'rgba(255,255,255,.06)'; c.fillStyle = '#5f6b82'; c.lineWidth = 1; c.textAlign = 'right';
      for (v = lo; v <= hi + 1; v += step) {
        c.beginPath(); c.moveTo(L, Y(v) + 0.5); c.lineTo(L + pw, Y(v) + 0.5); c.stroke();
        c.fillText(step >= 1000 ? num(v / 1000, 0) + ' kW' : num(v / 1000, 1) + ' kW', L - 6, Y(v) + 4);
      }
      c.strokeStyle = 'rgba(255,255,255,.22)'; c.beginPath(); c.moveTo(L, Y(0) + 0.5); c.lineTo(L + pw, Y(0) + 0.5); c.stroke();
      c.textAlign = 'center';
      var d0 = new Date(t0 * 1000); d0.setMinutes(0, 0, 0);
      for (var tt = d0.getTime() / 1000 + 3600; tt < t1; tt += 3600) {
        var hr = new Date(tt * 1000).getHours();
        if (hr % (pw < 500 ? 6 : 3)) continue;
        c.fillText(pad2(hr) + ':00', X(tt), hh - 6);
      }
      function series(idx, color, fill, dash) {
        c.save(); c.beginPath();
        var started = false, firstX = 0, lastX = 0;
        data.forEach(function (d, j) {
          if (d[idx] == null) { if (started && !fill) { c.stroke(); c.beginPath(); started = false; } return; }
          var x = X(d[0]), y = Y(d[idx]), gap = j > 0 && d[0] - data[j - 1][0] > 300;
          if (!started || gap) { if (started && !fill) { c.stroke(); c.beginPath(); } c.moveTo(x, y); started = true; firstX = firstX || x; }
          else c.lineTo(x, y);
          lastX = x;
        });
        if (fill && started) {
          c.lineTo(lastX, Y(0)); c.lineTo(firstX, Y(0)); c.closePath();
          var g = c.createLinearGradient(0, T, 0, Y(0)); g.addColorStop(0, fill); g.addColorStop(1, 'rgba(0,0,0,0)');
          c.fillStyle = g; c.fill();
        } else if (started) {
          c.strokeStyle = color; c.lineWidth = 1.8;
          if (c.setLineDash) c.setLineDash(dash || []);
          c.stroke();
        }
        c.restore();
      }
      series(2, C.pv, rgba(C.pv, 0.28));
      series(2, C.pv);
      series(4, C.bat, null, [4, 3]);
      series(5, C.wb, null, [2, 3]);
      series(6, C.hp, null, [6, 3]);
      series(3, C.house);
      c.save(); c.beginPath(); c.rect(L, T, pw, Y(0) - T); c.clip(); series(1, C.imp); c.restore();
      c.save(); c.beginPath(); c.rect(L, Y(0), pw, T + ph - Y(0)); c.clip(); series(1, C.exp); c.restore();
      geo = { L: L, pw: pw, t0: t0 };
    }
    function showTip(clientX) {
      if (!geo || !data.length) return;
      var rect = cv.getBoundingClientRect(), x = clientX - rect.left;
      var t = geo.t0 + (x - geo.L) / geo.pw * 86400, best = null, bd = 1e12;
      data.forEach(function (d) { var dd = Math.abs(d[0] - t); if (dd < bd) { bd = dd; best = d; } });
      if (!best || bd > 600) { tip.style.display = 'none'; return; }
      var tm = new Date(best[0] * 1000);
      tip.innerHTML = '<b>' + pad2(tm.getHours()) + ':' + pad2(tm.getMinutes()) + '</b><br>' +
        '<span style="color:' + (best[1] >= 0 ? C.imp : C.exp) + '">Netz ' + fmtW(best[1]) + '</span>' +
        (best[2] != null ? '<br><span style="color:' + C.pv + '">PV ' + fmtW(best[2]) + '</span>' : '') +
        (best[3] != null ? '<br><span style="color:' + C.house + '">Haus ' + fmtW(best[3]) + '</span>' : '') +
        (best[4] != null ? '<br><span style="color:' + C.bat + '">Speicher ' + fmtW(best[4]) + '</span>' : '') +
        (best[5] != null ? '<br><span style="color:' + C.wb + '">Wallbox ' + fmtW(best[5]) + '</span>' : '') +
        (best[6] != null ? '<br><span style="color:' + C.hp + '">Wärmepumpe ' + fmtW(best[6]) + '</span>' : '');
      tip.style.display = 'block';
      tip.style.left = Math.max(0, Math.min(x + 12, rect.width - tip.offsetWidth - 4)) + 'px'; tip.style.top = '8px';
    }
    cv.addEventListener('mousemove', function (e) { showTip(e.clientX); });
    cv.addEventListener('touchstart', function (e) { if (e.touches[0]) showTip(e.touches[0].clientX); });
    cv.addEventListener('mouseleave', function () { tip.style.display = 'none'; });
    window.addEventListener('resize', draw);
    this.set = function (d) { data = d || []; draw(); };
    this.redraw = draw;
  }
  function legendHtml(st) {
    var cfg = st.config || {};
    return '<span><i style="background:' + C.pv + '"></i>PV</span><span><i style="background:' + C.house + '"></i>Haus</span>' +
      '<span><i style="background:' + C.imp + '"></i>Netzbezug</span><span><i style="background:' + C.exp + '"></i>Einspeisung</span>' +
      (cfg.battery && cfg.battery !== 'none' ? '<span><i style="background:' + C.bat + '"></i>Speicher (+ Entladen)</span>' : '') +
      (cfg.wallbox && cfg.wallbox !== 'none' ? '<span><i style="background:' + C.wb + '"></i>Wallbox (+ Laden)</span>' : '') +
      (cfg.heatpump && cfg.heatpump !== 'none' ? '<span><i style="background:' + C.hp + '"></i>Wärmepumpe</span>' : '');
  }

  // ------------------------------------------------------------------ Status (Admin)
  function renderStatus(box, st, stale) {
    var g = st.grid || {}, fl = st.flow || {}, mq = st.mqtt || {}, parts = [];
    var ok = fl.valid && !stale;
    parts.push('<span><span class="ef-dot" style="background:' + (ok ? C.exp : (stale ? C.imp : C.pv)) + '"></span>Netz: <b>' +
      esc(SRC_NAME[g.source] || g.source || '–') + '</b>' + (g.source === 'smashm2' && g.device ? ' · ' + esc(g.device) : '') + '</span>');
    parts.push('<span class="sp"></span>');
    parts.push('<span><span class="ef-dot" style="background:' + (mq.connected ? C.exp : C.imp) + '"></span>MQTT ' +
      (mq.connected ? 'verbunden' : 'getrennt') + (mq.topic ? ' · <b>' + esc(mq.topic) + '/#</b>' : '') +
      (mq.compat ? ' + <b>' + esc(mq.compat) + '/…</b>' : '') + '</span>');
    parts.push('<span>Aktualisiert ' + esc(ago(fl.ts)) + '</span>');
    box.innerHTML = parts.join('');
  }
  function renderWarnings(box, st, stale) {
    var html = '';
    if (stale) html += '<div class="ef-msg err">Der Hintergrunddienst liefert keine Daten. Läuft er? (Einstellungen → Dienst neu starten, Log prüfen)</div>';
    (st.warnings || []).forEach(function (w) { if (WARN[w]) html += '<div class="ef-msg">' + esc(WARN[w]) + '</div>'; });
    if (st.loxone && st.loxone.active && st.loxone.error) html += '<div class="ef-msg">Miniserver: ' + esc(st.loxone.error) + '</div>';
    if (st.mqtt && !st.mqtt.connected && st.mqtt.error) html += '<div class="ef-msg err">MQTT: ' + esc(st.mqtt.error) + '</div>';
    box.innerHTML = html;
  }

  // ------------------------------------------------------------------ Werte & Topics (Admin)
  var UNITS = { power: 'W', 'import': 'W', 'export': 'W', charge: 'W', discharge: 'W', soc: '%', autarky: '%', selfconsumption: '%',
    energy_import: 'kWh', energy_export: 'kWh', pv_energy: 'kWh', house_energy: 'kWh', heatpump_energy: 'kWh',
    wallbox_charge_energy: 'kWh', wallbox_discharge_energy: 'kWh' };
  function renderValues(box, st) {
    var tp = st.topics || {}, keys = Object.keys(tp).sort(), mq = st.mqtt || {};
    var html = '<div class="ef-card"><h3>MQTT-Topics &amp; Loxone-Eingänge</h3>' +
      '<p class="ef-p">Das LoxBerry-MQTT-Gateway leitet die Topics an den Miniserver weiter (welche, steht unter Einstellungen → MQTT). ' +
      'In Loxone Config dafür einen <b>virtuellen Eingang</b> mit der Bezeichnung aus Spalte 2 anlegen.' +
      (mq.compat ? ' Werte unter <code>' + esc(mq.compat) + '/…</code> entsprechen den bisherigen Topics von smashm2 – bestehende Eingänge in Loxone funktionieren unverändert weiter.' : '') + '</p>' +
      '<table class="ef-table"><tr><th>Topic</th><th>Virtueller Eingang</th><th class="num">Wert</th><th>Einheit</th></tr>';
    keys.forEach(function (k) {
      var leaf = k.split('/').pop(), v = tp[k];
      html += '<tr><td><code>' + esc(k) + '</code></td><td><code>' + esc(k.replace(/[\/% ]/g, '_')) + '</code></td><td class="num">' +
        esc(typeof v === 'number' ? num(v, Math.round(v) === v ? 0 : (Math.abs(v) < 100 ? 3 : 1)) : v) + '</td><td>' + esc(UNITS[leaf] || '') + '</td></tr>';
    });
    if (!keys.length) html += '<tr><td colspan="4">Noch nichts veröffentlicht (MQTT getrennt oder keine Netzwerte).</td></tr>';
    html += '</table></div>';
    var fl = st.flow || {};
    html += '<div class="ef-card" style="margin-top:16px"><h3>Momentanwerte</h3><table class="ef-table">' +
      '<tr><td>Netz (+ Bezug / − Einspeisung)</td><td class="num">' + fmtW(fl.grid && fl.grid.power) + '</td></tr>' +
      '<tr><td>Photovoltaik</td><td class="num">' + fmtW(fl.pv) + '</td></tr>' +
      '<tr><td>Speicher (+ Entladen / − Laden)</td><td class="num">' + fmtW(fl.battery) + (fl.soc != null ? ' · ' + fl.soc + ' %' : '') + '</td></tr>' +
      '<tr><td>Wallbox (+ Laden / − Rückspeisen)</td><td class="num">' + fmtW(fl.wallbox) + (fl.wallbox_soc != null ? ' · ' + fl.wallbox_soc + ' %' : '') + '</td></tr>' +
      '<tr><td>Wärmepumpe</td><td class="num">' + fmtW(fl.heatpump) + '</td></tr>' +
      '<tr><td>Haus</td><td class="num">' + fmtW(fl.house) + '</td></tr></table></div>';
    box.innerHTML = html;
  }

  // ------------------------------------------------------------------ Admin-Seiten
  function initAdmin(root, opt) {
    root.className += ' ef-root';
    var status = h('div', 'ef-status'), warn = h('div');
    root.appendChild(status); root.appendChild(warn);
    var flowView = null, kpis = null, chart = null, legend = null, content = null, fc = null;
    if (opt.mode === 'flow') {
      var row = h('div', 'ef-row'); root.appendChild(row);
      fc = h('div', 'ef-card ef-flow ef-main'); fc.appendChild(h('h3', null, 'Energiefluss')); row.appendChild(fc);
      var kc = h('div', 'ef-card ef-sidecard'); kc.appendChild(h('h3', null, 'Kennzahlen')); kpis = h('div', 'ef-kpis'); kc.appendChild(kpis); row.appendChild(kc);
      var cc = h('div', 'ef-card'); cc.style.marginTop = '16px'; cc.appendChild(h('h3', null, 'Verlauf 24 Stunden'));
      var cb = h('div', 'ef-chart'); cc.appendChild(cb); legend = h('div', 'ef-legend'); cc.appendChild(legend);
      root.appendChild(cc);
      chart = new Chart(cb);
    } else {
      content = h('div'); root.appendChild(content);
    }
    var lite = null;
    function poll() {
      getJSON(opt.state, function (st) {
        if (typeof st.age === 'number' && st.ts) clockSkew = new Date().getTime() / 1000 - (st.ts + st.age);
        var stale = !st.ts || (typeof st.age === 'number' ? st.age > 15 : false);
        var colChanged = applyColors(st.visu && st.visu.colors);
        renderStatus(status, st, stale); renderWarnings(warn, st, stale);
        if (fc) {
          if (!flowView) { lite = false; flowView = new FlowView(fc, lite); }
          if (colChanged) { flowView.reset(); pollHistory(); }
          flowView.update(st); renderKpis(kpis, st); legend.innerHTML = legendHtml(st);
        } else if (opt.mode === 'values') renderValues(content, st);
      }, function (e) {
        status.innerHTML = '<span><span class="ef-dot" style="background:' + C.imp + '"></span>Keine Verbindung zum Plugin (' + esc(e) + ')</span>';
      });
    }
    function pollHistory() {
      if (chart && opt.history) getJSON(opt.history, function (d) { chart.set(d); });
    }
    poll(); pollHistory();
    setInterval(poll, opt.interval || 1500);
    setInterval(pollHistory, 60000);
  }

  // ------------------------------------------------------------------ Vollbild / Kiosk (Wand-Tablet)
  var WD = ['So', 'Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa'];
  function inNight(k) {
    if (!k || !k.night) return false;
    function m(s) { var p = String(s).split(':'); return parseInt(p[0], 10) * 60 + parseInt(p[1], 10); }
    var d = new Date(), now = d.getHours() * 60 + d.getMinutes(), a = m(k.night_from), b = m(k.night_to);
    if (isNaN(a) || isNaN(b) || a === b) return false;
    return a < b ? (now >= a && now < b) : (now >= a || now < b);
  }
  function initKiosk(root, opt) {
    root.className += ' ef-root ef-kiosk';
    // Vom Home-Bildschirm gestartet (iOS): die Statusleiste liegt über der Seite
    if (window.navigator.standalone) root.style.paddingTop = '24px';
    var top = h('div', 'ef-ktop'), clock = h('span', 'ef-clock'), date = h('span', 'ef-date'), msg = h('span', 'ef-kmsg'), dot = h('span', 'ef-dot');
    top.appendChild(clock); top.appendChild(date); top.appendChild(h('span', 'sp')); top.appendChild(msg); top.appendChild(dot);
    var main = h('div', 'ef-kmain'), fc = h('div', 'ef-kflow ef-flow'), side = h('div', 'ef-kside');
    main.appendChild(fc); main.appendChild(side);
    root.appendChild(top); root.appendChild(main);
    var night = h('div', 'ef-night'); document.body.appendChild(night);
    var flowView = null, liteMode = null, kioskCfg = null, wakeUntil = 0, lastOk = 0, lastSide = '';
    night.addEventListener('click', function () { wakeUntil = new Date().getTime() + 60000; tickClock(); });
    night.addEventListener('touchstart', function (e) { e.preventDefault(); wakeUntil = new Date().getTime() + 60000; tickClock(); });

    function tickClock() {
      var d = new Date();
      clock.textContent = pad2(d.getHours()) + ':' + pad2(d.getMinutes());
      date.textContent = WD[d.getDay()] + '. ' + pad2(d.getDate()) + '.' + pad2(d.getMonth() + 1) + '.';
      // Abdunkeln: Signal von Loxone/MQTT hat Vorrang (1 = dunkel, 0 = hell), ohne Signal gilt der Zeitplan
      var dark = !!kioskCfg && (kioskCfg.dim === 1 || (kioskCfg.dim == null && inNight(kioskCfg)));
      if (dark && d.getTime() > wakeUntil) {
        night.className = 'ef-night on';
        night.style.opacity = String(1 - clamp(kioskCfg.night_level, 0, 100) / 100);
      } else {
        night.className = 'ef-night';
        night.style.opacity = '0';
      }
      var offline = !lastOk || d.getTime() - lastOk > 20000;
      dot.style.background = offline ? C.imp : C.exp;
      msg.textContent = offline ? (lastOk ? 'Verbindung zum LoxBerry unterbrochen' : 'Verbinde …') : '';
    }
    function sideHtml(st) {
      var html = '';
      kpiList(st).slice(0, 6).forEach(function (k) {
        html += '<div class="ef-kk"><div class="k">' + k[0] + '</div><div class="v">' + k[1] + (k[2] ? '<small>' + k[2] + '</small>' : '') + '</div>' +
          (k[4] ? '<div class="bar"><i style="width:' + (k[3] != null ? clamp(k[3], 0, 100) : 0) + '%;background:' + k[4] + '"></i></div>' : '') + '</div>';
      });
      return html;
    }
    function poll() {
      getJSON(opt.state, function (st) {
        lastOk = new Date().getTime();
        if (typeof st.age === 'number' && st.ts) clockSkew = new Date().getTime() / 1000 - (st.ts + st.age);
        kioskCfg = (st.visu && st.visu.kiosk) || {};
        var lite = opt.lite != null ? !!opt.lite : (kioskCfg.lite === 'on' || (kioskCfg.lite !== 'off' && oldDevice()));
        var colChanged = applyColors(st.visu && st.visu.colors);
        if (!flowView || lite !== liteMode) {
          liteMode = lite;
          root.className = root.className.replace(/ ef-lite/g, '') + (lite ? ' ef-lite' : '');
          fc.innerHTML = ''; flowView = new FlowView(fc, lite);
        } else if (colChanged) flowView.reset();
        flowView.update(st);
        var sh = sideHtml(st);
        if (sh !== lastSide) { side.innerHTML = sh; lastSide = sh; }
        tickClock();
      }, function () { tickClock(); });
    }
    // Gegen Nachbilder: die Anzeige wandert alle 3 Minuten unmerklich um wenige Pixel
    var SHIFT = [[0, 0], [4, 2], [-3, 4], [2, -4], [-4, -2], [3, 3], [-2, -4], [4, -1]], shiftIdx = 0;
    function shift() {
      var on = !kioskCfg || kioskCfg.shift !== false, p = on ? SHIFT[shiftIdx = (shiftIdx + 1) % SHIFT.length] : [0, 0];
      var t = 'translate(' + p[0] + 'px,' + p[1] + 'px)';
      root.style.webkitTransform = t; root.style.transform = t;
    }
    tickClock(); poll();
    setInterval(poll, opt.interval || 2000);
    setInterval(tickClock, 5000);
    setInterval(shift, 180000);
    // Alte Browser laufen über Wochen stabiler, wenn die Seite gelegentlich neu geladen wird
    setTimeout(function () { location.reload(); }, 6 * 3600 * 1000);
  }

  function init(opt) {
    var root = document.getElementById(opt.root || 'ef-app');
    if (!root) return;
    if (opt.kiosk) initKiosk(root, opt); else initAdmin(root, opt);
  }
  window.ENERGYFLOW = { init: init };
})();
