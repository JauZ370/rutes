# Rutes: fase 1

Web instal·lable que proposa 3 rutes de carreteres de corbes (circulars o lineals), permet retocar-les sobre el mapa i les divideix en etapes per navegar amb Google Maps.

## Provar-la ara mateix (sense instal·lar res)

Descomprimeix la carpeta i obre `index.html` amb Chrome. Funciona en **mode local**: les rutes es desen només en aquell navegador. Des d'un fitxer obert així, la "Ubicació actual" pot no funcionar; tria la sortida cercant-la o tocant el mapa.

## Posar-la en línia i sincronitzar-la (uns 20 minuts)

### 1. Firebase: dades sincronitzades

1. Ves a https://console.firebase.google.com i entra amb el teu compte de Google.
2. **Crea un projecte** (per exemple "app-rutes"). Google Analytics no cal: desactiva'l.
3. Menú **Build → Authentication → Comença**. A **Sign-in method**, activa **Google** i desa.
4. Menú **Build → Firestore Database → Crea una base de dades**.
   - Ubicació: `eur3 (europe-west)`.
   - Mode: **producció**.
   - Quan estigui creada, ves a la pestanya **Regles**, substitueix-ne el contingut pel del fitxer `firestore.rules` i prem **Publica**.
5. Engranatge **Configuració del projecte → Les teves apps → icona web `</>`**.
   - Registra l'app amb el nom "App Rutes". No cal marcar Firebase Hosting.
   - Copia els valors de `firebaseConfig` dins del fitxer `firebase-config.js` (apiKey, authDomain, etc.).
   - Aquestes claus no són secretes: la protecció la donen les regles del pas 4, que fan que només tu puguis llegir les teves dades.

### 2. GitHub Pages: allotjament gratuït amb https

1. A https://github.com crea un repositori públic anomenat `app-rutes`.
2. **Add file → Upload files**: arrossega-hi tot el contingut de la carpeta, amb les carpetes `css` i `js` incloses. Després prem **Commit**.
3. **Settings → Pages**:
   - Source: *Deploy from a branch*.
   - Branca: `main`, carpeta `/ (root)`.
   - Prem **Save**.
   - Al cap d'un minut, l'app serà a `https://EL-TEU-USUARI.github.io/app-rutes/`.
4. Torna a Firebase: **Authentication → Settings → Authorized domains → Add domain** i afegeix `EL-TEU-USUARI.github.io`.

### 3. Instal·lar-la al mòbil i a la tablet

Obre l'adreça amb Chrome, prem el menú ⋮ i tria **Afegeix a la pantalla d'inici** (o **Instal·la l'aplicació**). Entra amb Google (botó a dalt a la dreta). Les rutes que haguessis desat en mode local en aquell aparell es pugen al teu compte.

## Dades de carreteres de Catalunya

`data/catalunya.js` (≈250 KB comprimit) conté els 8.889 trams de carretera de Catalunya amb el seu índex de corbes, generats a partir de l'extracte d'OpenStreetMap de Geofabrik amb `tools/pbf_trams.py`. Dins de Catalunya l'app no depèn d'Overpass; fora, descarrega les zones d'Overpass i les guarda a l'aparell.

Per actualitzar-lo (un parell de cops l'any): descarrega `cataluna-latest.osm.pbf` de https://download.geofabrik.de/europe/spain.html i demana a Claude que el torni a processar.

## Com funciona

- **Rutes**: Valhalla, el servidor públic de FOSSGIS, amb el perfil de moto o de cotxe, sense pistes i evitant autopistes al tram de corbes. Si Valhalla no respon, fa servir OSRM, que no sap evitar autopistes; l'app ho avisa.
- **Índex de corbes**: corbes per km + revolts tancats per km (corba: radi < 175 m; revolt tancat: radi < 60 m). Suau < 6, revirada ≥ 6; els trams ≥ 14 (com l'accés a Mura) es marquen com a molt revirats.
- **Generador**: encadena 1-3 trams sencers del grau triat que encaixin amb la durada (estimant la llargada abans de calcular cap ruta), posa un punt de pas al mig de cada tram i proposa 3 rutes en direccions diferents. Cada proposta mostra el % del temps per carreteres revirades, suaus i per poblacions; si el grau triat no arriba al 60 % fora de poblacions, o si hi ha peatge, ho avisa.
- **Durada**: la del motor de rutes (Valhalla), que ja és prudent.
- **Etapes**: un punt de pas poc després de cada gir, amb una separació mínima segons la densitat triada, i com a màxim 9 per etapa. Cada etapa té un botó que obre la navegació a Google Maps des d'on siguis.
- **Combustible**: si la ruta supera l'autonomia que hi indiques menys 25 km de reserva, l'app t'avisa del km i l'etapa on cal repostar.

## Fitxers

- `index.html`, `css/app.css`: la interfície.
- `js/geo.js`: geometria i curvatura.
- `js/services.js`: serveis externs.
- `js/generator.js`: el generador.
- `js/stages.js`: les etapes, els enllaços i el GPX.
- `js/store.js`: el desament.
- `js/app.js`: la pantalla.
- `firebase-config.js`: la teva configuració.
- `firestore.rules`: les regles de seguretat.
