/* Serveis externs: càlcul de rutes (Valhalla, OSRM de reserva), carreteres (Overpass), cerca (Photon). */
(function (RC) {
  // Valhalla és prudent amb aquestes carreteres: comparat amb Google Maps en 3 rutes reals des de Terrassa
  // (89→71, 96→72, 77→64 min), Google dona de mitjana un 21 % menys. Ajustem perquè s'hi acosti.
  const TIME_FACTOR = 0.79;
  const VALHALLA = 'https://valhalla1.openstreetmap.de/route';
  const OSRM = 'https://routing.openstreetmap.de/routed-car/route/v1/driving/';
  // Diversos servidors d'Overpass: si un està caigut o saturat, provem el següent.
  const OVERPASS = ['https://overpass-api.de/api/interpreter', 'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
    'https://overpass.private.coffee/api/interpreter'];
  const PHOTON = 'https://photon.komoot.io';

  const sleep = ms => new Promise(r => setTimeout(r, ms));

  async function getJSON(url, opt = {}, ms = 30000) {
    const ac = new AbortController();
    const t = setTimeout(() => ac.abort(), ms);
    try {
      const r = await fetch(url, { ...opt, signal: ac.signal });
      if (!r.ok) {
        let txt = '';
        try { txt = await r.text(); } catch (e) { /* res */ }
        throw new Error('HTTP ' + r.status + ' ' + txt.slice(0, 200));
      }
      return await r.json();
    } finally { clearTimeout(t); }
  }

  // Ús respectuós dels servidors públics: com a màxim ~1 petició per segon.
  let last = 0;
  async function gate() {
    const w = last + 1100 - Date.now();
    if (w > 0) await sleep(w);
    last = Date.now();
  }

  function costingOpts(o) {
    const base = { use_highways: o.hw, use_tolls: o.tolls ? 0 : 0.5, use_ferry: 0, exclude_unpaved: true };
    if (o.costing === 'motorcycle') base.use_trails = 0;
    return { [o.costing]: base };
  }

  async function routeValhalla(pts, o) {
    const locations = pts.map((p, i) => ({
      lat: +p[0].toFixed(6), lon: +p[1].toFixed(6),
      // break_through: punt de pas que talla tram però no permet fer mitja volta.
      type: (i === 0 || i === pts.length - 1) ? 'break' : (o.via ? 'break' : 'break_through')
    }));
    const body = { locations, costing: o.costing, costing_options: costingOpts(o),
      directions_options: { units: 'kilometers' } };
    await gate();
    const d = await getJSON(VALHALLA + '?json=' + encodeURIComponent(JSON.stringify(body)), {}, 45000);
    if (!d.trip) throw new Error(d.error || 'Sense ruta');
    const coords = [], man = [], legEnds = [];
    for (const leg of d.trip.legs) {
      const sh = RC.decode6(leg.shape);
      const off = coords.length ? coords.length - 1 : 0;
      if (coords.length) sh.shift();
      for (const p of sh) coords.push(p);
      for (const m of leg.maneuvers) man.push({ b: m.begin_shape_index + off, e: m.end_shape_index + off,
        t: m.time * TIME_FACTOR, street: (m.street_names || []).join(' / ') });
      legEnds.push(coords.length - 1);
    }
    return { coords, man, legEnds, time: d.trip.summary.time * TIME_FACTOR, km: d.trip.summary.length, engine: 'Valhalla',
      hasToll: !!(d.trip.summary.has_toll || d.trip.legs.some(l => l.summary && l.summary.has_toll)) };
  }

  async function routeOSRM(pts) {
    await gate();
    const q = pts.map(p => p[1].toFixed(6) + ',' + p[0].toFixed(6)).join(';');
    const d = await getJSON(OSRM + q + '?overview=false&steps=true&geometries=polyline6', {}, 45000);
    if (d.code !== 'Ok') throw new Error(d.message || d.code);
    const coords = [], man = [], legEnds = [];
    for (const leg of d.routes[0].legs) {
     for (const s of leg.steps) {
      const g = RC.decode6(s.geometry);
      const b = coords.length ? coords.length - 1 : 0;
      if (coords.length) g.shift();
      for (const p of g) coords.push(p);
      man.push({ b, e: Math.max(b, coords.length - 1), t: s.duration * TIME_FACTOR, street: s.name || '' });
     }
     legEnds.push(coords.length - 1);
    }
    return { coords, man, legEnds, time: d.routes[0].duration * TIME_FACTOR, km: d.routes[0].distance / 1000, engine: 'OSRM' };
  }

  /* El servidor públic de Valhalla accepta com a màxim 10 punts per consulta: si n'hi ha més,
     partim la ruta en trossos que comparteixen el punt d'unió i els ajuntem. */
  const MAX_LOC = 10;
  async function route(pts, o) {
    if (pts.length <= MAX_LOC) return route1(pts, o);
    const parts = [];
    for (let i = 0; i < pts.length - 1; i += MAX_LOC - 1) parts.push(await route1(pts.slice(i, Math.min(pts.length, i + MAX_LOC)), o));
    return concatRoutes(parts);
  }

  let valhallaDown = 0;
  async function route1(pts, o) {
    if (valhallaDown < 3) {
      try { const r = await routeValhalla(pts, o); valhallaDown = 0; return r; }
      catch (e1) {
        console.warn('Valhalla', e1);
        if (e1.name === 'AbortError' || e1 instanceof TypeError) valhallaDown++;
        else if (!o.via) {
          try { return await routeValhalla(pts, { ...o, via: true }); } catch (e2) { console.warn('Valhalla via', e2); }
        }
      }
    }
    // Reserva: OSRM no sap evitar autopistes; ho avisem a la interfície.
    const r = await routeOSRM(pts);
    r.warning = 'Ruta calculada amb el servidor de reserva (no evita autopistes).';
    return r;
  }

  function concatRoutes(parts) {
    const coords = [], man = [], legEnds = [];
    let time = 0, km = 0, hasToll = false;
    const warnings = new Set();
    for (const r of parts) {
      const off = coords.length ? coords.length - 1 : 0;
      const c = coords.length ? r.coords.slice(1) : r.coords;
      for (const p of c) coords.push(p);
      for (const m of r.man) man.push({ ...m, b: m.b + off, e: m.e + off });
      for (const e of r.legEnds) legEnds.push(e + off);
      time += r.time; km += r.km;
      if (r.warning) warnings.add(r.warning);
      if (r.hasToll) hasToll = true;
    }
    return { coords, man, legEnds, time, km, hasToll, warnings: [...warnings] };
  }

  /* Carreteres (OpenStreetMap, via Overpass) amb la seva curvatura, i poblacions grans per evitar-les.
     Les dades es demanen per quadrícules de 0,5° (~50 km) i es guarden a l'aparell durant 60 dies,
     perquè els servidors d'Overpass sovint estan saturats. */
  const TILE = 0.5, TILE_DAYS = 60, ALL_CLS = 'primary|secondary|tertiary|unclassified';
  function townRadius(t) {
    const pop = parseInt(String((t && t.population) || '').replace(/\D/g, ''), 10);
    if (pop > 0) return RC.clamp(0.2 * Math.sqrt(pop / 1000) + 0.64, 1, 5);
    return t && t.place === 'city' ? 2.4 : 1.2;
  }

  // Petita capa sobre IndexedDB (si no està disponible, només memòria).
  let dbp = null;
  function idb() {
    if (dbp) return dbp;
    dbp = new Promise(res => {
      try {
        const rq = indexedDB.open('rutes', 1);
        rq.onupgradeneeded = () => rq.result.createObjectStore('tiles');
        rq.onsuccess = () => res(rq.result);
        rq.onerror = () => res(null);
      } catch (e) { res(null); }
    });
    return dbp;
  }
  async function idbGet(k) {
    const db = await idb(); if (!db) return null;
    return new Promise(res => { try { const r = db.transaction('tiles').objectStore('tiles').get(k); r.onsuccess = () => res(r.result || null); r.onerror = () => res(null); } catch (e) { res(null); } });
  }
  async function idbPut(k, v) {
    const db = await idb(); if (!db) return;
    try { db.transaction('tiles', 'readwrite').objectStore('tiles').put(v, k); } catch (e) { /* sense espai */ }
  }

  let lastOverpass = 0;
  async function overpass(q, onProgress) {
    for (const ep of OVERPASS) {
      const w = lastOverpass + 1500 - Date.now();
      if (w > 0) await sleep(w);
      lastOverpass = Date.now();
      try {
        const d = await getJSON(ep, { method: 'POST', body: new URLSearchParams({ data: q }) }, 60000);
        // Una quadrícula sense cap element sol ser una resposta tallada pel servidor: no la donem per bona.
        if (!d || !Array.isArray(d.elements) || d.remark || !d.elements.length) throw new Error('Resposta no vàlida ' + (d && d.remark || ''));
        return d;
      } catch (e) {
        console.warn('Overpass', ep, e);
        if (String(e).includes('429')) await sleep(4000);
      }
    }
    return null;
  }

  /* Converteix una resposta d'Overpass (una quadrícula) en trams amb el mateix format que el fitxer de
     Catalunya: {a, b, m, km, i (índex de corbes), c (classe), d (extrems sense sortida), t (peatge), u, r}. */
  const CLS = { motorway: 0, trunk: 1, primary: 2, secondary: 3, tertiary: 4, unclassified: 5 };
  function processTile(d, bbox) {
    const [s, w, n, e] = bbox, towns = [], raw = [];
    for (const el of d.elements) {
      if (el.type === 'node') towns.push({ p: [el.lat, el.lon], r: townRadius(el.tags), name: (el.tags && el.tags.name) || '' });
      else if (el.geometry && el.geometry.length >= 3) raw.push(el);
    }
    const deg = new Map();
    for (const el of raw) for (const nd of el.nodes || []) deg.set(nd, (deg.get(nd) || 0) + 1);
    const m = 0.004;
    const inner = g => g.lat > s + m && g.lat < n - m && g.lon > w + m && g.lon < e - m;
    const trams = [];
    for (const el of raw) {
      const c = el.geometry.map(g => [g.lat, g.lon]);
      const st = RC.curveStats(c);
      if (st.km < 1) continue;
      const nd = el.nodes || [], g0 = el.geometry[0], g1 = el.geometry[el.geometry.length - 1];
      const tg = el.tags || {};
      const mid = RC.pointAtKm(c, RC.cumKm(c), st.km / 2).p;
      trams.push({ a: c[0], b: c[c.length - 1], m: mid, km: st.km, i: st.i, c: CLS[tg.highway] ?? 5,
        d: nd.length ? (deg.get(nd[0]) === 1 && inner(g0)) + (deg.get(nd[nd.length - 1]) === 1 && inner(g1)) : 0,
        t: tg.toll === 'yes' ? 1 : 0, u: RC.inTowns(mid, towns) ? 1 : 0, r: tg.ref || tg.name || '' });
    }
    return { trams, towns };
  }

  const tileMem = new Map();
  async function loadTile(ti, tj, onProgress) {
    const key = 'v2:' + ti + ':' + tj;
    if (tileMem.has(key)) return tileMem.get(key);
    const cached = await idbGet(key);
    if (cached && Date.now() - cached.t < TILE_DAYS * 864e5) { tileMem.set(key, cached); return cached; }
    const bbox = [ti * TILE, tj * TILE, (ti + 1) * TILE, (tj + 1) * TILE];
    const bb = bbox.map(v => v.toFixed(3)).join(',');
    onProgress && onProgress('Descarregant les carreteres de la zona (només la primera vegada)…');
    const d = await overpass(`[out:json][timeout:55];(way["highway"~"^(${ALL_CLS})$"]["junction"!="roundabout"](${bb});node["place"~"^(city|town)$"](${bb}););out geom;`, onProgress);
    if (!d) return cached || null;
    const tile = { t: Date.now(), ...processTile(d, bbox) };
    tileMem.set(key, tile);
    idbPut(key, tile);
    return tile;
  }

  /* Fitxer de trams de Catalunya (data/catalunya.js), carregat a demanda amb una etiqueta <script>
     perquè funcioni també obrint index.html com a fitxer. */
  let catP = null;
  function loadCatalunya() {
    if (catP) return catP;
    catP = new Promise(res => {
      if (window.RC_TRAMS) return res(window.RC_TRAMS);
      const sc = document.createElement('script');
      sc.src = 'data/catalunya.js';
      sc.onload = () => res(window.RC_TRAMS || null);
      sc.onerror = () => res(null);
      document.head.appendChild(sc);
    }).then(D => {
      if (!D) return null;
      const trams = D.trams.map(x => ({ a: [x[0], x[1]], b: [x[2], x[3]], m: [x[4], x[5]], km: x[6], i: x[7], c: x[8], d: x[9], t: x[10], u: x[11], r: D.refs[x[12]] }));
      const towns = D.towns.map(x => ({ p: [x[0], x[1]], r: x[2], name: x[3] }));
      return { bbox: D.bbox, trams, towns, built: D.built };
    });
    return catP;
  }

  /* Trams i poblacions dins d'un radi. Dins de Catalunya, del fitxer; fora, d'Overpass per quadrícules. */
  async function loadZone(center, radiusKm, onProgress) {
    const dLat = radiusKm / 111, dLon = radiusKm / (111 * Math.cos(center[0] * Math.PI / 180));
    const s = center[0] - dLat, n = center[0] + dLat, w = center[1] - dLon, e = center[1] + dLon;
    const inBox = (p) => p[0] > s && p[0] < n && p[1] > w && p[1] < e;
    const cat = typeof document !== 'undefined' ? await loadCatalunya() : null;
    if (cat) {
      const [cs, cw, cn, ce] = cat.bbox;
      if (s >= cs && n <= cn && w >= cw && e <= ce) {
        return { trams: cat.trams.filter(t => inBox(t.m)), towns: cat.towns.filter(t => inBox(t.p)), failed: false, source: 'catalunya' };
      }
    }
    const trams = [], towns = [];
    let failed = false;
    for (let ti = Math.floor(s / TILE); ti <= Math.floor(n / TILE); ti++) {
      for (let tj = Math.floor(w / TILE); tj <= Math.floor(e / TILE); tj++) {
        // Si la quadrícula és dins de Catalunya, la traiem del fitxer.
        if (cat) {
          const [cs, cw, cn, ce] = cat.bbox;
          if (ti * TILE >= cs && (ti + 1) * TILE <= cn && tj * TILE >= cw && (tj + 1) * TILE <= ce) {
            const inT = p => p[0] >= ti * TILE && p[0] < (ti + 1) * TILE && p[1] >= tj * TILE && p[1] < (tj + 1) * TILE;
            for (const x of cat.trams) if (inT(x.m) && inBox(x.m)) trams.push(x);
            for (const x of cat.towns) if (inT(x.p)) towns.push(x);
            continue;
          }
        }
        const t = await loadTile(ti, tj, onProgress);
        if (!t) { failed = true; continue; }
        for (const x of t.trams) if (inBox(x.m)) trams.push(x);
        for (const x of t.towns) towns.push(x);
      }
    }
    return { trams, towns, failed, source: 'overpass' };
  }

  async function search(q, near) {
    let url = PHOTON + '/api/?limit=6&q=' + encodeURIComponent(q);
    if (near) url += `&lat=${near[0]}&lon=${near[1]}`;
    const d = await getJSON(url, {}, 15000);
    return (d.features || []).map(f => {
      const p = f.properties || {};
      const name = [p.name, p.street && (p.street + (p.housenumber ? ' ' + p.housenumber : '')), p.city || p.town || p.village, p.county]
        .filter(Boolean).filter((v, i, a) => a.indexOf(v) === i).join(', ');
      return { name: name || 'Lloc sense nom', p: [f.geometry.coordinates[1], f.geometry.coordinates[0]] };
    });
  }

  async function reverse(p) {
    try {
      const d = await getJSON(`${PHOTON}/reverse?lat=${p[0]}&lon=${p[1]}`, {}, 10000);
      const f = (d.features || [])[0];
      if (!f) return null;
      const pr = f.properties;
      return [pr.name, pr.city || pr.town || pr.village].filter(Boolean).join(', ') || null;
    } catch (e) { return null; }
  }

  Object.assign(RC, { route, concatRoutes, loadZone, loadCatalunya, search, reverse, sleep });
})(window.RC = window.RC || {});
