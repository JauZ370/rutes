#!/usr/bin/env python3
"""Regenera data/radars-dgt.js a partir de l'inventari obert de radars de la DGT (DATEX2).

El fa servir la tasca automàtica de GitHub (.github/workflows/radars-dgt.yml) cada setmana, però també es pot
executar a mà:  python3 tools/radars_dgt.py
Si la DGT no respon o el fitxer sembla incomplet, no toca res i acaba amb error.
"""
import math
import os
import sys
import urllib.request
import xml.etree.ElementTree as ET

URLS = [
    'https://nap.dgt.es/datex2/dgt/PredefinedLocationsPublication/radares/content.xml',
    'https://infocar.dgt.es/datex2/dgt/PredefinedLocationsPublication/radares/content.xml',
]
NS = '{http://datex2.eu/schema/1_0/1_0}'
OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'data', 'radars-dgt.js')
MIN_RADARS = 300  # menys que això vol dir que el fitxer ha arribat tallat o ha canviat de format

HEADER = '''/* Radars de la DGT (fixos i de tram), de l'inventari obert DATEX2 de la DGT (nap.dgt.es,
   "Radares fijos DGT"). No inclou Catalunya ni el País Basc, que tenen les seves pròpies dades.
   Format: "lat×1e4,lon×1e4,carretera" per als fixos i "lat×1e4,lon×1e4,carretera,lat2×1e4,lon2×1e4" per als
   de tram (inici i final), separats per ";".
   Fitxer generat automàticament per tools/radars_dgt.py (tasca setmanal de GitHub): no l'editis a mà. */
'''


def fetch():
    last = None
    for url in URLS:
        try:
            req = urllib.request.Request(url, headers={'User-Agent': 'App-Rutes/1.0 (github.com/JauZ370/rutes)'})
            with urllib.request.urlopen(req, timeout=120) as r:
                return r.read()
        except Exception as e:  # provem la següent adreça
            last = e
            print(f'No s\'ha pogut baixar {url}: {e}', file=sys.stderr)
    raise SystemExit(f'Cap adreça de la DGT respon ({last}).')


def r4(v):
    return int(math.floor(float(v) * 1e4 + 0.5))


def coord(el):
    if el is None:
        return None
    la, lo = el.find(f'.//{NS}latitude'), el.find(f'.//{NS}longitude')
    if la is None or lo is None:
        return None
    return r4(la.text), r4(lo.text)


def road_of(loc):
    for tag in ('roadNumber', 'roadName', 'descriptor'):
        el = loc.find(f'.//{NS}{tag}')
        if el is not None:
            txt = ''.join(el.itertext()).strip()
            if txt:
                return ' '.join(txt.replace(';', ' ').replace(',', ' ').replace('"', ' ').split())
    return ''


def parse(xml_bytes):
    root = ET.fromstring(xml_bytes)
    pub = root.find(f'.//{NS}publicationTime')
    date = pub.text[:10] if pub is not None and pub.text else ''
    parts, seen = [], set()
    for st in root.iter(f'{NS}predefinedLocationSet'):
        tram = 'VelocidadMedia' in (st.get('id') or '')
        for loc in st.findall(f'{NS}predefinedLocation'):
            road = road_of(loc)
            if tram:
                a, b = coord(loc.find(f'.//{NS}from')), coord(loc.find(f'.//{NS}to'))
                if not a or not b:
                    continue
                s = f'{a[0]},{a[1]},{road},{b[0]},{b[1]}'
            else:
                a = coord(loc)
                if not a:
                    continue
                s = f'{a[0]},{a[1]},{road}'
            if s not in seen:
                seen.add(s)
                parts.append(s)
    return date, parts


def main():
    date, parts = parse(fetch())
    if len(parts) < MIN_RADARS:
        raise SystemExit(f'Només {len(parts)} radars: el fitxer de la DGT sembla incomplet. No es toca res.')
    js = HEADER + f'window.RC_RADARS_DGT = {{ date: \'{date}\', d: "{";".join(parts)}" }};\n'
    old = open(OUT, encoding='utf-8').read() if os.path.exists(OUT) else ''
    if old == js:
        print(f'Sense canvis ({len(parts)} radars, publicació {date}).')
        return
    with open(OUT, 'w', encoding='utf-8') as f:
        f.write(js)
    print(f'Actualitzat: {len(parts)} radars, publicació {date}.')


if __name__ == '__main__':
    main()
