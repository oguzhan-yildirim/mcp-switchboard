# Changelog

All notable changes to **MCP Switchboard** are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [1.1.1] - 2027-01-01

### Fixed
- **Official MCP Registry npm verification:** Added `"mcpName": "io.github.oguzhan-yildirim/mcp-switchboard"` to `package.json` so `mcp-publisher publish` passes npm package ownership validation on `https://registry.modelcontextprotocol.io`.

## [1.1.0] - 2027-01-01

### Added
- **Rovo CLI profile & sync target (`rovo`)** by [@sraizada42](https://github.com/sraizada42) ([#10](https://github.com/oguzhan-yildirim/mcp-switchboard/pull/10)): Discovers, previews, applies, backs up, and syncs MCP servers in `~/.rovo/mcp.json`, preserving explicit `transport` fields and normalizing `httpUrl` to `url`.

### Changed
- **Dependencies**: Updated `@modelcontextprotocol/ext-apps` (`2.2.0`), `@modelcontextprotocol/sdk` (`1.32.3`), `esbuild` (`0.28.2`), `lucide-react` (`0.577.0`), and TypeScript types ([#11](https://github.com/oguzhan-yildirim/mcp-switchboard/pull/11)).

## [1.0.1] - 2026-12-20

### Added
- **Official MCP Registry manifest (`server.json`):** Added and validated against `https://registry.modelcontextprotocol.io` (`mcp-publisher validate`) and bundled in npm tarballs.

### Changed & Hardened
- **Strict default-deny gating for internal `app_*` UI bridge tools:** Enabled the 8 `app_*` UI bridge tools (`app_get_state`, `app_refresh_inventory`, `app_save_profile`, `app_delete_profile`, `app_preview_apply`, `app_apply_profile`, `app_add_server`, `app_rollback_backup`) only when the client advertises MCP Apps UI support (`io.modelcontextprotocol/ui`), matches a known MCP App host (`antigravity` or `mcp-switchboard`), or sets `MCP_SWITCHBOARD_FORCE_APP_TOOLS=1`. Headless and terminal MCP clients now see only the 5 public tools — hiding mutating UI bridge tools and cutting per-turn tool schema token overhead.
- **Polished MCP Tool Definitions (TDQS):** Added crisp titles, non-overlapping disambiguated descriptions, complete Zod parameter descriptions (formats, defaults, constraints), and accurate MCP `annotations` (`readOnlyHint`, `destructiveHint`, `idempotentHint`, `openWorldHint`) across all 5 public tools and 8 `app_*` UI bridge tools.

## [1.0.0] - 2026-12-05

### Added
- **Multi-Agent MCP Server Library (`0600`):** Safely store and toggle MCP server definitions without losing credentials or configuration arguments when disabling a server.
- **One-Click Profiles & Token Budgeting:** Switch between task-focused profiles (e.g. coding, docs, minimal) with upfront token-delta estimates.
- **Dry-Run Diffs & Atomic Rollback Backups:** Preview exact config changes before writing, with automatic timestamped backups for instant rollback.
- **Cross-Agent Sync:** Non-destructive sync across Antigravity, Claude Code JSON, Cursor, and Codex TOML configurations, with strict protection guards for `~/.gemini/config/config.json`.
