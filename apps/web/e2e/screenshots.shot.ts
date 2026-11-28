import { expect, test, type Page } from "@playwright/test";

const OUT = "../../docs/screenshots";
const SIZES = [
  { name: "1440", width: 1440, height: 900 },
  { name: "1920", width: 1920, height: 1080 },
  { name: "mobile", width: 390, height: 844 },
];
const H = { "X-Requested-With": "DataNexus" };

async function prepare(page: Page) {
  await page.goto("/");
  await page.request.post("/api/v1/auth/demo-login", { data: { role: "owner" }, headers: H });
  await page.request.post("/api/v1/demo/reset", { headers: H });
  const r = await (await page.request.post("/api/v1/demo/load", { headers: H })).json();
  for (let i = 0; i < 40; i++) {
    const j = await (await page.request.get(`/api/v1/jobs/${r.job_id}`)).json();
    if (j.status === "succeeded") break;
    await page.waitForTimeout(250);
  }
  const prods = (await (await page.request.get("/api/v1/products")).json()).items;
  const p100 = prods.find((p: any) => p.sku === "P-100");
  const f300 = prods.find((p: any) => p.sku === "F-300");
  return { jobId: r.job_id as string, p100: p100.id as string, f300: f300.id as string };
}

test("screenshots of every main route", async ({ browser }) => {
  test.setTimeout(600_000);
  const ctx0 = await browser.newContext();
  const ids = await prepare(await ctx0.newPage());
  const state = await ctx0.storageState();
  await ctx0.close();
  const errors: string[] = [];

  for (const s of SIZES) {
    const ctx = await browser.newContext({ viewport: { width: s.width, height: s.height }, storageState: state, isMobile: s.name === "mobile", deviceScaleFactor: s.name === "mobile" ? 2 : 1 });
    const page = await ctx.newPage();
    page.on("console", (m) => m.type() === "error" && errors.push(`${s.name} ${page.url()}: ${m.text()}`));
    page.on("pageerror", (e) => errors.push(`${s.name} ${page.url()}: ${e.message}`));
    const shot = async (name: string) => {
      await page.waitForTimeout(600);
      await page.evaluate(() => window.scrollTo(0, 0));
      const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      if (over > 0) errors.push(`${s.name} ${name}: horizontal page overflow ${over}px`);
      await page.screenshot({ path: `${OUT}/${name}-${s.name}.png`, fullPage: true });
    };

    // landing, signed out view
    const anon = await browser.newContext({ viewport: { width: s.width, height: s.height }, isMobile: s.name === "mobile" });
    const ap = await anon.newPage();
    await ap.goto("/");
    await ap.waitForTimeout(1800);
    await ap.screenshot({ path: `${OUT}/launch-${s.name}.png`, fullPage: true });
    await anon.close();

    await page.goto("/ingest");
    await expect(page.getByText("Stored documents")).toBeVisible();
    await shot("ingest");

    await page.goto(`/pipeline/${ids.jobId}`);
    await expect(page.getByTestId("to-graph")).toBeVisible({ timeout: 30_000 });
    await shot("pipeline");

    await page.goto("/graph");
    await page.waitForTimeout(800);
    await shot("graph");
    await page.goto(`/graph?product=${ids.p100}`);
    await page.waitForTimeout(800);
    await shot("graph-product");

    await page.goto(`/products/${ids.p100}?field=materials`);
    await page.getByTestId("candidate").filter({ hasText: "northbridge-spec-sheet.pdf" }).getByRole("button", { name: /Show source/ }).click();
    await expect(page.getByTestId("pdf-highlight")).toBeVisible({ timeout: 15_000 });
    await shot("product-pdf");
    await page.getByTestId("candidate").filter({ hasText: "northbridge-price-list.csv" }).getByRole("button", { name: /Show source/ }).click();
    await shot("product-csv");

    await page.goto(`/products/${ids.f300}?field=mass`);
    await page.getByTestId("candidate").filter({ hasText: "inspection-scan.pdf" }).getByRole("button", { name: /Show source/ }).click();
    await expect(page.getByTestId("pdf-highlight")).toBeVisible({ timeout: 15_000 });
    await expect(page.getByTestId("ocr-note")).toBeVisible();
    await shot("product-ocr");

    await page.goto("/graph");
    await page.getByRole("button", { name: "Open command drawer" }).click();
    await page.getByLabel("Command", { exact: true }).fill("Which fields still disagree between sources?");
    await page.getByRole("button", { name: "Send command" }).click();
    await expect(page.getByTestId("command-note")).toBeVisible({ timeout: 40_000 });
    await page.waitForTimeout(400);
    await page.screenshot({ path: `${OUT}/command-drawer-${s.name}.png` });
    await page.keyboard.press("Escape");

    await page.goto("/compliance");
    await expect(page.getByText("Ready means reviewed.")).toBeVisible();
    await page.getByTestId("export-preview").click();
    await shot("compliance");
    await ctx.close();
  }
  console.log("console errors:", JSON.stringify(errors, null, 1));
  expect(errors).toEqual([]);
});
