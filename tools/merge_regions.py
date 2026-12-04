import json, re, sys, time
# Només carreteres que l'app pot fer servir (mateix criteri que isRoad a js/generator.js)
ROAD = re.compile(r'^[A-Z]{1,4}[- ]?\d')
is_road = lambda r: bool(r) and bool(ROAD.match(r) or re.match(r'^(Carretera|Route)\b', r, re.I))
# Ús: merge_regions.py <clau> <s,w,n,e> <"descripció"> fitxer1.json [fitxer2.json…] sortida.js
KEY, BBOX, DESC = sys.argv[1], [float(x) for x in sys.argv[2].split(',')], sys.argv[3]
srcs = sys.argv[4:-1]; dst = sys.argv[-1]
inb = lambda p: BBOX[0] <= p[0] <= BBOX[2] and BBOX[1] <= p[1] <= BBOX[3]
refs, ri, trams, towns, seen, tseen = [], {}, [], [], set(), set()
for s in srcs:
    d = json.load(open(s))
    for t in d['towns']:
        k = (round(t['p'][0], 2), round(t['p'][1], 2))
        if inb(t['p']) and k not in tseen:
            tseen.add(k); towns.append([t['p'][0], t['p'][1], t['r'], t['n']])
    for t in d['trams']:
        if not inb(t['m']) or not is_road(t['r']): continue
        k = (round(t['m'][0], 3), round(t['m'][1], 3), t['r'])
        if k in seen: continue
        seen.add(k)
        r = t['r']
        if r not in ri: ri[r] = len(refs); refs.append(r)
        trams.append(t['a'] + t['b'] + t['m'] + [t['km'], t['i'], t['c'], t['d'], t['t'], t['u'], ri[r]])
out = {'v': 2, 'built': time.strftime('%Y-%m-%d'), 'src': ' + '.join(x.split('/')[-1] for x in srcs), 'bbox': BBOX,
       'fields': 'a.lat,a.lon,b.lat,b.lon,m.lat,m.lon,km,index,class(0 autopista..5 local),culdesac,peatge,urba,ref',
       'refs': refs, 'towns': towns, 'trams': trams}
with open(dst, 'w') as fh:
    fh.write('/* Trams de carretera: %s (OpenStreetMap, Geofabrik). Generat amb tools/pbf_trams.py i tools/merge_regions.py. © OpenStreetMap contributors, ODbL. */\n' % DESC)
    fh.write('window.RC_DATA=window.RC_DATA||{};window.RC_DATA[%s]=' % json.dumps(KEY) + json.dumps(out, ensure_ascii=False, separators=(',', ':')) + ';\n')
print(len(trams), 'trams', len(towns), 'pobles', len(refs), 'refs')
