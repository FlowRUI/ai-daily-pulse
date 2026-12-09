import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables,
} from "@modelcontextprotocol/ext-apps";
import { z } from "zod";

declare global {
  interface Window {
    __STANDALONE_DATA__?: PayloadData;
  }
}

interface DimItem {
  key: string;
  label: string;
  unit: string;
  color: string;
  value: number;
  valueDisplay: string;
  ref: number;
  refDisplay: string;
  weight: number;
  ratio: number;
  score: number;
  scoreDisplay: string;
}

interface ToolSummary {
  id: string;
  label: string;
  color: string;
  detected: boolean;
  active: boolean;
  tokens: { input: number; cached: number; output: number; reasoning: number; total: number };
  model_calls: number;
  tool_calls: number;
  user_turns: number;
  completed_turns: number;
  active_threads: number;
  main_threads: number;
  subagent_threads: number;
  files_created: number;
  files_modified: number;
  models: [string, number][];
  estimated_tokens: boolean;
}

interface DailyReport {
  date: string;
  today: string;
  generatedAt: string;
  config: {
    displayName: string;
    subtitleSuffix: string;
    exportDir: string;
    dimensions: Record<string, { label: string; unit: string; ref: number; weight: number; color: string }>;
  };
  score: number;
  maxScore: number;
  badge: { text: string; tone: string };
  hero: {
    dayWord: string;
    parallel: number;
    workstreams: number;
    changes: number;
    created: number;
    modified: number;
    mainThreads: number;
    subagents: number;
    tokensText: string;
    toolSharesText: string;
    headlineText: string;
    subtitleText: string;
    footnoteText: string;
  };
  dimensions: DimItem[];
  totals: {
    tokens: { input: number; cached: number; output: number; reasoning: number; total: number };
    model_calls: number;
    tool_calls: number;
    user_turns: number;
    completed_turns: number;
    active_threads: number;
    main_threads: number;
    subagent_threads: number;
    files_created: number;
    files_modified: number;
    files_changed: number;
  };
  tools: ToolSummary[];
  models: [string, number][];
  hourly: {
    events: number[];
    tokens: number[];
    byTool: Record<string, { label: string; color: string; events: number[]; tokens: number[] }>;
  };
  workstreams: { name: string; tools: string[]; events: number; filesCount: number; files: string[]; threadsCount: number }[];
  tasks: {
    id: string;
    tool: string;
    title: string;
    tokens: number;
    turns: number;
    completed_turns: number;
    tool_calls: number;
    files_changed: number;
    workstreams: string[];
    models: string[];
    subagents: number;
    first_time: string;
    last_time: string;
  }[];
  changedFiles: { path: string; name: string; workstream: string; kind: "create" | "update" }[];
  recentDates: { date: string; label: string; isToday: boolean }[];
  activeDates?: string[];
  note: {
    summary?: string;
    highlights?: string[];
    nextSteps?: string[];
    mood?: string;
    updatedAt?: string;
  } | null;
}

interface TrendItem {
  date: string;
  label: string;
  score: number;
  maxScore: number;
  tokens: number;
  tokensText: string;
  parallel: number;
  workstreams: number;
  changes: number;
}

interface PayloadData {
  report: DailyReport;
  trend?: TrendItem[];
}

const state = {
  standalone: false,
  connected: false,
  canMessage: false,
  loading: true,
  theme: "light" as "light" | "dark",
  manualTheme: false,
  report: null as DailyReport | null,
  trend: [] as TrendItem[],
  selectedDim: null as string | null,
  hourlyMode: "tokens" as "tokens" | "events",
  activeTab: "tasks" as "tasks" | "workstreams" | "files",
  toolFilter: "ALL",
  showCalendar: false,
  calYear: 0,
  calMonth: 0,
  showSettings: false,
  editingNote: false,
  toast: "",
  toastTimer: 0 as number,
};

let app: App | null = null;

function esc(s: unknown): string {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function fmtTok(n: number): string {
  if (n >= 1e8) return `${(n / 1e8).toFixed(2)} 亿`;
  if (n >= 1e4) return `${(n / 1e4).toFixed(1)} 万`;
  return n.toLocaleString("zh-CN");
}

function showToast(msg: string) {
  state.toast = msg;
  render();
  if (state.toastTimer) window.clearTimeout(state.toastTimer);
  state.toastTimer = window.setTimeout(() => {
    state.toast = "";
    render();
  }, 3600);
}

function setTheme(theme: "light" | "dark") {
  state.theme = theme;
  document.documentElement.setAttribute("data-theme", theme);
  try {
    applyDocumentTheme(theme);
  } catch {
    // ignore in standalone mode
  }
}

async function callTool<T = any>(name: string, args: Record<string, unknown>): Promise<T | null> {
  if (!app || state.standalone) return null;
  try {
    const res = await app.callServerTool({ name, arguments: args });
    if (res.isError) {
      const errText = res.content?.map((c: any) => c.text || "").join(" ") || "工具调用失败";
      showToast(errText);
      return null;
    }
    return (res.structuredContent as T) || null;
  } catch (e: any) {
    showToast(e?.message || "请求失败");
    return null;
  }
}

async function loadDay(dateStr: string) {
  if (state.standalone) {
    showToast("当前为静态导出的单日快照；在 Antigravity 插件中可切换任意日期");
    return;
  }
  state.loading = true;
  state.showCalendar = false;
  render();
  const data = await callTool<PayloadData>("app_get_day", { date: dateStr });
  state.loading = false;
  if (data?.report) {
    state.report = data.report;
    if (data.trend) state.trend = data.trend;
    state.selectedDim = null;
    state.editingNote = false;
  }
  render();
}

async function handleExportHtml() {
  if (!state.report) return;
  if (state.standalone) {
    window.print();
    return;
  }
  const res = await callTool<{ path: string; date: string }>("export_daily_html", {
    date: state.report.date,
  });
  if (res?.path) {
    showToast(`已导出独立 HTML：${res.path}`);
  }
}

async function handleAskAiSummary() {
  if (!app || !state.report || !state.canMessage) return;
  const d = state.report.date;
  try {
    await app.sendMessage({
      role: "user",
      content: [
        {
          type: "text",
          text: `请结合我 ${d} 在各本机 AI 工具（Codex / Antigravity / Claude Code）的工作数据，帮我生成一份精炼的个人每日总结（含今日主线总结、3-5 条关键产出亮点、明日待办建议），并调用 save_daily_note 保存到看板中。`,
        },
      ],
    });
    showToast("已通知 AI 生成今日个人复盘，请稍候…");
  } catch (e: any) {
    showToast(e?.message || "当前视图不支持直接发消息到对话");
  }
}

async function openFileInPane(filePath: string) {
  if (!app || state.standalone) return;
  try {
    const uri = "file://" + encodeURI(filePath);
    await app.request(
      {
        method: "com.google.antigravity/toggle-aux-pane",
        params: { tabType: "fileView", uri },
      },
      z.object({ isError: z.boolean().optional() }).passthrough(),
    );
  } catch {
    showToast(filePath);
  }
}

function getDimExplanation(r: DailyReport, key: string): string {
  const t = r.totals;
  switch (key) {
    case "parallel":
      return `并行：今日共活跃 ${t.active_threads} 个 AI 任务线程（主线 ${t.main_threads} 个${t.subagent_threads ? ` + 子代理并发 ${t.subagent_threads} 个` : ""}）。`;
    case "workstreams":
      return `战线：共涉及 ${r.workstreams.length} 条独立项目/议题战线（如 ${r.workstreams.slice(0, 3).map((w) => w.name).join("、") || "无"}）。`;
    case "deliverables":
      return `交付：共完成 ${t.completed_turns} 轮有效任务交付 + 新建 ${t.files_created} 个文件/产出。`;
    case "changes":
      return `变更：通过本机 AI 共变更 ${t.files_changed} 个代码/文档文件（新建 ${t.files_created} · 修改 ${t.files_modified}）。`;
    case "tokens":
      return `机器：总消耗 ${fmtTok(t.tokens.total)} token（新输入 ${fmtTok(t.tokens.input)} · 缓存命中 ${fmtTok(t.tokens.cached)} · 输出 ${fmtTok(t.tokens.output)}）。`;
    case "interactions":
      return `交互：模型调用 ${t.model_calls.toLocaleString()} 次 + 工具调用 ${t.tool_calls.toLocaleString()} 次（用户主动提问 ${t.user_turns} 轮）。`;
    default:
      return "";
  }
}

function renderHourlySvg(r: DailyReport): string {
  const mode = state.hourlyMode;
  const tools = Object.values(r.hourly.byTool);
  const totals = Array.from({ length: 24 }, (_, h) =>
    tools.reduce((acc, t) => acc + (mode === "tokens" ? t.tokens[h] : t.events[h]), 0),
  );
  const maxVal = Math.max(1, ...totals);
  const W = 520;
  const H = 140;
  const padL = 8;
  const padR = 8;
  const padT = 12;
  const padB = 24;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;
  const colW = plotW / 24;
  const barW = Math.max(8, colW - 5);

  const bars: string[] = [];
  for (let h = 0; h < 24; h++) {
    const x = padL + h * colW + (colW - barW) / 2;
    let yCursor = padT + plotH;
    const totalH = totals[h];
    // Background subtle slot
    bars.push(
      `<rect x="${x.toFixed(1)}" y="${padT}" width="${barW.toFixed(1)}" height="${plotH}" rx="3" fill="var(--track-bg)" opacity="0.45"></rect>`,
    );
    if (totalH > 0) {
      for (const t of tools) {
        const v = mode === "tokens" ? t.tokens[h] : t.events[h];
        if (!v) continue;
        const segH = Math.max(2, (v / maxVal) * plotH);
        yCursor -= segH;
        const label = mode === "tokens" ? fmtTok(v) : `${v} 次`;
        bars.push(
          `<rect x="${x.toFixed(1)}" y="${Math.max(padT, yCursor).toFixed(1)}" width="${barW.toFixed(1)}" height="${segH.toFixed(1)}" rx="2" fill="${t.color}"><title>${String(h).padStart(2, "0")}:00 ${esc(t.label)}: ${esc(label)}</title></rect>`,
        );
      }
    }
    if (h % 3 === 0 || h === 23) {
      bars.push(
        `<text x="${(x + barW / 2).toFixed(1)}" y="${H - 6}" text-anchor="middle" font-size="10" fill="var(--text-muted)">${String(h).padStart(2, "0")}</text>`,
      );
    }
  }

  return `<svg class="hourly-svg" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none">${bars.join("")}</svg>`;
}

const ICON_CALENDAR = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4.5" width="18" height="16.5" rx="3"/><path d="M8 2.5v4M16 2.5v4M3 9.5h18"/></svg>`;
const ICON_SETTINGS = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h.01a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51h.01a1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v.01a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>`;
const ICON_CHEVRON_LEFT = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 18l-6-6 6-6"/></svg>`;
const ICON_CHEVRON_RIGHT = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 18l6-6-6-6"/></svg>`;

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

function fmtYmd(y: number, m0: number, d: number): string {
  return `${y}-${pad2(m0 + 1)}-${pad2(d)}`;
}

function shiftDate(ymd: string, deltaDays: number): string {
  const [y, m, d] = ymd.split("-").map(Number);
  const dt = new Date(y, m - 1, d + deltaDays);
  return fmtYmd(dt.getFullYear(), dt.getMonth(), dt.getDate());
}

function renderCalendarPopover(r: DailyReport): string {
  const [curY, curM] = r.date.split("-").map(Number);
  const year = state.calYear || curY;
  const month = state.calYear ? state.calMonth : curM - 1;
  const [todayY, todayM] = r.today.split("-").map(Number);
  const canGoNext = year < todayY || (year === todayY && month < todayM - 1);

  const activeSet = new Set<string>(r.activeDates || r.recentDates.map((x) => x.date));
  const trendMap = new Map<string, TrendItem>(state.trend.map((t) => [t.date, t]));

  const firstOfMonth = new Date(year, month, 1);
  // Monday-first offset: Mon=0 .. Sun=6
  const startOffset = (firstOfMonth.getDay() + 6) % 7;
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const totalCells = startOffset + daysInMonth > 35 ? 42 : 35;

  const cells: string[] = [];
  for (let i = 0; i < totalCells; i++) {
    const dayNum = i - startOffset + 1;
    const cellDate = new Date(year, month, dayNum);
    const cy = cellDate.getFullYear();
    const cm = cellDate.getMonth();
    const cd = cellDate.getDate();
    const ymd = fmtYmd(cy, cm, cd);
    const isOther = cm !== month;
    const isFuture = ymd > r.today;
    const isToday = ymd === r.today;
    const isSelected = ymd === r.date;
    const hasData = activeSet.has(ymd);
    const tr = trendMap.get(ymd);

    const classes = [
      "cal-day",
      isOther ? "is-other" : "",
      isFuture ? "is-disabled" : "",
      isToday ? "is-today" : "",
      isSelected ? "is-selected" : "",
      hasData ? "is-has-data" : "",
    ]
      .filter(Boolean)
      .join(" ");

    const tip = tr
      ? `${ymd} · 忙碌指数 ${tr.score}/${tr.maxScore} · ${tr.tokensText} token`
      : hasData
        ? `${ymd} · 有本机 AI 工作记录`
        : ymd;

    cells.push(`
      <button
        type="button"
        class="${classes}"
        ${isFuture ? "disabled" : `data-cal-date="${ymd}"`}
        title="${esc(tip)}"
      >
        <span>${cd}</span>
        ${hasData && !isFuture ? `<span class="cal-day-dot"></span>` : `<span class="cal-day-spacer"></span>`}
      </button>`);
  }

  const yesterday = shiftDate(r.today, -1);
  const latestActive = (r.activeDates || []).find((d) => d !== r.today && d !== yesterday);

  return `
    <div class="cal-popover" id="cal-popover" role="dialog" aria-label="选择日期">
      <div class="cal-header">
        <span class="cal-month-title">${year} 年 ${month + 1} 月</span>
        <div class="cal-nav">
          <button type="button" class="cal-nav-btn" id="cal-prev-month" title="上个月">${ICON_CHEVRON_LEFT}</button>
          <button type="button" class="cal-nav-btn" id="cal-next-month" title="下个月" ${canGoNext ? "" : "disabled"}>${ICON_CHEVRON_RIGHT}</button>
        </div>
      </div>
      <div class="cal-weekdays">
        ${["一", "二", "三", "四", "五", "六", "日"].map((w) => `<div class="cal-weekday">${w}</div>`).join("")}
      </div>
      <div class="cal-grid">${cells.join("")}</div>
      <div class="cal-footer">
        <span class="cal-legend"><span class="cal-legend-dot"></span>有 AI 记录</span>
        <div class="cal-quick-group">
          <button type="button" class="cal-quick-btn" data-cal-date="${esc(r.today)}">今天</button>
          <button type="button" class="cal-quick-btn" data-cal-date="${esc(yesterday)}">昨天</button>
          ${latestActive ? `<button type="button" class="cal-quick-btn" data-cal-date="${esc(latestActive)}" title="${esc(latestActive)}">上次活跃</button>` : ""}
        </div>
      </div>
    </div>`;
}

function renderSettingsModal(r: DailyReport): string {
  const cfg = r.config;
  const quickBox = `
    <div class="settings-quick-box">
      <div class="settings-quick-row">
        <span class="settings-quick-label">外观主题</span>
        <div class="tabs">
          <button type="button" class="tab-btn ${state.theme === "light" ? "active" : ""}" data-set-theme="light">浅色</button>
          <button type="button" class="tab-btn ${state.theme === "dark" ? "active" : ""}" data-set-theme="dark">深色</button>
        </div>
      </div>
      <div class="settings-quick-row">
        <span class="settings-quick-label">快捷操作</span>
        <div class="settings-quick-actions">
          ${
            !state.standalone
              ? `<button type="button" class="btn" id="refresh-btn">${state.loading ? "刷新中…" : "↻ 刷新实时数据"}</button>
                 <button type="button" class="btn" id="export-btn">导出独立 HTML</button>`
              : `<button type="button" class="btn" id="export-btn">打印 / 存 PDF</button>`
          }
        </div>
      </div>
    </div>`;

  if (state.standalone) {
    return `
      <div class="modal-backdrop" id="settings-backdrop">
        <div class="modal" role="dialog" aria-label="设置与操作">
          <div class="modal-title">
            <span>外观与导出</span>
            <button type="button" class="icon-btn" id="close-settings" title="关闭">✕</button>
          </div>
          ${quickBox}
          <div style="font-size:12px;color:var(--text-muted);">
            当前为离线单日 HTML 快照；在 Antigravity 插件中打开可自定义个人称呼与六维参考值。
          </div>
        </div>
      </div>`;
  }

  const dimRows = r.dimensions
    .map(
      (d) => `
      <tr>
        <td><span class="dim-dot" style="display:inline-block;background:${d.color};margin-right:6px;"></span><b>${esc(d.label)}</b></td>
        <td><input class="input" type="number" step="${d.key === "tokens" ? "0.5" : "1"}" min="0.1" data-cfg-ref="${d.key}" value="${d.ref}" /> <span style="color:var(--text-muted);font-size:11px;">${esc(d.unit)}</span></td>
        <td><input class="input" type="number" step="1" min="0" max="50" data-cfg-weight="${d.key}" value="${d.weight}" /> <span style="color:var(--text-muted);font-size:11px;">分</span></td>
      </tr>`,
    )
    .join("");

  return `
    <div class="modal-backdrop" id="settings-backdrop">
      <div class="modal" role="dialog" aria-label="看板设置与操作">
        <div class="modal-title">
          <span>看板设置与操作</span>
          <button type="button" class="icon-btn" id="close-settings" title="关闭">✕</button>
        </div>
        ${quickBox}
        <div class="form-grid">
          <div class="field-row">
            <div class="field">
              <label>个人称呼 / 署名</label>
              <input class="input" id="cfg-display-name" value="${esc(cfg.displayName)}" placeholder="如：纳德 / 我的工作台" />
            </div>
            <div class="field">
              <label>标题后缀</label>
              <input class="input" id="cfg-subtitle" value="${esc(cfg.subtitleSuffix)}" placeholder="今天有多忙" />
            </div>
          </div>
          <div class="field">
            <label>静态 HTML 默认导出目录</label>
            <input class="input" id="cfg-export-dir" value="${esc(cfg.exportDir)}" />
          </div>
          <div class="field">
            <label>六维满格参考值 & 权重（当前满分上限：${r.maxScore} 分）</label>
            <table class="dim-cfg-table">
              <thead><tr><th>维度</th><th>满格参考值</th><th>单项权重</th></tr></thead>
              <tbody>${dimRows}</tbody>
            </table>
          </div>
        </div>
        <div class="modal-actions">
          <button type="button" class="btn" id="reset-settings">恢复默认</button>
          <div style="display:flex;gap:8px;">
            <button type="button" class="btn" id="cancel-settings">取消</button>
            <button type="button" class="btn btn-primary" id="save-settings">保存并重新计分</button>
          </div>
        </div>
      </div>
    </div>`;
}

function renderNoteSection(r: DailyReport): string {
  const note = r.note;
  if (state.editingNote) {
    return `
      <section class="card note-card">
        <div class="section-header">
          <div class="section-title">每日个人复盘总结 <span class="section-sub">${esc(r.date)}</span></div>
        </div>
        <div class="form-grid">
          <div class="field">
            <label>今日一句话 / 主线总结</label>
            <textarea class="textarea" id="note-summary" placeholder="今天主要推进了哪些事情、解决了什么核心问题？">${esc(note?.summary || "")}</textarea>
          </div>
          <div class="field-row">
            <div class="field">
              <label>关键产出亮点（每行一条）</label>
              <textarea class="textarea" id="note-highlights" placeholder="每行写一条关键成果...">${esc((note?.highlights || []).join("\n"))}</textarea>
            </div>
            <div class="field">
              <label>明日待办 / 跟进（每行一条）</label>
              <textarea class="textarea" id="note-next" placeholder="每行写一条明日计划...">${esc((note?.nextSteps || []).join("\n"))}</textarea>
            </div>
          </div>
          <div style="display:flex;justify-content:flex-end;gap:8px;">
            <button class="btn" id="cancel-note">取消</button>
            <button class="btn btn-primary" id="save-note-btn">保存今日复盘</button>
          </div>
        </div>
      </section>`;
  }

  const actionsHtml = !state.standalone
    ? `<div style="display:flex;gap:8px;flex-wrap:wrap;">
        ${state.canMessage ? `<button class="btn btn-primary" id="ask-ai-summary">✦ AI 生成今日复盘</button>` : ""}
        <button class="btn" id="edit-note-btn">${note ? "编辑复盘" : "写几句复盘"}</button>
       </div>`
    : "";

  if (!note || (!note.summary && !(note.highlights?.length) && !(note.nextSteps?.length))) {
    return `
      <section class="card note-card">
        <div class="section-header">
          <div class="section-title">每日个人复盘总结 <span class="section-sub">文字版个人总结</span></div>
          ${actionsHtml}
        </div>
        <div class="note-empty">
          <span>还没有为 ${esc(r.date)} 写入文字总结。可以在对话中说「总结今天 AI 工作」自动生成，或点击右上角手动记录。</span>
        </div>
      </section>`;
  }

  return `
    <section class="card note-card">
      <div class="section-header">
        <div class="section-title">每日个人复盘总结 ${note.updatedAt ? `<span class="section-sub">更新于 ${esc(note.updatedAt)}</span>` : ""}</div>
        ${actionsHtml}
      </div>
      ${note.summary ? `<div class="note-body">${esc(note.summary)}</div>` : ""}
      ${
        note.highlights?.length
          ? `<div style="margin-top:12px;"><div style="font-size:12px;font-weight:700;color:var(--text-muted);">关键产出</div><ul class="note-list">${note.highlights.map((x) => `<li>${esc(x)}</li>`).join("")}</ul></div>`
          : ""
      }
      ${
        note.nextSteps?.length
          ? `<div style="margin-top:10px;"><div style="font-size:12px;font-weight:700;color:var(--text-muted);">后续跟进</div><ul class="note-list">${note.nextSteps.map((x) => `<li>${esc(x)}</li>`).join("")}</ul></div>`
          : ""
      }
    </section>`;
}

function renderDetailsSection(r: DailyReport): string {
  const toolColors: Record<string, string> = {
    Codex: "#10A37F",
    Antigravity: "#4285F4",
    "Claude Code": "#D97757",
  };
  const filteredTasks =
    state.toolFilter === "ALL" ? r.tasks : r.tasks.filter((t) => t.tool === state.toolFilter);

  let bodyHtml = "";
  if (state.activeTab === "tasks") {
    if (!filteredTasks.length) {
      bodyHtml = `<div class="note-empty" style="padding:14px 0;">当天没有匹配的任务会话记录。</div>`;
    } else {
      bodyHtml = `<div class="task-list">${filteredTasks
        .map(
          (t) => `
        <div class="task-row">
          <div class="task-main">
            <div class="task-title-line">
              <span class="tool-tag" style="background:${toolColors[t.tool] || "#555"}">${esc(t.tool)}</span>
              <span class="task-title">${esc(t.title)}</span>
              ${t.subagents > 0 ? `<span class="chip">+${t.subagents} 子代理</span>` : ""}
            </div>
            <div class="task-meta">
              <span>${t.turns} 轮交互</span>
              <span>${t.tool_calls} 次工具调用</span>
              ${t.files_changed > 0 ? `<span>改动 ${t.files_changed} 个文件</span>` : ""}
              ${t.workstreams.length ? `<span>战线：${esc(t.workstreams.slice(0, 3).join(" / "))}</span>` : ""}
            </div>
          </div>
          <div class="task-right">
            <div class="task-tok">${t.tokens > 0 ? esc(fmtTok(t.tokens)) : "—"}</div>
            <div class="task-time">${esc(t.first_time && t.last_time ? `${t.first_time}–${t.last_time}` : t.last_time || "")}</div>
          </div>
        </div>`,
        )
        .join("")}</div>`;
    }
  } else if (state.activeTab === "workstreams") {
    if (!r.workstreams.length) {
      bodyHtml = `<div class="note-empty" style="padding:14px 0;">当天暂无战线记录。</div>`;
    } else {
      bodyHtml = `<div class="ws-grid">${r.workstreams
        .map(
          (w) => `
        <div class="ws-card">
          <div class="ws-name">${esc(w.name)}</div>
          <div class="ws-meta">
            ${w.tools.map((tl) => `<span class="tool-tag" style="background:${toolColors[tl] || "#555"}">${esc(tl)}</span>`).join("")}
            <span>${w.threadsCount} 会话</span>
            ${w.filesCount > 0 ? `<span>${w.filesCount} 文件</span>` : ""}
          </div>
          ${w.files.length ? `<div class="chip" style="margin-top:8px;" title="${esc(w.files.join(", "))}">${esc(w.files.slice(0, 3).join(" · "))}</div>` : ""}
        </div>`,
        )
        .join("")}</div>`;
    }
  } else {
    if (!r.changedFiles.length) {
      bodyHtml = `<div class="note-empty" style="padding:14px 0;">当天没有记录到 AI 写入或编辑的文件变更。</div>`;
    } else {
      bodyHtml = `<div>${r.changedFiles
        .map(
          (f) => `
        <div class="file-row">
          <div class="file-left">
            <span class="badge-kind ${f.kind === "create" ? "kind-create" : "kind-update"}">${f.kind === "create" ? "新建" : "修改"}</span>
            <span class="file-path" data-open-file="${esc(f.path)}" title="${esc(f.path)}">${esc(f.path.replace(/^(\/Users\/[^/]+|\/home\/[^/]+|[A-Za-z]:\\Users\\[^\\]+)/, "~"))}</span>
          </div>
          ${f.workstream ? `<span class="chip">${esc(f.workstream)}</span>` : ""}
        </div>`,
        )
        .join("")}</div>`;
    }
  }

  return `
    <section class="card section-card">
      <div class="section-header">
        <div class="tabs">
          <button class="tab-btn ${state.activeTab === "tasks" ? "active" : ""}" data-tab="tasks">任务会话 (${r.tasks.length})</button>
          <button class="tab-btn ${state.activeTab === "workstreams" ? "active" : ""}" data-tab="workstreams">战线分布 (${r.workstreams.length})</button>
          <button class="tab-btn ${state.activeTab === "files" ? "active" : ""}" data-tab="files">文件变更 (${r.changedFiles.length})</button>
        </div>
        ${
          state.activeTab === "tasks"
            ? `<div style="display:flex;gap:6px;flex-wrap:wrap;">
                ${["ALL", "Codex", "Antigravity", "Claude Code"]
                  .map(
                    (f) =>
                      `<button class="pill ${state.toolFilter === f ? "active" : ""}" style="padding:4px 10px;font-size:12px;" data-tool-filter="${f}">${f === "ALL" ? "全部 AI" : f}</button>`,
                  )
                  .join("")}
               </div>`
            : ""
        }
      </div>
      ${bodyHtml}
    </section>`;
}

function render() {
  const root = document.getElementById("app");
  if (!root) return;

  if (state.loading && !state.report) {
    root.innerHTML = `<div class="page"><div class="loading-state"><div class="spinner"></div>正在量化本机各 AI 工具的工作数据…</div></div>`;
    return;
  }

  const r = state.report;
  if (!r) {
    root.innerHTML = `<div class="page"><div class="loading-state">暂无数据，请重试或选择其他日期。</div></div>`;
    return;
  }

  const maxScore = Math.max(1, r.maxScore);
  const pillsHtml = r.recentDates
    .slice(0, 5)
    .map(
      (d) =>
        `<button class="pill ${d.date === r.date ? "active" : ""}" data-date="${esc(d.date)}">${esc(d.label)}</button>`,
    )
    .join("");

  const segsHtml = r.dimensions
    .map((d) => {
      const pct = (d.score / maxScore) * 100;
      const dimmed = state.selectedDim && state.selectedDim !== d.key ? "dimmed" : "";
      return `<div class="stacked-seg ${dimmed}" data-dim="${d.key}" style="width:${pct.toFixed(2)}%;background:${d.color};" title="${esc(d.label)}: ${esc(d.valueDisplay)}/${esc(d.refDisplay)}${esc(d.unit)} · ${esc(d.scoreDisplay)} 分"></div>`;
    })
    .join("");

  const legendHtml = r.dimensions
    .map(
      (d) => `
      <span class="dim-item ${state.selectedDim === d.key ? "selected" : ""}" data-dim="${d.key}">
        <span class="dim-dot" style="background:${d.color};"></span>
        <span class="dim-name">${esc(d.label)}</span>
        <span class="dim-stat">${esc(d.valueDisplay)}/${esc(d.refDisplay)}${esc(d.unit)} · ${esc(d.scoreDisplay)} 分</span>
      </span>`,
    )
    .join("");

  const totalTokAll = Math.max(1, r.totals.tokens.total);
  const toolsHtml = r.tools
    .map((t) => {
      const share = r.totals.tokens.total > 0 ? Math.round((t.tokens.total / totalTokAll) * 100) : 0;
      const tTot = Math.max(1, t.tokens.total);
      const pIn = (t.tokens.input / tTot) * 100;
      const pCache = (t.tokens.cached / tTot) * 100;
      const pOut = (t.tokens.output / tTot) * 100;
      return `
        <div class="card tool-card ${t.active ? "" : "inactive"}">
          <div class="tool-head">
            <div class="tool-name">
              <span class="tool-dot" style="background:${t.color};"></span>
              <span>${esc(t.label)}</span>
            </div>
            <span class="tool-share">${t.active ? (share > 0 ? `占比 ${share}%` : "活跃") : t.detected ? "当日无记录" : "未检测到"}</span>
          </div>
          <div class="tool-tokens">${esc(fmtTok(t.tokens.total))}<span>token${t.estimated_tokens ? " (估算)" : ""}</span></div>
          <div>
            <div class="tok-bar">
              <div style="width:${pIn.toFixed(1)}%;background:${t.color};" title="新输入 ${esc(fmtTok(t.tokens.input))}"></div>
              <div style="width:${pCache.toFixed(1)}%;background:${t.color};opacity:0.35;" title="缓存命中 ${esc(fmtTok(t.tokens.cached))}"></div>
              <div style="width:${pOut.toFixed(1)}%;background:#f59e0b;" title="输出 ${esc(fmtTok(t.tokens.output))}"></div>
            </div>
            <div class="tok-meta" style="margin-top:4px;">
              <span>输入 ${esc(fmtTok(t.tokens.input))}</span>
              <span>缓存 ${esc(fmtTok(t.tokens.cached))}</span>
              <span>输出 ${esc(fmtTok(t.tokens.output))}</span>
            </div>
          </div>
          <div class="tool-stats">
            <div>任务线程 <b>${t.active_threads}</b>${t.subagent_threads ? ` (${t.main_threads}+${t.subagent_threads})` : ""}</div>
            <div>模型调用 <b>${t.model_calls.toLocaleString()}</b></div>
            <div>工具调用 <b>${t.tool_calls.toLocaleString()}</b></div>
            <div>文件变更 <b>${t.files_created + t.files_modified}</b></div>
          </div>
          ${
            t.models.length
              ? `<div class="model-chips">${t.models
                  .slice(0, 3)
                  .map(([m, c]) => `<span class="chip" title="${esc(m)}">${esc(m)} ×${c}</span>`)
                  .join("")}</div>`
              : ""
          }
        </div>`;
    })
    .join("");

  const trendHtml = state.trend.length
    ? state.trend
        .slice()
        .reverse()
        .map((it) => {
          const pct = Math.min(100, Math.round((it.score / Math.max(1, it.maxScore)) * 100));
          return `
            <div class="trend-row ${it.date === r.date ? "current" : ""}" data-date="${esc(it.date)}">
              <span>${esc(it.label)}</span>
              <div class="trend-bar-track"><div class="trend-bar-fill" style="width:${pct}%;"></div></div>
              <span class="trend-score">${it.score}/${it.maxScore}</span>
              <span class="trend-tok">${esc(it.tokensText)}</span>
            </div>`;
        })
        .join("")
    : `<div class="note-empty">暂无多日趋势数据</div>`;

  root.innerHTML = `
    <div class="page">
      <header class="topbar">
        <div class="brand" id="brand-btn" title="点击修改署名与配置">
          <span class="brand-dot"></span>
          <span>${esc(r.config.displayName)} · ${esc(r.config.subtitleSuffix)}</span>
        </div>
        <div class="controls">
          ${pillsHtml}
          ${
            !state.standalone
              ? `<div class="cal-wrap" id="cal-wrap">
                   <button type="button" class="icon-btn ${state.showCalendar ? "active" : ""}" id="cal-trigger-btn" title="选择任意日期" aria-expanded="${state.showCalendar}">
                     ${ICON_CALENDAR}
                   </button>
                   ${state.showCalendar ? renderCalendarPopover(r) : ""}
                 </div>`
              : ""
          }
          <button type="button" class="icon-btn ${state.showSettings ? "active" : ""}" id="settings-btn" title="设置、主题与导出">${ICON_SETTINGS}</button>
        </div>
      </header>

      <section class="hero">
        <h1 class="hero-headline">
          ${esc(r.hero.dayWord)}同时挂着 <span class="num">${r.hero.parallel}</span> 件事、横跨 <span class="num">${r.hero.workstreams}</span> 条战线，${esc(r.hero.dayWord)}有 <span class="num">${r.hero.changes}</span> 项代码/文档变更（新建 ${r.hero.created} · 修改 ${r.hero.modified}）。
        </h1>
        <p class="hero-subtitle">${esc(r.hero.subtitleText)}</p>
      </section>

      <section class="card busyness-card">
        <div class="score-col">
          <div class="score-row">
            <span class="score-value">${r.score}</span>
            <span class="score-max">/ ${r.maxScore}</span>
          </div>
          <div class="score-caption">忙碌指数</div>
        </div>

        <div class="bar-col">
          <div class="stacked-bar">${segsHtml}</div>
          <div class="dim-legend">${legendHtml}</div>
          ${
            state.selectedDim
              ? `<div class="dim-detail-banner">
                  <span>${esc(getDimExplanation(r, state.selectedDim))}</span>
                  <button class="footnote-link" id="clear-dim">收起</button>
                 </div>`
              : ""
          }
          <div class="footnote">
            ${esc(r.hero.footnoteText)}
            ${!state.standalone ? `<button class="footnote-link" id="open-settings-inline">调整参考值</button>` : ""}
          </div>
        </div>

        <div class="status-badge tone-${esc(r.badge.tone)}">${esc(r.badge.text)}</div>
      </section>

      ${renderNoteSection(r)}

      <section class="tools-grid">${toolsHtml}</section>

      <section class="section-grid-2">
        <div class="card section-card">
          <div class="section-header">
            <div class="section-title">24 小时活跃节奏 <span class="section-sub">按本机 AI 颜色堆叠</span></div>
            <div class="tabs">
              <button class="tab-btn ${state.hourlyMode === "tokens" ? "active" : ""}" data-hourly="tokens">Token</button>
              <button class="tab-btn ${state.hourlyMode === "events" ? "active" : ""}" data-hourly="events">事件</button>
            </div>
          </div>
          <div class="chart-wrap">${renderHourlySvg(r)}</div>
        </div>

        <div class="card section-card">
          <div class="section-header">
            <div class="section-title">近期活跃日趋势 <span class="section-sub">点击跳转</span></div>
          </div>
          <div class="trend-list">${trendHtml}</div>
        </div>
      </section>

      ${renderDetailsSection(r)}

      <footer style="text-align:center;color:var(--text-muted);font-size:12px;margin-top:20px;">
        数据采集于 ${esc(r.generatedAt)} · 仅在本地只读解析 AI 会话日志（不上传任何内容）
      </footer>
    </div>
    ${state.showSettings ? renderSettingsModal(r) : ""}
    ${state.toast ? `<div class="toast">${esc(state.toast)}</div>` : ""}
  `;

  bindEvents();
}

function bindEvents() {
  document.querySelectorAll<HTMLElement>("[data-date]").forEach((el) => {
    el.onclick = () => {
      const d = el.getAttribute("data-date");
      if (d && d !== state.report?.date) loadDay(d);
    };
  });

  const calTrigger = document.getElementById("cal-trigger-btn");
  if (calTrigger && state.report) {
    calTrigger.onclick = (e) => {
      e.stopPropagation();
      if (!state.showCalendar) {
        const [y, m] = state.report!.date.split("-").map(Number);
        state.calYear = y;
        state.calMonth = m - 1;
        state.showCalendar = true;
      } else {
        state.showCalendar = false;
      }
      render();
    };
  }

  const calPopover = document.getElementById("cal-popover");
  if (calPopover) {
    calPopover.onclick = (e) => e.stopPropagation();
  }

  const prevMonthBtn = document.getElementById("cal-prev-month");
  if (prevMonthBtn) {
    prevMonthBtn.onclick = () => {
      if (state.calMonth === 0) {
        state.calYear -= 1;
        state.calMonth = 11;
      } else {
        state.calMonth -= 1;
      }
      render();
    };
  }

  const nextMonthBtn = document.getElementById("cal-next-month");
  if (nextMonthBtn) {
    nextMonthBtn.onclick = () => {
      if (state.calMonth === 11) {
        state.calYear += 1;
        state.calMonth = 0;
      } else {
        state.calMonth += 1;
      }
      render();
    };
  }

  document.querySelectorAll<HTMLElement>("[data-cal-date]").forEach((el) => {
    el.onclick = () => {
      const d = el.getAttribute("data-cal-date");
      state.showCalendar = false;
      if (d && d !== state.report?.date) {
        loadDay(d);
      } else {
        render();
      }
    };
  });

  const refreshBtn = document.getElementById("refresh-btn");
  if (refreshBtn && state.report) {
    refreshBtn.onclick = () => {
      state.showSettings = false;
      loadDay(state.report!.date);
    };
  }

  const exportBtn = document.getElementById("export-btn");
  if (exportBtn) {
    exportBtn.onclick = () => {
      state.showSettings = false;
      render();
      handleExportHtml();
    };
  }

  document.querySelectorAll<HTMLElement>("[data-set-theme]").forEach((el) => {
    el.onclick = () => {
      const next = el.getAttribute("data-set-theme") === "dark" ? "dark" : "light";
      state.manualTheme = true;
      setTheme(next);
      render();
    };
  });

  const openSettings = () => {
    state.showCalendar = false;
    state.showSettings = true;
    render();
  };
  const settingsBtn = document.getElementById("settings-btn");
  if (settingsBtn) settingsBtn.onclick = openSettings;
  const brandBtn = document.getElementById("brand-btn");
  if (brandBtn) brandBtn.onclick = openSettings;
  const inlineSettings = document.getElementById("open-settings-inline");
  if (inlineSettings) inlineSettings.onclick = openSettings;

  document.querySelectorAll<HTMLElement>("[data-dim]").forEach((el) => {
    el.onclick = () => {
      const k = el.getAttribute("data-dim");
      state.selectedDim = state.selectedDim === k ? null : k;
      render();
    };
  });

  const clearDim = document.getElementById("clear-dim");
  if (clearDim) {
    clearDim.onclick = () => {
      state.selectedDim = null;
      render();
    };
  }

  document.querySelectorAll<HTMLElement>("[data-hourly]").forEach((el) => {
    el.onclick = () => {
      state.hourlyMode = (el.getAttribute("data-hourly") as "tokens" | "events") || "tokens";
      render();
    };
  });

  document.querySelectorAll<HTMLElement>("[data-tab]").forEach((el) => {
    el.onclick = () => {
      state.activeTab = (el.getAttribute("data-tab") as "tasks" | "workstreams" | "files") || "tasks";
      render();
    };
  });

  document.querySelectorAll<HTMLElement>("[data-tool-filter]").forEach((el) => {
    el.onclick = () => {
      state.toolFilter = el.getAttribute("data-tool-filter") || "ALL";
      render();
    };
  });

  document.querySelectorAll<HTMLElement>("[data-open-file]").forEach((el) => {
    el.onclick = () => {
      const fp = el.getAttribute("data-open-file");
      if (fp) openFileInPane(fp);
    };
  });

  // Note editing
  const askAiBtn = document.getElementById("ask-ai-summary");
  if (askAiBtn) askAiBtn.onclick = handleAskAiSummary;

  const editNoteBtn = document.getElementById("edit-note-btn");
  if (editNoteBtn) {
    editNoteBtn.onclick = () => {
      state.editingNote = true;
      render();
    };
  }

  const cancelNoteBtn = document.getElementById("cancel-note");
  if (cancelNoteBtn) {
    cancelNoteBtn.onclick = () => {
      state.editingNote = false;
      render();
    };
  }

  const saveNoteBtn = document.getElementById("save-note-btn");
  if (saveNoteBtn && state.report) {
    saveNoteBtn.onclick = async () => {
      const summary = (document.getElementById("note-summary") as HTMLTextAreaElement)?.value.trim() || "";
      const highlights = ((document.getElementById("note-highlights") as HTMLTextAreaElement)?.value || "")
        .split("\n")
        .map((s) => s.trim())
        .filter(Boolean);
      const nextSteps = ((document.getElementById("note-next") as HTMLTextAreaElement)?.value || "")
        .split("\n")
        .map((s) => s.trim())
        .filter(Boolean);
      const res = await callTool<PayloadData>("save_daily_note", {
        date: state.report!.date,
        summary,
        highlights,
        nextSteps,
      });
      state.editingNote = false;
      if (res?.report) {
        state.report = res.report;
        showToast("已保存今日个人复盘");
      } else {
        render();
      }
    };
  }

  // Settings Modal
  const closeModal = () => {
    state.showSettings = false;
    render();
  };
  const closeBtn = document.getElementById("close-settings");
  if (closeBtn) closeBtn.onclick = closeModal;
  const cancelSettings = document.getElementById("cancel-settings");
  if (cancelSettings) cancelSettings.onclick = closeModal;
  const backdrop = document.getElementById("settings-backdrop");
  if (backdrop) {
    backdrop.onclick = (e) => {
      if (e.target === backdrop) closeModal();
    };
  }

  const saveSettingsBtn = document.getElementById("save-settings");
  if (saveSettingsBtn && state.report) {
    saveSettingsBtn.onclick = async () => {
      const displayName = (document.getElementById("cfg-display-name") as HTMLInputElement)?.value.trim();
      const subtitleSuffix = (document.getElementById("cfg-subtitle") as HTMLInputElement)?.value.trim();
      const exportDir = (document.getElementById("cfg-export-dir") as HTMLInputElement)?.value.trim();
      const dimensions: Record<string, { ref: number; weight: number }> = {};
      document.querySelectorAll<HTMLInputElement>("[data-cfg-ref]").forEach((inp) => {
        const key = inp.getAttribute("data-cfg-ref")!;
        const wInp = document.querySelector<HTMLInputElement>(`[data-cfg-weight="${key}"]`);
        dimensions[key] = {
          ref: Math.max(0.1, parseFloat(inp.value) || 1),
          weight: Math.max(0, parseFloat(wInp?.value || "10") || 0),
        };
      });
      const res = await callTool<PayloadData>("update_pulse_config", {
        date: state.report!.date,
        displayName,
        subtitleSuffix,
        exportDir,
        dimensions,
      });
      state.showSettings = false;
      if (res?.report) {
        state.report = res.report;
        if (res.trend) state.trend = res.trend;
        showToast("配置已保存并重新计分");
      } else {
        render();
      }
    };
  }

  const resetSettingsBtn = document.getElementById("reset-settings");
  if (resetSettingsBtn && state.report) {
    resetSettingsBtn.onclick = async () => {
      const res = await callTool<PayloadData>("update_pulse_config", {
        date: state.report!.date,
        resetDefaults: true,
      });
      state.showSettings = false;
      if (res?.report) {
        state.report = res.report;
        if (res.trend) state.trend = res.trend;
        showToast("已恢复默认参数");
      } else {
        render();
      }
    };
  }
}

async function boot() {
  // Close popovers / modals on outside click or Escape
  document.addEventListener("click", (e) => {
    if (!state.showCalendar) return;
    const wrap = document.getElementById("cal-wrap");
    if (wrap && !wrap.contains(e.target as Node)) {
      state.showCalendar = false;
      render();
    }
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && (state.showCalendar || state.showSettings)) {
      state.showCalendar = false;
      state.showSettings = false;
      render();
    }
  });

  // Standalone exported HTML mode
  if (window.__STANDALONE_DATA__) {
    state.standalone = true;
    state.loading = false;
    state.report = window.__STANDALONE_DATA__.report;
    state.trend = window.__STANDALONE_DATA__.trend || [];
    const prefersDark = window.matchMedia?.("(prefers-color-scheme: dark)").matches;
    setTheme(prefersDark ? "dark" : "light");
    render();
    return;
  }

  render();

  app = new App({ name: "AI Daily Pulse", version: "1.0.0" }, {});

  // Register handlers BEFORE connect() so no notification is missed
  app.ontoolinput = () => {
    state.loading = true;
    render();
  };

  app.ontoolresult = (result) => {
    const payload = result.structuredContent as PayloadData | undefined;
    state.loading = false;
    if (payload?.report) {
      state.report = payload.report;
      if (payload.trend) state.trend = payload.trend;
    }
    render();
  };

  app.onhostcontextchanged = (ctx) => {
    if (ctx.theme && !state.manualTheme) {
      setTheme(ctx.theme === "dark" ? "dark" : "light");
    }
    if (ctx.styles?.variables) {
      applyHostStyleVariables(ctx.styles.variables);
    }
  };

  await app.connect();
  state.connected = true;

  const caps = app.getHostCapabilities();
  state.canMessage = Boolean(caps?.message);

  const ctx = app.getHostContext();
  if (ctx?.theme) {
    setTheme(ctx.theme === "dark" ? "dark" : "light");
  }
  if (ctx?.styles?.variables) {
    applyHostStyleVariables(ctx.styles.variables);
  }

  // Fallback fetch if opened without initial tool result
  if (!state.report) {
    const data = await callTool<PayloadData>("app_get_day", {});
    state.loading = false;
    if (data?.report) {
      state.report = data.report;
      if (data.trend) state.trend = data.trend;
    }
    render();
  }
}

boot().catch((err) => {
  const root = document.getElementById("app");
  if (root) {
    root.innerHTML = `<div class="page"><div class="loading-state">加载看板失败：${esc(err?.message || err)}</div></div>`;
  }
});
