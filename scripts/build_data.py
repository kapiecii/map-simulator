#!/usr/bin/env python3
"""
Build pre-processed region dataset for World Map Country Mover Simulator.

Sources:
- Geometry: Natural Earth 1:50m Admin 0 Countries & Map Subunits (Public Domain)
- Surface Area: World Bank Indicator AG.SRF.TOTL.K2 (Surface area, sq. km),
  with documented UN / Official fallbacks for overseas territories not listed separately.
"""

import json
import math
import os
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DATA_DIR = ROOT / "data"

W_WORLD = 1024.0
MAX_LAT = 85.0511
DEG2RAD = math.pi / 180.0
RAD2DEG = 180.0 / math.pi

# Explicit overrides where World Bank AG.SRF.TOTL.K2 differs in definition from
# total surface area (land + inland water) of the mapped geographic unit:
# - CAN: World Bank 2024 includes marine waters (15.63M); standard land+inland water is 9,984,670 km^2.
# - GRL: World Bank reports ice-free area only (410,449); total area incl. ice sheet is 2,166,086 km^2.
# - FRA: Metropolitan France only (overseas departments are independent regions here).
AREA_OVERRIDES = {
    "CAN": (9984670.0, "2023", "UN / Statistics Canada"),
    "GRL": (2166086.0, "2023", "UN / Statistics Greenland"),
    "FRA": (551695.0, "2023", "INSEE (Metropolitan France)"),
    "IOA": (149.0, "2023", "Geoscience Australia"),
    "ATC": (5.0, "2023", "Geoscience Australia"),
    "CSI": (3.0, "2023", "Geoscience Australia"),
}

# Fallback surface areas (total area: land + inland water, km^2) for territories
# not separately reported in World Bank AG.SRF.TOTL.K2.
# Sources: UN Demographic Yearbook / CIA World Factbook / Official national statistics.
FALLBACK_AREAS = {
    "GUF": (83534.0, "2023", "UN / INSEE"),
    "GLP": (1628.0, "2023", "UN / INSEE"),
    "MTQ": (1128.0, "2023", "UN / INSEE"),
    "REU": (2512.0, "2023", "UN / INSEE"),
    "MYT": (374.0, "2023", "UN / INSEE"),
    "TWN": (36197.0, "2023", "UN / Official"),
    "VAT": (0.49, "2023", "UN Demographic Yearbook"),
    "FLK": (12173.0, "2023", "UN Demographic Yearbook"),
    "SAH": (266000.0, "2023", "UN Demographic Yearbook"),
    "ESH": (266000.0, "2023", "UN Demographic Yearbook"),
    "KOS": (10887.0, "2023", "UN / Official"),
    "SOL": (176120.0, "2023", "Official estimate"),
    "CYN": (3355.0, "2023", "Official estimate"),
    "ATA": (14200000.0, "2023", "CIA World Factbook"),
    "ATF": (7747.0, "2023", "INSEE / Official"),
    "SGS": (3903.0, "2023", "CIA World Factbook"),
    "IOT": (60.0, "2023", "CIA World Factbook"),
    "SHN": (394.0, "2023", "UN Demographic Yearbook"),
    "PCN": (47.0, "2023", "CIA World Factbook"),
    "AIA": (91.0, "2023", "UN Demographic Yearbook"),
    "MSR": (102.0, "2023", "UN Demographic Yearbook"),
    "JEY": (116.0, "2023", "UN Demographic Yearbook"),
    "GGY": (78.0, "2023", "UN Demographic Yearbook"),
    "NIU": (260.0, "2023", "UN Demographic Yearbook"),
    "COK": (236.0, "2023", "UN Demographic Yearbook"),
    "SPM": (242.0, "2023", "UN / INSEE"),
    "WLF": (142.0, "2023", "UN / INSEE"),
    "BLM": (21.0, "2023", "UN / INSEE"),
    "ALA": (1580.0, "2023", "Official (Statistics Finland)"),
    "ALD": (1580.0, "2023", "Official (Statistics Finland)"),
    "HMD": (368.0, "2023", "CIA World Factbook"),
    "NFK": (36.0, "2023", "UN Demographic Yearbook"),
    "KAS": (2500.0, "2023", "Estimated area"),
}

# Preferred Japanese names where Natural Earth NAME_JA may be missing or awkward
JA_NAME_OVERRIDES = {
    "TWN": "台湾",
    "KOS": "コソボ",
    "CYN": "北キプロス",
    "FRA": "フランス（本土）",
    "GUF": "フランス領ギアナ",
    "PRI": "プエルトリコ",
    "GRL": "グリーンランド",
    "RUS": "ロシア",
    "CAN": "カナダ",
    "JPN": "日本",
    "USA": "アメリカ合衆国",
    "GBR": "イギリス",
    "CHN": "中国",
    "KOR": "韓国",
    "PRK": "北朝鮮",
    "ATA": "南極大陸",
}


def clamp_lat(lat: float) -> float:
    return max(-MAX_LAT, min(MAX_LAT, lat))


def lon_to_x(lon: float) -> float:
    return ((lon + 180.0) / 360.0) * W_WORLD


def lat_to_y(lat: float) -> float:
    clamped = clamp_lat(lat)
    rad = clamped * DEG2RAD
    merc = math.log(math.tan(math.pi / 4.0 + rad / 2.0))
    return (0.5 - merc / (2.0 * math.pi)) * W_WORLD


def unwrap_ring(ring):
    """Unwrap sequential longitude jumps > 180 degrees within a single ring."""
    if not ring:
        return []
    out = [[ring[0][0], ring[0][1]]]
    for lon, lat in ring[1:]:
        prev_lon = out[-1][0]
        adj_lon = lon
        while adj_lon - prev_lon > 180.0:
            adj_lon -= 360.0
        while adj_lon - prev_lon < -180.0:
            adj_lon += 360.0
        out.append([adj_lon, lat])
    return out


def ring_signed_area_and_centroid(ring):
    """Planar shoelace area (weighted by cos(mean_lat)) and centroid of an unwrapped ring."""
    n = len(ring)
    if n < 3:
        return 0.0, ring[0][0] if ring else 0.0, ring[0][1] if ring else 0.0
    area2 = 0.0
    cx = 0.0
    cy = 0.0
    for i in range(n):
        x0, y0 = ring[i]
        x1, y1 = ring[(i + 1) % n]
        cross = x0 * y1 - x1 * y0
        area2 += cross
        cx += (x0 + x1) * cross
        cy += (y0 + y1) * cross
    if abs(area2) < 1e-12:
        mean_x = sum(p[0] for p in ring) / n
        mean_y = sum(p[1] for p in ring) / n
        return 1e-9, mean_x, mean_y
    cx /= 3.0 * area2
    cy /= 3.0 * area2
    # Approximate spherical area weight: planar deg^2 * cos(lat)
    weight = abs(area2) * 0.5 * max(0.01, math.cos(clamp_lat(cy) * DEG2RAD))
    return weight, cx, cy


def compute_geographic_centroid(polygons):
    """
    Compute area-weighted geographic centroid on the unit sphere so antimeridian
    crossings (Russia, Fiji, Kiribati, USA, etc.) are handled without distortion.
    """
    sx = sy = sz = 0.0
    total_w = 0.0
    for poly in polygons:
        outer = unwrap_ring(poly[0])
        w, cx, cy = ring_signed_area_and_centroid(outer)
        lat_rad = cy * DEG2RAD
        lon_rad = cx * DEG2RAD
        sx += w * math.cos(lat_rad) * math.cos(lon_rad)
        sy += w * math.cos(lat_rad) * math.sin(lon_rad)
        sz += w * math.sin(lat_rad)
        total_w += w

    if total_w <= 0.0:
        return 0.0, 0.0

    r = math.sqrt(sx * sx + sy * sy + sz * sz)
    if r < 1e-12:
        # e.g., symmetric around pole
        return 0.0, -75.0 if sz < 0 else 75.0

    lon = math.atan2(sy, sx) * RAD2DEG
    lat = math.asin(max(-1.0, min(1.0, sz / r))) * RAD2DEG
    return lon, clamp_lat(lat)


def normalize_polygons(geometry):
    gtype = geometry["type"]
    coords = geometry["coordinates"]
    if gtype == "Polygon":
        return [coords]
    elif gtype == "MultiPolygon":
        return coords
    return []


def build_local_svg_path(polygons, centroid_lon, centroid_lat):
    """
    Unwrap every polygon relative to centroid_lon, project to Web Mercator,
    and emit a compact SVG path string in local coordinates centered at (cx0, cy0).
    """
    cx0 = lon_to_x(centroid_lon)
    cy0 = lat_to_y(centroid_lat)

    parts = []
    min_x = float("inf")
    max_x = float("-inf")
    min_y = float("inf")
    max_y = float("-inf")

    for poly in polygons:
        if not poly:
            continue
        # Determine longitude shift for the polygon based on its outer ring
        outer = unwrap_ring(poly[0])
        if len(outer) < 3:
            continue
        mean_lon = sum(p[0] for p in outer) / len(outer)
        shift = 0.0
        while mean_lon + shift - centroid_lon > 180.0:
            shift -= 360.0
        while mean_lon + shift - centroid_lon < -180.0:
            shift += 360.0

        for ring_idx, raw_ring in enumerate(poly):
            ring = unwrap_ring(raw_ring)
            if len(ring) < 3:
                continue
            # Ensure inner rings align with outer ring shift
            if ring_idx > 0:
                r_mean = sum(p[0] for p in ring) / len(ring)
                r_shift = shift
                while r_mean + r_shift - (mean_lon + shift) > 180.0:
                    r_shift -= 360.0
                while r_mean + r_shift - (mean_lon + shift) < -180.0:
                    r_shift += 360.0
            else:
                r_shift = shift

            cmds = []
            prev_pt = None
            for lon, lat in ring:
                lx = round(lon_to_x(lon + r_shift) - cx0, 2)
                ly = round(lat_to_y(lat) - cy0, 2)
                if prev_pt is not None and lx == prev_pt[0] and ly == prev_pt[1]:
                    continue
                prev_pt = (lx, ly)
                if lx < min_x:
                    min_x = lx
                if lx > max_x:
                    max_x = lx
                if ly < min_y:
                    min_y = ly
                if ly > max_y:
                    max_y = ly
                if not cmds:
                    cmds.append(f"M{lx:g},{ly:g}")
                else:
                    cmds.append(f"L{lx:g},{ly:g}")
            if len(cmds) >= 3:
                parts.append("".join(cmds) + "Z")

    bbox = [
        round(min_x, 2) if min_x != float("inf") else 0,
        round(min_y, 2) if min_y != float("inf") else 0,
        round(max_x, 2) if max_x != float("-inf") else 0,
        round(max_y, 2) if max_y != float("-inf") else 0,
    ]
    return "".join(parts), bbox


def main():
    countries_fc = json.loads((DATA_DIR / "raw_countries.geojson").read_text(encoding="utf-8"))
    subunits_fc = json.loads((DATA_DIR / "raw_subunits.geojson").read_text(encoding="utf-8"))
    wb_raw = json.loads((DATA_DIR / "raw_worldbank_area.json").read_text(encoding="utf-8"))

    wb_last_updated = wb_raw[0].get("lastupdated", "unknown")
    wb_map = {}
    for entry in wb_raw[1]:
        iso3 = entry.get("countryiso3code")
        val = entry.get("value")
        date = entry.get("date")
        if iso3 and val is not None:
            wb_map[iso3] = (float(val), str(date))

    # Build combined feature list:
    # Start from ne_50m_admin_0_countries, replacing France with Metropolitan France (FXX + FXC)
    # and its 5 overseas departments (GUF, GLP, MTQ, REU, MYT) from ne_50m_admin_0_map_subunits.
    features = []
    for feat in countries_fc["features"]:
        props = feat["properties"]
        if props.get("ADM0_A3") == "FRA":
            continue
        features.append((feat, False))

    fra_main_polys = []
    fra_main_props = None
    for feat in subunits_fc["features"]:
        props = feat["properties"]
        if props.get("ADMIN") != "France":
            continue
        su_a3 = props.get("SU_A3")
        if su_a3 in ("FXX", "FXC"):
            fra_main_polys.extend(normalize_polygons(feat["geometry"]))
            if su_a3 == "FXX":
                fra_main_props = dict(props)
                fra_main_props["ADM0_A3"] = "FRA"
                fra_main_props["ISO_A3"] = "FRA"
        else:
            # GUF, GLP, MTQ, REU, MYT
            sub_props = dict(props)
            sub_props["ADM0_A3"] = su_a3
            sub_props["ISO_A3"] = su_a3
            features.append(({"type": "Feature", "properties": sub_props, "geometry": feat["geometry"]}, True))

    if fra_main_props and fra_main_polys:
        features.append((
            {
                "type": "Feature",
                "properties": fra_main_props,
                "geometry": {"type": "MultiPolygon", "coordinates": fra_main_polys},
            },
            False,
        ))

    regions = []
    seen_ids = set()

    for feat, is_territory_split in features:
        props = feat["properties"]
        polygons = normalize_polygons(feat["geometry"])
        if not polygons:
            continue

        # Stable ID: prefer ADM0_A3 / SU_A3 when ISO_A3 is missing (-99) so territories
        # like IOA (Indian Ocean Ter.) and ATC (Ashmore & Cartier) get distinct IDs.
        iso_a3 = props.get("ISO_A3")
        adm0_a3 = props.get("ADM0_A3")
        su_a3 = props.get("SU_A3")
        if iso_a3 and iso_a3 != "-99":
            region_id = iso_a3
        elif adm0_a3 and adm0_a3 != "-99":
            region_id = adm0_a3
        elif su_a3 and su_a3 != "-99":
            region_id = su_a3
        else:
            region_id = props.get("NAME", "UNK").upper()[:6]
        if region_id in seen_ids:
            suffix = 2
            while f"{region_id}_{suffix}" in seen_ids:
                suffix += 1
            region_id = f"{region_id}_{suffix}"
        seen_ids.add(region_id)

        name_en = props.get("NAME_EN") or props.get("NAME") or props.get("ADMIN") or region_id
        name_ja = JA_NAME_OVERRIDES.get(region_id) or props.get("NAME_JA") or name_en

        # Area lookup
        area_km2 = None
        area_year = None
        area_source = None

        if region_id in AREA_OVERRIDES:
            area_km2, area_year, area_source = AREA_OVERRIDES[region_id]
        elif is_territory_split and region_id in FALLBACK_AREAS:
            area_km2, area_year, area_source = FALLBACK_AREAS[region_id]
        else:
            # Match World Bank strictly by this region's own code (not parent sovereign)
            wb_candidates = [region_id, iso_a3, adm0_a3]
            for code in wb_candidates:
                if code and code != "-99" and code in wb_map:
                    area_km2, area_year = wb_map[code]
                    area_source = "World Bank"
                    break

            if area_km2 is None:
                for code in [region_id, iso_a3, adm0_a3, props.get("ISO_A3_EH")]:
                    if code and code != "-99" and code in FALLBACK_AREAS:
                        area_km2, area_year, area_source = FALLBACK_AREAS[code]
                        break

        if area_km2 is None:
            area_km2 = 0.0
            area_year = "N/A"
            area_source = "N/A"

        # Centroid & local SVG path
        c_lon, c_lat = compute_geographic_centroid(polygons)
        # Antarctica special handling: keep centroid near -76°S so scale behaves sensibly
        if region_id == "ATA":
            c_lon, c_lat = 0.0, -76.0

        cx0 = round(lon_to_x(c_lon), 3)
        cy0 = round(lat_to_y(c_lat), 3)
        path_d, bbox = build_local_svg_path(polygons, c_lon, c_lat)
        if not path_d:
            continue

        regions.append({
            "id": region_id,
            "isoA3": props.get("ISO_A3") if props.get("ISO_A3") != "-99" else (props.get("ISO_A3_EH") if props.get("ISO_A3_EH") != "-99" else region_id),
            "nameJa": name_ja,
            "nameEn": name_en,
            "sovereignt": props.get("SOVEREIGNT", ""),
            "type": props.get("TYPE", ""),
            "centroidLon": round(c_lon, 4),
            "centroidLat": round(c_lat, 4),
            "cx0": cx0,
            "cy0": cy0,
            "areaKm2": round(area_km2, 2),
            "areaYear": area_year,
            "areaSource": area_source,
            "bbox": bbox,
            "path": path_d,
        })

    # Sort largest first so smaller enclaves/islands render on top initially
    regions.sort(key=lambda r: r["areaKm2"], reverse=True)

    output = {
        "meta": {
            "worldWidth": W_WORLD,
            "maxLat": MAX_LAT,
            "geometrySource": "Natural Earth 1:50m Cultural Vectors (Admin 0 Countries & Map Subunits, Public Domain)",
            "areaSource": "World Bank Surface Area (AG.SRF.TOTL.K2) + UN/Official fallbacks for territories",
            "worldBankLastUpdated": wb_last_updated,
            "regionCount": len(regions),
        },
        "regions": regions,
    }

    out_path = DATA_DIR / "regions.json"
    out_path.write_text(json.dumps(output, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    size_kb = out_path.stat().st_size / 1024.0
    print(f"Generated {out_path} ({len(regions)} regions, {size_kb:.1f} KB)")

    # Print key verification targets from spec Section 11.4
    targets = {"RUS", "CAN", "GRL", "JPN", "GUF", "PRI", "FRA", "USA", "FJI"}
    for r in regions:
        if r["id"] in targets:
            print(
                f"  {r['id']:4s} | {r['nameJa']:12s} | lat={r['centroidLat']:7.2f}, lon={r['centroidLon']:7.2f} "
                f"| area={r['areaKm2']:11,.1f} km2 ({r['areaSource']} {r['areaYear']}) | bbox={r['bbox']}"
            )


if __name__ == "__main__":
    main()
