---
name: mcp-switchboard
description: >-
  Manage MCP server profiles, toggle MCP servers without losing configurations,
  estimate context-token overhead, preview dry-run diffs, apply atomically with
  automatic rollback backups, and sync MCP servers across Antigravity, Claude Code,
  Cursor, Codex, and Rovo CLI. Use whenever the user wants to inspect, switch, profile, trim,
  back up, roll back, or synchronize MCP servers across AI coding agents.
---

# MCP Switchboard

Use the `mcp-switchboard` MCP tools to help users manage their MCP server configurations cleanly across **Antigravity** (`~/.gemini/config/mcp_config.json`), **Claude Code** (`~/.claude.json`), **Cursor** (`~/.cursor/mcp.json`), **Codex** (`~/.codex/config.toml`), and **Rovo CLI** (`~/.rovo/mcp.json`).

## Available MCP Tools

1. **`open_mcp_switchboard`** — Launches the interactive MCP Switchboard UI (side pane / sidebar / inline) showing profiles, live toggle matrix, secret-masked env badges, cross-agent sync grid, and rollback backups. Call this when the user asks to open or visually manage their MCP servers.
2. **`list_mcp_profiles`** — Lists all profiles (starter templates + custom profiles), discovered library servers (with secrets safely masked), active servers per agent, and estimated context-token overhead.
3. **`preview_profile_switch`** — Runs a dry-run diff preview for switching to a profile or custom server set across chosen target agents, reporting exact `+ added`, `- disabled`, `~ updated`, `= unchanged` changes and token-overhead delta without modifying disk.
4. **`apply_mcp_profile`** — Atomically applies a profile or custom server selection to target agent configs after creating a timestamped rollback backup. Supports `dryRun: true` as well.
5. **`sync_mcp_across_agents`** — Synchronizes MCP servers across Antigravity, Claude Code, Cursor, Codex, and Rovo CLI (by mirroring a source agent, computing the union, or applying an explicit server list), with optional `dryRun` preview and automatic rollback backup.

## Recommended Workflow & Guardrails

1. **Always preview before mutating**: Call `preview_profile_switch` (or `sync_mcp_across_agents` with `dryRun: true`) first so the user can see exact `+ added` / `- disabled` / `~ updated` changes and context-token savings before any config file is written.
2. **Non-destructive library**: Remind the user that disabling a server in a profile never deletes its command, arguments, or env configuration — Switchboard preserves every server in its local `0600` Server Library (`library.json`).
3. **Never expose secrets**: Switchboard automatically masks secret env values (e.g., `API_KEY=••••1234`) in all tool outputs while preserving real values locally on disk.
4. **Safe writes only**: Switchboard only manages `~/.gemini/config/mcp_config.json` for Antigravity (never touching `~/.gemini/config/config.json`), preserves all unrelated keys in `~/.claude.json`, preserves unrelated TOML sections in `~/.codex/config.toml`, and creates a timestamped rollback backup before every write.
5. **Reversible**: If a user wants to undo a switch, they can restore any previous snapshot from the **Backups** tab in the UI or via `mcp-switchboard backups`.
