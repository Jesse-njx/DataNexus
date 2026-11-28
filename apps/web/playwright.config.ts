import { defineConfig } from "@playwright/test";
import { existsSync } from "node:fs";
import { homedir } from "node:os";

// Uses Playwright's bundled Chromium when installed (`npx playwright install chromium`); otherwise falls back to a
// locally installed Google Chrome (headless). Override with PW_CHROMIUM=/path/to/chrome.
const bundled = existsSync(`${homedir()}/Library/Caches/ms-playwright/chromium_headless_shell-1255`);
const systemChrome = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const executablePath = process.env.PW_CHROMIUM ?? (!bundled && existsSync(systemChrome) ? systemChrome : undefined);

export default defineConfig({
  testDir: "./e2e",
  testMatch: /.*\.spec\.ts/,
  timeout: 90_000,
  fullyParallel: false,
  workers: 1,
  reporter: [["list"]],
  outputDir: "../../.scratch/playwright-results",
  use: {
    baseURL: process.env.BASE_URL ?? "http://localhost:5174",
    headless: true,
    viewport: { width: 1440, height: 900 },
    acceptDownloads: true,
    launchOptions: { executablePath, args: ["--use-gl=swiftshader", "--enable-unsafe-swiftshader"] },
  },
});
