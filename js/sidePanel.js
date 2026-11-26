/**
 * Right-hand Side Panel UI controller.
 *
 * Specification references:
 * - Section 2.3 & 6.2: Active region info, real surface area (km²), current display scale,
 *   latitude scale ratio (φ_from → φ_to), comparison list, area ratios (real & apparent),
 *   and apparent vs real area difference.
 * - Section 3.3 & 4.3 & 10.3: Data source, reference year, and approximation disclosure.
 */

import { mercatorAreaDistortion, computeScaleRatio } from "./mercator.js";

function formatNumber(n, decimals = 0) {
  return Number(n).toLocaleString("ja-JP", {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  });
}

function formatLat(lat) {
  const dir = lat >= 0 ? "北緯" : "南緯";
  return `${dir} ${Math.abs(lat).toFixed(1)}°`;
}

function formatRatio(val) {
  if (!Number.isFinite(val)) return "—";
  if (val >= 100) return `${formatNumber(val, 0)}倍`;
  if (val >= 10) return `${val.toFixed(1)}倍`;
  return `${val.toFixed(2)}倍`;
}

export class SidePanel {
  constructor(elements, store, callbacks) {
    this.el = elements;
    this.store = store;
    this.callbacks = callbacks;

    this._bindStore();
    this._renderMeta();
    this.render();
  }

  _bindStore() {
    this.store.subscribe(() => {
      this.render();
    });
  }

  _renderMeta() {
    if (!this.el.metaSummary) return;
    const m = this.store.meta;
    this.el.metaSummary.innerHTML = `
      <p><strong>形状データ:</strong> Natural Earth 1:50m (Public Domain)</p>
      <p><strong>面積データ:</strong> World Bank Surface Area (<code>AG.SRF.TOTL.K2</code> / 2024年基準) および海外領土等の公的統計（総面積：陸地＋内水面、単位 km²）</p>
      <p><strong>縮尺補正の近似:</strong> 各国・地域の地理的重心の緯度を代表値として <code>scale = k(φ_to) / k(φ_from) = cos(φ_from) / cos(φ_to)</code> で全体を均等に拡大・縮小します（頂点ごとの厳密な再投影ではありません）。</p>
    `;
  }

  render() {
    this._renderActiveRegion();
    this._renderCompareSection();
  }

  _renderActiveRegion() {
    const id = this.store.activeRegionId;
    if (!id) {
      this.el.activeSection.innerHTML = `
        <div class="empty-state">
          <p class="empty-title">国・地域が選択されていません</p>
          <p class="empty-hint">地図上の国・地域を<strong>クリック</strong>して比較リストに追加、または<strong>ドラッグ</strong>して別の緯度へ移動できます。</p>
        </div>
      `;
      return;
    }

    const geo = this.store.getGeo(id);
    const state = this.store.getState(id);
    if (!geo || !state) return;

    const scaleRatio = computeScaleRatio(geo.centroidLat, state.currentLat);
    // Apparent area on Mercator map relative to true equatorial area = (1 / cos(φ_to))^2
    const initialDistortion = mercatorAreaDistortion(geo.centroidLat);
    const currentDistortion = mercatorAreaDistortion(state.currentLat);
    const apparentAreaChange = state.scale * state.scale; // visual area change vs initial position

    const badgeStyle = state.isCompared && state.accentColor
      ? `background:${state.accentColor};`
      : `background:#6b7280;`;

    this.el.activeSection.innerHTML = `
      <div class="active-card">
        <div class="active-header">
          <div class="active-title-wrap">
            <span class="color-dot" style="${badgeStyle}"></span>
            <div>
              <h2 class="region-name-ja">${this._escape(geo.nameJa)}</h2>
              <div class="region-name-en">${this._escape(geo.nameEn)} <span class="iso-tag">${this._escape(geo.id)}</span></div>
            </div>
          </div>
          <div class="active-actions">
            ${state.isMoved ? `<button type="button" class="btn-mini" data-action="reset-one" data-id="${geo.id}" title="この地域を元の位置に戻す">元に戻す</button>` : ""}
            <button type="button" class="btn-mini ${state.isCompared ? "is-active" : ""}" data-action="toggle-compare" data-id="${geo.id}">
              ${state.isCompared ? "比較中 ✓" : "比較に追加"}
            </button>
          </div>
        </div>

        <div class="metrics-grid">
          <div class="metric-box">
            <div class="metric-label">実面積（総面積）</div>
            <div class="metric-value">${formatNumber(geo.areaKm2, geo.areaKm2 < 100 ? 1 : 0)} <span class="unit">km²</span></div>
            <div class="metric-sub">${this._escape(geo.areaSource)} (${this._escape(geo.areaYear)})</div>
          </div>
          <div class="metric-box">
            <div class="metric-label">現在の表示倍率</div>
            <div class="metric-value">${state.scale.toFixed(2)}<span class="unit">×</span></div>
            <div class="metric-sub">初期位置を 1.00× とした長さ倍率</div>
          </div>
          <div class="metric-box">
            <div class="metric-label">移動前後の縮尺比</div>
            <div class="metric-value">${scaleRatio.toFixed(2)}<span class="unit">×</span></div>
            <div class="metric-sub">${formatLat(geo.centroidLat)} → ${formatLat(state.currentLat)}</div>
          </div>
          <div class="metric-box">
            <div class="metric-label">見かけの面積変化</div>
            <div class="metric-value">${(apparentAreaChange * 100).toFixed(0)}<span class="unit">%</span></div>
            <div class="metric-sub">現在緯度の投影誇張: 約 ${formatRatio(currentDistortion)}</div>
          </div>
        </div>

        <div class="distortion-note">
          <div class="distortion-row">
            <span>見かけの大きさと実面積の違い</span>
            <span class="distortion-summary">
              ${Math.abs(state.currentLat) < 5
                ? "赤道付近のため実面積に近い大きさで表示中"
                : `赤道基準に対し地図上の見かけ面積は約 ${formatRatio(currentDistortion)}`}
            </span>
          </div>
          <div class="distortion-bar-track" aria-hidden="true">
            <div class="distortion-bar-real" style="width:${Math.max(4, Math.min(100, 100 / currentDistortion)).toFixed(1)}%"></div>
          </div>
          <div class="distortion-legend">
            <span>■ 実面積比率 (1 / ${currentDistortion.toFixed(1)})</span>
            <span>初期緯度の誇張: 約 ${formatRatio(initialDistortion)}</span>
          </div>
        </div>
      </div>
    `;

    this.el.activeSection.querySelectorAll("[data-action]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const action = btn.getAttribute("data-action");
        const targetId = btn.getAttribute("data-id");
        if (action === "reset-one") this.store.resetRegion(targetId);
        if (action === "toggle-compare") this.store.toggleCompare(targetId);
      });
    });
  }

  _renderCompareSection() {
    const compared = this.store.getComparedRegions();
    this.el.compareCount.textContent = String(compared.length);
    this.el.clearCompareBtn.hidden = compared.length === 0;

    if (compared.length === 0) {
      this.el.compareList.innerHTML = `
        <p class="compare-empty">地図上の国・地域をクリックすると、ここに複数追加して実面積や表示サイズを比較できます。</p>
      `;
      this.el.ratioSection.innerHTML = "";
      return;
    }

    // List of compared regions
    this.el.compareList.innerHTML = compared
      .map(({ geo, state }) => {
        const isActive = this.store.activeRegionId === geo.id;
        return `
          <div class="compare-item ${isActive ? "is-selected" : ""}" data-select-id="${geo.id}">
            <div class="compare-item-top">
              <div class="compare-item-name">
                <span class="color-dot" style="background:${state.accentColor};"></span>
                <span class="name-text">${this._escape(geo.nameJa)}</span>
                ${state.isMoved ? `<span class="moved-pill">移動済</span>` : ""}
              </div>
              <div class="compare-item-controls">
                <button type="button" class="icon-btn-sm" data-focus-id="${geo.id}" title="地図上で表示">◎</button>
                <button type="button" class="icon-btn-sm" data-remove-id="${geo.id}" title="比較から解除">×</button>
              </div>
            </div>
            <div class="compare-item-stats">
              <span>実面積: <strong>${formatNumber(geo.areaKm2, geo.areaKm2 < 100 ? 1 : 0)} km²</strong></span>
              <span>表示倍率: <strong>${state.scale.toFixed(2)}×</strong></span>
            </div>
            <div class="compare-item-lat">
              ${formatLat(geo.centroidLat)} → ${formatLat(state.currentLat)}
            </div>
          </div>
        `;
      })
      .join("");

    // Bind list actions
    this.el.compareList.querySelectorAll("[data-select-id]").forEach((row) => {
      row.addEventListener("click", (e) => {
        if (e.target.closest("button")) return;
        this.store.setActiveRegion(row.getAttribute("data-select-id"));
      });
    });
    this.el.compareList.querySelectorAll("[data-focus-id]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const targetId = btn.getAttribute("data-focus-id");
        this.store.setActiveRegion(targetId);
        if (this.callbacks.onFocusRegion) this.callbacks.onFocusRegion(targetId);
      });
    });
    this.el.compareList.querySelectorAll("[data-remove-id]").forEach((btn) => {
      btn.addEventListener("click", () => {
        this.store.removeFromCompare(btn.getAttribute("data-remove-id"));
      });
    });

    // Multi-region area ratio comparison (Section 6.2: Real area ratio + Apparent map area ratio)
    if (compared.length >= 2) {
      const base = compared[0];
      const baseReal = Math.max(0.01, base.geo.areaKm2);
      // Apparent map area is proportional to realArea * (1 / cos(currentLat))^2
      const baseApparent = baseReal * mercatorAreaDistortion(base.state.currentLat);

      const maxReal = Math.max(...compared.map((c) => c.geo.areaKm2));
      const maxApparent = Math.max(
        ...compared.map((c) => c.geo.areaKm2 * mercatorAreaDistortion(c.state.currentLat))
      );

      const rowsHtml = compared
        .map(({ geo, state }, idx) => {
          const realRatio = geo.areaKm2 / baseReal;
          const apparentVal = geo.areaKm2 * mercatorAreaDistortion(state.currentLat);
          const apparentRatio = apparentVal / baseApparent;
          const realBarPct = Math.max(2, (geo.areaKm2 / maxReal) * 100);
          const appBarPct = Math.max(2, (apparentVal / maxApparent) * 100);

          return `
            <div class="ratio-row">
              <div class="ratio-header">
                <span class="ratio-name">
                  <span class="color-dot-sm" style="background:${state.accentColor};"></span>
                  ${this._escape(geo.nameJa)}
                  ${idx === 0 ? `<span class="base-tag">基準</span>` : ""}
                </span>
                <span class="ratio-nums">
                  実面積 <strong>${idx === 0 ? "1.00倍" : formatRatio(realRatio)}</strong>
                  <span class="sep">/</span>
                  表示上 <strong>${idx === 0 ? "1.00倍" : formatRatio(apparentRatio)}</strong>
                </span>
              </div>
              <div class="ratio-bars">
                <div class="bar-line" title="実面積の比較">
                  <span class="bar-label">実面積</span>
                  <div class="bar-track"><div class="bar-fill-real" style="width:${realBarPct.toFixed(1)}%;background:${state.accentColor};"></div></div>
                </div>
                <div class="bar-line" title="現在緯度における地図上の見かけの大きさの比較">
                  <span class="bar-label">見かけ</span>
                  <div class="bar-track"><div class="bar-fill-apparent" style="width:${appBarPct.toFixed(1)}%;background:${state.accentColor};"></div></div>
                </div>
              </div>
            </div>
          `;
        })
        .join("");

      this.el.ratioSection.innerHTML = `
        <div class="ratio-card">
          <div class="ratio-card-title">面積比の比較（${this._escape(base.geo.nameJa)} = 1.00）</div>
          <p class="ratio-card-sub">実面積比と、現在位置での地図上の見かけ面積比を並べて表示します。</p>
          ${rowsHtml}
        </div>
      `;
    } else {
      this.el.ratioSection.innerHTML = `
        <p class="ratio-hint">もう1つ以上クリックして追加すると、国・地域同士の実面積比と見かけの面積比を比較できます。</p>
      `;
    }
  }

  _escape(str) {
    return String(str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }
}
