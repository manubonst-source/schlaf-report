// Schlafziel und Standard-Weckzeiten kommen mit den Daten aus dem Apps Script (siehe runtime.js).
// Die Export-App schreibt während der Nacht jede Stunde eine neue Zeile für denselben Schlaf
// (gleiche Startzeit, längere Endzeit). Pro Startzeit zählt nur die Zeile mit der spätesten Endzeit.
// Danach fallen Einträge weg, die keine Nacht sind (Uhr nicht getragen oder Schlaf am Tag).
dash.calc('sitzungen', {
  inputs: ['schlaf'],
  fn: (schlaf) => {
    const best = new Map();
    for (const r of schlaf) {
      if (!r.einschlafen || !r.aufwachen) continue;
      const cur = best.get(r.einschlafen);
      if (!cur || r.aufwachen > cur.aufwachen) best.set(r.einschlafen, r);
    }
    const amTag = (r) => r.einschlafen.slice(0, 10) === r.aufwachen.slice(0, 10) && r.einschlafen.slice(11, 16) >= '10:00';
    const nichtGetragen = (r) => r.ruhepuls == null && !r.tief_min && !r.rem_min;
    return [...best.values()].filter((r) => !amTag(r) && !nichtGetragen(r)).map((r) => ({ ...r, datum: r.aufwachen.slice(0, 10) })).sort((a, b) => d3.ascending(a.einschlafen, b.einschlafen));
  },
});

// Eine Zeile pro Nacht (mehrere Schlafabschnitte am selben Morgen werden zusammengezählt).
dash.calc('naechte', {
  inputs: ['sitzungen'],
  fn: (schlaf) => {
    const ziel = window.SD_ZIEL_MIN;
    const fmt = (m) => { const x = Math.round(m); return String(Math.floor(x / 60)).padStart(2, '0') + ':' + String(x % 60).padStart(2, '0'); };
    const hm = (s) => (s ? s.slice(11, 16) : null);
    const out = [];
    for (const [datum, rs] of d3.group(schlaf, (r) => r.datum)) {
      const sum = (k) => d3.sum(rs, (r) => r[k] || 0);
      const dauer = sum('leicht_min') + sum('tief_min') + sum('rem_min');
      const p = rs.find((r) => r.ruhepuls != null);
      out.push({
        datum,
        bettzeit: hm(d3.min(rs, (r) => r.einschlafen)),
        aufwachzeit: hm(d3.max(rs, (r) => r.aufwachen)),
        schlaf_min: dauer,
        schlaf: fmt(dauer),
        tief_min: sum('tief_min'),
        rem_min: sum('rem_min'),
        leicht_min: sum('leicht_min'),
        wach_min: sum('wach_min'),
        tief: fmt(sum('tief_min')), rem: fmt(sum('rem_min')), leicht: fmt(sum('leicht_min')), wach: fmt(sum('wach_min')),
        ruhepuls: p ? p.ruhepuls : null,
        ziel: dauer >= ziel ? 'ja' : 'nein',
      });
    }
    return out.sort((a, b) => d3.ascending(a.datum, b.datum));
  },
});

// Alle Tage seit der ersten Nacht, auch die ohne Schlafdaten. Der heutige Tag kommt dazu,
// sobald seine Nacht da ist, spätestens um 10 Uhr. Fehlt sie dann, bleibt der Tag leer.
dash.calc('tage', {
  inputs: ['naechte'],
  fn: (naechte) => {
    if (!naechte.length) return [];
    const p = {};
    for (const { type, value } of new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Zurich', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23' }).formatToParts(new Date())) p[type] = value;
    const plus = (d, n) => new Date(Date.parse(d + 'T00:00:00Z') + n * 86400000).toISOString().slice(0, 10);
    const heute = `${p.year}-${p.month}-${p.day}`;
    const mit = new Set(naechte.map((r) => r.datum));
    const letzte = naechte[naechte.length - 1].datum;
    const bis = d3.max([letzte, Number(p.hour) >= 10 ? heute : plus(heute, -1)]);
    const out = [];
    for (let d = naechte[0].datum; d <= bis; d = plus(d, 1)) out.push({ datum: d, daten: mit.has(d) ? 'ja' : 'nein' });
    return out;
  },
});

// Einschlafdauer pro Nacht: von „Licht aus“ bis zum Einschlafen laut Uhr.
dash.calc('einschlaf', {
  inputs: ['sitzungen', 'lichtaus'],
  fn: (schlaf, lichtaus) => {
    const zone = 'Europe/Zurich';
    const local = (iso) => {
      const p = {};
      for (const { type, value } of new Intl.DateTimeFormat('en-GB', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(iso))) p[type] = value;
      return { date: `${p.year}-${p.month}-${p.day}`, hm: `${p.hour}:${p.minute}`, h: Number(p.hour) };
    };
    const addDay = (d) => new Date(Date.parse(d + 'T00:00:00Z') + 86400000).toISOString().slice(0, 10);
    const naive = (s) => Date.parse(s.replace(' ', 'T') + 'Z');
    const fmt = (e) => String(Math.floor(e / 60)).padStart(2, '0') + ':' + String(e % 60).padStart(2, '0');
    const press = [];
    for (const r of lichtaus) {
      if (!r.zeit || isNaN(Date.parse(r.zeit)) || r.art === 'an') continue;
      const l = local(r.zeit);
      press.push({ key: l.h >= 12 ? addDay(l.date) : l.date, at: naive(l.date + ' ' + l.hm + ':00'), hm: l.hm });
    }
    const out = [];
    const starts = d3.rollup(schlaf.filter((r) => r.einschlafen), (rs) => d3.min(rs, (r) => r.einschlafen), (r) => r.datum);
    // Für jede Nacht: der letzte „Licht aus“ höchstens 3 Stunden vor dem Einschlafen (spätere Drücke, z. B. am Morgen, zählen nicht)
    for (const [datum, start] of starts) {
      const s0 = naive(start);
      const p = press.filter((q) => q.at <= s0 + 5 * 60000 && q.at >= s0 - 180 * 60000).sort((x, y) => x.at - y.at).pop();
      if (!p) continue;
      const e = Math.max(0, Math.round((s0 - p.at) / 60000));
      out.push({ datum, licht_aus: p.hm, einschlafen: start.slice(11, 16), einschlaf_min: e, einschlaf: fmt(e) });
    }
    // Nächte, für die die Uhr noch keine Daten geliefert hat
    const lastNight = d3.max([...starts.keys()]) || '';
    for (const [datum, ps] of d3.group(press.filter((q) => q.key > lastNight), (q) => q.key)) {
      const p = ps.sort((x, y) => x.at - y.at).pop();
      out.push({ datum, licht_aus: p.hm, einschlafen: null, einschlaf_min: null, einschlaf: null });
    }
    return out.sort((a, b) => d3.ascending(a.datum, b.datum));
  },
});

// Durchschnittliche Einschlafdauer der letzten 7 gemessenen Nächte (Startwert 15 min).
dash.calc('latenz', {
  inputs: ['einschlaf'],
  fn: (einschlaf) => {
    const ok = einschlaf.filter((r) => r.einschlaf_min != null).slice(-7);
    const n = ok.length;
    return [{ einschlaf_min: n ? Math.round(d3.mean(ok, (r) => r.einschlaf_min)) : 15, naechte: n, latenz_quelle: n ? 'Schnitt aus ' + n + (n === 1 ? ' Nacht' : ' Nächten') : 'Startwert, noch keine Messung' }];
  },
});

// Plan für die nächste Nacht: Wochentags-Standard oder einmalige Weckzeit, minus Schlafziel, minus Einschlafdauer.
dash.calc('plan', {
  inputs: ['weckzeit', 'latenz'],
  fn: (weckzeit, latenz) => {
    const zone = 'Europe/Zurich';
    const ziel = window.SD_ZIEL_MIN;
    const p = {};
    for (const { type, value } of new Intl.DateTimeFormat('en-GB', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23' }).formatToParts(new Date())) p[type] = value;
    let datum = `${p.year}-${p.month}-${p.day}`;
    if (Number(p.hour) >= 10) datum = new Date(Date.parse(datum + 'T00:00:00Z') + 86400000).toISOString().slice(0, 10);
    const d = new Date(datum + 'T00:00:00Z');
    const tag = ['So', 'Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa'][d.getUTCDay()] + ', ' + datum.slice(8, 10) + '.' + datum.slice(5, 7) + '.';
    const w0 = weckzeit[0] || {};
    const eigene = w0.fuer === datum && /^\d{2}:\d{2}$/.test(w0.weckzeit || '');
    const w = eigene ? w0.weckzeit : window.SD_STANDARD[d.getUTCDay()];
    const lat = latenz[0] ? latenz[0].einschlaf_min : 15;
    const t = (x) => { const y = ((Math.round(x) % 1440) + 1440) % 1440; return String(Math.floor(y / 60)).padStart(2, '0') + ':' + String(y % 60).padStart(2, '0'); };
    const wm = Number(w.slice(0, 2)) * 60 + Number(w.slice(3, 5));
    return [{
      datum, tag, weckzeit: w, quelle: eigene ? 'einmalig geändert' : 'Standard',
      einschlafen: t(wm - ziel), lichtaus: t(wm - ziel - lat), routine: t(wm - ziel - lat - 30),
      einschlaf_min: lat, latenz_quelle: latenz[0] ? latenz[0].latenz_quelle : 'Startwert',
    }];
  },
});

// Eigener Schlafwert (0–100) pro Nacht
dash.calc('schlafwert', {
  inputs: ['naechte', 'einschlaf'],
  fn: (naechte, einschlaf) => {
    const ziel = window.SD_ZIEL_MIN;
    const cl = (x) => Math.max(0, Math.min(1, x));
    const toM = (t) => { const [h, m] = t.split(':').map(Number); const x = h * 60 + m; return x < 720 ? x + 1440 : x; };
    // Aufgewacht wird immer am Morgen danach, auch wenn es nach 12 Uhr ist
    const aufM = (t) => { const [h, m] = t.split(':').map(Number); return h * 60 + m + 1440; };
    return naechte.map((r, i) => {
      const total = r.schlaf_min || 0;
      if (!total) return { datum: r.datum, wert: null };
      const p_dauer = 80 * cl(1 - (ziel - total) / 270);
      const p_erholung = 4 * cl(r.tief_min / total / 0.20) + 4 * cl(r.rem_min / total / 0.23);
      const e = einschlaf.find((x) => x.datum === r.datum && x.einschlaf_min != null);
      const lat = e ? e.einschlaf_min : null;
      const eff = total / (total + (r.wach_min || 0) + (lat || 0));
      const p_effizienz = 3 * cl((eff - 0.75) / 0.20);
      const p_einschlaf = lat == null ? 1.5 : lat < 5 ? 2.1 : lat <= 15 ? 3 : 3 * cl((45 - lat) / 30);
      const prev = naechte.slice(Math.max(0, i - 7), i).filter((q) => q.bettzeit && q.aufwachzeit);
      let p_konstanz = 3;
      if (prev.length && r.bettzeit && r.aufwachzeit) {
        const dev = (Math.abs(toM(r.bettzeit) - d3.mean(prev, (q) => toM(q.bettzeit))) + Math.abs(aufM(r.aufwachzeit) - d3.mean(prev, (q) => aufM(q.aufwachzeit)))) / 2;
        p_konstanz = 6 * cl((90 - dev) / 75);
      }
      const sum = p_dauer + p_erholung + p_effizienz + p_einschlaf + p_konstanz;
      const r1 = (x) => Math.round(x * 10) / 10;
      return { datum: r.datum, wert: Math.floor(sum + 1e-9), p_dauer: r1(p_dauer), p_erholung: r1(p_erholung), p_effizienz: r1(p_effizienz), p_einschlaf: r1(p_einschlaf), p_konstanz: r1(p_konstanz) };
    });
  },
});

// Letzte Nacht: eigener Wert und Zepp-Score
dash.calc('wertkennzahl', {
  inputs: ['schlafwert', 'zepp', 'tage'],
  fn: (schlafwert, zepp, tage) => {
    if (!tage.length) return [];
    const wahl = dash.params().nacht || '';
    const datum = (tage.find((r) => r.datum === wahl) || tage[tage.length - 1]).datum;
    const last = schlafwert.find((r) => r.datum === datum);
    if (!last) return [{ datum, wert: '—', zepp: '—' }];
    const z = zepp.find((x) => x.datum === last.datum);
    return [{ datum: last.datum, wert: last.wert == null ? '—' : String(last.wert), zepp: z && z.score != null ? String(z.score) : 'offen' }];
  },
});

// Zeiträume für die Ringe: letzte Nacht, Schnitt der letzten 7 und 30 Nächte.
dash.calc('zeitraum', {
  inputs: ['naechte', 'schlafwert', 'einschlaf', 'tage'],
  fn: (alle, schlafwert, einschlaf, alleTage) => {
    if (!alle.length) return [];
    const wahl = dash.params().nacht || '';
    const datum = (alleTage.find((r) => r.datum === wahl) || alleTage[alleTage.length - 1]).datum;
    const naechte = alle.filter((r) => r.datum <= datum);
    const nacht_label = new Intl.DateTimeFormat('de-CH', { timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'short' }).format(new Date(datum + 'T00:00:00Z'));
    const ziel = window.SD_ZIEL_MIN;
    const fmt = (m) => { const x = Math.round(m); return String(Math.floor(x / 60)).padStart(2, '0') + ':' + String(x % 60).padStart(2, '0'); };
    const toM = (t) => { const [h, m] = t.split(':').map(Number); const x = h * 60 + m; return x < 720 ? x + 1440 : x; };
    const toT = (x) => { const y = Math.round(x) % 1440; return String(Math.floor(y / 60)).padStart(2, '0') + ':' + String(y % 60).padStart(2, '0'); };
    const aufM = (t) => { const [h, m] = t.split(':').map(Number); return h * 60 + m + 1440; };
    return [1, 7, 30].map((n) => {
      const w = n === 1 ? naechte.filter((r) => r.datum === datum) : naechte.slice(-n);
      if (!w.length) return { n, datum, nacht_label, naechte: 0 };
      const tage = new Set(w.map((r) => r.datum));
      const schlaf = d3.sum(w, (r) => r.schlaf_min);
      const werte = schlafwert.filter((r) => tage.has(r.datum) && r.wert != null).map((r) => r.wert);
      const lat = einschlaf.filter((r) => tage.has(r.datum) && r.einschlaf_min != null).map((r) => r.einschlaf_min);
      const bett = w.filter((r) => r.bettzeit).map((r) => toM(r.bettzeit));
      const auf = w.filter((r) => r.aufwachzeit).map((r) => aufM(r.aufwachzeit));
      const puls = w.filter((r) => r.ruhepuls != null).map((r) => r.ruhepuls);
      const dauer = d3.mean(w, (r) => r.schlaf_min);
      const fehlt = Math.round(ziel - dauer);
      return {
        n, datum, nacht_label, naechte: w.length,
        wert: werte.length ? Math.round(d3.mean(werte)) : null,
        dauer: fmt(dauer), dauer_min: Math.round(dauer), dauer_pct: Math.round(dauer / ziel * 100),
        tief_min: Math.round(d3.mean(w, (r) => r.tief_min)), tief_pct: schlaf ? Math.round(d3.sum(w, (r) => r.tief_min) / schlaf * 100) : 0,
        rem_min: Math.round(d3.mean(w, (r) => r.rem_min)), rem_pct: schlaf ? Math.round(d3.sum(w, (r) => r.rem_min) / schlaf * 100) : 0,
        leicht_min: Math.round(d3.mean(w, (r) => r.leicht_min)), wach_min: Math.round(d3.mean(w, (r) => r.wach_min || 0)),
        bett: bett.length ? toT(d3.mean(bett)) : null, auf: auf.length ? toT(d3.mean(auf)) : null,
        puls: puls.length ? Math.round(d3.mean(puls)) : null,
        latenz: lat.length ? Math.round(d3.mean(lat)) : null,
        ziel_n: w.filter((r) => r.ziel === 'ja').length,
        ziel_text: fehlt <= 0 ? 'erreicht' : fmt(fehlt) + ' fehlen',
        ...Object.fromEntries(['p_dauer', 'p_erholung', 'p_effizienz', 'p_einschlaf', 'p_konstanz'].map((k) => { const v = schlafwert.filter((q) => tage.has(q.datum) && q[k] != null).map((q) => q[k]); return [k, v.length ? Math.round(d3.mean(v) * 10) / 10 : null]; })),
      };
    });
  },
});

// Minuten als Stunden:Minuten, z. B. 90 -> 01:30
window.SD_HM = (m) => { const x = Math.round(m); return String(Math.floor(x / 60)).padStart(2, '0') + ':' + String(x % 60).padStart(2, '0'); };
// Ringziele: Anteil, bei dem der Ring voll ist
window.SD_RING_MAX = { wert: 100, dauer_pct: 100, tief_pct: 20, rem_pct: 23 };
window.SD_RING_COL = { wert: '#C96442', dauer_pct: '#C96442', tief_pct: '#2B2A27', rem_pct: '#D9A272' };
const SD_ROW = (n) => { const z = dash.data('zeitraum'); return z.status === 'ok' && z.data ? z.data.find((r) => r.n === n) : null; };
const SD_FMT = {
  tief_min: (v) => window.SD_HM(v), rem_min: (v) => window.SD_HM(v), leicht_min: (v) => window.SD_HM(v), wach_min: (v) => window.SD_HM(v),
  latenz: (v) => window.SD_HM(v), dauer_pct: (v) => v + '%', tief_pct: (v) => v + '%', rem_pct: (v) => v + '%',
};
// Zahl in einem Ring oder einer Karte
window.SD_Z = (name, n, field) => dash.draw(name, (el) => {
  const z = dash.data('zeitraum');
  if (z.status !== 'loading') el.classList.remove('dash-skeleton');
  const r = SD_ROW(n);
  const v = r ? r[field] : null;
  el.textContent = v == null ? (field === 'latenz' && r && r.naechte ? 'noch offen' : '—') : (SD_FMT[field] ? SD_FMT[field](v) : String(v));
});
// Der Ring selbst (SVG-Bogen)
window.SD_RING = (name, n, field, width) => dash.draw(name, (el) => {
  const r = SD_ROW(n);
  const v = r && r[field] != null ? r[field] : 0;
  const f = Math.max(0, Math.min(1, v / window.SD_RING_MAX[field]));
  const R = 50 - width / 2, C = 2 * Math.PI * R;
  const svg = d3.create('svg').attr('viewBox', '0 0 100 100').attr('role', 'img').attr('aria-label', field + ': ' + v);
  svg.append('circle').attr('cx', 50).attr('cy', 50).attr('r', R).style('fill', 'none').style('stroke', '#F1E4D6').style('stroke-width', width);
  if (f > 0) svg.append('circle').attr('cx', 50).attr('cy', 50).attr('r', R).attr('transform', 'rotate(-90 50 50)')
    .style('fill', 'none').style('stroke', window.SD_RING_COL[field]).style('stroke-width', width).style('stroke-linecap', 'round')
    .style('stroke-dasharray', `${C * f} ${C}`);
  el.replaceChildren(svg.node());
});
[1, 7, 30].forEach((n) => {
  window.SD_RING(`ring-h${n}-wert`, n, 'wert', 9);
  window.SD_Z(`h${n}-wert`, n, 'wert');
  [['dauer', 'dauer'], ['tief', 'tief_min'], ['rem', 'rem_min']].forEach(([k, sub]) => {
    window.SD_RING(`ring-h${n}-${k}`, n, k + '_pct', 11);
    window.SD_Z(`h${n}-${k}-pct`, n, k + '_pct');
    window.SD_Z(`h${n}-${k}-v`, n, sub);
  });
  ['bett', 'auf', 'puls', 'latenz', 'ziel_n'].forEach((f) => window.SD_Z(`h${n}-${f === 'ziel_n' ? 'zieln' : f}`, n, f));
  window.SD_Z(`h${n}-n`, n, 'naechte');
  window.SD_Z(`h${n}-n2`, n, 'naechte');
});
window.SD_Z('h1-ziel', 1, 'ziel_text');
window.SD_Z('nacht-label', 1, 'nacht_label');
window.SD_Z('nacht-label2', 1, 'nacht_label');
// Tageswechsler: alle Tage der Reihe nach (auch leere), gewählter Tag als Filter „nacht“ (leer = letzter)
window.SD_NIGHTS = () => { const d = dash.data('tage'); return d.status === 'ok' && d.data ? d.data.map((r) => r.datum) : []; };
window.SD_NIGHT_IDX = () => { const l = window.SD_NIGHTS(); const i = l.indexOf(dash.params().nacht || ''); return i >= 0 ? i : l.length - 1; };
window.SD_GO_NIGHT = (datum) => { const l = window.SD_NIGHTS(); dash.setParams({ nacht: datum === l[l.length - 1] ? null : datum }); };
document.querySelectorAll('#nacht-zurueck').forEach((b) => b.addEventListener('click', () => { const i = window.SD_NIGHT_IDX(); const l = window.SD_NIGHTS(); if (i > 0) window.SD_GO_NIGHT(l[i - 1]); }));
document.querySelectorAll('#nacht-vor').forEach((b) => b.addEventListener('click', () => { const i = window.SD_NIGHT_IDX(); const l = window.SD_NIGHTS(); if (i < l.length - 1) window.SD_GO_NIGHT(l[i + 1]); }));
dash.onData(() => {
  const l = window.SD_NIGHTS(), i = window.SD_NIGHT_IDX();
  document.querySelectorAll('#nacht-zurueck').forEach((b) => { b.disabled = i <= 0; });
  document.querySelectorAll('#nacht-vor').forEach((b) => { b.disabled = i >= l.length - 1; });
  const z = SD_ROW(1), leer = !!(z && z.naechte === 0);
  const laedt = !!dash.data('schlaf').refreshing;
  const heute = leer && z.datum === new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Zurich' }).format(new Date());
  document.querySelectorAll('#daten-laden').forEach((el) => { el.hidden = !(leer && laedt); });
  document.querySelectorAll('#noch-keine-daten').forEach((el) => { el.hidden = !(heute && !laedt); });
  document.querySelectorAll('#keine-daten').forEach((el) => { el.hidden = !(leer && !laedt && !heute); });
});
// Eine offen gelassene Seite lädt nicht von selbst nach. Darum: neu laden, sobald die Seite wieder
// sichtbar wird oder wieder Internet hat (höchstens einmal pro Minute), und alle 5 Minuten, solange sie sichtbar ist.
let SD_GELADEN = Date.now();
const SD_NACHLADEN = (minuten) => {
  if (document.hidden || Date.now() - SD_GELADEN < minuten * 60000) return;
  SD_GELADEN = Date.now();
  dash.refresh('schlaf');
};
document.addEventListener('visibilitychange', () => SD_NACHLADEN(1));
window.addEventListener('pageshow', () => SD_NACHLADEN(1));
window.addEventListener('focus', () => SD_NACHLADEN(1));
window.addEventListener('online', () => SD_NACHLADEN(1));
setInterval(() => SD_NACHLADEN(5), 30000);
// Kommt ein neuer Tag dazu, während noch eine ältere Nacht gewählt ist, springt die Ansicht zum neuen.
let SD_LETZTER_TAG = null;
dash.onData(() => {
  const l = window.SD_NIGHTS(), neu = l[l.length - 1];
  if (!neu || neu === SD_LETZTER_TAG) return;
  const vorher = SD_LETZTER_TAG;
  SD_LETZTER_TAG = neu;
  if (vorher && neu > vorher && dash.params().nacht) dash.setParams({ nacht: null });
});
// Kalender: alle Tage von der ersten Nacht bis heute
dash.draw('nacht-datum', (el) => {
  const l = window.SD_NIGHTS();
  if (!l.length) return;
  el.min = l[0];
  el.max = l[l.length - 1];
  el.value = l[window.SD_NIGHT_IDX()];
  el.onchange = () => {
    if (!el.value || !el.validity.valid) return;
    const pick = l.filter((d) => d <= el.value).pop() || l[0];
    window.SD_GO_NIGHT(pick);
  };
});
// Aufschlüsselung des Schlafwerts: Punkte und Balken je Teil
window.SD_TEILE = { p_dauer: 80, p_erholung: 8, p_effizienz: 3, p_einschlaf: 3, p_konstanz: 6 };
[1, 7, 30].forEach((n) => Object.keys(window.SD_TEILE).forEach((k) => {
  window.SD_Z(`h${n}-${k}`, n, k);
  dash.draw(`h${n}-${k}-bar`, (el) => {
    const r = SD_ROW(n);
    const v = r && r[k] != null ? r[k] : 0;
    el.style.width = Math.round(100 * Math.max(0, Math.min(1, v / window.SD_TEILE[k]))) + '%';
  });
}));
[7, 30].forEach((n) => ['dauer', 'wert', 'bett'].forEach((f) => window.SD_Z(`w${n}-${f}`, n, f)));
[7, 30].forEach((n) => { window.SD_Z(`w${n}-zieln`, n, 'ziel_n'); window.SD_Z(`w${n}-n`, n, 'naechte'); });
[['ph-tief', 'tief_min'], ['ph-rem', 'rem_min'], ['ph-leicht', 'leicht_min'], ['ph-wach', 'wach_min']].forEach(([nm, f]) => window.SD_Z(nm, 1, f));

// Zepp-Score letzte Nacht
dash.draw('k-zepp', (el) => {
  const d = dash.data('wertkennzahl');
  if (d.status !== 'loading') el.classList.remove('dash-skeleton');
  el.textContent = d.status === 'ok' && d.data && d.data.length ? d.data[0].zepp : '—';
});

// Heutiges Datum oben
dash.draw('heute-datum', (el) => {
  el.textContent = new Intl.DateTimeFormat('de-CH', { timeZone: 'Europe/Zurich', weekday: 'short', day: 'numeric', month: 'long' }).format(new Date());
});

// Plan-Felder
['p-tag:tag', 'p-weck:weckzeit', 'p-weck2:weckzeit', 'p-weck3:weckzeit', 'p-quelle:quelle', 'p-routine:routine', 'p-lichtaus:lichtaus', 'p-lichtaus2:lichtaus', 'p-einschlafen:einschlafen', 'p-latenz:einschlaf_min', 'p-latenz-quelle:latenz_quelle'].forEach((s) => {
  const [name, field] = s.split(':');
  dash.draw(name, (el) => {
    const p = dash.data('plan');
    if (p.status !== 'loading') el.classList.remove('dash-skeleton');
    let v = p.status === 'ok' && p.data && p.data.length ? String(p.data[0][field]) : '—';
    if (field === 'einschlaf_min' && v !== '—') v = window.SD_HM(Number(v));
    if (field === 'quelle' && v !== '—') v = v === 'Standard' ? 'Standard-Weckzeit' : 'Einmalig geändert';
    el.textContent = v;
  });
});

// Countdown bis „Licht aus“ (läuft mit der Uhr)
dash.draw('p-countdown', {
  mount: (el) => {
    const tick = () => {
      const p = dash.data('plan');
      if (p.status !== 'ok' || !p.data || !p.data.length) { el.textContent = '—'; return; }
      const r = p.data[0];
      const off = new Intl.DateTimeFormat('en-US', { timeZone: 'Europe/Zurich', timeZoneName: 'shortOffset' }).formatToParts(new Date(r.datum + 'T12:00:00Z')).find((x) => x.type === 'timeZoneName').value;
      const m = off.match(/GMT([+-]\d+)?(?::(\d+))?/);
      const offMin = m && m[1] ? Number(m[1]) * 60 + Math.sign(Number(m[1])) * Number(m[2] || 0) : 0;
      const wake = Date.parse(r.datum + 'T' + r.weckzeit + ':00Z') - offMin * 60000;
      const ziel = wake - (window.SD_ZIEL_MIN + r.einschlaf_min) * 60000;
      const diff = Math.round((ziel - Date.now()) / 60000);
      if (diff > 0) el.textContent = 'noch ' + window.SD_HM(diff);
      else if (diff > -180) el.textContent = 'Zeit fürs Licht aus';
      else el.textContent = 'Plan für die nächste Nacht';
    };
    tick();
    return { tick, t: setInterval(tick, 30000) };
  },
  update: (el, made) => made.tick(),
  unmount: (el, made) => clearInterval(made.t),
});

// Zuletzt gedrückt „Licht aus“
// Alle Drücke, sortiert
window.SD_LICHT_ROWS = () => {
  const l = dash.data('lichtaus');
  const rows = (l.status === 'ok' && l.data ? l.data : []).filter((r) => r.zeit && !isNaN(Date.parse(r.zeit)));
  return rows.sort((a, b) => d3.ascending(a.zeit, b.zeit));
};
// Nächste Weckzeit nach einem Druck: Standard pro Wochentag oder die einmalig gespeicherte
window.SD_WAKE_FOR = (iso) => {
  const zone = 'Europe/Zurich';
  const p = {};
  for (const { type, value } of new Intl.DateTimeFormat('en-GB', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(iso))) p[type] = value;
  const next = (d) => new Date(Date.parse(d + 'T00:00:00Z') + 86400000).toISOString().slice(0, 10);
  const heute = `${p.year}-${p.month}-${p.day}`;
  const w = dash.data('weckzeit'), w0 = w.status === 'ok' && w.data && w.data[0] ? w.data[0] : {};
  const wecker = (datum) => {
    const zeit = w0.fuer === datum && /^\d{2}:\d{2}$/.test(w0.weckzeit || '') ? w0.weckzeit : window.SD_STANDARD[new Date(datum + 'T00:00:00Z').getUTCDay()];
    const off = new Intl.DateTimeFormat('en-US', { timeZone: zone, timeZoneName: 'shortOffset' }).formatToParts(new Date(datum + 'T12:00:00Z')).find((x) => x.type === 'timeZoneName').value;
    const m = off.match(/GMT([+-]\d+)?/);
    return Date.parse(datum + 'T' + zeit + ':00Z') - (m && m[1] ? Number(m[1]) : 0) * 3600000;
  };
  // Der nächste Wecker nach dem Druck: heute, falls er noch kommt, sonst morgen
  const heuteWecker = wecker(heute);
  return heuteWecker > Date.parse(iso) ? heuteWecker : wecker(next(heute));
};
// Zustand: „aus“, wenn der letzte Druck „Licht aus“ war und der Wecker danach noch nicht geklingelt hat
window.SD_LICHT_STATE = () => {
  const rows = window.SD_LICHT_ROWS();
  const last = rows[rows.length - 1];
  return last && last.art !== 'an' && Date.now() < window.SD_WAKE_FOR(last.zeit) ? 'aus' : 'an';
};
// Jede halbe Minute prüfen, ob der Wecker schon geklingelt hat
setInterval(() => window.SD_LICHT_UI(), 30000);
window.SD_LICHT_UI = () => {
  const aus = window.SD_LICHT_STATE() === 'aus';
  document.querySelectorAll('#licht-tag').forEach((el) => { el.hidden = aus; });
  document.querySelectorAll('#licht-nacht').forEach((el) => { el.hidden = !aus; });
  document.querySelectorAll('#licht-aus').forEach((el) => el.classList.toggle('sd-nacht', aus));
};
dash.onData(() => window.SD_LICHT_UI());
const SD_LAST_AUS = () => window.SD_LICHT_ROWS().filter((r) => r.art !== 'an').map((r) => r.zeit).pop();
dash.draw('l-zuletzt', (el) => {
  const l = dash.data('lichtaus');
  if (l.status !== 'loading') el.classList.remove('dash-skeleton');
  const z = SD_LAST_AUS();
  el.textContent = z ? new Intl.DateTimeFormat('de-CH', { timeZone: 'Europe/Zurich', weekday: 'short', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }).format(new Date(z)) : 'noch nie';
});
dash.draw('l-zeit', (el) => {
  const z = SD_LAST_AUS();
  el.textContent = z ? new Intl.DateTimeFormat('de-CH', { timeZone: 'Europe/Zurich', hour: '2-digit', minute: '2-digit' }).format(new Date(z)) : '—';
});

dash.draw('ziel', (el) => {
  const m = window.SD_ZIEL_MIN;
  el.textContent = window.SD_HM(m);
});

// Tabs: Bereich zeigen, andere verstecken, Link merken
window.SD_SHOW = (id) => {
  if (!['heute', 'woche', 'plan', 'phasen'].includes(id)) return;
  document.querySelectorAll('.sd > section.sd-tab').forEach((s) => { s.hidden = s.id !== id; });
  document.querySelectorAll('.sd-tabbar button').forEach((b) => {
    const on = b.dataset.tab === id;
    b.classList.toggle('sd-on', on);
    if (on) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
  });
  dash.setLink(id);
  dash.redraw(); // Diagramme brauchen die echte Breite, die ein versteckter Bereich nicht hat
};
document.querySelectorAll('.sd-tabbar button').forEach((b) => b.addEventListener('click', () => { window.SD_SHOW(b.dataset.tab); window.scrollTo({ top: 0 }); }));
// Beim Öffnen: Link-Ziel, sonst abends ab 18 Uhr der Plan, sonst Heute
(() => {
  const h = (location.hash || '').slice(1);
  if (['heute', 'woche', 'plan', 'phasen'].includes(h)) { window.SD_SHOW(h); return; }
  if (h) {
    const el = document.getElementById(h);
    const tab = el && el.closest('section.sd-tab');
    if (tab) { window.SD_SHOW(tab.id); return; }
  }
  const hour = Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Zurich', hour: '2-digit', hourCycle: 'h23' }).format(new Date()));
  if (hour >= 18 || hour < 3) window.SD_SHOW('plan');
})();

// Zeitraum-Umschalter (Letzte Nacht / 7 / 30 und Woche / Monat)
const SD_SEG = (btnAttr, groupAttr, after) => {
  document.querySelectorAll(`.sd-seg button[${btnAttr}]`).forEach((b) => b.addEventListener('click', () => {
    const v = b.getAttribute(btnAttr);
    b.closest('.sd-seg').querySelectorAll('button').forEach((x) => { const on = x === b; x.classList.toggle('sd-on', on); x.setAttribute('aria-pressed', on ? 'true' : 'false'); });
    document.querySelectorAll(`[${groupAttr}]`).forEach((g) => { g.hidden = g.getAttribute(groupAttr) !== v; });
    if (after) after(Number(v));
  }));
};
window.SD_SPAN = 7;
SD_SEG('data-range', 'data-range-group');
SD_SEG('data-span', 'data-span-group', (v) => { window.SD_SPAN = v; ['chart-woche-dauer', 'chart-wert', 'chart-fenster'].forEach((n) => dash.draw(n)); });

// Drucken: alle Bereiche zeigen
const SD_PRINT = new Map();
window.addEventListener('beforeprint', () => document.querySelectorAll('.sd > section.sd-tab').forEach((s) => { if (!SD_PRINT.has(s)) SD_PRINT.set(s, s.hidden); s.hidden = false; }));
window.addEventListener('afterprint', () => { SD_PRINT.forEach((h, s) => { s.hidden = h; }); SD_PRINT.clear(); });

// Speichern: sofort auf dem Gerät, danach im Hintergrund in deine Google-Tabelle
window.SD_SETTINGS = (patch) => {
  const w = dash.data('weckzeit'), lat = dash.data('latenz');
  const cur = w.data && w.data[0] ? w.data[0] : {};
  api.speichern({
    typ: 'weckzeit', weckzeit: cur.weckzeit ?? null, fuer: cur.fuer ?? null,
    einschlafmin: lat.data && lat.data[0] ? lat.data[0].einschlaf_min : (cur.einschlafmin ?? 15),
    ...patch,
  });
};
window.SD_SAVE_WAKE = (w) => {
  const p = dash.data('plan');
  let ok = (w === null || /^\d{2}:\d{2}$/.test(w || '')) && p.status === 'ok' && p.data && p.data[0];
  if (ok) { try { window.SD_SETTINGS({ weckzeit: w, fuer: w === null ? null : p.data[0].datum }); } catch { ok = false; } }
  document.querySelectorAll('#weck-fehler').forEach((el) => { el.hidden = !!ok; });
};
document.querySelectorAll('.sd-btn[data-wake]').forEach((b) => b.addEventListener('click', () => window.SD_SAVE_WAKE(b.dataset.wake)));
document.querySelectorAll('#weck-speichern').forEach((b) => b.addEventListener('click', () => {
  const inp = document.querySelector('#weck-eingabe');
  window.SD_SAVE_WAKE(inp ? inp.value : '');
}));
document.querySelectorAll('#weck-standard').forEach((b) => b.addEventListener('click', () => window.SD_SAVE_WAKE(null)));
// Licht aus / Licht an: wirkt sofort, auch ohne Internet
window.SD_LICHT = (art) => {
  let ok = true;
  try {
    if (art === 'aus') window.SD_SETTINGS({});
    api.speichern({ typ: 'licht', zeit: new Date().toISOString(), art });
  } catch { ok = false; }
  document.querySelectorAll('#licht-fehler').forEach((el) => { el.hidden = ok; });
};
document.querySelectorAll('#licht-aus-knopf').forEach((b) => b.addEventListener('click', () => window.SD_LICHT('aus')));
document.querySelectorAll('#licht-an-knopf').forEach((b) => b.addEventListener('click', () => window.SD_LICHT('an')));
// Gespeicherte Zeit ins Eingabefeld übernehmen und den gewählten Knopf hervorheben
dash.onData(() => {
  const p = dash.data('plan');
  if (p.status !== 'ok' || !p.data || !p.data.length) return;
  const w = p.data[0].weckzeit;
  document.querySelectorAll('#weck-eingabe').forEach((inp) => { if (document.activeElement !== inp) inp.value = w; });
  document.querySelectorAll('.sd-btn[data-wake]').forEach((b) => {
    const on = b.dataset.wake === w;
    b.classList.toggle('sd-on', on);
    b.setAttribute('aria-pressed', on ? 'true' : 'false');
  });
});

// Auswahl der Nacht für den Zepp-Score (neueste zuerst)
dash.draw('zepp-datum', (sel) => {
  const d = dash.data('naechte');
  const prev = sel.value;
  const rows = d.status === 'ok' && d.data ? d.data.slice().reverse() : [];
  sel.replaceChildren(...rows.map((r) => new Option('Nacht auf ' + r.datum.slice(8, 10) + '.' + r.datum.slice(5, 7) + '.', r.datum)));
  if (prev && rows.some((r) => r.datum === prev)) sel.value = prev;
});
document.querySelectorAll('#zepp-speichern').forEach((b) => b.addEventListener('click', () => {
  const sel = document.querySelector('#zepp-datum'), inp = document.querySelector('#zepp-score');
  const datum = sel ? sel.value : '', v = inp ? Number(inp.value) : NaN;
  let ok = /^\d{4}-\d{2}-\d{2}$/.test(datum) && inp && inp.value !== '' && Number.isInteger(v) && v >= 0 && v <= 100;
  if (ok) {
    try {
      api.speichern({ typ: 'zepp', datum, score: v });
      inp.value = '';
    } catch { ok = false; }
  }
  document.querySelectorAll('#zepp-fehler').forEach((el) => { el.hidden = !!ok; });
}));

// Gemeinsame Helfer für die Diagramme
window.SD_CHART_START = (el, d) => {
  if (d.status !== 'loading') el.classList.remove('dash-skeleton');
  if (d.status !== 'ok') {
    const p = document.createElement('p');
    p.className = 'sd-msg';
    p.textContent = d.status === 'error' ? 'Die Schlafdaten konnten nicht geladen werden.' : '—';
    el.replaceChildren(p);
    return null;
  }
  if (!d.data || !d.data.length) {
    const p = document.createElement('p');
    p.className = 'sd-msg';
    p.textContent = 'Noch keine Nächte in der Tabelle.';
    el.replaceChildren(p);
    return null;
  }
  el.replaceChildren();
  return d.data;
};
window.SD_TIP = (el) => {
  const tip = document.createElement('div');
  tip.className = 'sd-tip';
  tip.hidden = true;
  el.appendChild(tip);
  return {
    show(ev, lines) {
      tip.replaceChildren(...lines.map((t, i) => { const s = document.createElement(i ? 'div' : 'strong'); s.textContent = t; return s; }));
      tip.hidden = false;
      const r = el.getBoundingClientRect();
      let x = ev.clientX - r.left + 12;
      if (x + tip.offsetWidth > r.width) x = ev.clientX - r.left - tip.offsetWidth - 12;
      tip.style.left = Math.max(0, x) + 'px';
      tip.style.top = Math.max(0, ev.clientY - r.top - 10) + 'px';
    },
    hide() { tip.hidden = true; },
  };
};

// Farben der Phasen: Tief, REM, Leicht
window.SD_COL = ['#2B2A27', '#C96442', '#EBCFB3'];
const SD_FMT_H = (v) => window.SD_HM(v);
const SD_DAY = (d, n) => n <= 7 ? ['So', 'Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa'][new Date(d + 'T00:00:00Z').getUTCDay()] : d.slice(8, 10) + '.' + d.slice(5, 7) + '.';
const SD_X = (svg, x, rows, y0, W, n) => {
  const every = Math.max(1, Math.ceil(rows.length / Math.max(1, Math.floor(W / 44))));
  svg.append('g').attr('transform', `translate(0,${y0})`)
    .call(d3.axisBottom(x).tickSize(0).tickPadding(8).tickValues(x.domain().filter((_, i) => i % every === 0)).tickFormat((d) => SD_DAY(d, n)));
};

// Woche: Schlafdauer pro Nacht, letzte Nacht hervorgehoben, Ziel gestrichelt
dash.draw('chart-woche-dauer', (el) => {
  const all = window.SD_CHART_START(el, dash.data('naechte'));
  if (!all) return;
  const n = window.SD_SPAN || 7, rows = all.slice(-n);
  const W = el.clientWidth || 340, H = 190, m = { t: 16, r: 4, b: 24, l: 4 };
  const ziel = window.SD_ZIEL_MIN;
  const x = d3.scaleBand(rows.map((r) => r.datum), [m.l, W - m.r]).padding(0.3);
  const y = d3.scaleLinear([0, Math.max(ziel + 45, d3.max(rows, (r) => r.schlaf_min) + 20)], [H - m.b, m.t]);
  const svg = d3.select(el).append('svg').attr('viewBox', `0 0 ${W} ${H}`).attr('height', H).attr('role', 'img').attr('aria-label', 'Schlafdauer pro Nacht mit Ziellinie');
  SD_X(svg, x, rows, H - m.b, W, n);
  const bw = Math.min(x.bandwidth(), 40), off = (x.bandwidth() - bw) / 2;
  const tip = window.SD_TIP(el);
  svg.append('g').selectAll('rect').data(rows).join('rect')
    .attr('x', (r) => x(r.datum) + off).attr('width', bw).attr('rx', Math.min(10, bw / 2))
    .attr('y', (r) => y(r.schlaf_min)).attr('height', (r) => y(0) - y(r.schlaf_min))
    .style('fill', (r, i) => (i === rows.length - 1 ? '#C96442' : '#EBCFB3'))
    .on('pointermove', (ev, r) => tip.show(ev, [r.datum.slice(8, 10) + '.' + r.datum.slice(5, 7) + '.', 'Schlaf ' + r.schlaf, r.ziel === 'ja' ? 'Ziel erreicht' : 'Ziel verpasst']))
    .on('pointerleave', () => tip.hide());
  svg.append('line').attr('x1', m.l).attr('x2', W - m.r).attr('y1', y(ziel)).attr('y2', y(ziel)).style('stroke', '#2B2A27').style('stroke-dasharray', '4 4');
  svg.append('text').attr('x', W - m.r).attr('y', y(ziel) - 5).attr('text-anchor', 'end').style('font-size', '11px').style('fill', '#2B2A27').text('Ziel ' + SD_FMT_H(ziel));
});

// Woche: Schlafwert als Linie, Zepp-Score als Punkte
dash.draw('chart-wert', (el) => {
  const all = window.SD_CHART_START(el, dash.data('schlafwert'));
  if (!all) return;
  const n = window.SD_SPAN || 7, rows = all.slice(-n);
  const z = dash.data('zepp'), zr = z.status === 'ok' && z.data ? z.data : [];
  const zOf = (d) => { const f = zr.find((q) => q.datum === d); return f && f.score != null ? f.score : null; };
  const W = el.clientWidth || 340, H = 170, m = { t: 14, r: 14, b: 24, l: 14 };
  const x = d3.scalePoint(rows.map((r) => r.datum), [m.l, W - m.r]).padding(rows.length === 1 ? 0.5 : 0);
  const y = d3.scaleLinear([0, 100], [H - m.b, m.t]);
  const svg = d3.select(el).append('svg').attr('viewBox', `0 0 ${W} ${H}`).attr('height', H).attr('role', 'img').attr('aria-label', 'Schlafwert pro Nacht, Zepp-Score als Punkte');
  [50, 75, 100].forEach((v) => svg.append('line').attr('x1', m.l).attr('x2', W - m.r).attr('y1', y(v)).attr('y2', y(v)).style('stroke', '#EAE2D6'));
  SD_X(svg, x, rows, H - m.b, W, n);
  const ok = rows.filter((r) => r.wert != null);
  svg.append('path').datum(ok).attr('d', d3.area().x((r) => x(r.datum)).y0(y(0)).y1((r) => y(r.wert)).curve(d3.curveMonotoneX)).style('fill', 'rgba(201,100,66,.12)');
  svg.append('path').datum(ok).attr('d', d3.line().x((r) => x(r.datum)).y((r) => y(r.wert)).curve(d3.curveMonotoneX)).style('fill', 'none').style('stroke', '#C96442').style('stroke-width', 2.5);
  svg.append('g').selectAll('circle').data(ok).join('circle').attr('cx', (r) => x(r.datum)).attr('cy', (r) => y(r.wert)).attr('r', (r, i) => (i === ok.length - 1 ? 5 : 3)).style('fill', '#C96442');
  svg.append('g').selectAll('circle').data(rows.filter((r) => zOf(r.datum) != null)).join('circle')
    .attr('cx', (r) => x(r.datum)).attr('cy', (r) => y(zOf(r.datum))).attr('r', 4.5).style('fill', '#2B2A27').style('stroke', '#FFFDF9').style('stroke-width', 1.5);
  const tip = window.SD_TIP(el);
  const step = rows.length > 1 ? (W - m.l - m.r) / (rows.length - 1) : W;
  svg.append('g').selectAll('rect').data(rows).join('rect')
    .attr('x', (r) => x(r.datum) - step / 2).attr('width', step).attr('y', m.t).attr('height', H - m.b - m.t).style('fill', 'transparent')
    .on('pointermove', (ev, r) => tip.show(ev, [r.datum.slice(8, 10) + '.' + r.datum.slice(5, 7) + '.', 'Schlafwert ' + (r.wert ?? '—'), 'Zepp ' + (zOf(r.datum) ?? 'nicht eingetragen')]))
    .on('pointerleave', () => tip.hide());
});

// Woche: Schlaffenster
dash.draw('chart-fenster', (el) => {
  const all = window.SD_CHART_START(el, dash.data('naechte'));
  if (!all) return;
  const n = window.SD_SPAN || 7, rows = all.slice(-n);
  const toM = (t) => { const [h, mm] = t.split(':').map(Number); const v = h * 60 + mm; return v < 720 ? v + 1440 : v; };
  const aufM = (t) => { const [h, mm] = t.split(':').map(Number); return h * 60 + mm + 1440; };
  const lab = (v) => { const z = ((Math.round(v) % 1440) + 1440) % 1440; return String(Math.floor(z / 60)).padStart(2, '0') + ':' + String(z % 60).padStart(2, '0'); };
  const ok = rows.filter((r) => r.bettzeit && r.aufwachzeit);
  const W = el.clientWidth || 340, H = 200, m = { t: 8, r: 4, b: 24, l: 44 };
  const lo = Math.min(22 * 60, d3.min(ok, (r) => toM(r.bettzeit)) ?? 1320);
  const hi = Math.max(1440 + 7 * 60, d3.max(ok, (r) => aufM(r.aufwachzeit)) ?? 1860);
  const x = d3.scaleBand(rows.map((r) => r.datum), [m.l, W - m.r]).padding(0.3);
  const y = d3.scaleLinear([Math.floor(lo / 60) * 60, Math.ceil(hi / 60) * 60], [m.t, H - m.b]);
  const svg = d3.select(el).append('svg').attr('viewBox', `0 0 ${W} ${H}`).attr('height', H).attr('role', 'img').attr('aria-label', 'Einschlaf- und Aufwachzeit pro Nacht');
  svg.append('g').attr('transform', `translate(${m.l},0)`).call(d3.axisLeft(y).tickValues(d3.range(y.domain()[0], y.domain()[1] + 1, 120)).tickFormat(lab).tickSize(-(W - m.l - m.r)));
  SD_X(svg, x, rows, H - m.b, W, n);
  const bw = Math.min(x.bandwidth(), 40), off = (x.bandwidth() - bw) / 2;
  const tip = window.SD_TIP(el);
  svg.append('g').selectAll('rect').data(ok).join('rect')
    .attr('x', (r) => x(r.datum) + off).attr('width', bw).attr('rx', Math.min(10, bw / 2))
    .attr('y', (r) => y(toM(r.bettzeit))).attr('height', (r) => Math.max(2, y(aufM(r.aufwachzeit)) - y(toM(r.bettzeit))))
    .style('fill', (r, i) => (i === ok.length - 1 ? '#C96442' : '#EBCFB3'))
    .on('pointermove', (ev, r) => tip.show(ev, [r.datum.slice(8, 10) + '.' + r.datum.slice(5, 7) + '.', 'Eingeschlafen ' + r.bettzeit, 'Aufgewacht ' + r.aufwachzeit]))
    .on('pointerleave', () => tip.hide());
});

// Phasen: gestapelt pro Nacht (letzte 30 Nächte)
dash.draw('chart-dauer', (el) => {
  const all = window.SD_CHART_START(el, dash.data('naechte'));
  if (!all) return;
  const rows = all.slice(-30), n = rows.length;
  const W = el.clientWidth || 340, H = 220, m = { t: 16, r: 4, b: 24, l: 34 };
  const ziel = window.SD_ZIEL_MIN;
  const x = d3.scaleBand(rows.map((r) => r.datum), [m.l, W - m.r]).padding(0.3);
  const ymax = Math.max(ziel + 45, d3.max(rows, (r) => r.schlaf_min) + 20);
  const y = d3.scaleLinear([0, ymax], [H - m.b, m.t]);
  const svg = d3.select(el).append('svg').attr('viewBox', `0 0 ${W} ${H}`).attr('height', H).attr('role', 'img').attr('aria-label', 'Schlafphasen pro Nacht mit Ziellinie');
  svg.append('g').attr('transform', `translate(${m.l},0)`).call(d3.axisLeft(y).tickValues(d3.range(0, ymax + 1, 120)).tickFormat((v) => window.SD_HM(v)).tickSize(-(W - m.l - m.r)));
  SD_X(svg, x, rows, H - m.b, W, n);
  const bw = Math.min(x.bandwidth(), 40), off = (x.bandwidth() - bw) / 2;
  d3.stack().keys(['tief_min', 'rem_min', 'leicht_min'])(rows).forEach((layer, i) => {
    svg.append('g').selectAll('rect').data(layer).join('rect')
      .attr('x', (d) => x(d.data.datum) + off).attr('width', bw).attr('rx', 3)
      .attr('y', (d) => y(d[1]) + 1).attr('height', (d) => Math.max(0, y(d[0]) - y(d[1]) - 2))
      .style('fill', window.SD_COL[i]);
  });
  svg.append('line').attr('x1', m.l).attr('x2', W - m.r).attr('y1', y(ziel)).attr('y2', y(ziel)).style('stroke', '#2B2A27').style('stroke-dasharray', '4 4');
  const tip = window.SD_TIP(el);
  svg.append('g').selectAll('rect').data(rows).join('rect')
    .attr('x', (r) => x(r.datum)).attr('width', x.bandwidth()).attr('y', m.t).attr('height', H - m.b - m.t).style('fill', 'transparent')
    .on('pointermove', (ev, r) => tip.show(ev, [r.datum.slice(8, 10) + '.' + r.datum.slice(5, 7) + '.: ' + r.schlaf, 'Tief ' + r.tief + ' · REM ' + r.rem, 'Leicht ' + r.leicht + ' · wach ' + r.wach]))
    .on('pointerleave', () => tip.hide());
});

// Phasen letzte Nacht als ein Balken
dash.draw('phasen-balken', (el) => {
  const d = dash.data('naechte');
  if (d.status !== 'loading') el.classList.remove('dash-skeleton');
  el.replaceChildren();
  if (d.status !== 'ok' || !d.data || !d.data.length) return;
  const wahl = dash.params().nacht || '';
  const l = window.SD_NIGHTS();
  const r = d.data.find((q) => q.datum === (l.includes(wahl) ? wahl : l[l.length - 1]));
  if (!r) return;
  [['leicht_min', '#EBCFB3'], ['rem_min', '#C96442'], ['tief_min', '#2B2A27'], ['wach_min', '#D9A272']].forEach(([k, c]) => {
    const v = r[k] || 0;
    if (!v) return;
    const s = document.createElement('div');
    s.style.flex = String(v);
    s.style.background = c;
    el.appendChild(s);
  });
});

// Tabelle: neueste Nacht oben
dash.draw('tabelle', (tb) => {
  const d = dash.data('naechte');
  tb.replaceChildren();
  if (d.status !== 'ok' || !d.data) return;
  const cols = ['datum', 'bettzeit', 'aufwachzeit', 'schlaf', 'tief', 'rem', 'leicht', 'ruhepuls', 'ziel'];
  d.data.slice().reverse().forEach((r) => {
    const tr = document.createElement('tr');
    cols.forEach((c) => {
      const td = document.createElement('td');
      td.textContent = r[c] == null ? '—' : String(r[c]);
      if (c === 'ziel') td.className = r.ziel === 'ja' ? 'sd-ja' : 'sd-nein';
      tr.appendChild(td);
    });
    const w = dash.data('schlafwert'), z = dash.data('zepp');
    const wr = w.status === 'ok' && w.data ? w.data.find((x) => x.datum === r.datum) : null;
    const zr = z.status === 'ok' && z.data ? z.data.find((x) => x.datum === r.datum) : null;
    [wr ? wr.wert : null, zr ? zr.score : null].forEach((v) => { const td = document.createElement('td'); td.textContent = v == null ? '—' : String(v); tr.appendChild(td); });
    tb.appendChild(tr);
  });
});
// Tabelle Einschlafdauer: neueste oben
dash.draw('tabelle-einschlaf', (tb) => {
  const d = dash.data('einschlaf');
  tb.replaceChildren();
  if (d.status !== 'ok' || !d.data) return;
  if (!d.data.length) {
    const tr = document.createElement('tr'); const td = document.createElement('td');
    td.colSpan = 4; td.textContent = 'Noch kein „Licht aus“ gedrückt.'; tr.appendChild(td); tb.appendChild(tr); return;
  }
  d.data.slice().reverse().forEach((r) => {
    const tr = document.createElement('tr');
    ['datum', 'licht_aus', 'einschlafen', 'einschlaf'].forEach((c) => {
      const td = document.createElement('td');
      td.textContent = r[c] == null ? (c === 'einschlaf' || c === 'einschlafen' ? 'kommt noch' : '—') : String(r[c]);
      tr.appendChild(td);
    });
    tb.appendChild(tr);
  });
});

// Jahresübersicht: ein Punkt pro Tag (Spalten = Monate, Zeilen = Tag 1 bis 31), Farbe nach Schlafdauer
window.SD_JAHR_COL = [[360, '#E5484D', '< 6:00'], [390, '#D9661F', '6:00–6:30'], [420, '#F5B57A', '6:30–7:00'], [450, '#9BE8B4', '7:00–7:30'], [540, '#2E9B5E', '7:30–9:00'], [Infinity, '#7CC6F0', 'ab 9:00']];
window.SD_YEAR = null;
dash.draw('chart-jahr', (el) => {
  const d = dash.data('naechte');
  if (d.status !== 'loading') el.classList.remove('dash-skeleton');
  if (d.status !== 'ok' || !d.data) { const p = document.createElement('p'); p.className = 'sd-msg'; p.textContent = d.status === 'error' ? 'Die Schlafdaten konnten nicht geladen werden.' : '—'; el.replaceChildren(p); return; }
  const rows = d.data;
  const jahre = [...new Set(rows.map((r) => r.datum.slice(0, 4)))].sort();
  const heute = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Zurich' }).format(new Date());
  if (!jahre.length) jahre.push(heute.slice(0, 4));
  if (!window.SD_YEAR || !jahre.includes(window.SD_YEAR)) window.SD_YEAR = jahre[jahre.length - 1];
  const jahr = window.SD_YEAR;
  const map = new Map(rows.filter((r) => r.datum.startsWith(jahr)).map((r) => [r.datum, r]));
  const wahl = window.SD_NIGHTS()[window.SD_NIGHT_IDX()] || '';
  el.replaceChildren();
  // Kopf: Jahr mit Pfeilen, Anzahl Nächte
  const head = document.createElement('div'); head.className = 'sd-jahr-head';
  const mkBtn = (label, dir) => { const b = document.createElement('button'); b.type = 'button'; b.className = 'sd-jahr-btn'; b.setAttribute('aria-label', label); b.textContent = dir < 0 ? '‹' : '›';
    const i = jahre.indexOf(jahr) + dir; b.disabled = i < 0 || i >= jahre.length; b.onclick = () => { window.SD_YEAR = jahre[i]; dash.draw('chart-jahr'); }; return b; };
  const title = document.createElement('div'); title.className = 'sd-jahr-title'; title.textContent = jahr;
  const left = document.createElement('div'); left.className = 'sd-jahr-left'; left.append(mkBtn('Jahr davor', -1), title, mkBtn('Jahr danach', 1));
  const count = document.createElement('div'); count.className = 'sd-jahr-count'; count.textContent = map.size + (map.size === 1 ? ' Nacht' : ' Nächte');
  head.append(left, count);
  el.appendChild(head);
  // Raster
  const W = Math.min(el.clientWidth || 320, 520), L = 22, T = 18, cw = (W - L) / 12, rh = Math.min(17, cw * 0.62), r = Math.min(rh, cw) * 0.36;
  const H = T + 31 * rh + 4;
  const svg = d3.select(el).append('svg').attr('viewBox', `0 0 ${W} ${H}`).attr('height', H).attr('role', 'img').attr('aria-label', 'Schlafdauer jeder Nacht im Jahr ' + jahr + ', ein Punkt pro Tag');
  const mon = ['Jan', 'Feb', 'Mär', 'Apr', 'Mai', 'Jun', 'Jul', 'Aug', 'Sep', 'Okt', 'Nov', 'Dez'];
  mon.forEach((m, i) => svg.append('text').attr('x', L + i * cw + cw / 2).attr('y', 11).attr('text-anchor', 'middle').attr('class', 'sd-jahr-lab').text(m));
  [1, 10, 20, 31].forEach((t) => svg.append('text').attr('x', 0).attr('y', T + (t - 1) * rh + rh / 2 + 3).attr('class', 'sd-jahr-lab').text(t));
  const tip = window.SD_TIP(el);
  for (let mi = 0; mi < 12; mi++) {
    const days = new Date(Date.UTC(Number(jahr), mi + 1, 0)).getUTCDate();
    for (let t = 1; t <= days; t++) {
      const datum = `${jahr}-${String(mi + 1).padStart(2, '0')}-${String(t).padStart(2, '0')}`;
      const n = map.get(datum);
      const cx = L + mi * cw + cw / 2, cy = T + (t - 1) * rh + rh / 2;
      const c = svg.append('circle').attr('cx', cx).attr('cy', cy).attr('r', r);
      if (n) {
        const col = window.SD_JAHR_COL.find((k) => n.schlaf_min < k[0])[1];
        c.style('fill', col).style('cursor', 'pointer')
          .on('pointermove', (ev) => tip.show(ev, [new Intl.DateTimeFormat('de-CH', { timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'short' }).format(new Date(datum + 'T00:00:00Z')), 'Schlaf ' + n.schlaf]))
          .on('pointerleave', () => tip.hide())
          .on('click', () => { window.SD_GO_NIGHT(datum); window.SD_SHOW('heute'); window.scrollTo({ top: 0 }); });
        if (datum === wahl) svg.append('circle').attr('cx', cx).attr('cy', cy).attr('r', r + 2.5).style('fill', 'none').style('stroke', '#fff').style('stroke-width', 1.5);
      } else {
        c.style('fill', 'none').style('stroke', datum > heute ? '#3A3A37' : '#5A5A55').style('stroke-width', 1);
      }
    }
  }
});

dash.start();
