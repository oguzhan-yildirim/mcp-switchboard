# Changelog

All notable changes to **MCP Switchboard** are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [1.0.0] - 2026-12-05

### Added
- **Multi-Agent MCP Server Library (`0600`):** Safely store and toggle MCP server definitions without losing credentials or configuration arguments when disabling a server.
- **One-Click Profiles & Token Budgeting:** Switch between task-focused profiles (e.g. coding, docs, minimal) with upfront token-delta estimates.
- **Dry-Run Diffs & Atomic Rollback Backups:** Preview exact config changes before writing, with automatic timestamped backups for instant rollback.
- **Cross-Agent Sync:** Non-destructive sync across Antigravity, Claude Code JSON, Cursor, and Codex TOML configurations, with strict protection guards for `~/.gemini/config/config.json`.
