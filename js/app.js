/**
 * Main application entry point.
 * Loads pre-processed Natural Earth + World Bank dataset and wires MapView, SidePanel, and toolbar controls.
 */

import { AppStore } from "./store.js";
import { MapView } from "./mapView.js";
import { SidePanel } from "./sidePanel.js";

async function init() {
  const loadingOverlay = document.getElementById("loading-overlay");

  try {
    const res = await fetch("./data/regions.json");
    if (!res.ok) {
      throw new Error(`地図データの読み込みに失敗しました (HTTP ${res.status})`);
    }
    const dataset = await res.json();

    const store = new AppStore(dataset);
    const mapSvg = document.getElementById("world-map");
    const mapView = new MapView(mapSvg, store);

    new SidePanel(
      {
        activeSection: document.getElementById("active-region-section"),
        compareCount: document.getElementById("compare-count"),
        compareList: document.getElementById("compare-list"),
        ratioSection: document.getElementById("ratio-section"),
        clearCompareBtn: document.getElementById("btn-clear-compare"),
        metaSummary: document.getElementById("meta-summary"),
      },
      store,
      {
        onFocusRegion: (id) => mapView.focusRegion(id),
      }
    );

    // Toolbar controls
    document.getElementById("btn-zoom-in").addEventListener("click", () => {
      mapView.zoomByFactor(1.4);
    });
    document.getElementById("btn-zoom-out").addEventListener("click", () => {
      mapView.zoomByFactor(1 / 1.4);
    });
    document.getElementById("btn-reset").addEventListener("click", () => {
      searchInput.value = "";
      searchResults.hidden = true;
      store.resetAll();
    });
    document.getElementById("btn-clear-compare").addEventListener("click", () => {
      store.clearCompare();
    });

    // Side panel collapse/expand (Section 1.3, 2.1: collapsible on tablet & desktop)
    const appShell = document.getElementById("app");
    const toggleBtn = document.getElementById("btn-toggle-panel");
    const closeBtn = document.getElementById("btn-close-panel");

    const setPanelCollapsed = (collapsed) => {
      appShell.classList.toggle("panel-collapsed", collapsed);
      toggleBtn.setAttribute("aria-expanded", String(!collapsed));
      // Resize SVG after layout transition
      requestAnimationFrame(() => mapView.resize());
    };

    toggleBtn.addEventListener("click", () => {
      setPanelCollapsed(!appShell.classList.contains("panel-collapsed"));
    });
    closeBtn.addEventListener("click", () => {
      setPanelCollapsed(true);
    });

    // Collapse panel by default on narrower tablet screens
    if (window.innerWidth <= 900) {
      setPanelCollapsed(true);
    }

    // Region search / quick jump
    const MAX_SEARCH_LENGTH = 64;
    const searchInput = document.getElementById("region-search");
    const searchResults = document.getElementById("search-results");
    const allRegions = store.getAllRegions().map((r) => r.geo);

    const sanitizeSearchQuery = (raw) => {
      if (typeof raw !== "string") return "";
      // Strip control characters, cap length, normalize width/case
      return raw
        .replace(/[\u0000-\u001F\u007F]/g, "")
        .slice(0, MAX_SEARCH_LENGTH)
        .normalize("NFKC")
        .trim()
        .toLowerCase();
    };

    const renderSearchMatches = (rawQuery) => {
      const q = sanitizeSearchQuery(rawQuery);
      if (!q) {
        searchResults.hidden = true;
        searchResults.replaceChildren();
        return;
      }

      const matches = allRegions
        .filter(
          (g) =>
            g.nameJa.normalize("NFKC").toLowerCase().includes(q) ||
            g.nameEn.normalize("NFKC").toLowerCase().includes(q) ||
            g.id.toLowerCase().includes(q)
        )
        .slice(0, 12);

      const fragment = document.createDocumentFragment();

      if (matches.length === 0) {
        const li = document.createElement("li");
        li.className = "search-result-item";
        const span = document.createElement("span");
        span.className = "search-result-sub";
        span.textContent = "一致する地域がありません";
        li.appendChild(span);
        fragment.appendChild(li);
        searchResults.replaceChildren(fragment);
        searchResults.hidden = false;
        return;
      }

      for (const g of matches) {
        const li = document.createElement("li");
        li.className = "search-result-item";
        li.setAttribute("role", "option");
        li.dataset.id = g.id;

        const nameSpan = document.createElement("span");
        nameSpan.textContent = g.nameJa;

        const subSpan = document.createElement("span");
        subSpan.className = "search-result-sub";
        subSpan.textContent = `${g.nameEn} (${g.id})`;

        li.appendChild(nameSpan);
        li.appendChild(subSpan);

        li.addEventListener("click", () => {
          const state = store.getState(g.id);
          if (!state) return;
          if (!state.isCompared) {
            store.toggleCompare(g.id);
          } else {
            store.setActiveRegion(g.id);
          }
          store.bringToFront(g.id);
          mapView.focusRegion(g.id);
          searchInput.value = "";
          searchResults.replaceChildren();
          searchResults.hidden = true;
        });

        fragment.appendChild(li);
      }

      searchResults.replaceChildren(fragment);
      searchResults.hidden = false;
    };

    searchInput.addEventListener("input", (e) => renderSearchMatches(e.target.value));
    document.addEventListener("click", (e) => {
      if (!e.target.closest(".toolbar-search")) {
        searchResults.hidden = true;
      }
    });

    // Resize observer
    window.addEventListener("resize", () => mapView.resize());

    loadingOverlay.hidden = true;
  } catch (err) {
    const card = document.createElement("div");
    card.className = "loading-card";

    const title = document.createElement("p");
    title.style.color = "#dc2626";
    title.style.fontWeight = "600";
    title.textContent = "エラーが発生しました";

    const msg = document.createElement("p");
    msg.textContent = err instanceof Error ? err.message : String(err);

    card.appendChild(title);
    card.appendChild(msg);
    loadingOverlay.replaceChildren(card);
    console.error(err);
  }
}

init();
