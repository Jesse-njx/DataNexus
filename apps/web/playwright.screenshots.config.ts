import base from "./playwright.config";
import { defineConfig } from "@playwright/test";

export default defineConfig({ ...base, testMatch: /screenshots\.shot\.ts/, timeout: 240_000 });
