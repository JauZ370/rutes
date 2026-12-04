#!/usr/bin/env python3
"""Llegeix un extracte .osm.pbf d'OpenStreetMap (sense llibreries d'OSM) i genera els trams de
carretera amb el seu índex de corbes per a l'app Rutes.

Ús: python3 pbf_trams.py cataluna-latest.osm.pbf sortida.json

Índex de corbes d'un tram = corbes per km + revolts tancats per km, mesurat remostrejant cada 20 m i
calculant el radi del cercle pels punts a ±40 m (corba: radi < 175 m; revolt tancat: radi < 60 m).
Calibratge (rutes reals): N-260 1,6 · C-16 2,5 · C-1415 1,8 (suau) | BV-4031 7,4 · BV-1221 7,3 (revirada)
| LV-4001 10,2 · L-511 11,1 · Mura 13,6 (molt revirada).
"""
import json
import math
import struct
import sys
import time
import zlib

import numpy as np

KEEP = {'motorway', 'trunk', 'primary', 'secondary', 'tertiary', 'unclassified'}
# Vies que compten per saber si un extrem està connectat (no és un cul-de-sac per a un cotxe o una moto).
CONNECT = KEEP | {'motorway_link', 'trunk_link', 'primary_link', 'secondary_link', 'tertiary_link',
                  'residential', 'living_street', 'service', 'road'}
CLS_CODE = {'motorway': 0, 'trunk': 1, 'primary': 2, 'secondary': 3, 'tertiary': 4, 'unclassified': 5}


# ---------------------------------------------------------------- protobuf mínim
def varint(buf, pos):
    res = shift = 0
    while True:
        b = buf[pos]
        pos += 1
        res |= (b & 0x7f) << shift
        if b < 0x80:
            return res, pos
        shift += 7


def fields(buf):
    """Genera (camp, tipus, valor) d'un missatge protobuf. Valor: int o memoryview."""
    pos, n = 0, len(buf)
    while pos < n:
        key, pos = varint(buf, pos)
        f, t = key >> 3, key & 7
        if t == 0:
            v, pos = varint(buf, pos)
        elif t == 2:
            ln, pos = varint(buf, pos)
            v = buf[pos:pos + ln]
            pos += ln
        elif t == 1:
            v = buf[pos:pos + 8]
            pos += 8
        elif t == 5:
            v = buf[pos:pos + 4]
            pos += 4
        else:
            raise ValueError('tipus protobuf desconegut %d' % t)
        yield f, t, v


def packed(buf):
    """Decodifica una llista empaquetada de varints amb numpy (ràpid)."""
    a = np.frombuffer(buf, dtype=np.uint8)
    if a.size == 0:
        return np.zeros(0, dtype=np.uint64)
    ends = np.flatnonzero(a < 0x80)
    starts = np.empty_like(ends)
    starts[0] = 0
    starts[1:] = ends[:-1] + 1
    grp = np.repeat(np.arange(ends.size), ends - starts + 1)
    pos = np.arange(a.size) - starts[grp]
    vals = np.zeros(ends.size, dtype=np.uint64)
    np.add.at(vals, grp, (a & 0x7f).astype(np.uint64) << (7 * pos).astype(np.uint64))
    return vals


def zigzag(v):
    v = v.astype(np.int64)
    return (v >> 1) ^ -(v & 1)


# ---------------------------------------------------------------- lectura de blocs
def blocks(path):
    with open(path, 'rb') as fh:
        while True:
            h = fh.read(4)
            if len(h) < 4:
                return
            hl = struct.unpack('>I', h)[0]
            hdr = memoryview(fh.read(hl))
            btype, dsize = None, 0
            for f, t, v in fields(hdr):
                if f == 1:
                    btype = bytes(v).decode()
                elif f == 3:
                    dsize = v
            blob = memoryview(fh.read(dsize))
            if btype != 'OSMData':
                continue
            raw = None
            for f, t, v in fields(blob):
                if f == 1:
                    raw = bytes(v)
                elif f == 3:
                    raw = zlib.decompress(v)
            if raw is not None:
                yield memoryview(raw)


def parse_block(buf):
    strings, groups, gran, lat_off, lon_off = [], [], 100, 0, 0
    for f, t, v in fields(buf):
        if f == 1:
            strings = [bytes(s).decode('utf-8', 'replace') for ff, tt, s in fields(v) if ff == 1]
        elif f == 2:
            groups.append(v)
        elif f == 17:
            gran = v
        elif f == 19:
            lat_off = v
        elif f == 20:
            lon_off = v
    return strings, groups, gran, lat_off, lon_off


# ---------------------------------------------------------------- passada 1: vies i poblacions
def pass1(path):
    ways = []          # (id, highway, tags, refs np.int64)
    connect_refs = []  # arrays de nodes de totes les vies de CONNECT
    towns = []
    nb = 0
    for buf in blocks(path):
        nb += 1
        strings, groups, gran, lat_off, lon_off = parse_block(buf)
        for g in groups:
            for f, t, v in fields(g):
                if f == 3:  # way
                    wid, keys, vals, refs = 0, None, None, None
                    for ff, tt, vv in fields(v):
                        if ff == 1:
                            wid = vv
                        elif ff == 2:
                            keys = packed(vv)
                        elif ff == 3:
                            vals = packed(vv)
                        elif ff == 8:
                            refs = np.cumsum(zigzag(packed(vv)))
                    if keys is None or refs is None:
                        continue
                    tags = {strings[int(k)]: strings[int(x)] for k, x in zip(keys, vals)}
                    hw = tags.get('highway')
                    if hw in CONNECT and tags.get('area') != 'yes':
                        connect_refs.append(refs)
                        if hw in KEEP:
                            ways.append((wid, hw, tags, refs))
                elif f == 2:  # dense nodes: només busquem poblacions (place=city/town)
                    ids = lats = lons = kv = None
                    for ff, tt, vv in fields(v):
                        if ff == 1:
                            ids = np.cumsum(zigzag(packed(vv)))
                        elif ff == 8:
                            lats = np.cumsum(zigzag(packed(vv)))
                        elif ff == 9:
                            lons = np.cumsum(zigzag(packed(vv)))
                        elif ff == 10:
                            kv = packed(vv)
                    if kv is None or kv.size == 0:
                        continue
                    # kv: k v k v 0 k v 0 ... (un 0 separa nodes)
                    try:
                        place_i = strings.index('place')
                    except ValueError:
                        continue
                    if place_i not in kv:
                        continue
                    kvl = kv.tolist()
                    ni, i = 0, 0
                    while i < len(kvl):
                        if kvl[i] == 0:
                            ni += 1
                            i += 1
                            continue
                        tg = {}
                        while i < len(kvl) and kvl[i] != 0:
                            tg[strings[kvl[i]]] = strings[kvl[i + 1]]
                            i += 2
                        if tg.get('place') in ('city', 'town'):
                            towns.append({'lat': 1e-9 * (lat_off + gran * int(lats[ni])),
                                          'lon': 1e-9 * (lon_off + gran * int(lons[ni])),
                                          'name': tg.get('name', ''), 'place': tg['place'],
                                          'population': tg.get('population', '')})
        if nb % 200 == 0:
            print('  bloc', nb, 'vies', len(ways), file=sys.stderr)
    return ways, connect_refs, towns


# ---------------------------------------------------------------- passada 2: coordenades
def pass2(path, needed):
    """needed: np.int64 ordenat i únic. Retorna lat, lon alineats amb needed."""
    lat = np.full(needed.size, np.nan)
    lon = np.full(needed.size, np.nan)
    for buf in blocks(path):
        strings, groups, gran, lat_off, lon_off = parse_block(buf)
        for g in groups:
            for f, t, v in fields(g):
                if f != 2:
                    continue
                ids = la = lo = None
                for ff, tt, vv in fields(v):
                    if ff == 1:
                        ids = np.cumsum(zigzag(packed(vv)))
                    elif ff == 8:
                        la = np.cumsum(zigzag(packed(vv)))
                    elif ff == 9:
                        lo = np.cumsum(zigzag(packed(vv)))
                if ids is None:
                    continue
                pos = np.searchsorted(needed, ids)
                pos[pos >= needed.size] = 0
                hit = needed[pos] == ids
                lat[pos[hit]] = 1e-9 * (lat_off + gran * la[hit])
                lon[pos[hit]] = 1e-9 * (lon_off + gran * lo[hit])
    return lat, lon


# ---------------------------------------------------------------- geometria
def to_xy(lat, lon, lat0):
    return (lon * 111.32 * math.cos(math.radians(lat0)), lat * 110.57)


def curve_metrics(lat, lon):
    """Corbes/km, tancats/km, longitud (km) d'una polilínia."""
    lat0 = float(np.mean(lat))
    x, y = to_xy(lat, lon, lat0)
    seg = np.hypot(np.diff(x), np.diff(y))
    cu = np.concatenate([[0], np.cumsum(seg)])
    L = cu[-1]
    if L < 0.3:
        return 0.0, 0.0, L, 0.0, 0.0
    s = np.arange(0, L, 0.02)
    xs, ys = np.interp(s, cu, x), np.interp(s, cu, y)
    if xs.size < 5:
        return 0.0, 0.0, L, 0.0, 0.0
    ax, ay = xs[:-4] - xs[2:-2], ys[:-4] - ys[2:-2]
    cx, cy = xs[4:] - xs[2:-2], ys[4:] - ys[2:-2]
    A, C, B = np.hypot(ax, ay), np.hypot(cx, cy), np.hypot(ax - cx, ay - cy)
    area2 = np.abs(ax * cy - ay * cx)
    with np.errstate(divide='ignore', invalid='ignore'):
        r = np.where(area2 > 1e-12, A * B * C / (2 * area2), np.inf)

    def runs(mask):
        m = mask.astype(np.int8)
        return int(np.count_nonzero(np.diff(np.concatenate([[0], m])) == 1))

    return runs(r < 0.175) / L, runs(r < 0.06) / L, L, runs(r < 0.035) / L, float(np.mean(r < 0.175))


def town_radius(t):
    p = ''.join(ch for ch in str(t.get('population', '')) if ch.isdigit())
    if p:
        return min(5, max(1, 0.2 * math.sqrt(int(p) / 1000) + 0.64))
    return 2.4 if t.get('place') == 'city' else 1.2


# ---------------------------------------------------------------- trams
def build_stretches(ways, degree, lat_of, lon_of, towns):
    """Encadena vies consecutives de la mateixa carretera (ref, o nom si no en té) i les talla en
    trams entre cruïlles amb altres carreteres principals, de 2 a ~15 km."""
    def key(tags, hw):
        return (tags.get('ref') or tags.get('name') or ('#' + hw)).split(';')[0].strip()

    groups = {}
    for wid, hw, tags, refs in ways:
        groups.setdefault((key(tags, hw), hw), []).append((wid, tags, refs))

    # nodes que són cruïlla entre carreteres de KEEP diferents (per tallar trams)
    keep_deg = {}
    for wid, hw, tags, refs in ways:
        for n in refs.tolist():
            keep_deg[n] = keep_deg.get(n, 0) + 1

    tw = np.array([[t['lat'], t['lon'], town_radius(t)] for t in towns]) if towns else np.zeros((0, 3))
    out = []
    for (k, hw), ws in groups.items():
        # cadenes: unim vies que comparteixen extrem
        ends = {}
        for i, (wid, tags, refs) in enumerate(ws):
            for n in (int(refs[0]), int(refs[-1])):
                ends.setdefault(n, []).append(i)
        used = [False] * len(ws)
        for i in range(len(ws)):
            if used[i]:
                continue
            used[i] = True
            chain = list(ws[i][2].tolist())
            toll = ws[i][1].get('toll') == 'yes'
            for direction in (0, 1):
                while True:
                    end = chain[-1] if direction == 0 else chain[0]
                    nxt = [j for j in ends.get(end, []) if not used[j]]
                    if len(nxt) != 1 or len(ends.get(end, [])) > 2:
                        break
                    j = nxt[0]
                    used[j] = True
                    r = ws[j][2].tolist()
                    toll = toll or ws[j][1].get('toll') == 'yes'
                    if direction == 0:
                        chain += (r[1:] if r[0] == end else r[::-1][1:])
                    else:
                        chain = (r[:-1] if r[-1] == end else r[::-1][:-1]) + chain
            # tallem la cadena en trams
            ids = np.array(chain, dtype=np.int64)
            la, lo = lat_of(ids), lon_of(ids)
            ok = ~np.isnan(la)
            if ok.sum() < 3:
                continue
            ids, la, lo = ids[ok], la[ok], lo[ok]
            lat0 = float(np.mean(la))
            x, y = to_xy(la, lo, lat0)
            cu = np.concatenate([[0], np.cumsum(np.hypot(np.diff(x), np.diff(y)))])
            cuts, last = [0], 0.0
            for i2 in range(1, len(ids) - 1):
                if keep_deg.get(int(ids[i2]), 0) >= 2 and cu[i2] - last >= 2.0:
                    cuts.append(i2)
                    last = cu[i2]
                elif cu[i2] - last >= 15.0:
                    cuts.append(i2)
                    last = cu[i2]
            cuts.append(len(ids) - 1)
            if len(cuts) > 2 and cu[cuts[-1]] - cu[cuts[-2]] < 1.0:
                cuts.pop(-2)
            for a, b in zip(cuts[:-1], cuts[1:]):
                if b - a < 2:
                    continue
                sla, slo = la[a:b + 1], lo[a:b + 1]
                cpk, tpk, L, hpk, cfrac = curve_metrics(sla, slo)
                if L < 1.0:
                    continue
                urban = 0.0
                if tw.size:
                    d = np.hypot((sla[:, None] - tw[None, :, 0]) * 110.57,
                                 (slo[:, None] - tw[None, :, 1]) * 111.32 * math.cos(math.radians(lat0)))
                    urban = float(np.mean((d < tw[None, :, 2]).any(axis=1)))
                loose = int(degree(int(ids[a])) <= 1) + int(degree(int(ids[b])) <= 1)
                mid = len(sla) // 2
                out.append({
                    'a': [round(float(sla[0]), 5), round(float(slo[0]), 5)],
                    'b': [round(float(sla[-1]), 5), round(float(slo[-1]), 5)],
                    'm': [round(float(sla[mid]), 5), round(float(slo[mid]), 5)],
                    'km': round(L, 2), 'i': round(cpk + tpk, 2), 'cp': round(cpk, 2), 'tp': round(tpk, 2), 'hp': round(hpk, 2), 'cf': round(cfrac, 2), 'c': CLS_CODE[hw], 'r': k if not k.startswith('#') else '',
                    'u': round(urban, 2), 'd': loose, 't': int(toll)})
    return out


def main():
    src, dst = sys.argv[1], sys.argv[2]
    t0 = time.time()
    print('Passada 1: vies…', file=sys.stderr)
    ways, connect_refs, towns = pass1(src)
    print('  vies útils', len(ways), 'poblacions', len(towns), '%.0fs' % (time.time() - t0), file=sys.stderr)
    allref = np.concatenate(connect_refs)
    uniq, counts = np.unique(allref, return_counts=True)
    # Un node interior d'una via apareix 1 cop però té 2 veïns; per als extrems, comptem aparicions:
    # extrem amb 1 aparició = no toca cap altra via.
    def degree(n):
        p = np.searchsorted(uniq, n)
        return int(counts[p]) if p < uniq.size and uniq[p] == n else 0
    needed = np.unique(np.concatenate([w[3] for w in ways]))
    print('Passada 2: coordenades de', needed.size, 'nodes…', file=sys.stderr)
    lat, lon = pass2(src, needed)

    def lat_of(ids):
        return lat[np.searchsorted(needed, ids)]

    def lon_of(ids):
        return lon[np.searchsorted(needed, ids)]

    print('Construint trams…', file=sys.stderr)
    st = build_stretches(ways, degree, lat_of, lon_of, towns)
    tw = [{'p': [round(t['lat'], 5), round(t['lon'], 5)], 'r': round(town_radius(t), 2), 'n': t['name']} for t in towns]
    with open(dst, 'w') as fh:
        json.dump({'v': 1, 'src': src.split('/')[-1], 'built': time.strftime('%Y-%m-%d'), 'towns': tw, 'trams': st},
                  fh, ensure_ascii=False, separators=(',', ':'))
    print('Fet: %d trams, %d poblacions, %.0fs' % (len(st), len(tw), time.time() - t0), file=sys.stderr)


if __name__ == '__main__':
    main()
