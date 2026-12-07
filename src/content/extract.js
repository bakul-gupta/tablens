// TabLens: page extractor. Injected on demand with chrome.scripting.executeScript;
// the value of the last expression is returned to the background worker.
// Read-only: never modifies the page.
(() => {
  const TEXT_LIMIT = 200000; // characters of visible text kept for Find + scoring
  const pick = (sel) => {
    const el = document.querySelector(sel);
    return el ? (el.getAttribute("content") || "").trim() : "";
  };
  const meta = [
    pick('meta[name="description"]'),
    pick('meta[property="og:title"]'),
    pick('meta[property="og:description"]'),
    pick('meta[name="keywords"]'),
    pick('meta[name="twitter:title"]'),
  ].filter(Boolean).join(" \n");

  const headings = Array.from(document.querySelectorAll("h1, h2, h3"))
    .slice(0, 200)
    .map((h) => (h.innerText || h.textContent || "").trim())
    .filter(Boolean)
    .join(" \n")
    .slice(0, 5000);

  let text = "";
  try {
    text = document.body ? document.body.innerText || "" : "";
  } catch (e) {
    text = document.body ? document.body.textContent || "" : "";
  }

  return {
    url: location.href,
    title: document.title || "",
    lang: (document.documentElement.lang || "").slice(0, 10),
    meta,
    headings,
    text: text.slice(0, TEXT_LIMIT),
    truncated: text.length > TEXT_LIMIT,
  };
})();
