/**
 * Interactive SVG Map View using D3.js and unified Pointer Events.
 *
 * Key capabilities:
 * - Web Mercator display centered on Japan/Asia initially (Section 2.2)
 * - 3-copy horizontal world wrapping per region for seamless antimeridian continuity (Section 5.5)
 * - Exact z-order control: moved regions rise to front; top region wins hit-test (Section 5.3)
 * - Pointer Events with 5px click-vs-drag threshold (Section 5.1)
 * - Sub-pixel grab-point preservation during real-time scale changes (Section 5.2)
 * - Mouse wheel zoom + tablet pinch-to-zoom & background pan (Section 7.1, 7.2)
 * - Dynamic country name labels shown ONLY for selected, compared, or dragged regions (Section 2.4)
 */

import {
  WORLD_WIDTH,
  MIN_WORLD_Y,
  MAX_WORLD_Y,
  lonToX,
  latToY,
  yToLat,
  computeScaleRatio,
  solveGrabCentroidY,
} from "./mercator.js";

const DRAG_THRESHOLD_PX = 5;
const INITIAL_CENTER_LON = 135; // Japan / East Asia
const INITIAL_CENTER_LAT = 26;
const MIN_ZOOM_ABS = 0.85;
const MAX_ZOOM = 18;

export class MapView {
  constructor(svgElement, store) {
    this.svgEl = svgElement;
    this.svg = window.d3.select(svgElement);
    this.store = store;
    this.worldWidth = store.worldWidth || WORLD_WIDTH;

    // Viewport camera state: screenX = tx + worldX * zoom, screenY = ty + worldY * zoom
    this.zoom = 1.25;
    this.tx = 0;
    this.ty = 0;
    this.width = 0;
    this.height = 0;

    // DOM element caches for O(1) 60fps updates
    this.regionDomById = new Map();

    // Pointer interaction state
    this.activePointers = new Map(); // pointerId -> { clientX, clientY }
    this.interaction = null; // { mode: 'region' | 'pan' | 'pinch', ... }
    this._rafId = null;
    this._pendingMove = null;

    this._buildSvgLayers();
    this._renderGraticule();
    this._renderRegions();
    this._bindEvents();
    this._bindStore();

    this.resize();
    this.resetCamera();
  }

  _buildSvgLayers() {
    this.svg.selectAll("*").remove();

    this.defs = this.svg.append("defs");

    this.bgRect = this.svg
      .append("rect")
      .attr("class", "map-ocean-bg")
      .attr("width", "100%")
      .attr("height", "100%");

    this.cameraGroup = this.svg.append("g").attr("class", "world-camera");
    this.graticuleGroup = this.cameraGroup.append("g").attr("class", "graticule-layer");
    this.regionsGroup = this.cameraGroup.append("g").attr("class", "regions-layer");

    // Screen-space label layer so text size stays crisp at all zoom levels
    this.labelsGroup = this.svg.append("g").attr("class", "labels-layer");
  }

  _renderGraticule() {
    const W = this.worldWidth;
    const offsets = [-W, 0, W];
    const lats = [-75, -60, -45, -30, -15, 0, 15, 30, 45, 60, 75];
    const lons = [-180, -150, -120, -90, -60, -30, 0, 30, 60, 90, 120, 150];

    const yTop = MIN_WORLD_Y;
    const yBot = MAX_WORLD_Y;

    // Latitude lines across 3 world widths
    for (const lat of lats) {
      const y = latToY(lat, W);
      const isEquator = lat === 0;
      this.graticuleGroup
        .append("line")
        .attr("class", isEquator ? "graticule-equator" : "graticule-line")
        .attr("x1", -W)
        .attr("x2", 2 * W)
        .attr("y1", y)
        .attr("y2", y)
        .attr("vector-effect", "non-scaling-stroke");
    }

    // Polar limit boundaries (±85.0511°)
    for (const yBound of [yTop, yBot]) {
      this.graticuleGroup
        .append("line")
        .attr("class", "graticule-limit")
        .attr("x1", -W)
        .attr("x2", 2 * W)
        .attr("y1", yBound)
        .attr("y2", yBound)
        .attr("vector-effect", "non-scaling-stroke");
    }

    // Longitude lines across 3 world widths
    for (const offset of offsets) {
      for (const lon of lons) {
        const x = lonToX(lon, W) + offset;
        const isDateLine = lon === -180;
        const isPrime = lon === 0;
        const cls = isDateLine
          ? "graticule-dateline"
          : isPrime
          ? "graticule-prime"
          : "graticule-line";
        this.graticuleGroup
          .append("line")
          .attr("class", cls)
          .attr("x1", x)
          .attr("x2", x)
          .attr("y1", yTop)
          .attr("y2", yBot)
          .attr("vector-effect", "non-scaling-stroke");
      }
    }
  }

  _renderRegions() {
    const regions = this.store.getAllRegions();

    for (const { geo, state } of regions) {
      const pathId = `rpath-${geo.id}`;

      // Keep the untransformed geometry in <defs> so <use> instances never double-apply transforms
      this.defs
        .append("path")
        .attr("id", pathId)
        .attr("d", geo.path)
        .attr("vector-effect", "non-scaling-stroke");

      const g = this.regionsGroup
        .append("g")
        .attr("class", "region")
        .attr("data-id", geo.id);

      const mainCopy = g
        .append("use")
        .attr("href", `#${pathId}`)
        .attr("class", "region-shape")
        .attr("data-wrap", 0);

      const leftCopy = g
        .append("use")
        .attr("href", `#${pathId}`)
        .attr("class", "region-shape-copy")
        .attr("data-wrap", -1);

      const rightCopy = g
        .append("use")
        .attr("href", `#${pathId}`)
        .attr("class", "region-shape-copy")
        .attr("data-wrap", 1);

      this.regionDomById.set(geo.id, {
        g: g.node(),
        mainCopy: mainCopy.node(),
        leftCopy: leftCopy.node(),
        rightCopy: rightCopy.node(),
      });

      this._applyRegionTransform(geo.id, state);
      this._applyRegionStyle(geo.id, state);
    }
  }

  _applyRegionTransform(id, state) {
    const dom = this.regionDomById.get(id);
    if (!dom) return;
    const W = this.worldWidth;
    const s = state.scale;
    const cx = state.cx;
    const cy = state.cy;

    dom.mainCopy.setAttribute("transform", `translate(${cx},${cy}) scale(${s})`);
    dom.leftCopy.setAttribute("transform", `translate(${cx - W},${cy}) scale(${s})`);
    dom.rightCopy.setAttribute("transform", `translate(${cx + W},${cy}) scale(${s})`);
  }

  _applyRegionStyle(id, state) {
    const dom = this.regionDomById.get(id);
    if (!dom) return;

    const isDragging = this.store.draggingRegionId === id;
    const isActive = this.store.activeRegionId === id;
    const isCompared = state.isCompared;

    dom.g.classList.toggle("is-compared", isCompared);
    dom.g.classList.toggle("is-active", isActive);
    dom.g.classList.toggle("is-dragging", isDragging);
    dom.g.classList.toggle("is-moved", state.isMoved);

    if (isCompared && state.accentColor) {
      dom.g.style.setProperty("--region-accent", state.accentColor);
    } else {
      dom.g.style.removeProperty("--region-accent");
    }
  }

  _syncAllStyles() {
    for (const id of this.store.regionIds) {
      this._applyRegionStyle(id, this.store.getState(id));
    }
  }

  _renderLabels() {
    // Section 2.4: Show labels ONLY for selected/active, compared, or dragged regions
    const labelIds = new Set(this.store.comparedIds);
    if (this.store.activeRegionId) labelIds.add(this.store.activeRegionId);
    if (this.store.draggingRegionId) labelIds.add(this.store.draggingRegionId);

    this.labelsGroup.selectAll("*").remove();
    if (labelIds.size === 0) return;

    const W = this.worldWidth;
    const offsets = [-W, 0, W];

    for (const id of labelIds) {
      const geo = this.store.getGeo(id);
      const state = this.store.getState(id);
      if (!geo || !state) continue;

      const isDragging = this.store.draggingRegionId === id;
      const isCompared = state.isCompared;

      // Pick the wrapped instance closest to viewport center
      let bestScreenX = null;
      let bestDist = Infinity;
      const centerScreenX = this.width * 0.5;
      for (const offset of offsets) {
        const sx = this.tx + (state.cx + offset) * this.zoom;
        const dist = Math.abs(sx - centerScreenX);
        if (dist < bestDist) {
          bestDist = dist;
          bestScreenX = sx;
        }
      }

      const sy = this.ty + state.cy * this.zoom;
      if (bestScreenX < -120 || bestScreenX > this.width + 120 || sy < -40 || sy > this.height + 40) {
        continue;
      }

      const labelG = this.labelsGroup
        .append("g")
        .attr("class", `region-label${isDragging ? " is-dragging" : ""}${isCompared ? " is-compared" : ""}`)
        .attr("transform", `translate(${bestScreenX.toFixed(1)}, ${sy.toFixed(1)})`);

      const textStr = isDragging
        ? `${geo.nameJa} (${state.scale.toFixed(2)}×)`
        : geo.nameJa;

      // Measure approximate pill width
      const estWidth = Math.max(44, textStr.length * 11 + 16);
      labelG
        .append("rect")
        .attr("class", "region-label-bg")
        .attr("x", -estWidth / 2)
        .attr("y", -12)
        .attr("width", estWidth)
        .attr("height", 22)
        .attr("rx", 4)
        .style("stroke", isCompared && state.accentColor ? state.accentColor : null);

      if (isCompared && state.accentColor) {
        labelG
          .append("circle")
          .attr("cx", -estWidth / 2 + 8)
          .attr("cy", -1)
          .attr("r", 3.5)
          .attr("fill", state.accentColor);
      }

      labelG
        .append("text")
        .attr("class", "region-label-text")
        .attr("x", isCompared && state.accentColor ? 4 : 0)
        .attr("y", 3)
        .attr("text-anchor", "middle")
        .text(textStr);
    }
  }

  _bindStore() {
    this.store.subscribe((type, payload) => {
      if (type === "move") {
        const state = this.store.getState(payload.id);
        this._applyRegionTransform(payload.id, state);
        this._applyRegionStyle(payload.id, state);
        this._renderLabels();
      } else if (type === "zorder") {
        const dom = this.regionDomById.get(payload.id);
        if (dom && dom.g.parentNode) {
          dom.g.parentNode.appendChild(dom.g);
        }
      } else if (type === "compare" || type === "selection" || type === "dragStart" || type === "dragEnd") {
        this._syncAllStyles();
        this._renderLabels();
      } else if (type === "reset") {
        // Restore initial DOM order and transforms
        for (const id of this.store.regionIds) {
          const dom = this.regionDomById.get(id);
          const state = this.store.getState(id);
          if (dom) {
            this.regionsGroup.node().appendChild(dom.g);
            this._applyRegionTransform(id, state);
            this._applyRegionStyle(id, state);
          }
        }
        this.resetCamera();
        this._renderLabels();
      }
    });
  }

  resize() {
    const rect = this.svgEl.getBoundingClientRect();
    this.width = Math.max(1, rect.width);
    this.height = Math.max(1, rect.height);
    this._clampCamera();
    this._applyCamera();
  }

  _getMinZoom() {
    // Ensure 3 wrapped world copies (width = 3 * W) always cover the viewport
    const fitWidth = this.width / (this.worldWidth * 1.65);
    const fitHeight = this.height / (this.worldWidth * 1.15);
    return Math.max(MIN_ZOOM_ABS, fitWidth, fitHeight);
  }

  resetCamera() {
    const minZ = this._getMinZoom();
    // Comfortable world view centered on Japan / Asia
    this.zoom = Math.max(minZ, Math.min(2.2, this.width / (this.worldWidth * 0.92)));
    const targetX = lonToX(INITIAL_CENTER_LON, this.worldWidth);
    const targetY = latToY(INITIAL_CENTER_LAT, this.worldWidth);
    this.tx = this.width * 0.5 - targetX * this.zoom;
    this.ty = this.height * 0.5 - targetY * this.zoom;
    this._clampCamera();
    this._applyCamera();
  }

  focusRegion(id) {
    const geo = this.store.getGeo(id);
    const state = this.store.getState(id);
    if (!geo || !state) return;

    const bboxW = Math.max(12, (geo.bbox[2] - geo.bbox[0]) * state.scale);
    const bboxH = Math.max(12, (geo.bbox[3] - geo.bbox[1]) * state.scale);
    const targetZoom = Math.min(
      6.5,
      Math.max(
        this._getMinZoom(),
        Math.min((this.width * 0.35) / bboxW, (this.height * 0.35) / bboxH)
      )
    );

    this.zoom = targetZoom;
    this.tx = this.width * 0.5 - state.cx * this.zoom;
    this.ty = this.height * 0.5 - state.cy * this.zoom;
    this._clampCamera();
    this._applyCamera();
    this._renderLabels();
  }

  zoomByFactor(factor, screenCenterX = this.width * 0.5, screenCenterY = this.height * 0.5) {
    const minZ = this._getMinZoom();
    const nextZoom = Math.max(minZ, Math.min(MAX_ZOOM, this.zoom * factor));
    const actualFactor = nextZoom / this.zoom;
    if (Math.abs(actualFactor - 1) < 1e-5) return;

    this.tx = screenCenterX - (screenCenterX - this.tx) * actualFactor;
    this.ty = screenCenterY - (screenCenterY - this.ty) * actualFactor;
    this.zoom = nextZoom;
    this._clampCamera();
    this._applyCamera();
  }

  _clampCamera() {
    const worldPx = this.worldWidth * this.zoom;
    // Seamlessly wrap tx so center copy [0, W] stays near viewport center
    const centerWorldX = (this.width * 0.5 - this.tx) / this.zoom;
    if (centerWorldX < 0) {
      const shift = Math.ceil(-centerWorldX / this.worldWidth);
      this.tx -= shift * worldPx;
    } else if (centerWorldX >= this.worldWidth) {
      const shift = Math.floor(centerWorldX / this.worldWidth);
      this.tx += shift * worldPx;
    }

    // Clamp vertical pan so poles stay reachable without losing the map
    const maxTy = this.height * 0.45 - MIN_WORLD_Y * this.zoom;
    const minTy = this.height * 0.55 - MAX_WORLD_Y * this.zoom;
    if (minTy <= maxTy) {
      this.ty = Math.max(minTy, Math.min(maxTy, this.ty));
    } else {
      this.ty = (minTy + maxTy) * 0.5;
    }
  }

  _applyCamera() {
    this.cameraGroup.attr(
      "transform",
      `translate(${this.tx.toFixed(2)},${this.ty.toFixed(2)}) scale(${this.zoom.toFixed(5)})`
    );
    this._renderLabels();
  }

  _clientToLocal(clientX, clientY) {
    const rect = this.svgEl.getBoundingClientRect();
    return {
      sx: clientX - rect.left,
      sy: clientY - rect.top,
    };
  }

  _clientToWorld(clientX, clientY) {
    const { sx, sy } = this._clientToLocal(clientX, clientY);
    return {
      wx: (sx - this.tx) / this.zoom,
      wy: (sy - this.ty) / this.zoom,
    };
  }

  _bindEvents() {
    this.svgEl.addEventListener("pointerdown", (e) => this._onPointerDown(e));
    this.svgEl.addEventListener("pointermove", (e) => this._onPointerMove(e));
    this.svgEl.addEventListener("pointerup", (e) => this._onPointerUp(e));
    this.svgEl.addEventListener("pointercancel", (e) => this._onPointerUp(e));
    this.svgEl.addEventListener("wheel", (e) => this._onWheel(e), { passive: false });

    // Prevent default touch gestures like browser pinch/scroll on the map SVG
    this.svgEl.style.touchAction = "none";
  }

  _onWheel(e) {
    e.preventDefault();
    const { sx, sy } = this._clientToLocal(e.clientX, e.clientY);
    const delta = -e.deltaY;
    const factor = Math.exp(delta * 0.0016);
    this.zoomByFactor(factor, sx, sy);
  }

  _onPointerDown(e) {
    if (e.pointerType === "mouse" && e.button !== 0) return;

    this.svgEl.setPointerCapture(e.pointerId);
    this.activePointers.set(e.pointerId, {
      clientX: e.clientX,
      clientY: e.clientY,
    });

    // Two pointers active -> transition cleanly into tablet pinch-zoom mode
    if (this.activePointers.size === 2) {
      if (this.interaction && this.interaction.mode === "region" && this.interaction.hasDragged) {
        this.store.endDrag(this.interaction.regionId);
      }
      const pts = Array.from(this.activePointers.values());
      const dist = Math.hypot(pts[1].clientX - pts[0].clientX, pts[1].clientY - pts[0].clientY);
      const midX = (pts[0].clientX + pts[1].clientX) * 0.5;
      const midY = (pts[0].clientY + pts[1].clientY) * 0.5;
      this.interaction = {
        mode: "pinch",
        lastDist: Math.max(1, dist),
        lastMidX: midX,
        lastMidY: midY,
      };
      this.svgEl.classList.remove("is-dragging-region");
      return;
    }

    if (this.activePointers.size > 2) return;

    // Single pointer: check if it hit a region group (topmost in SVG z-order)
    const regionGroup = e.target.closest ? e.target.closest(".region") : null;
    if (regionGroup) {
      const regionId = regionGroup.getAttribute("data-id");
      const state = this.store.getState(regionId);
      const geo = this.store.getGeo(regionId);
      if (state && geo) {
        const { wx, wy } = this._clientToWorld(e.clientX, e.clientY);
        // Identify which horizontal wrap copy (-W, 0, +W) was grabbed
        const W = this.worldWidth;
        let bestCopyCx = state.cx;
        let bestDx = Math.abs(wx - state.cx);
        for (const offset of [-W, W]) {
          const cand = state.cx + offset;
          const d = Math.abs(wx - cand);
          if (d < bestDx) {
            bestDx = d;
            bestCopyCx = cand;
          }
        }

        const lx = (wx - bestCopyCx) / state.scale;
        const ly = (wy - state.cy) / state.scale;

        this.interaction = {
          mode: "region",
          pointerId: e.pointerId,
          regionId,
          startClientX: e.clientX,
          startClientY: e.clientY,
          hasDragged: false,
          lx,
          ly,
        };
        return;
      }
    }

    // Background drag -> pan map
    this.interaction = {
      mode: "pan",
      pointerId: e.pointerId,
      lastClientX: e.clientX,
      lastClientY: e.clientY,
    };
    this.svgEl.classList.add("is-panning");
  }

  _onPointerMove(e) {
    if (!this.activePointers.has(e.pointerId)) return;
    this.activePointers.set(e.pointerId, {
      clientX: e.clientX,
      clientY: e.clientY,
    });

    if (!this.interaction) return;

    if (this.interaction.mode === "pinch" && this.activePointers.size === 2) {
      const pts = Array.from(this.activePointers.values());
      const dist = Math.max(1, Math.hypot(pts[1].clientX - pts[0].clientX, pts[1].clientY - pts[0].clientY));
      const midX = (pts[0].clientX + pts[1].clientX) * 0.5;
      const midY = (pts[0].clientY + pts[1].clientY) * 0.5;

      const factor = dist / this.interaction.lastDist;
      const dx = midX - this.interaction.lastMidX;
      const dy = midY - this.interaction.lastMidY;

      this.tx += dx;
      this.ty += dy;
      const { sx, sy } = this._clientToLocal(midX, midY);
      this.zoomByFactor(factor, sx, sy);

      this.interaction.lastDist = dist;
      this.interaction.lastMidX = midX;
      this.interaction.lastMidY = midY;
      return;
    }

    if (this.interaction.mode === "pan" && this.interaction.pointerId === e.pointerId) {
      const dx = e.clientX - this.interaction.lastClientX;
      const dy = e.clientY - this.interaction.lastClientY;
      this.interaction.lastClientX = e.clientX;
      this.interaction.lastClientY = e.clientY;
      this.tx += dx;
      this.ty += dy;
      this._clampCamera();
      this._applyCamera();
      return;
    }

    if (this.interaction.mode === "region" && this.interaction.pointerId === e.pointerId) {
      const dist = Math.hypot(
        e.clientX - this.interaction.startClientX,
        e.clientY - this.interaction.startClientY
      );

      if (!this.interaction.hasDragged) {
        if (dist < DRAG_THRESHOLD_PX) return;
        this.interaction.hasDragged = true;
        this.store.startDrag(this.interaction.regionId);
        this.svgEl.classList.add("is-dragging-region");
      }

      // Coalesce high-frequency pointermove updates to 60fps via requestAnimationFrame
      this._pendingMove = {
        clientX: e.clientX,
        clientY: e.clientY,
      };
      if (this._rafId === null) {
        this._rafId = requestAnimationFrame(() => this._flushRegionDrag());
      }
    }
  }

  _flushRegionDrag() {
    this._rafId = null;
    if (!this._pendingMove || !this.interaction || this.interaction.mode !== "region") {
      return;
    }
    const { clientX, clientY } = this._pendingMove;
    this._pendingMove = null;

    const { regionId, lx, ly } = this.interaction;
    const geo = this.store.getGeo(regionId);
    const state = this.store.getState(regionId);
    if (!geo || !state) return;

    const { wx, wy } = this._clientToWorld(clientX, clientY);

    // Solve for new centroid Y preserving the exact grabbed local point (lx, ly)
    const newCy = solveGrabCentroidY(wy, ly, geo.centroidLat, state.cy, this.worldWidth);
    const newLat = yToLat(newCy, this.worldWidth);
    const newScale = computeScaleRatio(geo.centroidLat, newLat);
    const newCx = wx - newScale * lx;

    this.store.updateRegionPosition(regionId, newCx, newCy);
  }

  _onPointerUp(e) {
    if (this.svgEl.hasPointerCapture(e.pointerId)) {
      this.svgEl.releasePointerCapture(e.pointerId);
    }
    this.activePointers.delete(e.pointerId);

    if (this.interaction) {
      if (this.interaction.mode === "region" && this.interaction.pointerId === e.pointerId) {
        if (this._rafId !== null) {
          cancelAnimationFrame(this._rafId);
          this._flushRegionDrag();
        }
        if (this.interaction.hasDragged) {
          this.store.endDrag(this.interaction.regionId);
        } else {
          // Moved < 5px -> Click toggles comparison target (Section 5.1, 6.1)
          this.store.toggleCompare(this.interaction.regionId);
        }
        this.svgEl.classList.remove("is-dragging-region");
        this.interaction = null;
      } else if (this.interaction.mode === "pan" && this.interaction.pointerId === e.pointerId) {
        this.svgEl.classList.remove("is-panning");
        this.interaction = null;
      } else if (this.interaction.mode === "pinch" && this.activePointers.size < 2) {
        this.interaction = null;
      }
    }
  }
}
