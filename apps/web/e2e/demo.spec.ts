import { expect, test } from "@playwright/test";
import { readFileSync } from "node:fs";

/**
 * Core demo walk-through against the real running stack (API :8102 via the Vite proxy on :5174):
 * reset -> load demo dataset -> live pipeline -> graph conflict -> review conflict with reason ->
 * readiness changes -> export downloads a real file whose content matches the database.
 */
test("core demo path", async ({ page }) => {
  const consoleErrors: string[] = [];
  page.on("console", (m) => m.type() === "error" && consoleErrors.push(m.text()));

  await page.goto("/");
  await page.getByTestId("login-owner").click();
  await page.waitForURL("**/ingest");
  // start from an empty demo workspace (owner-only API, same as the UI menu action)
  const reset = await page.request.post("/api/v1/demo/reset", { headers: { "X-Requested-With": "DataNexus" } });
  expect(reset.ok()).toBeTruthy();
  await page.reload();
  // the reset deletes files the already-open Ingest page may still be fetching (expected 404s); judge only from here on
  consoleErrors.length = 0;

  await page.getByTestId("load-demo").click();
  await page.waitForURL("**/pipeline/**");
  await expect(page.getByText("Watch the evidence form.")).toBeVisible();
  await expect(page.getByTestId("to-graph")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByLabel("Live data quality").getByText("Conflicts")).toBeVisible();

  await page.getByTestId("to-graph").click();
  await page.waitForURL("**/graph");
  const conflictRow = page.getByLabel("Relationships list").getByRole("button", { name: /Review/ }).first();
  await expect(conflictRow).toBeVisible();

  // open P-100 materials conflict via the graph's conflict list
  const rows = page.getByLabel("Relationships list").locator("li");
  const p100 = rows.filter({ hasText: "materials" }).first();
  await p100.getByRole("button", { name: /Review/ }).click();
  await page.waitForURL(/\/products\/.+field=materials/);
  await expect(page.getByTestId("field-materials")).toContainText("Conflict");
  const before = (await page.getByTestId("readiness").textContent())!.trim();

  // clicking a CSV candidate jumps to the CSV row
  const csvCand = page.getByTestId("candidate").filter({ hasText: "northbridge-price-list.csv" });
  await csvCand.getByRole("button", { name: /Show source/ }).click();
  await expect(page.getByTestId("csv-active-row")).toBeVisible();
  // clicking the PDF candidate renders the PDF page with the highlighted line
  const pdfCand = page.getByTestId("candidate").filter({ hasText: "northbridge-spec-sheet.pdf" });
  await pdfCand.getByRole("button", { name: /Show source/ }).click();
  await expect(page.getByTestId("pdf-highlight")).toBeVisible({ timeout: 15_000 });

  // switch to Reviewer and resolve with a reason
  await page.getByRole("button", { name: /Olivia/ }).click();
  await page.getByRole("menuitem", { name: /Reviewer/ }).click();
  await expect(page.getByRole("button", { name: /Rosa/ })).toBeVisible();
  await pdfCand.getByLabel("Use this value").check();
  await page.getByLabel(/Reason/).fill("PDF data sheet is the controlled document; CSV export is outdated");
  await page.getByTestId("confirm-review").click();
  await expect(page.getByText(/Saved revision v2/)).toBeVisible();
  await expect(page.getByTestId("field-materials")).toContainText("Reviewed");
  const after = (await page.getByTestId("readiness").textContent())!.trim();
  expect(after).not.toEqual(before);

  // reload survives
  await page.reload();
  await expect(page.getByTestId("field-materials")).toContainText("Reviewed");

  // export a draft CSV and verify the downloaded file is real
  await page.getByRole("link", { name: /Readiness & export/ }).first().click();
  await page.waitForURL("**/compliance");
  await page.getByTestId("export-preview").click();
  await expect(page.getByText(/DRAFT\./)).toBeVisible();
  await page.getByTestId("export-generate").click();
  const dl = page.waitForEvent("download");
  await page.getByTestId("export-download").click();
  const file = await dl;
  const path = await file.path();
  const text = readFileSync(path!, "utf-8");
  expect(text.split("\n")[0]).toContain("DRAFT EXPORT");
  expect(text).toContain("schema_version=dn-product-schema@1.0");
  const dataRows = text.split("\n").filter((l) => /^(F-300|P-100|V-200),/.test(l));
  expect(dataRows).toHaveLength(3);
  expect(dataRows.find((l) => l.startsWith("P-100"))).toContain("stainless steel 316");

  // command drawer: natural phrasing is understood by the rule fallback, and the reason for rules mode is shown
  await page.getByRole("button", { name: "Open command drawer" }).click();
  await page.getByLabel("Command", { exact: true }).fill("Which fields still disagree between sources?");
  await page.getByRole("button", { name: "Send command" }).click();
  const drawer = page.getByRole("dialog", { name: "Command drawer" });
  await expect(drawer.getByText(/^Unresolved: .*V-200 mass \(conflict\)/)).toBeVisible({ timeout: 20_000 });
  await expect(drawer.getByTestId("command-note")).toBeVisible();

  expect(consoleErrors.filter((e) => !e.includes("favicon"))).toEqual([]);
});
