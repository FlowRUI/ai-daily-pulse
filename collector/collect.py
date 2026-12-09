#!/usr/bin/env python3
"""
Multi-AI Local Work Quantifier & Daily Summary Collector.
Reads local logs/databases from Antigravity, Codex, Claude Code (and optional others)
in strict read-only mode, slices activity by local calendar day, and computes the
6-dimension Busyness Index (并行 / 战线 / 交付 / 变更 / 机器 / 交互).
"""

import argparse
import glob
import json
import os
import re
import sqlite3
import sys
from collections import defaultdict
from datetime import datetime, timedelta, timezone
from urllib.parse import unquote, urlparse

LOCAL_TZ = datetime.now().astimezone().tzinfo or timezone.utc

DEFAULT_CONFIG = {
    "displayName": "我的工作台",
    "subtitleSuffix": "今天有多忙",
    "exportDir": os.path.expanduser("~/Documents/AI-Daily-Reports"),
    "dimensions": {
        "parallel": {"label": "并行", "unit": "件", "ref": 10, "weight": 20, "color": "#E54D42"},
        "workstreams": {"label": "战线", "unit": "条", "ref": 10, "weight": 10, "color": "#3B71F7"},
        "deliverables": {"label": "交付", "unit": "件", "ref": 50, "weight": 20, "color": "#389E4C"},
        "changes": {"label": "变更", "unit": "次", "ref": 20, "weight": 20, "color": "#7C3AED"},
        "tokens": {"label": "机器", "unit": "亿", "ref": 8.0, "weight": 20, "color": "#A36A14"},
        "interactions": {"label": "交互", "unit": "次", "ref": 5000, "weight": 10, "color": "#26625E"},
    },
}

DIM_ORDER = ["parallel", "workstreams", "deliverables", "changes", "tokens", "interactions"]

IGNORED_DIRS = {
    ".git", ".idea", ".vscode", ".gemini", ".codex", ".claude", ".agents", "node_modules",
    "__pycache__", "tmp", "scratch", "outputs", "generated_images", "dist", "build",
    "target", ".system_generated", "brain", "logs", "skills", "builtin", "references",
    "tool-results", "docs-artifacts", "hi-docs", "cache", "plugins",
}

IGNORED_PATH_SEGMENTS = (
    "/.gemini/antigravity/builtin/",
    "/.gemini/antigravity/brain/",
    "/.agents/skills/",
    "/.codex/skills/",
    "/.claude/skills/",
    "/.claude/projects/",
    "/tmp/",
)

WORKSPACE_CONTAINERS = {
    "Documents", "Desktop", "Downloads", "Projects", "projects",
    "workspace", "workspaces", "code", "Code", "src", "repos", "dev", "work",
    "GitHub", "github", "git", "ChatGPT",
}


def load_config(data_dir):
    cfg = json.loads(json.dumps(DEFAULT_CONFIG))
    if not data_dir:
        return cfg
    path = os.path.join(data_dir, "config.json")
    if os.path.exists(path):
        try:
            with open(path, "r", encoding="utf-8") as f:
                user_cfg = json.load(f)
            if isinstance(user_cfg.get("displayName"), str) and user_cfg["displayName"].strip():
                cfg["displayName"] = user_cfg["displayName"].strip()
            if isinstance(user_cfg.get("subtitleSuffix"), str) and user_cfg["subtitleSuffix"].strip():
                cfg["subtitleSuffix"] = user_cfg["subtitleSuffix"].strip()
            if isinstance(user_cfg.get("exportDir"), str) and user_cfg["exportDir"].strip():
                cfg["exportDir"] = os.path.expanduser(user_cfg["exportDir"].strip())
            if isinstance(user_cfg.get("dimensions"), dict):
                for k in DIM_ORDER:
                    if k in user_cfg["dimensions"] and isinstance(user_cfg["dimensions"][k], dict):
                        d = user_cfg["dimensions"][k]
                        if "ref" in d and isinstance(d["ref"], (int, float)) and d["ref"] > 0:
                            cfg["dimensions"][k]["ref"] = float(d["ref"]) if k == "tokens" else d["ref"]
                        if "weight" in d and isinstance(d["weight"], (int, float)) and d["weight"] >= 0:
                            cfg["dimensions"][k]["weight"] = float(d["weight"])
        except Exception:
            pass
    return cfg


def load_note(data_dir, date_str):
    if not data_dir:
        return None
    path = os.path.join(data_dir, "notes", f"{date_str}.json")
    if os.path.exists(path):
        try:
            with open(path, "r", encoding="utf-8") as f:
                return json.load(f)
        except Exception:
            pass
    return None


def parse_iso_to_local(ts_str):
    if not ts_str or not isinstance(ts_str, str):
        return None
    s = ts_str.strip()
    if s.endswith("Z"):
        s = s[:-1] + "+00:00"
    try:
        dt = datetime.fromisoformat(s)
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        return dt.astimezone(LOCAL_TZ)
    except Exception:
        # Handle SQLite datetime format like "2026-12-07 13:07:30.098372+00:00"
        try:
            s2 = s.replace(" ", "T")
            dt = datetime.fromisoformat(s2)
            if dt.tzinfo is None:
                dt = dt.replace(tzinfo=timezone.utc)
            return dt.astimezone(LOCAL_TZ)
        except Exception:
            return None


def day_bounds(date_str):
    dt = datetime.strptime(date_str, "%Y-%m-%d").replace(tzinfo=LOCAL_TZ)
    start = dt
    end = dt + timedelta(days=1)
    return start, end, int(start.timestamp()), int(end.timestamp())


def clean_title(text, max_len=48):
    if not text:
        return ""
    s = str(text)
    s = re.sub(r"<USER_REQUEST>|</USER_REQUEST>", "", s)
    # Replace markdown links [label](url) cleanly
    s = re.sub(r"\[([^\]]+)\]\(https?://[^)]+\)", lambda m: "[文档]" if m.group(1).startswith("http") else m.group(1), s)
    s = re.sub(r"\[https?://[^\]]+\]", "[文档]", s)
    s = re.sub(r"https?://\S+", lambda m: "[文档]" if "docs." in m.group(0) else "[链接]", s)
    lines = []
    for ln in s.splitlines():
        t = ln.strip()
        if not t:
            continue
        if t.startswith("# Files mentioned by the user") or t.startswith("## "):
            continue
        t = re.sub(r"^#+\s*", "", t).strip()
        if t:
            lines.append(t)
    s = lines[0] if lines else s.strip()
    s = re.sub(r"\s+", " ", s).strip()
    if len(s) > max_len:
        s = s[: max_len - 1] + "…"
    return s


def _find_git_repo_name(path_str):
    """Walk upward to find the nearest git repo root directory name."""
    cur = path_str if os.path.isdir(path_str) else os.path.dirname(path_str)
    home = os.path.expanduser("~")
    for _ in range(12):
        if not cur or cur == "/" or cur == home:
            break
        if os.path.exists(os.path.join(cur, ".git")):
            return os.path.basename(cur)
        parent = os.path.dirname(cur)
        if parent == cur:
            break
        cur = parent
    return None


def extract_workstream_from_path(file_path):
    """Extract a clean repo/project/plugin workstream name from an absolute file path."""
    if not file_path or not isinstance(file_path, str):
        return None
    p = os.path.expanduser(file_path)
    if p.startswith("file://"):
        p = unquote(urlparse(p).path)

    for seg in IGNORED_PATH_SEGMENTS:
        if seg in p:
            return None

    parts = [x for x in p.split("/") if x]
    if not parts:
        return None

    # 1. Antigravity user plugins: ~/.gemini/config/plugins/<plugin>/...
    if ".gemini" in parts and "plugins" in parts:
        idx = parts.index("plugins")
        if idx + 1 < len(parts):
            return f"plugin:{parts[idx + 1]}"

    # 2. Nearest .git repository root (portable across any machine / workspace layout)
    git_name = _find_git_repo_name(p)
    if git_name and git_name not in IGNORED_DIRS:
        return re.sub(r"-20\d{6}$", "", git_name) or git_name

    # 3. Fallback: immediate project directory inside common workspace containers
    for i, part in enumerate(parts):
        if part in WORKSPACE_CONTAINERS:
            j = i + 1
            while j < len(parts) and parts[j] in WORKSPACE_CONTAINERS:
                j += 1
            if j < len(parts):
                cand = parts[j]
                if "." in cand and j == len(parts) - 1:
                    return None
                if cand not in IGNORED_DIRS:
                    return re.sub(r"-20\d{6}$", "", cand) or cand
            return None

    return None


def open_sqlite_ro(path):
    if not os.path.exists(path):
        return None
    try:
        return sqlite3.connect(f"file:{path}?mode=ro", uri=True, timeout=3.0)
    except Exception:
        return None


def collect_codex(date_str, start_ts, end_ts):
    root = os.path.expanduser("~/.codex")
    result = {
        "tool": "codex",
        "label": "Codex",
        "color": "#10A37F",
        "detected": os.path.exists(root),
        "tokens": {"input": 0, "cached": 0, "output": 0, "reasoning": 0, "total": 0},
        "model_calls": 0,
        "tool_calls": 0,
        "user_turns": 0,
        "completed_turns": 0,
        "active_threads": 0,
        "main_threads": 0,
        "subagent_threads": 0,
        "file_changes": [],
        "created_files": set(),
        "modified_files": set(),
        "models": defaultdict(int),
        "hourly_events": [0] * 24,
        "hourly_tokens": [0] * 24,
        "workstreams": defaultdict(lambda: {"tools": set(), "events": 0, "files": set(), "threads": set()}),
        "tasks": [],
        "estimated_tokens": False,
    }
    if not result["detected"]:
        return result

    start_ms = start_ts * 1000
    end_ms = end_ts * 1000

    # 1. Load thread metadata from state_5.sqlite
    threads_meta = {}
    con_state = open_sqlite_ro(os.path.join(root, "state_5.sqlite"))
    if con_state:
        try:
            cur = con_state.execute(
                "SELECT id, rollout_path, created_at, updated_at, source, cwd, title, tokens_used, model, git_branch, first_user_message FROM threads"
            )
            for row in cur.fetchall():
                tid, rpath, cat, uat, src, cwd, title, tused, model, branch, first_msg = row
                is_sub = "subagent" in (src or "")
                parent_id = None
                if is_sub:
                    m = re.search(r'"parent_thread_id"\s*:\s*"([^"]+)"', src or "")
                    if m:
                        parent_id = m.group(1)
                threads_meta[tid] = {
                    "id": tid,
                    "rollout_path": rpath,
                    "created_at": cat,
                    "updated_at": uat,
                    "is_subagent": is_sub,
                    "parent_id": parent_id,
                    "cwd": cwd or "",
                    "title": clean_title(title or first_msg or ""),
                    "tokens_used": tused or 0,
                    "model": model or "",
                    "git_branch": branch or "",
                }
        except Exception:
            pass
        finally:
            con_state.close()

    # 2. Query thread_history_1.sqlite for exact per-day turns and items
    active_thread_ids = set()
    thread_turns_today = defaultdict(lambda: {"total": 0, "completed": 0, "first_ts": None, "last_ts": None})
    thread_tools_today = defaultdict(int)
    thread_files_today = defaultdict(set)
    thread_workstreams = defaultdict(set)

    con_hist = open_sqlite_ro(os.path.join(root, "thread_history_1.sqlite"))
    if con_hist:
        try:
            for tid, status, sat, cat in con_hist.execute(
                """
                SELECT thread_id, status, started_at, completed_at
                FROM thread_turns
                WHERE (started_at >= ? AND started_at < ?)
                   OR (completed_at >= ? AND completed_at < ?)
                """,
                (start_ts, end_ts, start_ts, end_ts),
            ):
                active_thread_ids.add(tid)
                rec = thread_turns_today[tid]
                rec["total"] += 1
                if status == "completed":
                    rec["completed"] += 1
                ts_val = sat or cat
                if ts_val:
                    rec["first_ts"] = min(rec["first_ts"], ts_val) if rec["first_ts"] else ts_val
                    rec["last_ts"] = max(rec["last_ts"], ts_val) if rec["last_ts"] else ts_val

            for tid, cms, item_json in con_hist.execute(
                """
                SELECT thread_id, created_at_ms, item_json
                FROM thread_items
                WHERE created_at_ms >= ? AND created_at_ms < ?
                """,
                (start_ms, end_ms),
            ):
                active_thread_ids.add(tid)
                dt = datetime.fromtimestamp(cms / 1000.0, LOCAL_TZ)
                result["hourly_events"][dt.hour] += 1
                try:
                    item = json.loads(item_json)
                except Exception:
                    continue
                itype = item.get("type")
                if itype == "userMessage":
                    result["user_turns"] += 1
                elif itype in ("commandExecution", "mcpToolCall", "webSearch", "collabAgentToolCall", "imageView"):
                    result["tool_calls"] += 1
                    thread_tools_today[tid] += 1
                elif itype == "fileChange":
                    result["tool_calls"] += 1
                    thread_tools_today[tid] += 1
                    for ch in item.get("changes") or []:
                        fpath = ch.get("path")
                        kind_obj = ch.get("kind")
                        kind = kind_obj.get("type") if isinstance(kind_obj, dict) else str(kind_obj or "update")
                        if fpath:
                            if kind in ("add", "create"):
                                result["created_files"].add(fpath)
                            else:
                                result["modified_files"].add(fpath)
                            thread_files_today[tid].add(fpath)
                            ws = extract_workstream_from_path(fpath)
                            if ws:
                                thread_workstreams[tid].add(ws)
                                wrec = result["workstreams"][ws]
                                wrec["tools"].add("Codex")
                                wrec["events"] += 1
                                wrec["files"].add(fpath)
                                wrec["threads"].add(tid)
        except Exception:
            pass
        finally:
            con_hist.close()

    # Also include threads updated on target date even if turns weren't projected
    for tid, meta in threads_meta.items():
        uat = meta.get("updated_at") or 0
        cat = meta.get("created_at") or 0
        if (start_ts <= uat < end_ts) or (start_ts <= cat < end_ts):
            active_thread_ids.add(tid)

    # 3. Parse rollout JSONL files for exact per-day token accounting & model calls
    rollouts_to_scan = {}
    # Match rollout paths from active threads
    for tid in active_thread_ids:
        meta = threads_meta.get(tid)
        if meta and meta.get("rollout_path") and os.path.exists(meta["rollout_path"]):
            rollouts_to_scan[meta["rollout_path"]] = tid

    # Also scan date-specific rollout folder directly in case DB lagged
    y, m, d = date_str.split("-")
    for fp in glob.glob(os.path.join(root, "sessions", y, m, d, "*.jsonl")):
        if fp not in rollouts_to_scan:
            # Try to extract thread id suffix from filename
            bn = os.path.basename(fp)
            m_id = re.search(r"([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})", bn)
            tid = m_id.group(1) if m_id else bn
            rollouts_to_scan[fp] = tid
            active_thread_ids.add(tid)

    thread_tokens_today = defaultdict(int)
    thread_models_today = defaultdict(set)
    rollout_hit_threads = set()

    for fp, tid in rollouts_to_scan.items():
        prev_total = None
        last_model = threads_meta.get(tid, {}).get("model") or ""
        try:
            with open(fp, "r", encoding="utf-8", errors="ignore") as f:
                for line in f:
                    if '"token_count"' not in line and '"turn_context"' not in line and '"session_meta"' not in line:
                        continue
                    try:
                        obj = json.loads(line)
                    except Exception:
                        continue
                    otype = obj.get("type")
                    payload = obj.get("payload") if isinstance(obj.get("payload"), dict) else {}

                    if otype == "turn_context":
                        mdl = payload.get("model")
                        if mdl:
                            last_model = mdl
                        continue

                    if otype == "event_msg" and payload.get("type") == "token_count":
                        info = payload.get("info") or {}
                        ttu = info.get("total_token_usage") or {}
                        ltu = info.get("last_token_usage") or {}
                        cum_tot = ttu.get("total_tokens", 0) or 0
                        if cum_tot == prev_total:
                            continue
                        prev_total = cum_tot

                        dt = parse_iso_to_local(obj.get("timestamp"))
                        if not dt or dt.strftime("%Y-%m-%d") != date_str:
                            continue

                        rollout_hit_threads.add(tid)
                        in_t = ltu.get("input_tokens", 0) or 0
                        cached_t = ltu.get("cached_input_tokens", 0) or 0
                        out_t = ltu.get("output_tokens", 0) or 0
                        reas_t = ltu.get("reasoning_output_tokens", 0) or 0
                        tot_t = ltu.get("total_tokens", 0) or (in_t + out_t)

                        # Note: in Codex, input_tokens includes cached_input_tokens
                        non_cached_in = max(0, in_t - cached_t)
                        result["tokens"]["input"] += non_cached_in
                        result["tokens"]["cached"] += cached_t
                        result["tokens"]["output"] += out_t
                        result["tokens"]["reasoning"] += reas_t
                        result["tokens"]["total"] += tot_t
                        result["model_calls"] += 1
                        result["hourly_tokens"][dt.hour] += tot_t

                        thread_tokens_today[tid] += tot_t
                        mdl = last_model or "codex-default"
                        result["models"][mdl] += 1
                        thread_models_today[tid].add(mdl)
        except Exception:
            continue

    # Fallback for older pruned rollouts (historical days)
    for tid in active_thread_ids:
        if tid in rollout_hit_threads:
            continue
        meta = threads_meta.get(tid)
        if not meta:
            continue
        if meta["tokens_used"] > 0 and (start_ts <= (meta["updated_at"] or 0) < end_ts):
            if not (meta.get("rollout_path") and os.path.exists(meta["rollout_path"])):
                result["tokens"]["total"] += meta["tokens_used"]
                result["tokens"]["input"] += meta["tokens_used"]
                thread_tokens_today[tid] += meta["tokens_used"]
                result["estimated_tokens"] = True
                if meta.get("model"):
                    result["models"][meta["model"]] += 1

    # 4. Aggregate threads, tasks, and workstreams
    for tid in active_thread_ids:
        meta = threads_meta.get(tid, {})
        is_sub = meta.get("is_subagent", False)
        turns_info = thread_turns_today.get(tid, {"total": 0, "completed": 0, "first_ts": None, "last_ts": None})
        tok = thread_tokens_today.get(tid, 0)
        tcalls = thread_tools_today.get(tid, 0)

        # Skip ghost threads that had zero activity today
        if tok == 0 and turns_info["total"] == 0 and tcalls == 0:
            if not (start_ts <= (meta.get("created_at") or 0) < end_ts):
                continue

        result["active_threads"] += 1
        if is_sub:
            result["subagent_threads"] += 1
        else:
            result["main_threads"] += 1

        if not is_sub:
            result["completed_turns"] += turns_info["completed"]

        # Ensure every active main thread maps to at least one workstream
        ws_set = thread_workstreams.get(tid, set())
        if not ws_set and not is_sub:
            topic = meta.get("title") or extract_workstream_from_path(meta.get("cwd")) or "Codex 通用对话"
            if len(topic) > 18:
                topic = topic[:17] + "…"
            ws_set = {topic}
            wrec = result["workstreams"][topic]
            wrec["tools"].add("Codex")
            wrec["events"] += max(1, turns_info["total"])
            wrec["threads"].add(tid)

        # Add main threads to task list (roll up subagent tokens to parent if present)
        if not is_sub:
            first_ts = turns_info["first_ts"] or meta.get("created_at")
            last_ts = turns_info["last_ts"] or meta.get("updated_at")
            result["tasks"].append({
                "id": tid,
                "tool": "Codex",
                "title": meta.get("title") or "(未命名 Codex 会话)",
                "tokens": tok,
                "turns": turns_info["total"],
                "completed_turns": turns_info["completed"],
                "tool_calls": tcalls,
                "files_changed": len(thread_files_today.get(tid, set())),
                "workstreams": sorted(ws_set),
                "models": sorted(thread_models_today.get(tid, set()) or ([meta["model"]] if meta.get("model") else [])),
                "subagents": 0,
                "first_time": datetime.fromtimestamp(first_ts, LOCAL_TZ).strftime("%H:%M") if first_ts else "",
                "last_time": datetime.fromtimestamp(last_ts, LOCAL_TZ).strftime("%H:%M") if last_ts else "",
            })

    # Attach subagent counts & tokens to their parent task for display clarity (total already includes them)
    task_by_id = {t["id"]: t for t in result["tasks"]}
    for tid in active_thread_ids:
        meta = threads_meta.get(tid, {})
        if meta.get("is_subagent") and meta.get("parent_id") in task_by_id:
            parent_task = task_by_id[meta["parent_id"]]
            parent_task["subagents"] += 1
            parent_task["tokens"] += thread_tokens_today.get(tid, 0)
            parent_task["tool_calls"] += thread_tools_today.get(tid, 0)
            parent_task["files_changed"] += len(thread_files_today.get(tid, set()))

    result["file_changes"] = sorted(result["created_files"] | result["modified_files"])
    return result


def collect_antigravity(date_str, start_ts, end_ts):
    root = os.path.expanduser("~/.gemini/antigravity")
    result = {
        "tool": "antigravity",
        "label": "Antigravity",
        "color": "#4285F4",
        "detected": os.path.exists(root),
        "tokens": {"input": 0, "cached": 0, "output": 0, "reasoning": 0, "total": 0},
        "model_calls": 0,
        "tool_calls": 0,
        "user_turns": 0,
        "completed_turns": 0,
        "active_threads": 0,
        "main_threads": 0,
        "subagent_threads": 0,
        "file_changes": [],
        "created_files": set(),
        "modified_files": set(),
        "models": defaultdict(int),
        "hourly_events": [0] * 24,
        "hourly_tokens": [0] * 24,
        "workstreams": defaultdict(lambda: {"tools": set(), "events": 0, "files": set(), "threads": set()}),
        "tasks": [],
        "estimated_tokens": False,
    }
    if not result["detected"]:
        return result

    # Load titles & parent links from conversation_summaries.db
    conv_meta = {}
    con = open_sqlite_ro(os.path.join(root, "conversation_summaries.db"))
    if con:
        try:
            for cid, title, preview, ws_uris, status, parent_id in con.execute(
                "SELECT conversation_id, title, preview, workspace_uris, status, parent_conversation_id FROM conversation_summaries"
            ):
                conv_meta[cid] = {
                    "title": clean_title(title or preview or ""),
                    "workspace_uris": ws_uris or "",
                    "status": status or "",
                    "parent_id": parent_id or "",
                }
        except Exception:
            pass
        finally:
            con.close()

    brain_dir = os.path.join(root, "brain")
    if not os.path.isdir(brain_dir):
        return result

    for cid in os.listdir(brain_dir):
        tf = os.path.join(brain_dir, cid, ".system_generated", "logs", "transcript.jsonl")
        if not os.path.isfile(tf):
            continue
        # Fast skip if file wasn't modified since start of target day
        try:
            if os.path.getmtime(tf) < start_ts:
                continue
        except OSError:
            continue

        c_tokens = 0
        c_model_calls = 0
        c_tool_calls = 0
        c_user_turns = 0
        c_completed_turns = 0
        c_files = set()
        c_workstreams = set()
        c_models = set()
        first_dt = None
        last_dt = None
        first_user_text = ""

        try:
            with open(tf, "r", encoding="utf-8", errors="ignore") as f:
                for line in f:
                    try:
                        obj = json.loads(line)
                    except Exception:
                        continue
                    dt = parse_iso_to_local(obj.get("created_at"))
                    if not dt or dt.strftime("%Y-%m-%d") != date_str:
                        continue

                    if first_dt is None or dt < first_dt:
                        first_dt = dt
                    if last_dt is None or dt > last_dt:
                        last_dt = dt

                    result["hourly_events"][dt.hour] += 1
                    stype = obj.get("type")

                    if stype == "USER_INPUT":
                        c_user_turns += 1
                        result["user_turns"] += 1
                        if not first_user_text and obj.get("content"):
                            first_user_text = clean_title(obj.get("content"))

                    in_t = obj.get("input_tokens") or 0
                    cache_t = obj.get("cache_read_tokens") or 0
                    out_t = obj.get("output_tokens") or 0
                    if in_t or cache_t or out_t:
                        # Antigravity reports non-cached input_tokens and cache_read_tokens separately
                        tot_t = in_t + cache_t + out_t
                        result["tokens"]["input"] += in_t
                        result["tokens"]["cached"] += cache_t
                        result["tokens"]["output"] += out_t
                        result["tokens"]["total"] += tot_t
                        result["hourly_tokens"][dt.hour] += tot_t
                        c_tokens += tot_t
                        c_model_calls += 1
                        result["model_calls"] += 1
                        mdl = obj.get("model") or "gemini-default"
                        result["models"][mdl] += 1
                        c_models.add(mdl)
                        # A planner response without tool_calls marks a completed turn reply
                        if stype == "PLANNER_RESPONSE" and not obj.get("tool_calls"):
                            c_completed_turns += 1
                            result["completed_turns"] += 1

                    for tc in obj.get("tool_calls") or []:
                        c_tool_calls += 1
                        result["tool_calls"] += 1
                        tname = tc.get("name") or ""
                        args = tc.get("arguments") or tc.get("args") or {}
                        if isinstance(args, str):
                            try:
                                args = json.loads(args)
                            except Exception:
                                args = {}
                        if not isinstance(args, dict):
                            args = {}
                        fpath = args.get("Path") or args.get("TargetFile") or args.get("path")
                        if tname in ("write_file", "write_to_file") and fpath:
                            # Ignore scratch/internal files if under brain
                            if "/.gemini/antigravity/brain/" not in fpath:
                                result["created_files"].add(fpath)
                                c_files.add(fpath)
                        elif tname in ("edit_file", "replace_file_content", "multi_replace_file_content") and fpath:
                            if "/.gemini/antigravity/brain/" not in fpath:
                                result["modified_files"].add(fpath)
                                c_files.add(fpath)
                        if fpath:
                            ws = extract_workstream_from_path(fpath)
                            if ws:
                                c_workstreams.add(ws)
                                wrec = result["workstreams"][ws]
                                wrec["tools"].add("Antigravity")
                                wrec["events"] += 1
                                if fpath in c_files:
                                    wrec["files"].add(fpath)
                                wrec["threads"].add(cid)
        except Exception:
            continue

        if c_tokens == 0 and c_user_turns == 0 and c_tool_calls == 0:
            continue

        meta = conv_meta.get(cid, {})
        is_sub = bool(meta.get("parent_id"))
        result["active_threads"] += 1
        if is_sub:
            result["subagent_threads"] += 1
        else:
            result["main_threads"] += 1

        title = meta.get("title") or first_user_text or "(Antigravity 对话)"
        if not c_workstreams and not is_sub:
            topic = title[:18] + ("…" if len(title) > 18 else "")
            c_workstreams.add(topic)
            wrec = result["workstreams"][topic]
            wrec["tools"].add("Antigravity")
            wrec["events"] += max(1, c_user_turns)
            wrec["threads"].add(cid)

        if not is_sub:
            result["tasks"].append({
                "id": cid,
                "tool": "Antigravity",
                "title": title,
                "tokens": c_tokens,
                "turns": max(c_user_turns, c_completed_turns),
                "completed_turns": max(c_completed_turns, c_user_turns),
                "tool_calls": c_tool_calls,
                "files_changed": len(c_files),
                "workstreams": sorted(c_workstreams),
                "models": sorted(c_models),
                "subagents": 0,
                "first_time": first_dt.strftime("%H:%M") if first_dt else "",
                "last_time": last_dt.strftime("%H:%M") if last_dt else "",
            })

    result["file_changes"] = sorted(result["created_files"] | result["modified_files"])
    return result


def collect_claude(date_str, start_ts, end_ts):
    root = os.path.expanduser("~/.claude")
    result = {
        "tool": "claude",
        "label": "Claude Code",
        "color": "#D97757",
        "detected": os.path.exists(root),
        "tokens": {"input": 0, "cached": 0, "output": 0, "reasoning": 0, "total": 0},
        "model_calls": 0,
        "tool_calls": 0,
        "user_turns": 0,
        "completed_turns": 0,
        "active_threads": 0,
        "main_threads": 0,
        "subagent_threads": 0,
        "file_changes": [],
        "created_files": set(),
        "modified_files": set(),
        "models": defaultdict(int),
        "hourly_events": [0] * 24,
        "hourly_tokens": [0] * 24,
        "workstreams": defaultdict(lambda: {"tools": set(), "events": 0, "files": set(), "threads": set()}),
        "tasks": [],
        "estimated_tokens": False,
    }
    if not result["detected"]:
        return result

    proj_dir = os.path.join(root, "projects")
    if not os.path.isdir(proj_dir):
        return result

    # Group Claude subagents under their parent session ID
    subagent_rollup = defaultdict(lambda: {"count": 0, "tokens": 0, "tool_calls": 0, "files": 0})
    for fp in glob.glob(os.path.join(proj_dir, "**", "*.jsonl"), recursive=True):
        try:
            if os.path.getmtime(fp) < start_ts:
                continue
        except OSError:
            continue

        is_sub = "/subagents/" in fp
        sid = os.path.splitext(os.path.basename(fp))[0]
        seen_msg_usage = {}  # msg_id -> (in, cache, out, dt, model)
        c_tool_calls = 0
        c_user_turns = 0
        c_completed_turns = 0
        c_files = set()
        c_workstreams = set()
        c_models = set()
        first_dt = None
        last_dt = None
        first_user_text = ""
        cwd = ""

        try:
            with open(fp, "r", encoding="utf-8", errors="ignore") as f:
                for line in f:
                    try:
                        obj = json.loads(line)
                    except Exception:
                        continue
                    dt = parse_iso_to_local(obj.get("timestamp"))
                    if not dt or dt.strftime("%Y-%m-%d") != date_str:
                        continue

                    if first_dt is None or dt < first_dt:
                        first_dt = dt
                    if last_dt is None or dt > last_dt:
                        last_dt = dt
                    if obj.get("cwd") and not cwd:
                        cwd = obj.get("cwd")

                    result["hourly_events"][dt.hour] += 1
                    otype = obj.get("type")
                    msg = obj.get("message") if isinstance(obj.get("message"), dict) else None

                    if otype == "user" and not obj.get("isMeta"):
                        content = msg.get("content") if msg else obj.get("content")
                        # Ignore pure tool_result user frames
                        if isinstance(content, str) and content.strip():
                            c_user_turns += 1
                            result["user_turns"] += 1
                            if not first_user_text:
                                first_user_text = clean_title(content)
                        elif isinstance(content, list):
                            text_parts = [x.get("text", "") for x in content if isinstance(x, dict) and x.get("type") == "text"]
                            if text_parts and not any(isinstance(x, dict) and x.get("type") == "tool_result" for x in content):
                                c_user_turns += 1
                                result["user_turns"] += 1
                                if not first_user_text:
                                    first_user_text = clean_title(" ".join(text_parts))

                    if msg and msg.get("role") == "assistant":
                        mid = msg.get("id") or obj.get("requestId") or obj.get("uuid")
                        usage = msg.get("usage")
                        mdl = msg.get("model") or "claude-default"
                        if isinstance(usage, dict) and mid:
                            in_t = usage.get("input_tokens", 0) or 0
                            cache_t = (usage.get("cache_read_input_tokens", 0) or 0) + (usage.get("cache_creation_input_tokens", 0) or 0)
                            out_t = usage.get("output_tokens", 0) or 0
                            prev = seen_msg_usage.get(mid)
                            if not prev or (in_t + cache_t + out_t) >= (prev[0] + prev[1] + prev[2]):
                                seen_msg_usage[mid] = (in_t, cache_t, out_t, dt, mdl)

                        content = msg.get("content")
                        has_tool = False
                        if isinstance(content, list):
                            for blk in content:
                                if isinstance(blk, dict) and blk.get("type") == "tool_use":
                                    has_tool = True
                                    c_tool_calls += 1
                                    result["tool_calls"] += 1
                                    tname = blk.get("name") or ""
                                    inp = blk.get("input") if isinstance(blk.get("input"), dict) else {}
                                    fpath = inp.get("file_path") or inp.get("path")
                                    if tname == "Write" and fpath:
                                        result["created_files"].add(fpath)
                                        c_files.add(fpath)
                                    elif tname in ("Edit", "MultiEdit", "NotebookEdit") and fpath:
                                        result["modified_files"].add(fpath)
                                        c_files.add(fpath)
                                    if fpath:
                                        ws = extract_workstream_from_path(fpath)
                                        if ws:
                                            c_workstreams.add(ws)
                                            wrec = result["workstreams"][ws]
                                            wrec["tools"].add("Claude Code")
                                            wrec["events"] += 1
                                            if fpath in c_files:
                                                wrec["files"].add(fpath)
                                            wrec["threads"].add(sid)
                        if not has_tool and msg.get("stop_reason") == "end_turn":
                            c_completed_turns += 1
                            result["completed_turns"] += 1
        except Exception:
            continue

        c_tokens = 0
        for in_t, cache_t, out_t, dt, mdl in seen_msg_usage.values():
            tot_t = in_t + cache_t + out_t
            result["tokens"]["input"] += in_t
            result["tokens"]["cached"] += cache_t
            result["tokens"]["output"] += out_t
            result["tokens"]["total"] += tot_t
            result["hourly_tokens"][dt.hour] += tot_t
            result["model_calls"] += 1
            result["models"][mdl] += 1
            c_models.add(mdl)
            c_tokens += tot_t

        if c_tokens == 0 and c_user_turns == 0 and c_tool_calls == 0:
            continue

        result["active_threads"] += 1
        if is_sub:
            result["subagent_threads"] += 1
            # Extract parent session folder name: .../<parent_sid>/subagents/agent-xxx.jsonl
            parent_sid = os.path.basename(os.path.dirname(os.path.dirname(fp)))
            subagent_rollup[parent_sid]["count"] += 1
            subagent_rollup[parent_sid]["tokens"] += c_tokens
            subagent_rollup[parent_sid]["tool_calls"] += c_tool_calls
            subagent_rollup[parent_sid]["files"] += len(c_files)
        else:
            result["main_threads"] += 1

        title = first_user_text or "(Claude Code 会话)"
        if not c_workstreams and not is_sub:
            ws = extract_workstream_from_path(cwd) or (title[:18] + ("…" if len(title) > 18 else ""))
            c_workstreams.add(ws)
            wrec = result["workstreams"][ws]
            wrec["tools"].add("Claude Code")
            wrec["events"] += max(1, c_user_turns)
            wrec["threads"].add(sid)

        if not is_sub:
            result["tasks"].append({
                "id": sid,
                "tool": "Claude Code",
                "title": title,
                "tokens": c_tokens,
                "turns": max(c_user_turns, c_completed_turns),
                "completed_turns": max(c_completed_turns, c_user_turns),
                "tool_calls": c_tool_calls,
                "files_changed": len(c_files),
                "workstreams": sorted(c_workstreams),
                "models": sorted(c_models),
                "subagents": 0,
                "first_time": first_dt.strftime("%H:%M") if first_dt else "",
                "last_time": last_dt.strftime("%H:%M") if last_dt else "",
            })

    for task in result["tasks"]:
        ru = subagent_rollup.get(task["id"])
        if ru:
            task["subagents"] += ru["count"]
            task["tokens"] += ru["tokens"]
            task["tool_calls"] += ru["tool_calls"]
            task["files_changed"] += ru["files"]

    result["file_changes"] = sorted(result["created_files"] | result["modified_files"])
    return result


def discover_active_dates():
    """Quickly discover dates with local AI activity across Codex, Antigravity, and Claude."""
    dates = set()
    today_str = datetime.now(LOCAL_TZ).strftime("%Y-%m-%d")
    dates.add(today_str)

    # Codex threads
    con = open_sqlite_ro(os.path.expanduser("~/.codex/state_5.sqlite"))
    if con:
        try:
            for (uat,) in con.execute("SELECT updated_at FROM threads WHERE updated_at > 0"):
                dates.add(datetime.fromtimestamp(uat, LOCAL_TZ).strftime("%Y-%m-%d"))
        except Exception:
            pass
        finally:
            con.close()

    # Codex rollout directories
    for fp in glob.glob(os.path.expanduser("~/.codex/sessions/*/*/*")):
        parts = fp.rstrip("/").split("/")
        if len(parts) >= 3 and re.match(r"20\d{2}$", parts[-3]):
            dates.add(f"{parts[-3]}-{parts[-2]}-{parts[-1]}")

    # Antigravity summaries
    con_ag = open_sqlite_ro(os.path.expanduser("~/.gemini/antigravity/conversation_summaries.db"))
    if con_ag:
        try:
            for (lmt,) in con_ag.execute("SELECT last_modified_time FROM conversation_summaries"):
                dt = parse_iso_to_local(lmt)
                if dt:
                    dates.add(dt.strftime("%Y-%m-%d"))
        except Exception:
            pass
        finally:
            con_ag.close()

    # Claude projects mtime
    for fp in glob.glob(os.path.expanduser("~/.claude/projects/**/*.jsonl"), recursive=True):
        try:
            dates.add(datetime.fromtimestamp(os.path.getmtime(fp), LOCAL_TZ).strftime("%Y-%m-%d"))
        except OSError:
            pass

    return sorted(dates, reverse=True)


def get_status_badge(score, max_score):
    ratio = (score / max_score) if max_score > 0 else 0
    if ratio == 0:
        return {"text": "今日未开工 · 蓄力中", "tone": "neutral"}
    if ratio < 0.25:
        return {"text": "轻松摸鱼 · 随时可聊", "tone": "calm"}
    if ratio < 0.45:
        return {"text": "节奏舒适 · 有条不紊", "tone": "steady"}
    if ratio < 0.65:
        return {"text": "稳步推进 · 小忙勿扰", "tone": "warm"}
    if ratio < 0.85:
        return {"text": "正常繁忙 · 别催", "tone": "busy"}
    if ratio < 0.98:
        return {"text": "火力全开 · 极速狂飙", "tone": "hot"}
    return {"text": "拉满爆表 · 请投喂咖啡", "tone": "max"}


def format_date_pill(date_str, today_str):
    dt = datetime.strptime(date_str, "%Y-%m-%d")
    today_dt = datetime.strptime(today_str, "%Y-%m-%d")
    diff = (today_dt - dt).days
    mmdd = dt.strftime("%m-%d")
    if diff == 0:
        return f"今天 {mmdd}"
    if diff == 1:
        return f"昨天 {mmdd}"
    if diff == 2:
        return f"前天 {mmdd}"
    weekdays = ["周一", "周二", "周三", "周四", "周五", "周六", "周日"]
    if 0 < diff < 7:
        return f"{weekdays[dt.weekday()]} {mmdd}"
    return mmdd


def format_tokens_cn(tokens):
    if tokens >= 1e8:
        return f"{tokens / 1e8:.2f} 亿"
    if tokens >= 1e4:
        return f"{tokens / 1e4:.1f} 万"
    return f"{tokens:,}"


def build_daily_report(date_str, data_dir=None, include_recent=True):
    cfg = load_config(data_dir)
    _, _, start_ts, end_ts = day_bounds(date_str)
    today_str = datetime.now(LOCAL_TZ).strftime("%Y-%m-%d")

    collectors = [
        collect_codex(date_str, start_ts, end_ts),
        collect_antigravity(date_str, start_ts, end_ts),
        collect_claude(date_str, start_ts, end_ts),
    ]

    # Merge cross-tool aggregates
    total_tokens = {"input": 0, "cached": 0, "output": 0, "reasoning": 0, "total": 0}
    total_model_calls = 0
    total_tool_calls = 0
    total_user_turns = 0
    total_completed_turns = 0
    total_active_threads = 0
    total_main_threads = 0
    total_subagent_threads = 0
    all_created_files = set()
    all_modified_files = set()
    hourly_events = [0] * 24
    hourly_tokens = [0] * 24
    hourly_by_tool = {}
    all_models = defaultdict(int)
    merged_workstreams = defaultdict(lambda: {"name": "", "tools": set(), "events": 0, "files": set(), "threads": set()})
    all_tasks = []
    tools_summary = []

    for c in collectors:
        for k in total_tokens:
            total_tokens[k] += c["tokens"][k]
        total_model_calls += c["model_calls"]
        total_tool_calls += c["tool_calls"]
        total_user_turns += c["user_turns"]
        total_completed_turns += c["completed_turns"]
        total_active_threads += c["active_threads"]
        total_main_threads += c["main_threads"]
        total_subagent_threads += c["subagent_threads"]
        all_created_files |= c["created_files"]
        all_modified_files |= c["modified_files"]

        for h in range(24):
            hourly_events[h] += c["hourly_events"][h]
            hourly_tokens[h] += c["hourly_tokens"][h]
        hourly_by_tool[c["tool"]] = {
            "label": c["label"],
            "color": c["color"],
            "events": c["hourly_events"],
            "tokens": c["hourly_tokens"],
        }

        for mdl, cnt in c["models"].items():
            all_models[mdl] += cnt

        for ws_name, wrec in c["workstreams"].items():
            mw = merged_workstreams[ws_name]
            mw["name"] = ws_name
            mw["tools"] |= wrec["tools"]
            mw["events"] += wrec["events"]
            mw["files"] |= wrec["files"]
            mw["threads"] |= wrec["threads"]

        all_tasks.extend(c["tasks"])

        tools_summary.append({
            "id": c["tool"],
            "label": c["label"],
            "color": c["color"],
            "detected": c["detected"],
            "active": c["active_threads"] > 0 or c["tokens"]["total"] > 0,
            "tokens": c["tokens"],
            "model_calls": c["model_calls"],
            "tool_calls": c["tool_calls"],
            "user_turns": c["user_turns"],
            "completed_turns": c["completed_turns"],
            "active_threads": c["active_threads"],
            "main_threads": c["main_threads"],
            "subagent_threads": c["subagent_threads"],
            "files_created": len(c["created_files"]),
            "files_modified": len(c["modified_files"] - c["created_files"]),
            "models": sorted(c["models"].items(), key=lambda x: -x[1]),
            "estimated_tokens": c["estimated_tokens"],
        })

    # Compute distinct created vs modified files (if created & later modified today, count as created)
    pure_modified = all_modified_files - all_created_files
    created_cnt = len(all_created_files)
    modified_cnt = len(pure_modified)
    changes_cnt = created_cnt + modified_cnt

    # Deliverables: completed turns across AIs + newly created files/artifacts
    deliverables_cnt = total_completed_turns + created_cnt
    # Interactions: model calls + tool calls + user turns
    interactions_cnt = total_model_calls + total_tool_calls

    tokens_yi = round(total_tokens["total"] / 1e8, 2)

    raw_values = {
        "parallel": total_active_threads,
        "workstreams": len(merged_workstreams),
        "deliverables": deliverables_cnt,
        "changes": changes_cnt,
        "tokens": tokens_yi,
        "interactions": interactions_cnt,
    }

    # Six-dimension weighted scoring
    dims_out = []
    total_score = 0.0
    max_score = 0.0
    for key in DIM_ORDER:
        dcfg = cfg["dimensions"][key]
        val = raw_values[key]
        ref = float(dcfg["ref"]) if dcfg["ref"] else 1.0
        weight = float(dcfg["weight"])
        ratio = min(1.0, (val / ref) if ref > 0 else 0.0)
        score = round(ratio * weight, 1)
        total_score += score
        max_score += weight

        if key == "tokens":
            val_display = f"{val:.2f}"
            ref_display = f"{ref:g}"
        else:
            val_display = str(int(val))
            ref_display = f"{int(ref)}" if ref == int(ref) else f"{ref:g}"

        dims_out.append({
            "key": key,
            "label": dcfg["label"],
            "unit": dcfg["unit"],
            "color": dcfg["color"],
            "value": val,
            "valueDisplay": val_display,
            "ref": ref,
            "refDisplay": ref_display,
            "weight": weight,
            "ratio": round(ratio, 4),
            "score": score,
            "scoreDisplay": f"{int(score)}" if score == int(score) else f"{score:.1f}",
        })

    total_score_rounded = int(round(total_score))
    max_score_rounded = int(round(max_score))
    badge = get_status_badge(total_score_rounded, max_score_rounded)

    # Active AI tools share summary
    active_tools = [t for t in tools_summary if t["active"]]
    tool_shares = []
    if total_tokens["total"] > 0:
        for t in sorted(active_tools, key=lambda x: -x["tokens"]["total"]):
            pct = round(t["tokens"]["total"] / total_tokens["total"] * 100)
            if pct > 0:
                tool_shares.append(f"{t['label']} {pct}%")

    # Hero headline parts (matching screenshot cadence!)
    day_word = "今天" if date_str == today_str else f"{date_str[5:]} 当天"
    hero = {
        "dayWord": day_word,
        "parallel": total_active_threads,
        "workstreams": len(merged_workstreams),
        "changes": changes_cnt,
        "created": created_cnt,
        "modified": modified_cnt,
        "mainThreads": total_main_threads,
        "subagents": total_subagent_threads,
        "tokensText": format_tokens_cn(total_tokens["total"]),
        "toolSharesText": " · ".join(tool_shares) if tool_shares else "暂无活跃记录",
        "headlineText": (
            f"{day_word}同时挂着 {total_active_threads} 件事、横跨 {len(merged_workstreams)} 条战线，"
            f"{day_word}有 {changes_cnt} 项代码/文档变更（新建 {created_cnt} · 修改 {modified_cnt}）。"
        ),
        "subtitleText": (
            f"手上主线挂着 {total_main_threads} 件事"
            + (f"（含 {total_subagent_threads} 个子代理并发）" if total_subagent_threads > 0 else "")
            + f"；本机 AI {day_word}跑了 {format_tokens_cn(total_tokens['total'])} token"
            + (f"（{' · '.join(tool_shares)}）" if tool_shares else "")
            + "。"
        ),
        "footnoteText": (
            f"六维加权：每维先按满格参考值归一再乘权重（"
            + " · ".join(f"{d['label']} {int(d['weight'])}" for d in dims_out)
            + f"），六项相加上限 {max_score_rounded}。"
            + f"交互量含模型调用 {total_model_calls:,} 次、工具调用 {total_tool_calls:,} 次（用户提问 {total_user_turns:,} 轮）。"
            + f"交付含完成轮次 {total_completed_turns:,} 次与新建产出 {created_cnt:,} 个。自造指标，参考值可调。"
        ),
    }

    # Sort workstreams & tasks
    ws_list = sorted(
        [
            {
                "name": w["name"],
                "tools": sorted(w["tools"]),
                "events": w["events"],
                "filesCount": len(w["files"]),
                "files": sorted(os.path.basename(f) for f in list(w["files"])[:8]),
                "threadsCount": len(w["threads"]),
            }
            for w in merged_workstreams.values()
        ],
        key=lambda x: (-x["filesCount"], -x["events"], x["name"]),
    )

    all_tasks.sort(key=lambda x: (-x["tokens"], -x["tool_calls"], x["title"]))

    changed_files_list = [
        {
            "path": fp,
            "name": os.path.basename(fp),
            "workstream": extract_workstream_from_path(fp) or "",
            "kind": "create" if fp in all_created_files else "update",
        }
        for fp in sorted(all_created_files | all_modified_files)
    ]

    recent_dates = []
    all_dates = []
    if include_recent:
        all_dates = discover_active_dates()
        if date_str not in all_dates:
            all_dates = sorted(set(all_dates) | {date_str}, reverse=True)
        for ds in all_dates[:8]:
            recent_dates.append({
                "date": ds,
                "label": format_date_pill(ds, today_str),
                "isToday": ds == today_str,
            })

    note = load_note(data_dir, date_str)

    return {
        "date": date_str,
        "today": today_str,
        "generatedAt": datetime.now(LOCAL_TZ).strftime("%Y-%m-%d %H:%M:%S"),
        "config": cfg,
        "score": total_score_rounded,
        "maxScore": max_score_rounded,
        "badge": badge,
        "hero": hero,
        "dimensions": dims_out,
        "totals": {
            "tokens": total_tokens,
            "model_calls": total_model_calls,
            "tool_calls": total_tool_calls,
            "user_turns": total_user_turns,
            "completed_turns": total_completed_turns,
            "active_threads": total_active_threads,
            "main_threads": total_main_threads,
            "subagent_threads": total_subagent_threads,
            "files_created": created_cnt,
            "files_modified": modified_cnt,
            "files_changed": changes_cnt,
        },
        "tools": tools_summary,
        "models": sorted(all_models.items(), key=lambda x: -x[1]),
        "hourly": {
            "events": hourly_events,
            "tokens": hourly_tokens,
            "byTool": hourly_by_tool,
        },
        "workstreams": ws_list,
        "tasks": all_tasks,
        "changedFiles": changed_files_list,
        "recentDates": recent_dates,
        "activeDates": all_dates,
        "note": note,
    }


def main():
    parser = argparse.ArgumentParser(description="Collect daily local AI work metrics.")
    parser.add_argument("--date", default=datetime.now(LOCAL_TZ).strftime("%Y-%m-%d"), help="YYYY-MM-DD")
    parser.add_argument("--data-dir", default="", help="Plugin persistent data dir")
    parser.add_argument("--list-dates", action="store_true", help="List available active dates")
    parser.add_argument("--trend", type=int, default=0, help="Return N recent active days trend")
    args = parser.parse_args()

    if args.list_dates:
        today_str = datetime.now(LOCAL_TZ).strftime("%Y-%m-%d")
        dates = discover_active_dates()
        out = [{"date": d, "label": format_date_pill(d, today_str), "isToday": d == today_str} for d in dates]
        print(json.dumps({"dates": out}, ensure_ascii=False))
        return

    if args.trend > 0:
        dates = discover_active_dates()[: args.trend]
        items = []
        for d in reversed(dates):
            rep = build_daily_report(d, data_dir=args.data_dir, include_recent=False)
            items.append({
                "date": d,
                "label": format_date_pill(d, rep["today"]),
                "score": rep["score"],
                "maxScore": rep["maxScore"],
                "badge": rep["badge"],
                "tokens": rep["totals"]["tokens"]["total"],
                "tokensText": format_tokens_cn(rep["totals"]["tokens"]["total"]),
                "parallel": rep["totals"]["active_threads"],
                "workstreams": len(rep["workstreams"]),
                "changes": rep["totals"]["files_changed"],
                "interactions": rep["totals"]["model_calls"] + rep["totals"]["tool_calls"],
                "byToolTokens": {t["id"]: t["tokens"]["total"] for t in rep["tools"]},
            })
        print(json.dumps({"trend": items}, ensure_ascii=False))
        return

    report = build_daily_report(args.date, data_dir=args.data_dir, include_recent=True)
    print(json.dumps(report, ensure_ascii=False))


if __name__ == "__main__":
    main()
