// Design audit: every page on a phone (light and dark) and on a desktop; screenshots plus
// automatic checks for sideways overflow, overlapping elements, clipped text and tiny tap targets.
// node audit.mjs <out-dir> <pages.json> <session.json|->   (pages: [{name,url,discover?}])
// Uses the Playwright that ships with the globally installed @playwright/cli (not a repo dependency).
// BASE overrides the site (default https://uat.lemru.tech).
import { createRequire } from "node:module";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
const require = createRequire("/usr/local/lib/node_modules/@playwright/cli/node_modules/");
const { chromium, devices } = require("playwright");
const [out, pagesFile, stateFile] = process.argv.slice(2);
const B = process.env.BASE ?? "https://uat.lemru.tech";
const pages = JSON.parse(readFileSync(pagesFile, "utf8"));
const browser = await chromium.launch();
const views = {
  phone: { ...devices["iPhone 13"], colorScheme: "light" },
  "phone-dark": { ...devices["iPhone 13"], colorScheme: "dark" },
  desktop: { viewport: { width: 1280, height: 900 }, colorScheme: "light" },
};

const check = () => {
  const vw = Math.min(window.innerWidth, screen.width);
  const visible = (el) => {
    const s = getComputedStyle(el);
    if (s.visibility === "hidden" || s.display === "none" || Number(s.opacity) === 0) return false;
    const r = el.getBoundingClientRect();
    if (r.width < 4 || r.height < 4) return false;
    // screen-reader-only text is clipped on purpose
    if (s.position === "absolute" && (s.clip === "rect(0px, 0px, 0px, 0px)" || s.clipPath.includes("inset(50%)"))) return false;
    return true;
  };
  const scrollsX = (el) => {
    for (let p = el.parentElement; p; p = p.parentElement) {
      const o = getComputedStyle(p).overflowX;
      if (o === "auto" || o === "scroll" || o === "hidden" || o === "clip") return p;
    }
    return null;
  };
  const label = (el) => {
    const t = (el.innerText || el.getAttribute("aria-label") || el.getAttribute("alt") || "").trim().replace(/\s+/g, " ").slice(0, 40);
    return `${el.tagName.toLowerCase()}${t ? ` "${t}"` : ""}`;
  };
  const hasOwnText = (el) => [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim());
  const leaves = [...document.body.querySelectorAll("svg, img, button, a, input, select, textarea, [role=tab], [role=checkbox], [role=switch], span, p, h1, h2, h3, h4, h5, h6, td, th, li, label, div")]
    .filter((el) => !el.closest("svg") || el.tagName.toLowerCase() === "svg")
    .filter((el) => ["svg", "img", "button", "a", "input", "select", "textarea"].includes(el.tagName.toLowerCase()) || el.getAttribute("role") || hasOwnText(el))
    .filter(visible)
    .filter((el) => getComputedStyle(el).position !== "fixed" && !el.closest("header, [data-sonner-toaster], [role=dialog]"));
  const overflowX = document.documentElement.scrollWidth > vw + 1 || window.innerWidth > screen.width + 1;
  const offscreen = leaves
    .filter((el) => { const r = el.getBoundingClientRect(); return r.right > vw + 2 && !scrollsX(el); })
    .slice(0, 8).map(label);
  // overlaps between unrelated elements
  const rects = leaves.slice(0, 900).map((el) => [el, el.getBoundingClientRect()]);
  const overlaps = [];
  for (let i = 0; i < rects.length && overlaps.length < 12; i++) {
    for (let j = i + 1; j < rects.length; j++) {
      const [a, ra] = rects[i], [b, rb] = rects[j];
      if (a.contains(b) || b.contains(a)) continue;
      const w = Math.min(ra.right, rb.right) - Math.max(ra.left, rb.left);
      const h = Math.min(ra.bottom, rb.bottom) - Math.max(ra.top, rb.top);
      if (w <= 2 || h <= 2) continue;
      const smaller = Math.min(ra.width * ra.height, rb.width * rb.height);
      if ((w * h) / smaller > 0.3) { overlaps.push(`${label(a)} × ${label(b)}`); break; }
    }
  }
  const clipped = leaves
    .filter((el) => hasOwnText(el) && el.scrollWidth > el.clientWidth + 2 && getComputedStyle(el).textOverflow !== "ellipsis" && ["hidden", "clip"].includes(getComputedStyle(el).overflowX))
    .slice(0, 8).map(label);
  // text or an icon spilling out of its own button, badge or card
  const boxed = (p) => { const cs = getComputedStyle(p); return cs.overflowX === "visible" && (cs.borderTopWidth !== "0px" || (cs.backgroundColor !== "rgba(0, 0, 0, 0)" && cs.backgroundColor !== "transparent")); };
  const spills = leaves.filter((el) => {
    const p = el.parentElement; if (!p || !boxed(p) || p === document.body) return false;
    const r = el.getBoundingClientRect(), q = p.getBoundingClientRect();
    return r.right > q.right + 3 || r.left < q.left - 3 || r.bottom > q.bottom + 3;
  }).slice(0, 8).map((el) => `${label(el)} ⊄ ${label(el.parentElement)}`);
  const tiny = vw < 500
    ? leaves.filter((el) => ["button", "input", "select"].includes(el.tagName.toLowerCase()) || el.getAttribute("role") === "tab")
        .filter((el) => { const r = el.getBoundingClientRect(); return r.height < 32 || r.width < 32; })
        .slice(0, 8).map(label)
    : [];
  return { spills, overflowX, layoutWidth: window.innerWidth, scrollWidth: document.documentElement.scrollWidth, offscreen, overlaps, clipped, tiny };
};

const report = [];
for (const [view, options] of Object.entries(views)) {
  mkdirSync(`${out}/${view}`, { recursive: true });
  const context = await browser.newContext({ ...options, ...(stateFile && stateFile !== "-" ? { storageState: stateFile } : {}) });
  // the owner's theme: violet, monospace, square corners (stored by the theme picker)
  if (process.env.OWNER_THEME) await context.addInitScript(() => localStorage.setItem("theme-config", JSON.stringify({ state: { config: { color: "violet", font: "mono", radius: "none" } }, version: 0 })));
  await context.addCookies([{ name: "cookie-consent", value: "rejected", domain: new URL(B).hostname, path: "/" }]);
  for (const entry of pages) {
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", (e) => errors.push(String(e.message).slice(0, 120)));
    let url = entry.url;
    try {
      if (entry.discover) {
        await page.goto(B + entry.url, { waitUntil: "networkidle", timeout: 45000 });
        const href = await page.locator(`a[href*="${entry.discover}"]`).first().getAttribute("href").catch(() => null);
        if (!href) { report.push({ view, name: entry.name, url, skipped: "no link found" }); await page.close(); continue; }
        url = href.replace(B, "");
      }
      const response = await page.goto(B + url, { waitUntil: "networkidle", timeout: 45000 });
      const reject = page.getByRole("button", { name: "Reject All" });
      if (await reject.count()) { await reject.first().click().catch(() => {}); await page.waitForTimeout(400); }
      await page.waitForTimeout(600);
      const found = await page.evaluate(check);
      await page.screenshot({ path: `${out}/${view}/${entry.name}.png`, fullPage: true });
      report.push({ view, name: entry.name, url, status: response?.status(), errors, ...found });
    } catch (e) {
      report.push({ view, name: entry.name, url, failed: String(e.message).slice(0, 120) });
    }
    await page.close();
  }
  await context.close();
}
writeFileSync(`${out}/report.json`, JSON.stringify(report, null, 1));
await browser.close();
