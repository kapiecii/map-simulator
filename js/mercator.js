/**
 * Web Mercator projection & uniform centroid-based scale correction math.
 *
 * Specification references:
 * - Section 4.1: Web Mercator, latitude clamped to [-85.0511, 85.0511]
 * - Section 4.2: k(φ) = 1 / cos(φ), scale = cos(φ_to) / cos(φ_from)
 * - Section 5.2: Exact grab-point preservation during real-time scale changes
 * - Section 5.5: Continuous horizontal longitude wrapping across ±180°
 */

export const WORLD_WIDTH = 1024;
export const MAX_LAT = 85.0511;
const DEG2RAD = Math.PI / 180;
const RAD2DEG = 180 / Math.PI;
const TWO_PI = 2 * Math.PI;

export function clampLat(lat) {
  return Math.max(-MAX_LAT, Math.min(MAX_LAT, lat));
}

export function normalizeLon(lon) {
  let l = ((lon + 180) % 360 + 360) % 360 - 180;
  if (l === -180 && lon > 0) l = 180;
  return l;
}

export function wrapWorldX(x, worldWidth = WORLD_WIDTH) {
  return ((x % worldWidth) + worldWidth) % worldWidth;
}

export function lonToX(lon, worldWidth = WORLD_WIDTH) {
  return ((lon + 180) / 360) * worldWidth;
}

export function xToLon(x, worldWidth = WORLD_WIDTH) {
  const wrapped = wrapWorldX(x, worldWidth);
  return (wrapped / worldWidth) * 360 - 180;
}

export function latToY(lat, worldWidth = WORLD_WIDTH) {
  const clamped = clampLat(lat);
  const rad = clamped * DEG2RAD;
  const merc = Math.log(Math.tan(Math.PI / 4 + rad / 2));
  return (0.5 - merc / TWO_PI) * worldWidth;
}

export function yToLat(y, worldWidth = WORLD_WIDTH) {
  const minY = latToY(MAX_LAT, worldWidth);
  const maxY = latToY(-MAX_LAT, worldWidth);
  const clampedY = Math.max(minY, Math.min(maxY, y));
  const merc = (0.5 - clampedY / worldWidth) * TWO_PI;
  const rad = 2 * Math.atan(Math.exp(merc)) - Math.PI / 2;
  return clampLat(rad * RAD2DEG);
}

export const MIN_WORLD_Y = latToY(MAX_LAT, WORLD_WIDTH);
export const MAX_WORLD_Y = latToY(-MAX_LAT, WORLD_WIDTH);

export function clampWorldY(y) {
  return Math.max(MIN_WORLD_Y, Math.min(MAX_WORLD_Y, y));
}

/**
 * Local Mercator linear scale factor k(φ) = 1 / cos(φ).
 */
export function mercatorScaleFactor(latDeg) {
  const rad = clampLat(latDeg) * DEG2RAD;
  return 1 / Math.cos(rad);
}

/**
 * Uniform display scale ratio when moving a region from latFrom to latTo:
 *   k(φ) = 1 / cos(φ)
 *   scale = k(φ_to) / k(φ_from) = cos(φ_from) / cos(φ_to)
 * High-latitude -> Equator shrinks (< 1.0); Equator -> High-latitude grows (> 1.0).
 */
export function computeScaleRatio(latFromDeg, latToDeg) {
  const cosFrom = Math.cos(clampLat(latFromDeg) * DEG2RAD);
  const cosTo = Math.cos(clampLat(latToDeg) * DEG2RAD);
  return cosFrom / cosTo;
}

/**
 * Mercator areal distortion factor at latitude φ: (1 / cos(φ))^2.
 * At the equator (0°), distortion = 1.0x; at 60°, distortion = 4.0x.
 */
export function mercatorAreaDistortion(latDeg) {
  const k = mercatorScaleFactor(latDeg);
  return k * k;
}

/**
 * Solve for the new centroid world Y coordinate `cy` such that a grabbed local
 * point `(lx, ly)` stays directly under pointer world coordinate `py`:
 *
 *   f(cy) = cy + (cos(lat0) / cos(lat(cy))) * ly - py = 0
 *
 * Uses Newton-Raphson with derivative:
 *   d/dy [1 / cos(lat(y))] = -(2π / W) * tan(lat(y))
 * and clamps cleanly to [MIN_WORLD_Y, MAX_WORLD_Y].
 */
export function solveGrabCentroidY(py, ly, lat0Deg, initialCyGuess, worldWidth = WORLD_WIDTH) {
  const cos0 = Math.cos(clampLat(lat0Deg) * DEG2RAD);
  const minY = latToY(MAX_LAT, worldWidth);
  const maxY = latToY(-MAX_LAT, worldWidth);

  let cy = Math.max(minY, Math.min(maxY, initialCyGuess));

  // Fast path if grabbed right at centroid
  if (Math.abs(ly) < 1e-6) {
    return Math.max(minY, Math.min(maxY, py));
  }

  for (let i = 0; i < 8; i++) {
    const latRad = yToLat(cy, worldWidth) * DEG2RAD;
    const cosPhi = Math.cos(latRad);
    const tanPhi = Math.tan(latRad);
    const scale = cos0 / cosPhi;
    const f = cy + scale * ly - py;
    if (Math.abs(f) < 1e-6) break;

    const df = 1 - ly * cos0 * (TWO_PI / worldWidth) * tanPhi;
    if (Math.abs(df) < 1e-4) {
      cy = cy - f * 0.5;
    } else {
      cy = cy - f / df;
    }

    if (cy <= minY) {
      cy = minY;
      break;
    }
    if (cy >= maxY) {
      cy = maxY;
      break;
    }
  }

  return Math.max(minY, Math.min(maxY, cy));
}
