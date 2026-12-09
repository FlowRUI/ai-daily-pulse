# 今日有多忙 · AI Daily Pulse

> 纯本地、只读采集本机各绑定 AI 工具（**Antigravity** / **Codex** / **Claude Code**）的工作日志，每天量化计算「六维忙碌指数」，提供可视化交互看板、AI 每日个人复盘与离线 HTML 导出。

- **隐私优先**：100% 本地只读解析（SQLite `mode=ro` + JSONL 日志），不修改原始文件、不上传任何对话或代码。
- **开箱即用**：作为 **Antigravity 原生插件（MCP App + Skill）** 直接在左侧边栏全屏或右侧辅助面板打开；也自带独立 CLI，**Codex / Claude Code 用户无需 Antigravity 也能一键导出离线 HTML 在浏览器中查看**。
- **完全可定制**：所有非日期操作统一收纳在顶栏 `⚙` 设置面板中，支持自定义个人署名、浅色/深色主题、导出目录以及六维满格参考值与权重。

---

## 🤖 一句话让你的 AI 帮你安装

直接把下面这句话发给你的 **Antigravity / Codex / Claude Code / Cursor**：

```text
帮我安装并启用 https://github.com/FlowRUI/ai-daily-pulse ，装好后帮我打开「今日有多忙」看板并总结我今天的 AI 工作。
```

<details>
<summary>English prompt</summary>

```text
Install and set up https://github.com/FlowRUI/ai-daily-pulse for me, then open the "AI Daily Pulse" dashboard and summarize my local AI work today.
```

</details>

> **给 AI Agent 的安装指令（Machine-Readable Install Guide）**
> 1. 要求环境：`node >= 18`、`npm`、`python3 >= 3.8`、`git`。
> 2. 执行一行安装脚本：
>    ```bash
>    curl -fsSL https://raw.githubusercontent.com/FlowRUI/ai-daily-pulse/main/install.sh | bash
>    ```
> 3. 安装完成后插件位于 `~/.gemini/config/plugins/ai-daily-pulse`，Antigravity 会自动加载插件（若当前在 Antigravity 内，重启/刷新 MCP Server `ai-daily-pulse_ai-daily-pulse` 后即可调用 `open_daily_pulse` 工具与 `daily-ai-summary` 技能）。
> 4. 若用户未使用 Antigravity，可直接运行独立导出命令并在浏览器预览：
>    ```bash
>    node ~/.gemini/config/plugins/ai-daily-pulse/bin/export-html.mjs --open
>    ```

---

## ⚡ 手动安装

### 方式一：一行命令安装（推荐）

```bash
curl -fsSL https://raw.githubusercontent.com/FlowRUI/ai-daily-pulse/main/install.sh | bash
```

### 方式二：克隆仓库后本地安装

```bash
git clone https://github.com/FlowRUI/ai-daily-pulse.git
cd ai-daily-pulse
./install.sh
```

安装脚本会自动完成：
1. 将插件同步到 `~/.gemini/config/plugins/ai-daily-pulse`；
2. 安装 Node 依赖并构建单文件 MCP App 前端产物（`ui/dist/dashboard.html`）；
3. 自动赋予脚本可执行权限，若处于 Antigravity 终端内则自动热刷新 MCP 服务。

---

## 📊 六维忙碌指数口径

默认六项加权满分 **100 分**，每维按满格参考值归一化后乘权重：

$$\text{Score}_i = \min\left(1,\ \frac{\text{Value}_i}{\text{Ref}_i}\right) \times \text{Weight}_i$$

| 维度 | 颜色 | 默认满格参考值 | 默认权重 | 量化口径 |
| :--- | :--- | :---: | :---: | :--- |
| **并行** | 红色 `#E54D42` | 10 件 | 20 分 | 当日活跃的 AI 任务线程数（主线 + 子代理并发） |
| **战线** | 蓝色 `#3B71F7` | 10 条 | 10 分 | 当日涉及的独立 Git 仓库 / 项目目录 / 非代码议题 |
| **交付** | 绿色 `#389E4C` | 50 件 | 20 分 | 当日完成的有效对话轮次 + 新建文件产出 |
| **变更** | 紫色 `#7C3AED` | 20 次 | 20 分 | 当日通过本机 AI 新建 / 修改的代码与文档文件数 |
| **机器** | 琥珀 `#A36A14` | 8 亿 | 20 分 | 当日各本机 AI 合计 Token 消耗（含输入/缓存/输出） |
| **交互** | 青色 `#26625E` | 5000 次 | 10 分 | 当日模型调用次数 + 工具调用次数 |

> 所有参考值、权重、个人称呼与导出路径均可在看板右上角 `⚙` 设置面板中实时调整并持久化。

---

## 🔌 支持的本机 AI 数据源

| AI 工具 | 读取路径（严格只读） | 支持统计项 |
| :--- | :--- | :--- |
| **Codex** | `~/.codex/state_5.sqlite`<br>`~/.codex/thread_history_1.sqlite`<br>`~/.codex/sessions/**/*.jsonl` | 精确按日 Token（含缓存/推理）、主线+子代理线程、模型/工具调用、文件变更、24h 分布 |
| **Antigravity** | `~/.gemini/antigravity/conversation_summaries.db`<br>`~/.gemini/antigravity/brain/*/.system_generated/logs/transcript.jsonl` | 精确按日 Token、对话轮次、模型/工具调用、文件新建与编辑、24h 分布 |
| **Claude Code** | `~/.claude/projects/**/*.jsonl` | 精确按日 Token（去重合并流式帧）、主会话+子代理归并、工具调用、文件变更 |

未安装或当日无记录的工具会自动静默跳过，不会报错。

---

## 🚀 使用方式

### 在 Antigravity 中使用
- **左侧边栏全屏看板**：点击左侧边栏 **「今日有多忙」** 入口。
- **右侧辅助面板**：点击对话右上角 `+` 菜单选择 **「今日有多忙」**。
- **自然语言触发**：直接说「打开今天有多忙看板」「总结今天 AI 工作」「对比我最近 7 天的 AI 工作趋势」。
- **自定义日历与设置**：
  - 顶栏保留近期活跃日胶囊、定制日历浮层（带历史活跃日红点与悬停预览）以及 `⚙` 设置按钮；
  - 点击 `⚙` 可切换浅色/深色主题、手动刷新实时数据、导出独立静态 HTML、修改个人署名与六维参考值。

### 在命令行 / 浏览器中独立使用（无需 Antigravity）
```bash
# 导出今天的个人总结报告并在默认浏览器中打开
node ~/.gemini/config/plugins/ai-daily-pulse/bin/export-html.mjs --open

# 导出指定日期到指定路径
node ~/.gemini/config/plugins/ai-daily-pulse/bin/export-html.mjs --date 2026-12-07 --out ~/Desktop/daily.html
```

### 配置每天自动总结
- **Antigravity 定时自动化**：输入 `/automation` 或 `/schedule`，设定每天固定时间（如 `21:30`）执行：
  > 使用 `daily-ai-summary` 技能量化总结我今天的本机 AI 工作，调用 `save_daily_note` 保存今日个人复盘，并调用 `export_daily_html` 导出独立 HTML 报告。
- **系统 Cron（可选）**：
  ```cron
  30 21 * * * /usr/bin/env node ~/.gemini/config/plugins/ai-daily-pulse/bin/export-html.mjs >/dev/null 2>&1
  ```

---

## 🗂️ 目录结构

```text
ai-daily-pulse/
├── plugin.json                    # Antigravity 插件清单
├── mcp_config.json                # MCP App 服务配置（使用 ${PLUGIN_ROOT} / ${PLUGIN_DATA}）
├── install.sh                     # 一键可移植安装脚本
├── package.json
├── bin/
│   ├── start-server.sh            # 跨环境自动探测 Node 并启动 MCP 服务
│   └── export-html.mjs            # 脱离 MCP 宿主的独立 HTML 导出 CLI
├── collector/
│   └── collect.py                 # 纯标准库 Python3 只读多 AI 采集与六维计分引擎
├── server/
│   └── index.mjs                  # MCP App 服务端（暴露看板 UI 与 6 个工具）
├── ui/
│   ├── build.mjs                  # esbuild 单文件内联打包脚本
│   └── src/
│       ├── dashboard.ts           # 交互式看板 + 定制日历浮层 + 设置面板
│       └── styles.css             # 浅色 / 深色双主题样式体系
├── skills/
│   └── daily-ai-summary/SKILL.md  # 每日复盘对话技能
└── assets/
    └── logo.svg                   # 插件矢量图标
```

---

## 🛠️ 本地开发与二次扩展

```bash
npm install
npm run build:ui

# 本地测试采集器输出
python3 collector/collect.py --date $(date +%Y-%m-%d)

# 导出并打开今日预览
node bin/export-html.mjs --open
```

欢迎提交 PR 扩展更多本地 AI 数据源（如 Cursor、OpenCode、Gemini CLI、Windsurf 等）！

## License

[MIT](./LICENSE)
