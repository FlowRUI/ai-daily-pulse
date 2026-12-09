#!/usr/bin/env node
/**
 * Standalone CLI to export a daily AI Pulse HTML report without needing an MCP host.
 * Usage:
 *   node bin/export-html.mjs [--date YYYY-MM-DD] [--out /path/to/file.html] [--open]
 */
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PLUGIN_ROOT = path.resolve(__dirname, "..");
const COLLECTOR = path.join(PLUGIN_ROOT, "collector", "collect.py");
const DIST_HTML = path.join(PLUGIN_ROOT, "ui", "dist", "dashboard.html");
const DATA_DIR =
  process.env.AI_DAILY_PULSE_DATA_DIR ||
  path.join(os.homedir(), ".gemini", "antigravity", "plugin_data", "ai-daily-pulse");

const args = process.argv.slice(2);
let dateStr = "";
let outPath = "";
let shouldOpen = false;

for (let i = 0; i < args.length; i++) {
  if (args[i] === "--date" && args[i + 1]) dateStr = args[++i];
  else if (args[i] === "--out" && args[i + 1]) outPath = args[++i];
  else if (args[i] === "--open") shouldOpen = true;
}

if (!dateStr) {
  const now = new Date();
  dateStr = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
}

if (!fs.existsSync(DIST_HTML)) {
  console.error("[ai-daily-pulse] UI bundle missing. Run: npm install && npm run build:ui");
  process.exit(1);
}

const pyBin =
  process.env.PYTHON3 ||
  ["/opt/homebrew/bin/python3", "/usr/local/bin/python3", "/usr/bin/python3"].find((p) => fs.existsSync(p)) ||
  "python3";

const report = JSON.parse(
  execFileSync(pyBin, [COLLECTOR, "--date", dateStr, "--data-dir", DATA_DIR], {
    encoding: "utf-8",
    maxBuffer: 16 * 1024 * 1024,
  }),
);
const trendRes = JSON.parse(
  execFileSync(pyBin, [COLLECTOR, "--trend", "7", "--data-dir", DATA_DIR], {
    encoding: "utf-8",
    maxBuffer: 16 * 1024 * 1024,
  }),
);

const payload = { report, trend: trendRes.trend || [] };
const baseHtml = fs.readFileSync(DIST_HTML, "utf-8");
const safeJson = JSON.stringify(payload).replace(/<\/script>/gi, "<\\/script>").replace(/<!--/g, "<\\!--");
const html = baseHtml.replace("<script>", `<script>window.__STANDALONE_DATA__ = ${safeJson};</script>\n<script>`);

const defaultDir = report.config?.exportDir || path.join(os.homedir(), "Documents", "AI-Daily-Reports");
const target = outPath
  ? outPath.replace(/^~(?=\/)/, os.homedir())
  : path.join(defaultDir, `ai-pulse-${dateStr}.html`);

fs.mkdirSync(path.dirname(target), { recursive: true });
fs.writeFileSync(target, html, "utf-8");

console.log(`✅ 忙碌指数 (${dateStr}): ${report.score} / ${report.maxScore} (${report.badge.text})`);
console.log(`📄 报告已导出: ${target}`);

if (shouldOpen) {
  const opener = process.platform === "darwin" ? "open" : process.platform === "win32" ? "start" : "xdg-open";
  spawn(opener, [target], { detached: true, stdio: "ignore" }).unref();
}
