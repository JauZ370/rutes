/* Interfície: formulari, mapa, alternatives, edició, etapes i rutes desades. */
(function (RC) {
  'use strict';
  const $ = s => document.querySelector(s);
  const $$ = s => [...document.querySelectorAll(s)];
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const radio = n => ($(`input[name="${n}"]:checked`) || {}).value;
  const setRadio = (n, v) => { const el = $(`input[name="${n}"][value="${v}"]`); if (el) el.checked = true; };
  const COLORS = ['#e0352b', '#1457d1', '#0f8a5f'];
  const AUTONOMY = { moto: 180, car: 450 };
  const PREF = 'apprutes.prefs';
  const coordName = p => p[0].toFixed(4) + ', ' + p[1].toFixed(4);
  const samePt = (a, b) => Math.abs(a[0] - b[0]) < 1e-9 && Math.abs(a[1] - b[1]) < 1e-9;
  const clone = o => JSON.parse(JSON.stringify(o));

  const st = { start: null, end: null, wps: [], favs: [], alts: [], sel: -1, editing: false, undo: [],
    params: null, staged: null, busy: false, cancel: false, savedId: null };

  /* ---------- Mapa ---------- */
  const map = L.map('map', { zoomControl: true }).setView([41.62, 2.0], 9);
  // Mapes de fons sense clau. OpenStreetMap exige que la pàgina estigui publicada (https);
  // obrint index.html com a fitxer, fem servir Esri. Si un mapa falla, canviem a un altre.
  const bases = {
    'OpenStreetMap': L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png',
      { maxZoom: 19, attribution: '© OpenStreetMap' }),
    'Carreteres (Esri)': L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}',
      { maxZoom: 19, attribution: '© Esri · © OpenStreetMap' }),
    'Relleu': L.tileLayer('https://{s}.tile.opentopomap.org/{z}/{x}/{y}.png',
      { maxZoom: 17, subdomains: 'abc', attribution: '© OpenStreetMap · SRTM · © OpenTopoMap' })
  };
  const order = location.protocol.startsWith('http')
    ? ['OpenStreetMap', 'Carreteres (Esri)', 'Relleu'] : ['Carreteres (Esri)', 'OpenStreetMap', 'Relleu'];
  let baseIdx = 0, tileErrs = 0;
  function useBase(i) {
    Object.values(bases).forEach(l => map.removeLayer(l));
    baseIdx = i; tileErrs = 0;
    bases[order[i]].addTo(map);
  }
  Object.entries(bases).forEach(([name, l]) => l.on('tileerror', () => {
    if (name !== order[baseIdx] || ++tileErrs < 6 || baseIdx >= order.length - 1) return;
    useBase(baseIdx + 1);
  }));
  useBase(0);
  L.control.layers(bases, null, { position: 'topright' }).addTo(map);
  const lyPlan = L.layerGroup().addTo(map), lyRoutes = L.layerGroup().addTo(map), lyEdit = L.layerGroup().addTo(map);
  const pinIcon = (cls, txt = '') => L.divIcon({ className: '', html: `<div class="pin ${cls}">${esc(txt)}</div>`, iconSize: [26, 26], iconAnchor: [13, 13] });
  const dotIcon = L.divIcon({ className: '', html: '<div class="dot"></div>', iconSize: [14, 14], iconAnchor: [7, 7] });
  const fixSize = () => setTimeout(() => map.invalidateSize(), 50);
  /* Mòbil: mostrar o amagar el mapa fixat a dalt. */
  function showMap(on) {
    const w = $('.mapwrap');
    w.classList.toggle('min', !on);
    $('#mapToggle').textContent = on ? 'Amaga el mapa' : 'Mostra el mapa';
    $('#mapToggle').setAttribute('aria-expanded', on ? 'true' : 'false');
    if (on) fixSize();
  }
  $('#mapToggle').addEventListener('click', () => showMap($('.mapwrap').classList.contains('min')));
  window.addEventListener('resize', fixSize);
  fixSize();

  /* ---------- Avisos ---------- */
  let toastT;
  function toast(msg) {
    const t = $('#toast'); t.textContent = msg; t.hidden = false;
    clearTimeout(toastT); toastT = setTimeout(() => { t.hidden = true; }, 3200);
  }
  function showErr(msg) { const e = $('#err'); e.textContent = msg; e.hidden = false; }
  function hideErr() { $('#err').hidden = true; }
  function setStatus(txt) { $('#statusTxt').textContent = txt; }
  function setBusy(b, txt) {
    st.busy = b;
    $('#go').disabled = b;
    $('#status').hidden = !b;
    if (txt) setStatus(txt);
  }
  $('#cancel').addEventListener('click', () => { st.cancel = true; setStatus('Aturant…'); });

  /* ---------- Preferències del formulari ---------- */
  function savePrefs() {
    const p = { veh: radio('veh'), type: radio('type'), lvl: radio('lvl'), hours: $('#hours').value, appr: $('#appr').value,
      dir: $('#dir').value, lo: radio('lo'), lb: radio('lb'), tolls: $('#tolls').checked, maxWp: $('#maxWp').value, density: $('#density').value };
    try { localStorage.setItem(PREF, JSON.stringify(p)); } catch (e) { /* sense emmagatzematge */ }
  }
  function loadPrefs() {
    let p = {};
    try { p = JSON.parse(localStorage.getItem(PREF) || '{}'); } catch (e) { /* res */ }
    if (p.veh) setRadio('veh', p.veh);
    if (p.type) setRadio('type', p.type);
    if (p.lvl) setRadio('lvl', p.lvl);
    if (p.hours) $('#hours').value = p.hours;
    if (p.appr) $('#appr').value = p.appr;
    if (p.dir != null) $('#dir').value = p.dir;
    if (p.lo) setRadio('lo', p.lo);
    if (p.lb) setRadio('lb', p.lb);
    if (p.tolls != null) $('#tolls').checked = p.tolls;
    if (p.maxWp) $('#maxWp').value = p.maxWp;
    if (p.density && $(`#density option[value="${p.density}"]`)) $('#density').value = p.density;
  }

  function defaultWhen() {
    const d = new Date(Date.now() + 15 * 60000);
    d.setMinutes(Math.ceil(d.getMinutes() / 15) * 15, 0, 0);
    const z = n => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${z(d.getMonth() + 1)}-${z(d.getDate())}T${z(d.getHours())}:${z(d.getMinutes())}`;
  }
  const whenDate = () => { const v = $('#when').value; const d = v ? new Date(v) : new Date(); return isNaN(d) ? new Date() : d; };

  function syncForm() {
    $('#hoursOut').textContent = RC.fmtDur(+$('#hours').value * 3600);
    $('#apprOut').textContent = $('#appr').value + ' km';
    const lin = radio('type') === 'lin';
    $('#endBox').hidden = !lin;
    $('#apprBox').hidden = lin;
    $('#hoursBox').hidden = lin;
    $('#linNote').hidden = !lin;
    $('#linkBox').hidden = lin || +$('#appr').value < 12;
  }
  $('#f').addEventListener('input', e => {
    syncForm();
    if (e.target.name === 'veh') $('#fuel').value = AUTONOMY[radio('veh')];
    if (e.target.name === 'type') renderPlan();
    if (['maxWp', 'density', 'fuel', 'when'].includes(e.target.id) && st.sel >= 0) { computeStages(); renderDetail(); drawRoutes(false); }
  });

  /* ---------- Cerca de llocs ---------- */
  function setupSearch(inp, box, onPick) {
    let t, seq = 0;
    inp.addEventListener('input', () => {
      clearTimeout(t);
      const q = inp.value.trim();
      if (q.length < 3) { box.innerHTML = ''; return; }
      t = setTimeout(async () => {
        const my = ++seq;
        try {
          const r = await RC.search(q, st.start ? st.start.p : map.getCenter() && [map.getCenter().lat, map.getCenter().lng]);
          if (my !== seq) return;
          box.innerHTML = r.map((x, i) => `<button type="button" data-i="${i}">${esc(x.name)}</button>`).join('') || '<p class="muted">Cap resultat.</p>';
          box.onclick = ev => {
            const b = ev.target.closest('button');
            if (!b) return;
            box.innerHTML = ''; inp.value = '';
            onPick({ p: r[+b.dataset.i].p, name: r[+b.dataset.i].name });
          };
        } catch (e) { box.innerHTML = '<p class="muted">No s\'ha pogut cercar. Comprova la connexió.</p>'; }
      }, 400);
    });
  }
  setupSearch($('#startQ'), $('#startRes'), x => setStart(x));
  setupSearch($('#endQ'), $('#endRes'), x => setEnd(x));
  setupSearch($('#wpQ'), $('#wpRes'), x => addWp(x));

  function nameLater(obj) {
    RC.reverse(obj.p).then(n => { if (n) { obj.name = n; renderPlanText(); } });
  }
  function setStart(x, center = true) {
    st.start = x; renderPlan();
    if (center && !st.alts.length) map.setView(x.p, 11);
  }
  function setEnd(x) { st.end = x; renderPlan(); }
  function addWp(x) { st.wps.push(x); renderPlan(); }

  $('#startGPS').addEventListener('click', () => {
    if (!navigator.geolocation) return toast('Aquest navegador no dona la ubicació.');
    toast('Buscant la ubicació…');
    navigator.geolocation.getCurrentPosition(pos => {
      const o = { p: [pos.coords.latitude, pos.coords.longitude], name: 'Ubicació actual' };
      setStart(o); nameLater(o);
    }, () => toast("No s'ha pogut obtenir la ubicació."), { enableHighAccuracy: true, timeout: 15000 });
  });

  function renderPlanText() {
    const s = $('#startSel'), e = $('#endSel');
    s.textContent = st.start ? st.start.name : 'Tria la sortida: cerca-la, fes servir la ubicació actual o toca el mapa.';
    s.classList.toggle('set', !!st.start);
    e.textContent = st.end ? st.end.name : 'Tria el destí (cerca o toca el mapa).';
    e.classList.toggle('set', !!st.end);
    $('#favSave').hidden = !st.start || st.favs.some(f => samePt([f.lat, f.lon], st.start.p));
    $('#wpList').innerHTML = st.wps.map((w, i) => `<li><span>${esc(w.name)}</span><button type="button" data-i="${i}">Treu</button></li>`).join('');
  }
  $('#wpList').addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b) return;
    st.wps.splice(+b.dataset.i, 1); renderPlan();
  });

  function renderPlan() {
    renderPlanText();
    lyPlan.clearLayers();
    if (st.editing) return;
    if (st.start) L.marker(st.start.p, { icon: pinIcon('s', 'S'), title: 'Sortida' }).addTo(lyPlan);
    if (st.end && radio('type') === 'lin') L.marker(st.end.p, { icon: pinIcon('e', 'F'), title: 'Destí' }).addTo(lyPlan);
    st.wps.forEach((w, i) => L.marker(w.p, { icon: pinIcon('u', i + 1), title: w.name }).addTo(lyPlan));
  }

  /* ---------- Favorits ---------- */
  async function loadFavs() {
    try { st.favs = await RC.store.list('places'); } catch (e) { st.favs = []; }
    renderFavs();
  }
  function renderFavs() {
    $('#favs').innerHTML = st.favs.map((f, i) =>
      `<button type="button" data-i="${i}">${esc(f.name)}</button>`).join('') +
      (st.favs.length ? '<button type="button" class="link" data-manage="1">Gestiona</button>' : '');
    renderPlanText();
  }
  let manageFavs = false;
  $('#favs').addEventListener('click', async e => {
    const b = e.target.closest('button'); if (!b) return;
    if (b.dataset.manage) {
      manageFavs = !manageFavs;
      $$('#favs button[data-i]').forEach(x => { x.textContent = (manageFavs ? 'Treu: ' : '') + st.favs[+x.dataset.i].name; });
      b.textContent = manageFavs ? 'Fet' : 'Gestiona';
      return;
    }
    const f = st.favs[+b.dataset.i];
    if (manageFavs) {
      await RC.store.remove('places', f.id); manageFavs = false; await loadFavs();
    } else setStart({ p: [f.lat, f.lon], name: f.name });
  });
  $('#favSave').addEventListener('click', async () => {
    if (!st.start) return;
    try {
      await RC.store.save('places', { name: st.start.name, lat: st.start.p[0], lon: st.start.p[1] });
      await loadFavs(); toast('Sortida desada com a favorita.');
    } catch (e) { toast(e.message); }
  });

  /* ---------- Clic al mapa ---------- */
  map.on('click', e => {
    const p = [e.latlng.lat, e.latlng.lng];
    if (st.editing) { if (!lineDrag && Date.now() - lastDragEnd > 400) insertAt(p); return; }
    const lin = radio('type') === 'lin';
    const html = `<div class="popbtns"><button data-a="s">Sortida aquí</button>${lin ? '<button data-a="e">Destí aquí</button>' : ''}<button data-a="w">Punt de pas aquí</button></div>`;
    const pop = L.popup().setLatLng(e.latlng).setContent(html).openOn(map);
    const el = pop.getElement();
    if (!el) return;
    el.querySelector('.popbtns').addEventListener('click', ev => {
      const a = ev.target.dataset.a; if (!a) return;
      map.closePopup();
      const o = { p, name: coordName(p) };
      if (a === 's') setStart(o, false); else if (a === 'e') setEnd(o); else addWp(o);
      nameLater(o);
    });
  });

  /* ---------- Generar ---------- */
  function readParams() {
    return {
      vehicle: radio('veh'), type: radio('type') === 'lin' ? 'linear' : 'circular',
      start: st.start && st.start.p, end: st.end && st.end.p, wps: st.wps.map(w => w.p),
      startName: st.start && st.start.name, endName: st.end && st.end.name, wpNames: st.wps.map(w => w.name),
      hours: +$('#hours').value, level: +radio('lvl'), approachKm: +$('#appr').value,
      dir: $('#dir').value === '' ? null : +$('#dir').value, linkOut: radio('lo'), linkBack: radio('lb'),
      avoidTolls: $('#tolls').checked
    };
  }

  /* Varietat: recordem les carreteres proposades des de cada sortida (aquest aparell, 30 dies) perquè
     la següent petició en proposi d'altres. "Proposa'n 3 més" evita totes les vistes fins ara. */
  const SEEN = 'apprutes.seen';
  const seenKey = p => p.start.map(v => v.toFixed(2)).join(',') + '|' + p.type + '|' + p.level;
  function loadSeen() { try { return JSON.parse(localStorage.getItem(SEEN) || '{}'); } catch (e) { return {}; } }
  function getSeen(p) { const s = loadSeen()[seenKey(p)]; return s && Date.now() - s.t < 30 * 864e5 ? s.refs : []; }
  function addSeen(p, refs) {
    const all = loadSeen(), k = seenKey(p), prev = getSeen(p);
    all[k] = { t: Date.now(), refs: [...new Set([...refs, ...prev])].slice(0, 24) };
    try { localStorage.setItem(SEEN, JSON.stringify(all)); } catch (e) { /* res */ }
  }
  let moreMode = false;
  $('#alts').addEventListener('click', e => {
    if (e.target.id !== 'moreBtn') return;
    moreMode = true;
    $('#f').requestSubmit();
  });

  $('#f').addEventListener('submit', async e => {
    e.preventDefault();
    if (st.busy) return;
    const p = readParams();
    if (!p.start) return showErr('Tria primer el punt de sortida.');
    if (p.type === 'linear' && !p.end) return showErr('Tria el destí de la ruta lineal.');
    savePrefs(); hideErr();
    st.cancel = false;
    // Sempre evitem una mica el que ja s'ha proposat; amb "Proposa'n 3 més", també el que hi ha a la pantalla.
    const shown = moreMode ? st.alts.flatMap(a => a.refs || []) : [];
    p.avoidRefs = [...new Set([...getSeen(p), ...shown])];
    moreMode = false;
    setBusy(true, 'Preparant…');
    try {
      const alts = await RC.generate(p, setStatus, () => st.cancel);
      addSeen(p, alts.flatMap(a => a.refs || []));
      st.params = p; st.alts = alts; st.savedId = null; st.editing = false; st.undo = [];
      selectAlt(0, true);
      $('#alts').scrollIntoView({ behavior: 'smooth', block: 'start' });
    } catch (err) {
      if (!err.cancel) showErr(err.message || String(err));
    } finally { setBusy(false); }
  });

  /* Barra amb el repartiment del temps de conducció: revirada / suau / poblacions grans. */
  const MOLT_ICON = '<svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 20c5 0 3-7 8-7s3-9 8-9" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round"/><path d="M4 14c3 0 2-4 5-4" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"/></svg>';
  function profileHtml(a) {
    const pr = a.profile || { suau: 1, revirada: 0, urban: 0, molt: [] };
    const pc = v => Math.round(v * 100);
    const seg = (v, cls) => v > 0.005 ? `<i class="${cls}" style="width:${(v * 100).toFixed(1)}%"></i>` : '';
    return `<span class="mix">${seg(pr.revirada, 'rv')}${seg(pr.suau, 'su')}${seg(pr.urban, 'ur')}</span>
      <span class="mixtxt"><span><b class="k rv"></b>Revirada ${pc(pr.revirada)} %</span><span><b class="k su"></b>Suau ${pc(pr.suau)} %</span>${pr.urban >= 0.01 ? `<span><b class="k ur"></b>Poblacions ${pc(pr.urban)} %</span>` : ''}</span>
      ${pr.molt && pr.molt.length ? `<span class="moltb">${MOLT_ICON}Inclou ${pr.molt.length === 1 ? 'un tram molt revirat' : pr.molt.length + ' trams molt revirats'} (com l'accés a Mura)</span>` : ''}`;
  }

  function renderAlts() {
    if (!st.alts.length) { $('#alts').innerHTML = ''; return; }
    $('#alts').innerHTML = st.alts.map((a, i) => `
      <button type="button" class="alt ${i === st.sel ? 'on' : ''}" data-i="${i}">
        <span class="sw" style="background:${COLORS[i % 3]}"></span>
        <span>
          <h3>${esc(a.title)}${a.edited ? ' · retocada' : ''}</h3>
          <span class="nums"><span><b>${RC.fmtKm(a.res.km)}</b></span><span><b>${RC.fmtDur(a.res.time)}</b></span><span>índex de corbes ${a.curv.toFixed(1)}</span></span>
          ${profileHtml(a)}
          
          ${a.warnings.map(w => `<p class="warn">${esc(w)}</p>`).join('')}
        </span>
      </button>`).join('') + '<button type="button" class="ghost more" id="moreBtn">Proposa\'n 3 més</button>';
  }
  $('#alts').addEventListener('click', e => {
    const b = e.target.closest('.alt'); if (!b) return;
    if (st.editing) setEditing(false);
    selectAlt(+b.dataset.i, true);
  });

  function computeStages() {
    const alt = st.alts[st.sel];
    st.staged = RC.makeStages(alt.res, alt.controls, { maxWp: +$('#maxWp').value, density: $('#density').value, towns: alt.towns });
  }

  function selectAlt(i, fit) {
    st.sel = i;
    if ($('.mapwrap').classList.contains('min')) showMap(true);
    computeStages();
    renderAlts(); renderDetail(); drawRoutes(fit); renderPlan();
  }

  function drawRoutes(fit) {
    lyRoutes.clearLayers();
    st.alts.forEach((a, i) => {
      if (i === st.sel) return;
      L.polyline(a.res.coords, { color: COLORS[i % 3], weight: 4, opacity: 0.45 })
        .on('click', ev => { L.DomEvent.stopPropagation(ev); if (!st.editing) selectAlt(i, false); }).addTo(lyRoutes);
    });
    const a = st.alts[st.sel];
    if (!a) return;
    L.polyline(a.res.coords, { color: '#ffffff', weight: 10, opacity: 0.9, interactive: false }).addTo(lyRoutes);
    const line = L.polyline(a.res.coords, { color: COLORS[st.sel % 3], weight: 6, opacity: 1 }).addTo(lyRoutes);
    if (st.editing) {
      // Franja ampla i invisible per poder agafar la ruta amb el dit des de qualsevol punt i arrossegar-la.
      L.polyline(a.res.coords, { color: '#000', weight: 26, opacity: 0.01 }).on('mousedown', startLineDrag).addTo(lyRoutes);
    }
    // Trams molt revirats: ressaltats sobre la ruta.
    const cuSel = a.profile && a.profile.molt && a.profile.molt.length ? RC.cumKm(a.res.coords) : null;
    if (cuSel) for (const m of a.profile.molt) {
      const seg = [];
      for (let k = m.km0; k <= m.km1; k += 0.05) seg.push(RC.pointAtKm(a.res.coords, cuSel, k).p);
      L.polyline(seg, { color: '#111', weight: 6, opacity: 0.85, dashArray: '2 8', interactive: false }).addTo(lyRoutes);
      L.marker(seg[Math.floor(seg.length / 2)], { icon: L.divIcon({ className: '', html: '<div class="moltpin" title="Tram molt revirat">' + MOLT_ICON + '</div>', iconSize: [26, 26], iconAnchor: [13, 13] }), interactive: false }).addTo(lyRoutes);
    }
    if (!st.editing && st.staged) {
      let n = 0;
      for (const sg of st.staged.stages) {
        for (const w of [...sg.wps, sg.to]) {
          n++;
          if (w.kind === 'end') continue;
          L.marker(w.p, { icon: dotIcon, title: `Etapa ${sg.n} · punt ${n}` })
            .bindTooltip(`Etapa ${sg.n}${w === sg.to ? ' · final d\'etapa' : ''}`).addTo(lyRoutes);
        }
      }
    }
    if (fit) { map.invalidateSize(); map.fitBounds(line.getBounds(), { padding: [24, 24] }); }
  }

  /* ---------- Edició ---------- */
  function setEditing(on) {
    st.editing = on;
    $('#mapbar').hidden = !on;
    drawEdit(); drawRoutes(false); renderPlan(); renderDetail();
  }
  function drawEdit() {
    lyEdit.clearLayers();
    if (!st.editing) return;
    const a = st.alts[st.sel];
    const cls = { start: ['s', 'S'], end: ['e', 'F'], user: ['u', 'P'], auto: ['a', ''], link: ['l', ''] };
    a.controls.forEach((c, k) => {
      if (a.controls.findIndex(x => samePt(x.p, c.p)) !== k) return; // punts repetits (sortida = arribada): un sol marcador
      const [cl, tx] = cls[c.kind] || ['a', ''];
      const m = L.marker(c.p, { icon: pinIcon(cl, tx), draggable: true, autoPan: true }).addTo(lyEdit);
      m.on('dragend', () => {
        const ll = m.getLatLng(), old = c.p.slice();
        pushUndo();
        a.controls.forEach(x => { if (samePt(x.p, old)) x.p = [ll.lat, ll.lng]; });
        reroute();
      });
      if (c.kind === 'auto' || c.kind === 'user') {
        m.on('click', () => {
          const pop = L.popup({ offset: [0, -8] }).setLatLng(c.p)
            .setContent('<div class="popbtns"><button data-a="del">Treu aquest punt</button></div>').openOn(map);
          pop.getElement().querySelector('button').addEventListener('click', () => {
            map.closePopup(); pushUndo();
            a.controls.splice(k, 1); reroute();
          });
        });
      }
    });
  }
  /* Arrossegar la ruta des de qualsevol punt: es crea un punt de pas on l'agafes i el deixes on l'amollis. */
  let lineDrag = null, lastDragEnd = 0;
  function startLineDrag(ev) {
    if (!st.editing || st.busy || lineDrag) return;
    L.DomEvent.stop(ev);
    map.dragging.disable();
    const from = [ev.latlng.lat, ev.latlng.lng];
    const m = L.marker(ev.latlng, { icon: pinIcon('u', 'P'), interactive: false }).addTo(lyEdit);
    // Escoltem el punter a tot el document: funciona igual amb ratolí i amb el dit.
    const move = e => m.setLatLng(map.mouseEventToLatLng(e));
    const up = e => {
      document.removeEventListener('pointermove', move);
      document.removeEventListener('pointerup', up);
      document.removeEventListener('pointercancel', up);
      map.dragging.enable();
      lineDrag = null; lastDragEnd = Date.now();
      const ll = e && e.clientX != null ? map.mouseEventToLatLng(e) : m.getLatLng();
      insertAt([ll.lat, ll.lng], from);
    };
    lineDrag = { m };
    document.addEventListener('pointermove', move);
    document.addEventListener('pointerup', up);
    document.addEventListener('pointercancel', up);
  }
  function insertAt(p, ref = p) {
    const a = st.alts[st.sel];
    if (!a || st.busy) return;
    const idx = RC.nearestIndex(a.res.coords, ref);
    const ci = a.res.controlIdx;
    let m = ci.length - 2;
    for (let k = 0; k < ci.length - 1; k++) if (idx >= ci[k] && idx < ci[k + 1]) { m = k; break; }
    pushUndo();
    a.controls.splice(m + 1, 0, { p, kind: 'user', leg: a.controls[m].leg || 'loop' });
    reroute();
  }
  function pushUndo() {
    const a = st.alts[st.sel];
    st.undo.push({ sel: st.sel, controls: clone(a.controls), res: a.res, curv: a.curv, profile: a.profile, warnings: a.warnings, edited: a.edited });
    if (st.undo.length > 30) st.undo.shift();
  }
  function undo() {
    const u = st.undo.pop(); if (!u) return;
    const a = st.alts[u.sel];
    Object.assign(a, { controls: u.controls, res: u.res, curv: u.curv, profile: u.profile, warnings: u.warnings, edited: u.edited });
    st.sel = u.sel; computeStages(); renderAlts(); renderDetail(); drawEdit(); drawRoutes(false);
  }
  async function reroute() {
    const a = st.alts[st.sel];
    setBusy(true, 'Recalculant la ruta…'); hideErr();
    try {
      const res = await RC.routeControls(a.controls, RC.legOpts(st.params));
      const pr = RC.routeProfile(res, a.towns);
      a.res = res; a.profile = pr; a.curv = pr.idx; a.edited = true;
      a.warnings = [...(res.warnings || []), ...(res.hasToll ? ['Aquesta ruta té algun tram de peatge.'] : [])];
      computeStages(); renderAlts(); renderDetail(); drawEdit(); drawRoutes(false);
    } catch (e) {
      showErr("No s'ha pogut recalcular la ruta: " + e.message);
      undo();
    } finally { setBusy(false); }
  }

  /* ---------- Detall i etapes ---------- */
  const PIN_LABEL = { turn: 'Després del gir', auto: 'Punt de corbes', user: 'El teu punt', link: 'Inici o fi del tram de corbes',
    fill: 'Punt intermedi', end: 'Final de la ruta' };
  const pinLabel = w => (PIN_LABEL[w.kind] || 'Punt') + (w.street ? ': ' + w.street : '');

  function renderDetail() {
    const a = st.alts[st.sel], S = st.staged;
    if (!a || !S) { $('#detail').innerHTML = ''; return; }
    const t0 = whenDate(), at = s => RC.fmtClock(new Date(t0.getTime() + s * 1000));
    const fuelKm = +$('#fuel').value || 0;
    const fuel = RC.fuelCheck(S.total, fuelKm, S.stages);
    const veh = st.params.vehicle;
    const name = $('#saveName') && $('#saveName').dataset.sel == st.sel ? $('#saveName').value
      : `${a.title} · ${t0.toLocaleDateString('ca-ES')}`;
    $('#detail').innerHTML = `
      <div class="detail">
        <h2>${esc(a.title)}${a.edited ? ' · retocada' : ''}</h2>
        <div class="nums"><span><b>${RC.fmtKm(a.res.km)}</b></span><span><b>${RC.fmtDur(a.res.time)}</b> de conducció</span>
          <span>sortida ${at(0)} · arribada ~${at(a.res.time)}</span></div>
        ${fuel ? `<div class="fuel">Amb ${fuelKm} km d'autonomia no arribes amb marge: reposta abans del km ${Math.round(fuel.km)} (etapa ${fuel.stage})${veh === 'car' ? ' en una gasolinera amb 98' : ''}.</div>` : ''}
        <div class="btnrow">
          <button type="button" class="ghost ${st.editing ? 'on' : ''}" id="editBtn">${st.editing ? 'Acaba el retoc' : 'Retoca la ruta'}</button>
          <button type="button" class="ghost" id="undoBtn" ${st.undo.length ? '' : 'disabled'}>Desfés</button>
          <button type="button" class="ghost" id="gpxBtn">Descarrega GPX</button>
        </div>
        <form class="saveForm" id="saveForm">
          <input id="saveName" data-sel="${st.sel}" value="${esc(name)}" aria-label="Nom de la ruta">
          <button type="submit">${st.savedId ? 'Actualitza' : 'Desa'}</button>
        </form>
        <h3>Etapes per a Google Maps</h3>
        <p class="muted">Obre cada etapa en arribar al final de l'anterior: Google Maps sortirà d'on siguis. Els punts de pas ja fixen les carreteres; si Google es desvia, posa la densitat de punts en "Normal" (a Més opcions).</p>
        ${st.params.avoidTolls ? `<div class="tip">Els enllaços de Google Maps no poden indicar "evitar peatges". Perquè no agafi autopistes de peatge entre punt i punt, a Google Maps obre <b>Opcions de ruta</b> i activa <b>Evita els peatges</b> i <b>Recorda la configuració</b>. Només cal fer-ho un cop.</div>` : ''}
        <ol class="stages">${S.stages.map(sg => `
          <li class="stage">
            <div class="hd"><h3>Etapa ${sg.n}</h3><span class="eta">${at(sg.t0)} → ${at(sg.t1)}</span></div>
            <div class="nums"><span>${RC.fmtKm(sg.km)}</span><span>${RC.fmtDur(sg.t1 - sg.t0)}</span><span>${sg.wps.length} punts de pas</span></div>
            <a class="go" href="${esc(RC.gmapsUrl(sg, true))}" target="_blank" rel="noopener">Navega amb Google Maps</a>
            <div class="sub">
              <a href="${esc(RC.gmapsUrl(sg, false))}" target="_blank" rel="noopener">Previsualitza l'etapa</a>
              <button type="button" class="link" data-copy="${sg.n - 1}">Copia l'enllaç</button>
            </div>
            <details><summary>Punts un a un (Waze)</summary><ol>
              ${[...sg.wps, sg.to].map(w => `<li><a href="${esc(RC.wazeUrl(w.p))}" target="_blank" rel="noopener">${esc(pinLabel(w))}</a></li>`).join('')}
            </ol></details>
          </li>`).join('')}
        </ol>
      </div>`;
  }

  $('#detail').addEventListener('click', async e => {
    const t = e.target;
    if (t.id === 'editBtn') setEditing(!st.editing);
    else if (t.id === 'undoBtn') undo();
    else if (t.id === 'gpxBtn') {
      const a = st.alts[st.sel];
      const name = ($('#saveName') && $('#saveName').value) || a.title;
      download(name.replace(/[^\p{L}\p{N} ._-]+/gu, '').trim() + '.gpx', RC.gpx(name, a.res, st.staged.pins), 'application/gpx+xml');
    } else if (t.dataset.copy != null) {
      const url = RC.gmapsUrl(st.staged.stages[+t.dataset.copy], true);
      try { await navigator.clipboard.writeText(url); toast('Enllaç copiat.'); } catch (err) { toast("No s'ha pogut copiar."); }
    }
  });
  $('#detail').addEventListener('submit', async e => {
    e.preventDefault();
    if (e.target.id !== 'saveForm') return;
    const a = st.alts[st.sel];
    try {
      const doc = serialize(a, $('#saveName').value.trim() || a.title);
      if (st.savedId) doc.id = st.savedId;
      st.savedId = await RC.store.save('routes', doc);
      toast(RC.store.mode === 'firebase' ? 'Ruta desada i sincronitzada.' : 'Ruta desada en aquest aparell.');
      renderDetail(); loadSaved();
    } catch (err) { toast(err.message || "No s'ha pogut desar."); }
  });

  function download(name, text, type) {
    const url = URL.createObjectURL(new Blob([text], { type }));
    const aEl = document.createElement('a');
    aEl.href = url; aEl.download = name;
    document.body.appendChild(aEl); aEl.click(); aEl.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  }

  /* ---------- Desar i obrir ---------- */
  const ptObj = (p, name) => p ? { lat: p[0], lon: p[1], name: name || null } : null;
  function serialize(a, name) {
    const p = st.params;
    return {
      name, title: a.title, vehicle: p.vehicle, when: $('#when').value,
      params: { type: p.type, hours: p.hours, level: p.level, approachKm: p.approachKm, dir: p.dir,
        linkOut: p.linkOut, linkBack: p.linkBack, avoidTolls: p.avoidTolls,
        start: ptObj(p.start, p.startName), end: ptObj(p.end, p.endName),
        wps: p.wps.map((w, i) => ptObj(w, p.wpNames[i])) },
      controls: a.controls.map(c => ({ lat: c.p[0], lon: c.p[1], kind: c.kind, leg: c.leg || 'loop' })),
      poly: RC.encode6(a.res.coords),
      man: a.res.man.map(m => ({ b: m.b, e: m.e, t: Math.round(m.t), s: m.street || '' })),
      controlIdx: a.res.controlIdx, km: a.res.km, time: a.res.time, curv: a.curv, level: a.level || 2, hasToll: !!a.res.hasToll,
      towns: (a.towns || []).map(t => ({ lat: t.p[0], lon: t.p[1], r: t.r })), edited: !!a.edited, done: false
    };
  }
  function deserialize(d) {
    const pp = d.params || {};
    const P = o => o ? [o.lat, o.lon] : null;
    const params = { vehicle: d.vehicle, type: pp.type, hours: pp.hours, level: pp.level, approachKm: pp.approachKm, dir: pp.dir,
      linkOut: pp.linkOut, linkBack: pp.linkBack, avoidTolls: pp.avoidTolls,
      start: P(pp.start), end: P(pp.end), wps: (pp.wps || []).map(P),
      startName: pp.start && pp.start.name, endName: pp.end && pp.end.name, wpNames: (pp.wps || []).map(w => w.name) };
    const res = { coords: RC.decode6(d.poly), man: (d.man || []).map(m => ({ b: m.b, e: m.e, t: m.t, street: m.s })),
      controlIdx: d.controlIdx, legEnds: (d.controlIdx || []).slice(1), time: d.time, km: d.km, hasToll: !!d.hasToll, warnings: [] };
    const towns = (d.towns || []).map(t => ({ p: [t.lat, t.lon], r: t.r }));
    const pr = RC.routeProfile(res, towns);
    const alt = { title: d.title || d.name, controls: (d.controls || []).map(c => ({ p: [c.lat, c.lon], kind: c.kind, leg: c.leg })),
      res, towns, profile: pr, curv: pr.idx, level: d.level || 2, edited: d.edited,
      warnings: d.hasToll ? ['Aquesta ruta té algun tram de peatge.'] : [] };
    return { params, alt };
  }

  let savedCache = [];
  async function loadSaved() {
    $('#syncTxt').textContent = RC.store.mode === 'firebase'
      ? 'Sincronitzat amb el teu compte: les rutes es veuen igual a tots els aparells.'
      : (RC.store.configured() ? 'Entra amb Google (a dalt) per sincronitzar les rutes entre aparells. Ara es desen només aquí.'
        : 'Mode local: les rutes es desen només en aquest navegador fins que configuris Firebase.');
    try { savedCache = await RC.store.list('routes'); } catch (e) { savedCache = []; toast("No s'han pogut carregar les rutes."); }
    $('#savedList').innerHTML = savedCache.length ? savedCache.map((r, i) => `
      <li>
        <b>${esc(r.name)}</b>
        <span class="meta">${esc(new Date(r.created).toLocaleDateString('ca-ES'))} · ${r.vehicle === 'car' ? '370Z' : 'Street Triple'} · ${RC.fmtKm(r.km || 0)} · ${RC.fmtDur(r.time || 0)}</span>
        <span class="acts"><button type="button" class="ghost" data-open="${i}">Obre</button><button type="button" class="ghost" data-del="${i}">Esborra</button></span>
      </li>`).join('') : '<li class="empty">Encara no has desat cap ruta.</li>';
  }
  $('#savedList').addEventListener('click', async e => {
    const b = e.target.closest('button'); if (!b) return;
    if (b.dataset.open != null) {
      const d = savedCache[+b.dataset.open];
      const { params, alt } = deserialize(d);
      st.params = params; st.alts = [alt]; st.savedId = d.id; st.editing = false; st.undo = [];
      st.start = params.start ? { p: params.start, name: params.startName || coordName(params.start) } : null;
      st.end = params.end ? { p: params.end, name: params.endName || coordName(params.end) } : null;
      st.wps = params.wps.map((w, i) => ({ p: w, name: params.wpNames[i] || coordName(w) }));
      setRadio('veh', params.vehicle); setRadio('type', params.type === 'linear' ? 'lin' : 'circ');
      if (d.when) $('#when').value = d.when;
      syncForm(); showTab('plan');
      selectAlt(0, true);
      if ($('#saveName')) $('#saveName').value = d.name;
    } else if (b.dataset.del != null) {
      if (b.dataset.sure !== '1') { b.dataset.sure = '1'; b.textContent = 'Segur?'; return; }
      const d = savedCache[+b.dataset.del];
      try { await RC.store.remove('routes', d.id); if (st.savedId === d.id) st.savedId = null; loadSaved(); }
      catch (err) { toast("No s'ha pogut esborrar."); }
    }
  });

  $('#exportBtn').addEventListener('click', async () => {
    try {
      const data = await RC.store.exportAll();
      const d = new Date(), z = n => String(n).padStart(2, '0');
      download(`app-rutes-historial-${d.getFullYear()}-${z(d.getMonth() + 1)}-${z(d.getDate())}.json`, JSON.stringify(data), 'application/json');
      toast("Historial exportat. Desa'l a MEGA com a còpia.");
    } catch (e) { toast("No s'ha pogut exportar."); }
  });
  $('#importFile').addEventListener('change', async e => {
    const f = e.target.files[0]; if (!f) return;
    try {
      const n = await RC.store.importAll(JSON.parse(await f.text()));
      toast(`${n} rutes importades.`); loadSaved(); loadFavs();
    } catch (err) { toast("El fitxer no és una còpia vàlida de l'historial."); }
    e.target.value = '';
  });

  /* ---------- Pestanyes i compte ---------- */
  function showTab(t) {
    $$('.tabs button').forEach(b => b.classList.toggle('on', b.dataset.tab === t));
    $('#tab-plan').hidden = t !== 'plan';
    $('#tab-saved').hidden = t !== 'saved';
    if (t === 'saved') loadSaved();
  }
  $('.tabs').addEventListener('click', e => { const b = e.target.closest('button'); if (b) showTab(b.dataset.tab); });

  function renderAcct(u) {
    const el = $('#acct');
    if (!RC.store.configured()) { el.innerHTML = '<span class="who">Mode local</span>'; return; }
    el.innerHTML = u ? `<span class="who">${esc(u.displayName || u.email)}</span><button type="button" id="outBtn">Surt</button>`
      : '<button type="button" id="inBtn">Entra amb Google</button>';
  }
  $('#acct').addEventListener('click', async e => {
    if (e.target.id === 'inBtn') {
      try { await RC.store.signIn(); } catch (err) { toast("No s'ha pogut entrar: " + (err.code || err.message)); }
    } else if (e.target.id === 'outBtn') RC.store.signOut();
  });

  /* ---------- Inici ---------- */
  loadPrefs();
  $('#when').value = defaultWhen();
  $('#fuel').value = AUTONOMY[radio('veh')];
  syncForm(); renderPlan();
  RC.store.init(async u => {
    renderAcct(u);
    if (u) { const n = await RC.store.migrateLocal(); if (n) toast(`${n} elements d'aquest aparell pujats al teu compte.`); }
    loadFavs();
    if (!$('#tab-saved').hidden) loadSaved();
  });
  if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => {});
})(window.RC);
