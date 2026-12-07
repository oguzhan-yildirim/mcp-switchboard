# Security Policy

## Supported Versions

Security fixes are applied to the latest released minor version of **MCP Switchboard**:

| Version | Supported |
| :--- | :---: |
| `1.0.0` (latest) | ✅ |

## Security Posture

- **Strict file permissions (`0600`):** Stored profile libraries containing MCP environment variables are written with owner-only permissions.
- **Atomic writes & automatic rollback backups:** Every apply operation backs up the target config first and supports deterministic rollback.
- **Host configuration guards:** Non-destructive updates preserve unrelated keys and enforce strict safety boundaries around agent host config files.

## Reporting a Vulnerability

Please **do not** report security vulnerabilities through public GitHub issues.

Instead, report them privately via GitHub Security Advisories:

- https://github.com/oguzhan-yildirim/mcp-switchboard/security/advisories/new

Please include:
- A clear description of the vulnerability and potential impact.
- Minimal reproduction steps or a proof-of-concept fixture.
- Your Node.js version and host client (Claude Code, Antigravity, Cursor, Codex, or CLI).

You can expect an acknowledgement within **72 hours** and a coordinated fix + advisory once verified.
