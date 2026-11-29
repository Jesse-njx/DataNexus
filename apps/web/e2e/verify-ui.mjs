// UI acceptance probe for the motion / readiness-ring upgrade. Run: node e2e/verify-ui.mjs <outdir>
import { chromium } from "@playwright/test";
const out = process.argv[2] ?? ".";
const BASE = process.env.BASE_URL ?? "http://localhost:5174";
const exe = process.env.PW_CHROMIUM ?? "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge";
const browser = await chromium.launch({ executablePath: exe, headless: true });
const report = {};
const errors = [];

async function ctx(opts = {}) {
  const c = await browser.newContext({ viewport: { width: 1440, height: 900 }, ...opts });
  const p = await c.newPage();
  p.on("console", (m) => m.type() === "error" && errors.push(`${p.url()} ${m.text()}`));
  p.on("pageerror", (e) => errors.push(`${p.url()} pageerror ${e.message}`));
  await p.goto(BASE + "/");
  await p.getByTestId("login-analyst").click();
  await p.waitForURL("**/home");
  return { c, p };
}

// 1. Home entrance: timing, CLS, final values
{
  const { c, p } = await ctx({ recordVideo: { dir: out, size: { width: 1440, height: 900 } } });
  await p.addInitScript(() => {
    window.__cls = 0;
    new PerformanceObserver((l) => { for (const e of l.getEntries()) if (!e.hadRecentInput) window.__cls += e.value; }).observe({ type: "layout-shift", buffered: true });
  });
  await p.goto(BASE + "/home");
  await p.getByTestId("kpi-products").waitFor();
  const t0 = Date.now();
  const samples = [];
  for (let i = 0; i < 14; i++) {
    samples.push({ t: Date.now() - t0, kpi: await p.getByTestId("kpi-readiness").locator(".font-display").first().innerText(), ring: await p.getByTestId("home-ring-pct").innerText() });
    await p.waitForTimeout(100);
  }
  // when do entrance animations end? (infinite ones — pulses, rotation — are excluded)
  const anim = await p.evaluate(() => {
    const finite = document.getAnimations().filter((a) => a.effect?.getComputedTiming().iterations !== Infinity);
    const ends = finite.map((a) => { const t = a.effect.getComputedTiming(); return t.endTime; });
    return { count: finite.length, maxEndMs: Math.max(0, ...ends), running: finite.filter((a) => a.playState === "running").length, cls: window.__cls };
  });
  await p.waitForTimeout(400);
  const dash = await p.evaluate(() => fetch("/api/v1/dashboard").then((r) => r.json()));
  const k = dash.kpis.readiness;
  report.home = {
    samples, anim,
    finalRing: await p.getByTestId("home-ring-pct").innerText(),
    expectedPct: Math.round((k.passed_required / k.applicable_required) * 100),
    perProductSum: dash.products.reduce((a, x) => [a[0] + x.readiness.passed_required, a[1] + x.readiness.applicable_required], [0, 0]),
    kpis: { products: await p.getByTestId("kpi-products").innerText(), attention: await p.getByTestId("kpi-attention").innerText() },
  };
  // first viewport: how much paragraph text vs numbers
  report.home.firstViewportParagraphs = await p.evaluate(() => [...document.querySelectorAll("p, li, div")].filter((el) => {
    const r = el.getBoundingClientRect();
    return r.top < 900 && r.bottom > 0 && el.children.length === 0 && (el.textContent ?? "").trim().split(/\s+/).length > 14;
  }).map((el) => el.textContent.trim().slice(0, 80)));
  await p.screenshot({ path: `${out}/home-1440.png` });
  // info popover
  await p.getByRole("button", { name: /How "Products resolved" is computed/ }).click();
  report.home.popoverOpen = await p.getByRole("note").first().isVisible();
  await p.screenshot({ path: `${out}/home-popover-1440.png`, clip: { x: 500, y: 150, width: 940, height: 360 } });
  await p.keyboard.press("Escape");

  // 3. graph fill, labels, idle rotation, drag pause
  const g = p.getByTestId("graph-3d");
  await g.scrollIntoViewIfNeeded();
  await p.waitForTimeout(1200);
  const geo = async () => p.evaluate(() => {
    const svg = document.querySelector("[data-testid=graph-3d]");
    const sr = svg.getBoundingClientRect();
    const rs = [...svg.querySelectorAll("[data-node-type]")].map((n) => n.getBoundingClientRect());
    const first = svg.querySelector("[data-node-type=product]").getBoundingClientRect();
    return {
      fillX: (Math.max(...rs.map((r) => r.right)) - Math.min(...rs.map((r) => r.left))) / sr.width,
      fillY: (Math.max(...rs.map((r) => r.bottom)) - Math.min(...rs.map((r) => r.top))) / sr.height,
      firstProduct: [Math.round(first.x), Math.round(first.y)],
      labels: [...svg.querySelectorAll("text[data-label-for]")].map((t) => t.textContent),
      rotating: svg.parentElement.dataset.rotating,
    };
  });
  const a1 = await geo();
  await p.waitForTimeout(1000);
  const a2 = await geo();
  const box = await g.boundingBox();
  await p.mouse.move(box.x + 30, box.y + 30);
  await p.mouse.down();
  await p.mouse.move(box.x + 120, box.y + 50, { steps: 5 });
  const d1 = await geo();
  await p.waitForTimeout(800);
  const d2 = await geo();
  await p.mouse.up();
  report.graphHome = { fillX: a1.fillX, fillY: a1.fillY, labels: a1.labels, idleMoved: a1.firstProduct.join() !== a2.firstProduct.join(), rotatingIdle: a1.rotating, rotatingWhileDrag: d1.rotating, stillWhileDrag: d1.firstProduct.join() === d2.firstProduct.join() };
  await g.screenshot({ path: `${out}/graph-home-1440.png` });
  await c.close();
}

// 4. Graph page toggle at several widths
for (const w of [390, 768, 1024, 1440]) {
  const { c, p } = await ctx({ viewport: { width: w, height: 900 } });
  await p.goto(BASE + "/graph");
  await p.locator(".react-flow__node").first().waitFor();
  const tab = p.getByTestId("graph-3d-tab");
  const hit = await tab.evaluate((b) => { const r = b.getBoundingClientRect(); const el = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2); return el === b || b.contains(el); });
  await tab.click({ timeout: 3000 });
  await p.waitForURL(/view=3d/);
  await p.getByTestId("graph-3d").waitFor();
  (report.graphToggle ??= {})[w] = { topmostAtCentre: hit, opened3d: true };
  if (w === 1440) {
    await p.waitForTimeout(1500);
    await p.screenshot({ path: `${out}/graph-3d-1440.png` });
  }
  await c.close();
}

// Pipeline + compliance screenshots, compliance ring vs data
{
  const { c, p } = await ctx();
  const pipes = await p.evaluate(() => fetch("/api/v1/pipelines").then((r) => r.json()));
  await p.goto(BASE + `/pipeline/${pipes.items[0].job_id}`);
  await p.getByTestId("stage-progress").waitFor();
  await p.waitForTimeout(1500);
  report.pipeline = { progress: await p.getByTestId("job-progress").innerText() };
  await p.screenshot({ path: `${out}/pipeline-1440.png` });
  await p.goto(BASE + "/compliance");
  await p.getByTestId("compliance-ring").waitFor();
  await p.waitForTimeout(1500);
  const prods = await p.evaluate(() => fetch("/api/v1/products?limit=100").then((r) => r.json()));
  const [ps, pa] = prods.items.reduce((a, x) => [a[0] + x.readiness.passed_required, a[1] + x.readiness.applicable_required], [0, 0]);
  report.compliance = { ring: await p.getByTestId("compliance-ring-pct").innerText(), expected: Math.round((ps / pa) * 100), fraction: `${ps}/${pa}`, total: await p.getByTestId("total-readiness").innerText() };
  await p.screenshot({ path: `${out}/compliance-1440.png` });
  await c.close();
}

// 6. 390px landing + home, horizontal overflow
{
  const c = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });
  const p = await c.newPage();
  p.on("console", (m) => m.type() === "error" && errors.push(`${p.url()} ${m.text()}`));
  await p.goto(BASE + "/");
  await p.waitForTimeout(800);
  const ovL = await p.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  await p.screenshot({ path: `${out}/landing-390.png` });
  await p.getByTestId("login-analyst").click();
  await p.waitForURL("**/home");
  await p.getByTestId("home-ring").waitFor();
  await p.waitForTimeout(1600);
  const ovH = await p.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  await p.screenshot({ path: `${out}/home-390.png`, fullPage: false });
  await p.screenshot({ path: `${out}/home-390-full.png`, fullPage: true });
  report.mobile = { landingOverflowPx: ovL, homeOverflowPx: ovH };
  await c.close();
}

// 6b. reduced motion: final state on first frame
{
  const { c, p } = await ctx({ reducedMotion: "reduce" });
  await p.goto(BASE + "/home");
  await p.getByTestId("home-ring-pct").waitFor();
  await p.waitForTimeout(60);
  const dash = await p.evaluate(() => fetch("/api/v1/dashboard").then((r) => r.json()));
  const k = dash.kpis.readiness;
  report.reduced = {
    ringAt60ms: await p.getByTestId("home-ring-pct").innerText(),
    expected: `${Math.round((k.passed_required / k.applicable_required) * 100)}%`,
    kpiAt60ms: await p.getByTestId("kpi-readiness").locator(".font-display").first().innerText(),
    rotating: await p.getByTestId("graph-3d").evaluate((s) => s.parentElement.dataset.rotating).catch(() => "n/a"),
    runningFinite: await p.evaluate(() => document.getAnimations().filter((a) => a.playState === "running" && a.effect?.getComputedTiming().activeDuration > 1).length),
  };
  await p.screenshot({ path: `${out}/home-reduced-motion.png` });
  await c.close();
}

report.consoleErrors = errors;
console.log(JSON.stringify(report, null, 2));
await browser.close();
