#!/usr/bin/env node
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  registerAppResource,
  registerAppTool,
  RESOURCE_MIME_TYPE,
} from "@modelcontextprotocol/ext-apps/server";
import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { z } from "zod";

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PLUGIN_ROOT = path.resolve(__dirname, "..");
const COLLECTOR_PATH = path.join(PLUGIN_ROOT, "collector", "collect.py");
const DEFAULT_HTML_PATH = path.join(PLUGIN_ROOT, "ui", "dist", "dashboard.html");
const APP_URI = "ui://ai-daily-pulse/dashboard.html";

function parseDataDir() {
  for (const arg of process.argv.slice(2)) {
    if (arg.startsWith("--data_dir=")) {
      return arg.slice("--data_dir=".length);
    }
  }
  return process.env.AI_DAILY_PULSE_DATA_DIR || path.join(os.homedir(), ".gemini", "antigravity", "plugin_data", "ai-daily-pulse");
}

const DATA_DIR = parseDataDir();
fs.mkdirSync(DATA_DIR, { recursive: true });
fs.mkdirSync(path.join(DATA_DIR, "notes"), { recursive: true });

function getTodayStr() {
  const now = new Date();
  // Local timezone date YYYY-MM-DD
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function sanitizeDate(dateStr) {
  if (!dateStr || typeof dateStr !== "string") return getTodayStr();
  const m = dateStr.trim().match(/^(\d{4}-\d{2}-\d{2})$/);
  return m ? m[1] : getTodayStr();
}

function resolvePythonBin() {
  if (process.env.PYTHON3 && fs.existsSync(process.env.PYTHON3)) return process.env.PYTHON3;
  for (const cand of ["/opt/homebrew/bin/python3", "/usr/local/bin/python3", "/usr/bin/python3"]) {
    if (fs.existsSync(cand)) return cand;
  }
  return "python3";
}

async function runCollector(args) {
  const pyBin = resolvePythonBin();
  const { stdout } = await execFileAsync(pyBin, [COLLECTOR_PATH, ...args, "--data-dir", DATA_DIR], {
    maxBuffer: 16 * 1024 * 1024,
    timeout: 30000,
  });
  return JSON.parse(stdout);
}

async function fetchDashboardPayload(dateStr, trendDays = 7) {
  const safeDate = sanitizeDate(dateStr);
  const [report, trendRes] = await Promise.all([
    runCollector(["--date", safeDate]),
    runCollector(["--trend", String(trendDays)]),
  ]);
  return {
    report,
    trend: trendRes.trend || [],
  };
}

function formatTextSummary(report) {
  const lines = [
    `【${report.config.displayName} · ${report.config.subtitleSuffix}】(${report.date})`,
    `忙碌指数：${report.score} / ${report.maxScore}（${report.badge.text}）`,
    report.hero.headlineText,
    report.hero.subtitleText,
    "",
    "六维明细：",
    ...report.dimensions.map((d) => `- ${d.label}：${d.valueDisplay}/${d.refDisplay}${d.unit}（${d.scoreDisplay} 分）`),
    "",
    "各本机 AI 工具：",
    ...report.tools
      .filter((t) => t.active)
      .map(
        (t) =>
          `- ${t.label}：${(t.tokens.total / 1e8).toFixed(2)} 亿 token，${t.active_threads} 线程（主 ${t.main_threads} + 子代理 ${t.subagent_threads}），模型调用 ${t.model_calls} 次，工具调用 ${t.tool_calls} 次，文件变更 ${t.files_created + t.files_modified}`,
      ),
  ];
  if (report.tasks.length > 0) {
    lines.push("", "今日主要任务（Top 8）：");
    for (const task of report.tasks.slice(0, 8)) {
      lines.push(
        `- [${task.tool}] ${task.title}（${(task.tokens / 1e4).toFixed(1)} 万 token，${task.turns} 轮${task.subagents ? `，+${task.subagents} 子代理` : ""}）`,
      );
    }
  }
  return lines.join("\n");
}

function loadDashboardHtml() {
  const htmlPath = process.env.AI_DAILY_PULSE_HTML || DEFAULT_HTML_PATH;
  return fs.readFileSync(htmlPath, "utf-8");
}

function buildStandaloneHtml(payload) {
  const baseHtml = loadDashboardHtml();
  const safeJson = JSON.stringify(payload).replace(/<\/script>/gi, "<\\/script>").replace(/<!--/g, "<\\!--");
  const inject = `<script>window.__STANDALONE_DATA__ = ${safeJson};</script>\n`;
  return baseHtml.replace("<script>", `${inject}<script>`);
}

const server = new McpServer({
  name: "ai-daily-pulse",
  version: "1.0.0",
});

// 1. Register MCP App UI Resource
registerAppResource(
  server,
  "今日有多忙 · AI 工作量化看板",
  APP_URI,
  {
    description: "本机多 AI 工作量化与每日个人总结可视化交互看板",
    mimeType: RESOURCE_MIME_TYPE,
    _meta: {
      ui: {
        prefersBorder: false,
      },
    },
  },
  async () => ({
    contents: [
      {
        uri: APP_URI,
        mimeType: RESOURCE_MIME_TYPE,
        text: loadDashboardHtml(),
        _meta: {
          ui: {
            prefersBorder: false,
          },
        },
      },
    ],
  }),
);

// 2. Main UI Tool (aux_pane + global sidebar + inline conversation)
registerAppTool(
  server,
  "open_daily_pulse",
  {
    title: "今日有多忙",
    description:
      "打开「今日有多忙」本机多 AI 工作量化看板，汇总 Antigravity、Codex、Claude Code 等本机 AI 工具在指定日期（默认今天）的六维忙碌指数（并行/战线/交付/变更/机器Token/交互）、各 AI 拆解、24 小时节奏、近期趋势与每日个人复盘总结。",
    inputSchema: z.object({
      date: z.string().optional().describe("统计日期，格式 YYYY-MM-DD，省略则默认今天"),
    }),
    _meta: {
      ui: { resourceUri: APP_URI },
      "com.google.antigravity/ui": {
        entrypoints: [
          { type: "aux_pane", title: "今日有多忙" },
          { type: "global", title: "今日有多忙" },
        ],
      },
    },
  },
  async ({ date }) => {
    const payload = await fetchDashboardPayload(date, 7);
    return {
      content: [{ type: "text", text: formatTextSummary(payload.report) }],
      structuredContent: payload,
    };
  },
);

// 3. App-only fast day fetcher (called by UI on date pill click / refresh)
registerAppTool(
  server,
  "app_get_day",
  {
    title: "获取单日看板数据",
    description: "供看板 UI 内部切换日期或刷新数据时调用",
    inputSchema: z.object({
      date: z.string().optional(),
    }),
    _meta: {
      ui: { visibility: ["app"] },
    },
  },
  async ({ date }) => {
    const payload = await fetchDashboardPayload(date, 7);
    return {
      content: [{ type: "text", text: `已加载 ${payload.report.date} 数据` }],
      structuredContent: payload,
    };
  },
);

// 4. Data-only query tool for agent reasoning / trend comparisons
server.registerTool(
  "get_daily_summary_data",
  {
    title: "获取本机 AI 每日量化原始数据",
    description:
      "拉取指定日期（默认今天）及近 N 个活跃日的本机 AI 量化数据（含任务清单、战线、变更文件、各工具 Token 与调用次数），适合在撰写文字版每日复盘或多日对比前调用。",
    inputSchema: z.object({
      date: z.string().optional().describe("统计日期 YYYY-MM-DD，默认今天"),
      trendDays: z.number().int().min(1).max(30).optional().describe("同时拉取的近期活跃日趋势天数，默认 7"),
    }),
  },
  async ({ date, trendDays }) => {
    const payload = await fetchDashboardPayload(date, trendDays ?? 7);
    return {
      content: [
        {
          type: "text",
          text: JSON.stringify(
            {
              summary: formatTextSummary(payload.report),
              date: payload.report.date,
              score: payload.report.score,
              maxScore: payload.report.maxScore,
              badge: payload.report.badge,
              dimensions: payload.report.dimensions,
              tools: payload.report.tools,
              workstreams: payload.report.workstreams,
              tasks: payload.report.tasks,
              changedFiles: payload.report.changedFiles.slice(0, 50),
              note: payload.report.note,
              trend: payload.trend,
            },
            null,
            2,
          ),
        },
      ],
      structuredContent: payload,
    };
  },
);

// 5. Save daily personal / AI-generated narrative note
registerAppTool(
  server,
  "save_daily_note",
  {
    title: "保存每日个人复盘总结",
    description:
      "为指定日期保存文字版每日个人复盘总结（主线总结、关键产出亮点、后续待办），会持久存储在插件数据目录并实时显示在「今日有多忙」看板与导出的 HTML 报告中。",
    inputSchema: z.object({
      date: z.string().optional().describe("日期 YYYY-MM-DD，默认今天"),
      summary: z.string().describe("今日主线总结（精炼自然语言）"),
      highlights: z.array(z.string()).optional().describe("关键产出亮点列表"),
      nextSteps: z.array(z.string()).optional().describe("明日待办或后续跟进列表"),
      mood: z.string().optional().describe("今日状态/心情备注"),
    }),
    _meta: {
      ui: { visibility: ["model", "app"] },
    },
  },
  async ({ date, summary, highlights, nextSteps, mood }) => {
    const safeDate = sanitizeDate(date);
    const noteObj = {
      date: safeDate,
      summary: summary || "",
      highlights: Array.isArray(highlights) ? highlights.filter(Boolean) : [],
      nextSteps: Array.isArray(nextSteps) ? nextSteps.filter(Boolean) : [],
      mood: mood || "",
      updatedAt: new Date().toLocaleString("zh-CN", { hour12: false }),
    };
    const notePath = path.join(DATA_DIR, "notes", `${safeDate}.json`);
    fs.writeFileSync(notePath, JSON.stringify(noteObj, null, 2), "utf-8");

    const payload = await fetchDashboardPayload(safeDate, 7);
    return {
      content: [{ type: "text", text: `已保存 ${safeDate} 的每日个人复盘总结。` }],
      structuredContent: payload,
    };
  },
);

// 6. Update customizable config (display name, thresholds, weights, exportDir)
registerAppTool(
  server,
  "update_pulse_config",
  {
    title: "更新看板配置与六维参考值",
    description: "更新个人称呼、标题后缀、HTML 导出目录，以及六维忙碌指数的满格参考值与权重，或恢复默认配置。",
    inputSchema: z.object({
      date: z.string().optional(),
      resetDefaults: z.boolean().optional(),
      displayName: z.string().optional(),
      subtitleSuffix: z.string().optional(),
      exportDir: z.string().optional(),
      dimensions: z
        .record(
          z.string(),
          z.object({
            ref: z.number().positive(),
            weight: z.number().min(0),
          }),
        )
        .optional(),
    }),
    _meta: {
      ui: { visibility: ["model", "app"] },
    },
  },
  async ({ date, resetDefaults, displayName, subtitleSuffix, exportDir, dimensions }) => {
    const cfgPath = path.join(DATA_DIR, "config.json");
    if (resetDefaults) {
      if (fs.existsSync(cfgPath)) fs.unlinkSync(cfgPath);
    } else {
      let existing = {};
      if (fs.existsSync(cfgPath)) {
        try {
          existing = JSON.parse(fs.readFileSync(cfgPath, "utf-8"));
        } catch {
          existing = {};
        }
      }
      if (displayName) existing.displayName = displayName;
      if (subtitleSuffix) existing.subtitleSuffix = subtitleSuffix;
      if (exportDir) existing.exportDir = exportDir;
      if (dimensions) {
        existing.dimensions = { ...(existing.dimensions || {}), ...dimensions };
      }
      fs.writeFileSync(cfgPath, JSON.stringify(existing, null, 2), "utf-8");
    }

    const payload = await fetchDashboardPayload(date, 7);
    return {
      content: [{ type: "text", text: `已更新看板配置，当前满分上限 ${payload.report.maxScore} 分，${payload.report.date} 得分 ${payload.report.score} 分。` }],
      structuredContent: payload,
    };
  },
);

// 7. Export standalone shareable HTML report
registerAppTool(
  server,
  "export_daily_html",
  {
    title: "导出独立静态 HTML 报告",
    description:
      "将指定日期的「今日有多忙」看板与复盘总结打包为单文件离线 HTML（支持浅色/深色切换与浏览器直接查看/分享），默认保存到 ~/Documents/AI-Daily-Reports/。",
    inputSchema: z.object({
      date: z.string().optional().describe("导出日期 YYYY-MM-DD，默认今天"),
      outputPath: z.string().optional().describe("可选自定义保存文件路径"),
    }),
    _meta: {
      ui: { visibility: ["model", "app"] },
    },
  },
  async ({ date, outputPath }) => {
    const safeDate = sanitizeDate(date);
    const payload = await fetchDashboardPayload(safeDate, 7);
    const defaultDir = payload.report.config.exportDir || path.join(os.homedir(), "Documents", "AI-Daily-Reports");
    const targetPath = outputPath
      ? outputPath.replace(/^~(?=\/)/, os.homedir())
      : path.join(defaultDir, `ai-pulse-${safeDate}.html`);

    fs.mkdirSync(path.dirname(targetPath), { recursive: true });
    const html = buildStandaloneHtml(payload);
    fs.writeFileSync(targetPath, html, "utf-8");

    return {
      content: [{ type: "text", text: `已导出 ${safeDate} 的独立静态 HTML 个人总结报告：${targetPath}` }],
      structuredContent: { date: safeDate, path: targetPath },
    };
  },
);

async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch((err) => {
  process.stderr.write(`[ai-daily-pulse] fatal: ${err?.stack || err}\n`);
  process.exit(1);
});
