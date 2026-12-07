// TabLens: live Find scanner + highlighter. Injected after lib/match.js.
// Exposes window.__tablens.{scan, reveal, clear} in the extension's isolated world.
// Highlights use the CSS Custom Highlight API, so the page's DOM is never edited
// (only a small floating bar is added, inside a shadow root).
(() => {
  if (window.__tablens) return;
  const TL = globalThis.TL;

  const SKIP_TAGS = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE", "IFRAME", "OBJECT", "SVG", "CANVAS", "VIDEO", "AUDIO", "SELECT", "OPTION"]);
  const BLOCK_SELECTOR = "p,div,li,td,th,h1,h2,h3,h4,h5,h6,pre,blockquote,section,article,header,footer,nav,aside,main,dt,dd,tr,figcaption,label,button,summary";

  // ---------- text collection with offset -> DOM node mapping ----------
  function collect() {
    const segs = []; // {node, start, end}
    let str = "";
    let lastBlock = null;
    const visible = new WeakMap();
    const blockOf = new WeakMap();
    const isVisible = (el) => {
      let v = visible.get(el);
      if (v === undefined) {
        v = el.checkVisibility ? el.checkVisibility({ checkVisibilityCSS: true }) : !!el.offsetParent;
        visible.set(el, v);
      }
      return v;
    };
    if (!document.body) return { str, segs };
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, {
      acceptNode(n) {
        const p = n.parentElement;
        if (!p || SKIP_TAGS.has(p.tagName.toUpperCase()) || p.closest("svg")) return NodeFilter.FILTER_REJECT;
        if (!isVisible(p)) return NodeFilter.FILTER_REJECT;
        return NodeFilter.FILTER_ACCEPT;
      },
    });
    let n;
    while ((n = walker.nextNode())) {
      const v = n.nodeValue;
      if (!v) continue;
      const p = n.parentElement;
      let block = blockOf.get(p);
      if (block === undefined) { block = p.closest(BLOCK_SELECTOR); blockOf.set(p, block); }
      if (block !== lastBlock && str.length) str += "\n"; // keep paragraphs apart
      lastBlock = block;
      if (!/\S/.test(v)) { if (!/\s$/.test(str)) str += " "; continue; }
      segs.push({ node: n, start: str.length, end: str.length + v.length });
      str += v;
    }
    return { str, segs };
  }

  // offset in collected string -> {node, offset}; side: "start" snaps forward, "end" snaps back
  function locate(segs, pos, side) {
    let lo = 0, hi = segs.length - 1, idx = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (segs[mid].start <= pos) { idx = mid; lo = mid + 1; } else hi = mid - 1;
    }
    if (side === "start") {
      if (idx >= 0 && pos < segs[idx].end) return { node: segs[idx].node, offset: pos - segs[idx].start };
      const next = segs[idx + 1];
      return next ? { node: next.node, offset: 0 } : null;
    }
    if (idx >= 0 && pos <= segs[idx].end) return { node: segs[idx].node, offset: pos - segs[idx].start };
    return idx >= 0 ? { node: segs[idx].node, offset: segs[idx].node.nodeValue.length } : null;
  }

  function toRange(segs, r) {
    const a = locate(segs, r.start, "start");
    const b = locate(segs, r.end, "end");
    if (!a || !b) return null;
    try {
      const range = document.createRange();
      range.setStart(a.node, a.offset);
      range.setEnd(b.node, b.offset);
      return range.collapsed ? null : range;
    } catch (e) {
      return null;
    }
  }

  // ---------- public: scan ----------
  function scan(query, opts, limit) {
    const { re, error } = TL.buildMatcher(query, opts);
    if (!re) return { count: 0, snippets: [], error };
    const { str } = collect();
    const { ranges, capped } = TL.findAll(str, re, limit || TL.MAX_PER_TEXT);
    return {
      count: ranges.length,
      capped,
      snippets: ranges.slice(0, 3).map((r, i) => Object.assign({ index: i }, TL.snippet(str, r.start, r.end))),
      error: null,
    };
  }

  // ---------- highlighting + floating bar ----------
  let state = null; // {query, opts, index, count}
  let bar = null;

  function setHighlights(ranges, active) {
    if (!globalThis.CSS || !CSS.highlights) return;
    CSS.highlights.set("tablens-all", new Highlight(...ranges));
    if (active) CSS.highlights.set("tablens-active", new Highlight(active));
    else CSS.highlights.delete("tablens-active");
  }

  function clear() {
    if (globalThis.CSS && CSS.highlights) {
      CSS.highlights.delete("tablens-all");
      CSS.highlights.delete("tablens-active");
    }
    if (bar) { bar.host.remove(); bar = null; }
    document.removeEventListener("keydown", onKey, true);
    state = null;
    return true;
  }

  function onKey(e) {
    if (!state) return;
    if (e.key === "Escape") { clear(); return; }
    if (e.key === "Enter" && bar && bar.host.matches(":focus-within")) {
      e.preventDefault();
      step(e.shiftKey ? -1 : 1);
    }
  }

  function step(dir) {
    if (!state) return;
    const next = state.index + dir;
    if (next < 0 || next >= state.count) {
      chrome.runtime.sendMessage({ type: "find-step-tab", dir });
      return;
    }
    reveal(state.query, state.opts, next);
  }

  // Looks like Chrome's own find bar, so it reads as part of the browser.
  const ICONS = {
    up: '<svg viewBox="0 0 20 20"><path d="M10 6.9 15.1 12l-1.06 1.06L10 9.02l-4.04 4.04L4.9 12 10 6.9Z"/></svg>',
    down: '<svg viewBox="0 0 20 20"><path d="M10 13.1 4.9 8l1.06-1.06L10 10.98l4.04-4.04L15.1 8 10 13.1Z"/></svg>',
    next: '<svg viewBox="0 0 20 20"><path d="M3 5.5h8v1.5H3V5.5Zm0 3.75h8v1.5H3v-1.5ZM3 13h8v1.5H3V13Zm10.4-6.9L17.3 10l-3.9 3.9-1.06-1.06L15.18 10l-2.84-2.84L13.4 6.1Z"/></svg>',
    close: '<svg viewBox="0 0 20 20"><path d="m10 8.94 4.47-4.47 1.06 1.06L11.06 10l4.47 4.47-1.06 1.06L10 11.06l-4.47 4.47-1.06-1.06L8.94 10 4.47 5.53l1.06-1.06L10 8.94Z"/></svg>',
  };

  function ensureBar() {
    if (bar) return bar;
    const host = document.createElement("div");
    host.setAttribute("data-tablens", "find-bar");
    host.style.cssText = "all:initial;position:fixed;top:0;right:24px;z-index:2147483647;";
    const root = host.attachShadow({ mode: "open" });
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(`
      :host { color-scheme: light dark; }
      .bar { display:flex; align-items:center; gap:2px; height:44px; padding:0 6px 0 10px;
        font:13px/1 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif; color:#202124; background:#fff;
        border-radius:0 0 8px 8px; box-shadow:0 1px 3px rgba(60,64,67,.3),0 4px 8px 3px rgba(60,64,67,.15); }
      .q { max-width:200px; padding:5px 8px; border-radius:4px; background:#f1f3f4;
        overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
      .n { min-width:44px; padding:0 8px; color:#5f6368; text-align:right; font-variant-numeric:tabular-nums; }
      .sep { width:1px; height:24px; margin:0 4px; background:#dadce0; }
      button { all:unset; box-sizing:border-box; display:grid; place-items:center; width:30px; height:30px;
        border-radius:50%; color:#5f6368; cursor:pointer; }
      button:hover { background:rgba(32,33,36,.08); color:#202124; }
      button:focus-visible { outline:2px solid #1a73e8; }
      svg { width:20px; height:20px; fill:currentColor; }
      @media (prefers-color-scheme: dark) {
        .bar { background:#292a2d; color:#e8eaed; box-shadow:0 1px 3px rgba(0,0,0,.5),0 4px 8px 3px rgba(0,0,0,.3); }
        .q { background:#202124; } .n, button { color:#9aa0a6; } .sep { background:#3c4043; }
        button:hover { background:rgba(232,234,237,.08); color:#e8eaed; } button:focus-visible { outline-color:#8ab4f8; }
      }`);
    root.adoptedStyleSheets = [sheet];
    const wrap = document.createElement("div");
    wrap.className = "bar";
    wrap.setAttribute("role", "toolbar");
    wrap.setAttribute("aria-label", "TabLens find in all tabs");
    const span = (cls) => { const e = document.createElement("span"); e.className = cls; wrap.appendChild(e); return e; };
    const btn = (icon, label, fn) => {
      const b = document.createElement("button");
      b.innerHTML = ICONS[icon]; // static icon markup from this file, never page text
      b.title = label;
      b.setAttribute("aria-label", label);
      b.addEventListener("click", fn);
      wrap.appendChild(b);
      return b;
    };
    const q = span("q");
    q.title = "Searching all open tabs (TabLens)";
    const n = span("n");
    span("sep");
    btn("up", "Previous match (Shift+Enter)", () => step(-1));
    btn("down", "Next match (Enter)", () => step(1));
    btn("next", "Next tab with matches", () => chrome.runtime.sendMessage({ type: "find-step-tab", dir: 1 }));
    span("sep");
    btn("close", "Close (Esc)", clear);
    root.appendChild(wrap);
    document.documentElement.appendChild(host);
    document.addEventListener("keydown", onKey, true);
    bar = { host, q, n };
    return bar;
  }

  // ---------- public: reveal ----------
  // Re-scans live every time so SPA changes never leave stale highlights.
  // index -1 = last match.
  function reveal(query, opts, index) {
    const { re, error } = TL.buildMatcher(query, opts);
    if (!re) return { count: 0, index: -1, error };
    const { str, segs } = collect();
    const { ranges } = TL.findAll(str, re, TL.MAX_PER_TEXT);
    if (!ranges.length) {
      clear();
      return { count: 0, index: -1 };
    }
    if (index == null || index < 0) index = ranges.length - 1;
    index = Math.min(index, ranges.length - 1);
    const domRanges = ranges.map((r) => toRange(segs, r));
    const active = domRanges[index];
    setHighlights(domRanges.filter(Boolean), active);
    if (active) {
      const el = active.startContainer.parentElement;
      if (el) el.scrollIntoView({ block: "center", inline: "nearest", behavior: "instant" });
    }
    state = { query, opts, index, count: ranges.length };
    const b = ensureBar();
    b.q.textContent = query;
    b.n.textContent = index + 1 + "/" + ranges.length + (ranges.length >= TL.MAX_PER_TEXT ? "+" : "");
    return { count: ranges.length, index };
  }

  window.__tablens = { scan, reveal, clear };
})();
