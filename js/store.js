/**
 * In-memory application state store.
 *
 * Specification references:
 * - Section 8: Memory-only state (no localStorage / Cookie / IndexedDB persistence)
 * - Section 9.4: Separation of immutable geographic data and mutable display/transform state
 */

import {
  WORLD_WIDTH,
  clampWorldY,
  wrapWorldX,
  xToLon,
  yToLat,
  computeScaleRatio,
} from "./mercator.js";

// Refined, accessible accent palette for compared regions (Section 2.5)
export const ACCENT_PALETTE = [
  "#2563eb", // Blue
  "#d97706", // Amber
  "#059669", // Emerald
  "#dc2626", // Red
  "#7c3aed", // Violet
  "#0891b2", // Cyan
  "#db2777", // Pink
  "#4f46e5", // Indigo
];

export class AppStore {
  constructor(dataset) {
    this.meta = dataset.meta;
    this.worldWidth = dataset.meta.worldWidth || WORLD_WIDTH;

    // Immutable geographic definitions keyed by id
    this.geoById = new Map();
    // Mutable runtime states keyed by id
    this.stateById = new Map();
    // Ordered list of all region IDs
    this.regionIds = [];

    // Comparison & interaction state
    this.comparedIds = [];
    this.activeRegionId = null;
    this.draggingRegionId = null;
    this.zCounter = 0;

    // Event listeners
    this._listeners = new Set();

    dataset.regions.forEach((r, idx) => {
      this.geoById.set(r.id, Object.freeze({ ...r }));
      this.regionIds.push(r.id);
      this.stateById.set(r.id, this._createInitialState(r, idx + 1));
    });
    this.zCounter = dataset.regions.length;
  }

  _createInitialState(geo, zIndex) {
    return {
      id: geo.id,
      cx: geo.cx0,
      cy: geo.cy0,
      currentLon: geo.centroidLon,
      currentLat: geo.centroidLat,
      scale: 1.0,
      isMoved: false,
      isCompared: false,
      accentColor: null,
      zIndex,
    };
  }

  subscribe(listener) {
    this._listeners.add(listener);
    return () => this._listeners.delete(listener);
  }

  _emit(changeType, payload = {}) {
    for (const fn of this._listeners) {
      fn(changeType, payload);
    }
  }

  getGeo(id) {
    return this.geoById.get(id) || null;
  }

  getState(id) {
    return this.stateById.get(id) || null;
  }

  getAllRegions() {
    return this.regionIds.map((id) => ({
      geo: this.geoById.get(id),
      state: this.stateById.get(id),
    }));
  }

  getComparedRegions() {
    return this.comparedIds
      .map((id) => ({
        geo: this.geoById.get(id),
        state: this.stateById.get(id),
      }))
      .filter((item) => item.geo && item.state);
  }

  _pickNextAccentColor() {
    const used = new Set(
      this.comparedIds
        .map((id) => this.stateById.get(id)?.accentColor)
        .filter(Boolean)
    );
    for (const color of ACCENT_PALETTE) {
      if (!used.has(color)) return color;
    }
    return ACCENT_PALETTE[this.comparedIds.length % ACCENT_PALETTE.length];
  }

  bringToFront(id) {
    const state = this.stateById.get(id);
    if (!state) return;
    this.zCounter += 1;
    state.zIndex = this.zCounter;
    this._emit("zorder", { id, zIndex: state.zIndex });
  }

  setActiveRegion(id) {
    if (this.activeRegionId === id) return;
    this.activeRegionId = id;
    this._emit("selection", { id });
  }

  toggleCompare(id) {
    const state = this.stateById.get(id);
    if (!state) return;

    if (state.isCompared) {
      state.isCompared = false;
      state.accentColor = null;
      this.comparedIds = this.comparedIds.filter((cid) => cid !== id);
      if (this.activeRegionId === id) {
        this.activeRegionId = this.comparedIds.length > 0
          ? this.comparedIds[this.comparedIds.length - 1]
          : null;
      }
    } else {
      state.isCompared = true;
      state.accentColor = this._pickNextAccentColor();
      this.comparedIds.push(id);
      this.activeRegionId = id;
    }
    this._emit("compare", { id, isCompared: state.isCompared });
  }

  removeFromCompare(id) {
    const state = this.stateById.get(id);
    if (!state || !state.isCompared) return;
    this.toggleCompare(id);
  }

  clearCompare() {
    if (this.comparedIds.length === 0) return;
    for (const id of this.comparedIds) {
      const state = this.stateById.get(id);
      if (state) {
        state.isCompared = false;
        state.accentColor = null;
      }
    }
    this.comparedIds = [];
    this._emit("compare", { cleared: true });
  }

  startDrag(id) {
    this.draggingRegionId = id;
    this.activeRegionId = id;
    this.bringToFront(id);
    this._emit("dragStart", { id });
  }

  updateRegionPosition(id, newCx, newCy) {
    const geo = this.geoById.get(id);
    const state = this.stateById.get(id);
    if (!geo || !state) return;

    const clampedY = clampWorldY(newCy);
    const wrappedX = wrapWorldX(newCx, this.worldWidth);
    const newLat = yToLat(clampedY, this.worldWidth);
    const newLon = xToLon(wrappedX, this.worldWidth);
    const newScale = computeScaleRatio(geo.centroidLat, newLat);

    state.cx = wrappedX;
    state.cy = clampedY;
    state.currentLat = newLat;
    state.currentLon = newLon;
    state.scale = newScale;
    state.isMoved =
      Math.abs(wrappedX - geo.cx0) > 0.05 || Math.abs(clampedY - geo.cy0) > 0.05;

    this._emit("move", { id });
  }

  endDrag(id) {
    if (this.draggingRegionId === id) {
      this.draggingRegionId = null;
      this._emit("dragEnd", { id });
    }
  }

  resetRegion(id) {
    const geo = this.geoById.get(id);
    const state = this.stateById.get(id);
    if (!geo || !state) return;

    state.cx = geo.cx0;
    state.cy = geo.cy0;
    state.currentLon = geo.centroidLon;
    state.currentLat = geo.centroidLat;
    state.scale = 1.0;
    state.isMoved = false;
    this._emit("move", { id });
  }

  resetAll() {
    this.comparedIds = [];
    this.activeRegionId = null;
    this.draggingRegionId = null;
    this.regionIds.forEach((id, idx) => {
      const geo = this.geoById.get(id);
      this.stateById.set(id, this._createInitialState(geo, idx + 1));
    });
    this.zCounter = this.regionIds.length;
    this._emit("reset", {});
  }
}
