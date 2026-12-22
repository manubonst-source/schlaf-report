// Kleine Laufzeit für den Schlaf-Report: holt die Daten aus dem Apps Script, merkt sie sich
// auf dem Gerät, rechnet abgeleitete Tabellen aus und zeichnet alles neu, wenn sich etwas ändert.
(() => {
  const LS = { zugang: 'sr-zugang', stand: 'sr-daten', warteliste: 'sr-warteliste' };
  const lesen = (k) => { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } };
  const merken = (k, v) => (v == null ? localStorage.removeItem(k) : localStorage.setItem(k, JSON.stringify(v)));
  const $ = (id) => document.getElementById(id);
  const ADRESSE = /^https:\/\/script\.google\.com\/(?:a\/macros\/[^/\s]+|macros)\/s\/[\w-]+\/exec$/;

  let zugang = lesen(LS.zugang);          // { url, key }
  let server = lesen(LS.stand);           // letzte Antwort des Apps Scripts
  let warteliste = lesen(LS.warteliste) || []; // Einträge, die noch nicht in der Google-Tabelle stehen
  let laeuft = null, nochmal = false, fehler = null;

  // Link vom QR-Code: #zugang=<Adresse>|<Schlüssel>. Der Teil nach # wird nie an einen Server geschickt.
  const link = location.hash.match(/^#zugang=(.+)$/);
  if (link) {
    let url = '', key = '';
    try { [url, key] = decodeURIComponent(link[1]).split('|'); } catch { /* kaputter Link */ }
    history.replaceState(null, '', location.pathname);
    if (ADRESSE.test(url) && key && !(zugang && zugang.url === url && zugang.key === key)) {
      zugang = { url, key }; server = null; warteliste = [];
      merken(LS.zugang, zugang); merken(LS.stand, null); merken(LS.warteliste, null);
    }
  }

  // Ohne eigenen Content-Type geht die Anfrage als text/plain raus. So braucht der Browser keine Vorabfrage,
  // die Apps Script nicht beantworten kann.
  const senden = async (url, inhalt) => {
    const stop = new AbortController();
    const uhr = setTimeout(() => stop.abort(), 45000);
    try {
      const r = await fetch(url, { method: 'POST', body: JSON.stringify(inhalt), credentials: 'omit', signal: stop.signal });
      if (!r.ok) throw new Error('http');
      return await r.json();
    } finally { clearTimeout(uhr); }
  };

  // Stand des Servers plus alles, was noch auf der Warteliste steht
  const tabellen = () => {
    if (!server) return null;
    const t = { schlaf: server.schlaf, lichtaus: server.lichtaus.slice(), zepp: server.zepp.slice(), weckzeit: server.weckzeit.slice() };
    for (const e of warteliste) {
      if (e.typ === 'licht') { if (!t.lichtaus.some((r) => r.zeit === e.zeit)) t.lichtaus.push({ zeit: e.zeit, art: e.art }); }
      if (e.typ === 'zepp') t.zepp = [...t.zepp.filter((r) => r.datum !== e.datum), { datum: e.datum, score: e.score }];
      if (e.typ === 'weckzeit') t.weckzeit = [{ weckzeit: e.weckzeit, fuer: e.fuer, einschlafmin: e.einschlafmin }];
    }
    return t;
  };

  const abgleichen = () => {
    if (!zugang) return Promise.resolve();
    if (laeuft) { nochmal = true; return laeuft; }
    const mit = zugang, gesendet = warteliste.slice();
    laeuft = (async () => {
      try {
        const a = await senden(mit.url, { aktion: 'abgleichen', key: mit.key, eintraege: gesendet });
        if (zugang !== mit) return;
        if (!a.ok) { fehler = a.fehler === 'schluessel' ? 'schluessel' : 'script'; return; }
        server = a; fehler = null;
        warteliste = warteliste.filter((e) => !gesendet.some((g) => g.id === e.id));
        merken(LS.stand, server); merken(LS.warteliste, warteliste);
      } catch { if (zugang === mit) fehler = 'netz'; }
    })().finally(() => {
      laeuft = null;
      neu();
      if (nochmal) { nochmal = false; if (!fehler) abgleichen(); }
    });
    neu();
    return laeuft;
  };

  window.api = {
    speichern: (e) => {
      warteliste.push({ ...e, id: Date.now().toString(36) + Math.random().toString(36).slice(2, 8) });
      merken(LS.warteliste, warteliste);
      neu();
      abgleichen();
    },
  };

  // ---- Daten, Berechnungen, Zeichnen ----
  const calcs = new Map(), draws = new Map(), hoerer = [], fertig = new Map();
  let basis = null, params = {}, cache = new Map(), gestartet = false, geplant = false;

  const data = (name) => {
    if (cache.has(name)) return cache.get(name);
    let r;
    const c = calcs.get(name);
    if (!c) r = basis ? { status: 'ok', data: basis[name] } : { status: fehler ? 'error' : 'loading', data: null };
    else {
      const ein = c.inputs.map(data);
      const schlecht = ein.find((x) => x.status !== 'ok');
      if (schlecht) r = { status: schlecht.status, data: null };
      else try { r = { status: 'ok', data: c.fn(...ein.map((x) => x.data)) }; } catch (e) { console.error(name, e); r = { status: 'error', data: null }; }
    }
    r.refreshing = !!laeuft;
    cache.set(name, r);
    return r;
  };

  const zeichne = (name) => {
    const d = draws.get(name);
    if (!d) return;
    document.querySelectorAll(`[data-draw="${name}"]`).forEach((el) => {
      try {
        if (typeof d === 'function') d(el);
        else if (!fertig.has(el)) fertig.set(el, d.mount(el));
        else d.update(el, fertig.get(el));
      } catch (e) { console.error(name, e); }
    });
  };

  const alles = () => {
    geplant = false;
    cache = new Map();
    basis = tabellen();
    if (server && server.config) {
      window.SD_ZIEL_MIN = server.config.zielMin;
      window.SD_STANDARD = server.config.standard;
    }
    rahmen();
    draws.forEach((_, name) => zeichne(name));
    hoerer.forEach((f) => { try { f(); } catch (e) { console.error(e); } });
  };
  const neu = () => { if (gestartet && !geplant) { geplant = true; queueMicrotask(alles); } };

  window.SD_ZIEL_MIN = 480;
  window.SD_STANDARD = { 0: '07:00', 1: '07:00', 2: '07:00', 3: '07:00', 4: '07:00', 5: '07:00', 6: '07:00' };
  window.dash = {
    calc: (name, c) => calcs.set(name, c),
    draw: (name, d) => { if (d) draws.set(name, d); else zeichne(name); },
    data,
    onData: (f) => hoerer.push(f),
    params: () => params,
    setParams: (p) => { params = { ...params, ...p }; neu(); },
    refresh: abgleichen,
    redraw: neu,
    setLink: (id) => history.replaceState(null, '', '#' + id),
    start: () => { gestartet = true; alles(); abgleichen(); },
  };

  // ---- Rahmen: Einrichten oder Report, Statuszeile, Verbindung ----
  const TAGE = [[1, 'Mo'], [2, 'Di'], [3, 'Mi'], [4, 'Do'], [5, 'Fr'], [6, 'Sa'], [0, 'So']];
  const rahmen = () => {
    const report = !!zugang && fehler !== 'schluessel';
    $('report').hidden = !report;
    $('einrichten').hidden = report;
    if (zugang && fehler === 'schluessel') meldung('Der gespeicherte Schlüssel gilt nicht mehr. Bitte neu verbinden.');
    const gruppen = new Map();
    TAGE.forEach(([n, t]) => { const z = window.SD_STANDARD[n]; gruppen.set(z, [...(gruppen.get(z) || []), t]); });
    $('standard-text').textContent = server ? [...gruppen].map(([z, t]) => t.join(', ') + ' ' + z).join(' · ') : '—';
    $('stand').textContent = server ? new Date(server.stand).toLocaleString('de-CH', { dateStyle: 'short', timeStyle: 'short' }) : '—';
    let s = '';
    if (report && !laeuft) {
      if (fehler === 'script') s = 'Das Google-Script meldet einen Fehler. Angezeigt wird der letzte Stand.';
      else if (fehler) s = warteliste.length ? 'Keine Verbindung. Dein Eintrag ist auf dem Handy gespeichert und wird später übertragen.' : server ? 'Keine Verbindung. Angezeigt wird der letzte Stand.' : 'Keine Verbindung zu Google. Ich versuche es gleich nochmal.';
    } else if (report && !server) s = 'Daten werden geladen …';
    $('status').textContent = s;
    $('status').hidden = !s;
  };

  const meldung = (t) => { $('verbinden-fehler').textContent = t; $('verbinden-fehler').hidden = !t; };
  $('verbinden').addEventListener('click', async () => {
    const url = $('adresse').value.trim();
    if (!ADRESSE.test(url)) { meldung('Das ist nicht die richtige Adresse. Sie muss mit https://script.google.com/macros/s/ beginnen und mit /exec enden.'); return; }
    meldung('');
    $('verbinden').disabled = true;
    $('verbinden').textContent = 'Verbinde …';
    try {
      const a = await senden(url, { aktion: 'koppeln' });
      if (a.ok) {
        zugang = { url, key: a.key }; server = null; fehler = null;
        merken(LS.zugang, zugang); merken(LS.stand, null);
        neu(); abgleichen();
      } else if (a.fehler === 'gekoppelt') meldung('Dieses Script ist schon mit einem Gerät verbunden. Öffne dort Phasen, Verbindung, „Weiteres Gerät verbinden“. Hast du dieses Gerät nicht mehr, führe im Apps Script einmal die Funktion „neuKoppeln“ aus.');
      else meldung('Das Google-Script meldet einen Fehler.');
    } catch { meldung('Keine Antwort von Google. Prüfe, ob beim Bereitstellen unter „Zugriff“ die Option „Jeder“ gewählt ist.'); }
    $('verbinden').disabled = false;
    $('verbinden').textContent = 'Verbinden';
  });
  $('geraet-knopf').addEventListener('click', () => {
    const zu = !$('geraet').hidden;
    $('geraet').hidden = zu;
    if (zu) { $('qr').replaceChildren(); return; }
    const q = qrcode(0, 'M');
    q.addData(location.origin + location.pathname + '#zugang=' + encodeURIComponent(zugang.url + '|' + zugang.key));
    q.make();
    $('qr').innerHTML = q.createSvgTag({ scalable: true, margin: 4 });
  });
  let sicher = 0;
  $('trennen-knopf').addEventListener('click', (ev) => {
    if (Date.now() - sicher > 5000) {
      sicher = Date.now();
      ev.target.textContent = 'Wirklich trennen? Nochmal tippen';
      setTimeout(() => { ev.target.textContent = 'Dieses Gerät trennen'; }, 5000);
      return;
    }
    Object.values(LS).forEach((k) => localStorage.removeItem(k));
    location.replace(location.pathname);
  });

  let breite = innerWidth;
  addEventListener('resize', () => { if (innerWidth !== breite) { breite = innerWidth; neu(); } });
  // Einträge auf der Warteliste nachreichen, solange die Seite offen ist
  setInterval(() => { if (!document.hidden && !laeuft && (warteliste.length || fehler === 'netz')) abgleichen(); }, 20000);

  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
})();
