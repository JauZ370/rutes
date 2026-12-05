# Actualitzar els radars de la DGT (data/radars-dgt.js)

**Normalment no cal fer res:** la tasca automàtica de GitHub `.github/workflows/radars-dgt.yml` executa
`tools/radars_dgt.py` cada dilluns i, si la DGT ha canviat res, actualitza el fitxer. Si la tasca falla
(GitHub t'envia un correu), pots fer-ho a mà amb el procediment de sota.

## A mà

El servidor de la DGT no deixa que l'app llegeixi el fitxer des d'una altra web. Per això els radars de la DGT
van en un fitxer de l'app que cal refer de tant en tant (un parell de cops l'any). Els del Servei Català de
Trànsit es llegeixen en directe i no cal fer res.

1. Obre aquesta adreça a Chrome, a l'ordinador:
   https://nap.dgt.es/datex2/dgt/PredefinedLocationsPublication/radares/content.xml
2. Prem F12, ves a la pestanya **Console**, enganxa-hi aquest codi i prem Retorn:

```js
(async () => {
  const t = await (await fetch(location.href)).text();
  const doc = new DOMParser().parseFromString(t, 'application/xml'), NS = 'http://datex2.eu/schema/1_0/1_0';
  const q = (el, n) => el.getElementsByTagNameNS(NS, n);
  const c = el => { const a = q(el, 'latitude')[0], b = q(el, 'longitude')[0]; return a && b ? [Math.round(+a.textContent * 1e4), Math.round(+b.textContent * 1e4)] : null; };
  const seen = new Set(), parts = [];
  for (const s of q(doc, 'predefinedLocationSet')) {
    const tram = s.getAttribute('id').includes('VelocidadMedia');
    for (const loc of [...s.children].filter(x => x.localName === 'predefinedLocation')) {
      const road = ((q(loc, 'roadNumber')[0] || q(loc, 'roadName')[0] || q(loc, 'descriptor')[0] || {}).textContent || '').trim().replace(/[;,"]/g, ' ');
      const a = tram ? c(q(loc, 'from')[0]) : c(loc), b = tram ? c(q(loc, 'to')[0]) : null;
      if (!a || (tram && !b)) continue;
      const str = a.join(',') + ',' + road + (b ? ',' + b.join(',') : '');
      if (!seen.has(str)) { seen.add(str); parts.push(str); }
    }
  }
  const date = (q(doc, 'publicationTime')[0] || {}).textContent.slice(0, 10);
  copy(`window.RC_RADARS_DGT = { date: '${date}', d: "${parts.join(';')}" };\n`);
  console.log(parts.length + ' radars copiats al porta-retalls');
})();
```

3. Obre `data/radars-dgt.js`, substitueix la línia que comença per `window.RC_RADARS_DGT` pel que tens al
   porta-retalls (Ctrl+V) i desa. Puja el fitxer a GitHub, a la carpeta `data`.
