import fs from "node:fs";
import path from "node:path";
import { McpServer, type RegisteredTool } from "@modelcontextprotocol/sdk/server/mcp.js";
import { getUiCapability } from "@modelcontextprotocol/ext-apps/server";
import { z } from "zod";
import {
  AGENT_LABELS,
  ALL_AGENTS,
  type AgentId,
  type ApplyPreviewResult,
  type SwitchboardStatePayload,
} from "../shared/types.js";
import { McpInventory } from "./inventory.js";
import { ProfilesEngine } from "./profiles.js";
import { formatMaskedEnvBadge } from "./secrets.js";

export const VERSION = "1.0.1";
export const APP_URI = "ui://mcp-switchboard/app.html";
export const APP_MIME_TYPE = "text/html;profile=mcp-app";

/** Known MCP App UI hosts whose client name may predate explicit extension capability advertisement. */
const UI_CLIENTS = /\b(?:antigravity|mcp-switchboard)\b/i;

export const PUBLIC_TOOLS = [
  "open_mcp_switchboard",
  "list_mcp_profiles",
  "preview_profile_switch",
  "apply_mcp_profile",
  "sync_mcp_across_agents",
] as const;

export const APP_TOOLS = [
  "app_get_state",
  "app_refresh_inventory",
  "app_save_profile",
  "app_delete_profile",
  "app_preview_apply",
  "app_apply_profile",
  "app_add_server",
  "app_rollback_backup",
] as const;

const PANE_META: Record<string, unknown> = {
  ui: { resourceUri: APP_URI },
  "com.google.antigravity/ui": {
    entrypoints: [
      { type: "aux_pane", title: "MCP Switchboard" },
      { type: "global", title: "MCP Switchboard" },
    ],
  },
};

const APP_ONLY_META: Record<string, unknown> = {
  ui: { visibility: ["app"] },
};

const AgentIdEnum = z.enum(ALL_AGENTS);
const ViewTabEnum = z.enum(["switchboard", "sync", "backups"]);
const TransportEnum = z.enum(["stdio", "http", "sse"]);
const ProfileIconEnum = z.enum(["zap", "layout", "database", "layers", "sliders"]);
const ServerTagEnum = z.enum([
  "minimal",
  "frontend",
  "backend",
  "data",
  "devops",
  "ai",
  "design",
  "docs",
  "utility",
]);

export interface CreateSwitchboardServerOptions {
  dataDir?: string;
  homeDir?: string;
  agentPaths?: Partial<Record<AgentId, string>>;
  appHtmlPath: string;
}

function loadAppHtml(appHtmlPath: string): string {
  const override = process.env.MCP_SWITCHBOARD_APP_HTML;
  const resolved = override ? path.resolve(override) : appHtmlPath;
  if (fs.existsSync(resolved)) {
    return fs.readFileSync(resolved, "utf8");
  }
  return `<!doctype html><html><body style="font-family:system-ui;padding:24px;"><h2>MCP Switchboard UI not built</h2><p>Run <code>npm run build</code> to generate <code>dist/app.html</code>.</p></body></html>`;
}

function formatTokenDelta(delta: number): string {
  if (delta === 0) return "0 tokens";
  const sign = delta > 0 ? "+" : "";
  return `${sign}${delta.toLocaleString()} est. tokens`;
}

export function formatStateMarkdown(state: SwitchboardStatePayload): string {
  const lines: string[] = [];
  lines.push("### MCP Switchboard Inventory");
  lines.push(
    `_${state.servers.length} server(s) in library (~${state.totalLibraryTokens.toLocaleString()} total est. tokens) · ${state.profiles.length} profile(s) · ${state.backups.length} backup snapshot(s)_`
  );
  lines.push("");

  lines.push("#### Agents");
  for (const agent of state.agents) {
    const status = agent.parseError
      ? `parse error: ${agent.parseError}`
      : !agent.exists
        ? "not configured yet"
        : `${agent.serverCount} active (~${agent.estimatedTokens.toLocaleString()} tokens)`;
    lines.push(`- **${agent.label}** (\`${agent.configPath}\`) — ${status}`);
  }

  lines.push("");
  lines.push("#### Profiles");
  for (const p of state.profiles) {
    const activeBadge = state.activeProfileId === p.id ? " **[ACTIVE]**" : "";
    const tok = p.enabledServers.reduce((sum, id) => {
      const s = state.servers.find((srv) => srv.id === id);
      return sum + (s?.estimatedTokens ?? 0);
    }, 0);
    lines.push(
      `- **${p.name}** (\`${p.id}\`)${activeBadge} — ${p.enabledServers.length} server(s), ~${tok.toLocaleString()} tokens · targets: ${p.targetAgents.join(", ")}`
    );
  }

  if (state.servers.length > 0) {
    lines.push("");
    lines.push("#### Server Library (Secrets Masked)");
    for (const s of state.servers.slice(0, 25)) {
      const activeText = s.activeIn.length > 0 ? `active: ${s.activeIn.join(", ")}` : "inactive";
      const envPreview =
        s.env.length > 0
          ? ` · env: ${s.env.map((e) => `\`${formatMaskedEnvBadge(e)}\``).join(", ")}`
          : "";
      lines.push(
        `- **${s.id}** (\`${s.transport}\`, ~${s.estimatedTokens.toLocaleString()} tok, ${activeText})${envPreview}`
      );
    }
  }

  return lines.join("\n");
}

export function formatPreviewMarkdown(preview: ApplyPreviewResult): string {
  const lines: string[] = [];
  lines.push(`### Dry-Run Diff Preview: ${preview.profileName}`);
  lines.push(
    `Summary: **+${preview.totalAdded} added**, **-${preview.totalDisabled} disabled**, **~${preview.totalUpdated} updated**, **=${preview.totalUnchanged} unchanged** · Net context delta: **${formatTokenDelta(preview.totalTokenDelta)}**`
  );
  lines.push("");

  if (preview.missingFromLibrary.length > 0) {
    lines.push(
      `> Warning: Not found in Switchboard Library: ${preview.missingFromLibrary.map((s) => `\`${s}\``).join(", ")}`
    );
    lines.push("");
  }

  for (const agentDiff of preview.agents) {
    lines.push(
      `#### ${agentDiff.label} (\`${agentDiff.configPath}\`) — ${agentDiff.beforeCount} → ${agentDiff.afterCount} server(s) (${formatTokenDelta(agentDiff.tokenDelta)})`
    );
    if (agentDiff.entries.length === 0) {
      lines.push("- _(empty)_");
    } else {
      for (const entry of agentDiff.entries) {
        const prefix =
          entry.action === "added"
            ? "+"
            : entry.action === "disabled"
              ? "-"
              : entry.action === "updated"
                ? "~"
                : "=";
        const tokText =
          entry.tokenDelta !== 0 ? ` (${formatTokenDelta(entry.tokenDelta)})` : "";
        const detail =
          entry.changes && entry.changes.length > 0 ? ` — ${entry.changes.join("; ")}` : "";
        lines.push(`- \`${prefix}\` **${entry.serverId}** [${entry.action}]${tokText}${detail}`);
      }
    }
    lines.push("");
  }

  return lines.join("\n").trim();
}

export function createSwitchboardServer(options: CreateSwitchboardServerOptions): {
  server: McpServer;
  inventory: McpInventory;
  profiles: ProfilesEngine;
} {
  const inventory = new McpInventory({
    dataDir: options.dataDir,
    homeDir: options.homeDir,
    agentPaths: options.agentPaths,
  });
  const profiles = new ProfilesEngine(inventory);

  const server = new McpServer(
    {
      name: "mcp-switchboard",
      version: VERSION,
    },
    {
      capabilities: {
        resources: {},
        tools: {},
      },
    }
  );

  const appTools: RegisteredTool[] = [];

  // App-only Switchboard UI bridge tools (including mutating app_delete_profile,
  // app_apply_profile, and app_rollback_backup) are default-deny: enabled only when
  // the client advertises MCP Apps UI support (io.modelcontextprotocol/ui), matches
  // a known MCP App host (Antigravity / mcp-switchboard), or sets
  // MCP_SWITCHBOARD_FORCE_APP_TOOLS=1. Headless and terminal MCP clients (Claude Code,
  // Codex, Cursor, Windsurf, Cline, Glama, etc.) receive only the 5 public tools —
  // hiding mutating UI bridge tools and cutting per-turn tool schema token overhead.
  server.server.oninitialized = () => {
    if (process.env.MCP_SWITCHBOARD_FORCE_APP_TOOLS === "1") return;
    const caps = server.server.getClientCapabilities();
    if (getUiCapability(caps)) return;
    const name = server.server.getClientVersion()?.name ?? "";
    if (UI_CLIENTS.test(name)) return;
    for (const t of appTools) t.disable();
  };

  const appTool = ((...args: unknown[]) => {
    const t = (server.registerTool as (...a: unknown[]) => RegisteredTool)(...args);
    appTools.push(t);
    return t;
  }) as typeof server.registerTool;

  // Register interactive MCP App UI resource
  server.registerResource(
    "mcp-switchboard-ui",
    APP_URI,
    {
      title: "MCP Switchboard UI",
      description:
        "Interactive MCP server profile switcher, context-token budgeter, dry-run diff previewer, cross-agent sync grid, and rollback console",
      mimeType: APP_MIME_TYPE,
      _meta: {
        ui: {
          prefersBorder: false,
        },
      },
    } as Record<string, unknown>,
    async () => ({
      contents: [
        {
          uri: APP_URI,
          mimeType: APP_MIME_TYPE,
          text: loadAppHtml(options.appHtmlPath),
          _meta: {
            ui: {
              prefersBorder: false,
            },
          },
        },
      ],
    })
  );

  // =========================================================================
  // MODEL TOOLS (visible to LLM + interactive host entrypoints)
  // =========================================================================

  // 1. Primary Pane / Sidebar / Inline Entrypoint Tool (works with `{}`)
  server.registerTool(
    "open_mcp_switchboard",
    {
      title: "Open MCP Switchboard UI",
      description:
        "Open the interactive MCP Switchboard UI panel for visual profile switching, context-token budgeting, server toggling, cross-agent sync, and one-click backup rollback, while returning a masked inventory summary. Use when the user wants to open or visually inspect the Switchboard UI; use list_mcp_profiles for headless inventory queries, preview_profile_switch for dry-run diffs, apply_mcp_profile to write a profile, or sync_mcp_across_agents to sync across agents.",
      inputSchema: {
        view: ViewTabEnum.optional().describe(
          "Initial UI tab to display: 'switchboard' (profiles & toggles, default), 'sync' (cross-agent sync grid), or 'backups' (rollback snapshots)."
        ),
      },
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      _meta: PANE_META,
    },
    async (args) => {
      const state = profiles.getState(args?.view ?? "switchboard");
      return {
        content: [{ type: "text", text: formatStateMarkdown(state) }],
        structuredContent: state as unknown as Record<string, unknown>,
      };
    }
  );

  // 2. List MCP profiles & discovered library inventory
  server.registerTool(
    "list_mcp_profiles",
    {
      title: "List MCP Profiles & Inventory",
      description:
        "Scan Antigravity, Claude Code, Cursor, Codex, and Rovo CLI MCP config files, index discovered servers into the local 0600 Server Library with all credentials masked, and list every saved profile with active status and estimated context-token weights. Call this first to discover valid profile IDs and library server IDs before preview_profile_switch, apply_mcp_profile, or sync_mcp_across_agents; use open_mcp_switchboard instead when the user asks to open the interactive UI panel.",
      inputSchema: {},
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async () => {
      const state = profiles.getState("switchboard");
      return {
        content: [{ type: "text", text: formatStateMarkdown(state) }],
        structuredContent: state as unknown as Record<string, unknown>,
      };
    }
  );

  // 3. Dry-run diff preview before applying any switch
  server.registerTool(
    "preview_profile_switch",
    {
      title: "Preview MCP Profile Switch (Dry-Run)",
      description:
        "Compute an exact zero-write dry-run diff (+ added, - disabled, ~ updated, = unchanged) and estimated context-token delta per target agent without modifying any files or creating backups. Always call this before apply_mcp_profile to inspect changes safely; use sync_mcp_across_agents with dryRun=true instead when mirroring one agent to others or previewing a cross-agent union.",
      inputSchema: {
        profile: z
          .string()
          .optional()
          .describe(
            "Saved profile ID or display name from list_mcp_profiles (e.g. 'minimal-fast', 'frontend-web', 'backend-data', 'full-stack'). Omit when supplying enabledServers directly."
          ),
        enabledServers: z
          .array(z.string().min(1))
          .optional()
          .describe(
            "Explicit array of library server IDs to enable instead of a saved profile (overrides profile.enabledServers if both are provided; defaults to the selected profile's servers or an empty list)."
          ),
        targetAgents: z
          .array(AgentIdEnum)
          .optional()
          .describe(
            "Subset of target agents to evaluate: 'antigravity', 'claude', 'cursor', 'codex', or 'rovo'. Defaults to the profile's targetAgents, or all currently configured agents if omitted."
          ),
      },
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (args) => {
      const preview = profiles.previewApply({
        profileId: args?.profile,
        enabledServers: args?.enabledServers,
        targetAgents: args?.targetAgents,
      });
      return {
        content: [{ type: "text", text: formatPreviewMarkdown(preview) }],
        structuredContent: preview as unknown as Record<string, unknown>,
      };
    }
  );

  // 4. Atomic apply with automatic rollback backup
  server.registerTool(
    "apply_mcp_profile",
    {
      title: "Apply MCP Profile Atomically",
      description:
        "Atomically apply a saved MCP profile or explicit server list to target agent config files (preserving unrelated JSON/TOML keys) after automatically saving a timestamped rollback backup. Call preview_profile_switch first (or pass dryRun=true) to verify the diff; use sync_mcp_across_agents instead when mirroring a source agent or merging the union of active servers across agents.",
      inputSchema: {
        profile: z
          .string()
          .optional()
          .describe(
            "Saved profile ID or display name from list_mcp_profiles (e.g. 'minimal-fast', 'frontend-web', 'backend-data', 'full-stack'). Omit when supplying enabledServers directly."
          ),
        enabledServers: z
          .array(z.string().min(1))
          .optional()
          .describe(
            "Explicit array of library server IDs to enable instead of a saved profile (overrides profile.enabledServers if both are provided). Every ID must exist in the Switchboard Library."
          ),
        targetAgents: z
          .array(AgentIdEnum)
          .optional()
          .describe(
            "Target agents whose MCP configs will be updated: 'antigravity', 'claude', 'cursor', 'codex', or 'rovo'. Defaults to the profile's targetAgents, or all currently configured agents if omitted."
          ),
        dryRun: z
          .boolean()
          .optional()
          .describe(
            "When true, returns the exact dry-run diff preview without modifying any files or creating a backup. Defaults to false (writes changes atomically)."
          ),
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (args) => {
      if (args?.dryRun) {
        const preview = profiles.previewApply({
          profileId: args.profile,
          enabledServers: args.enabledServers,
          targetAgents: args.targetAgents,
        });
        return {
          content: [{ type: "text", text: formatPreviewMarkdown(preview) }],
          structuredContent: { dryRun: true, preview } as unknown as Record<string, unknown>,
        };
      }

      const result = profiles.applyProfile({
        profileId: args?.profile,
        enabledServers: args?.enabledServers,
        targetAgents: args?.targetAgents,
      });
      const text = [result.summary, "", formatPreviewMarkdown(result.preview)].join("\n");
      return {
        content: [{ type: "text", text }],
        structuredContent: result as unknown as Record<string, unknown>,
      };
    }
  );

  // 5. Cross-agent sync tool
  server.registerTool(
    "sync_mcp_across_agents",
    {
      title: "Sync MCP Servers Across Agents",
      description:
        "Synchronize active MCP server configurations across Antigravity, Claude Code, Cursor, Codex, and Rovo CLI by mirroring a source agent ('mirror'), merging the union of all active servers ('union'), or pushing an explicit server list ('explicit'), saving an automatic rollback backup before writing. Use apply_mcp_profile instead when applying a saved named profile, and pass dryRun=true first to inspect the per-agent diff safely.",
      inputSchema: {
        mode: z
          .enum(["mirror", "union", "explicit"])
          .optional()
          .describe(
            "Sync strategy: 'mirror' copies sourceAgent's active servers to targets, 'union' merges all active servers across every agent, or 'explicit' applies enabledServers. Auto-inferred if omitted ('explicit' if enabledServers is provided, 'mirror' if sourceAgent is provided, else 'union')."
          ),
        sourceAgent: AgentIdEnum.optional().describe(
          "Source agent whose active servers are copied when mode is 'mirror': 'antigravity' (default), 'claude', 'cursor', 'codex', or 'rovo'. Ignored in 'union' and 'explicit' modes."
        ),
        targetAgents: z
          .array(AgentIdEnum)
          .optional()
          .describe(
            "Destination agents to update: 'antigravity', 'claude', 'cursor', 'codex', or 'rovo'. Defaults to all agents other than sourceAgent in 'mirror' mode, or all agents in 'union' and 'explicit' modes."
          ),
        enabledServers: z
          .array(z.string().min(1))
          .optional()
          .describe(
            "Explicit array of library server IDs to enable across targetAgents when mode is 'explicit'. Every ID must exist in the Switchboard Library."
          ),
        dryRun: z
          .boolean()
          .optional()
          .describe(
            "When true, computes exact per-agent diffs and token deltas without modifying any config files or creating backups (recommended first). Defaults to false."
          ),
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (args) => {
      const res = profiles.syncAcrossAgents({
        mode: args?.mode,
        sourceAgent: args?.sourceAgent,
        targetAgents: args?.targetAgents,
        enabledServers: args?.enabledServers,
        dryRun: args?.dryRun ?? false,
      });

      const header = res.dryRun
        ? "Dry-run cross-agent sync preview (no files modified):"
        : res.execution?.summary ?? "Cross-agent sync complete.";
      const text = [header, "", formatPreviewMarkdown(res.preview)].join("\n");

      return {
        content: [{ type: "text", text }],
        structuredContent: res as unknown as Record<string, unknown>,
      };
    }
  );

  // =========================================================================
  // APP-ONLY TOOLS (called exclusively by the interactive MCP App UI iframe)
  // =========================================================================

  appTool(
    "app_get_state",
    {
      title: "UI Get Switchboard State",
      description:
        "Switchboard UI bridge only (never call from autonomous agents): fetch masked server inventory, agent statuses, saved profiles, and rollback backup snapshots for the interactive UI.",
      inputSchema: {
        view: ViewTabEnum.optional().describe(
          "Active UI tab to include in the state payload: 'switchboard' (default), 'sync', or 'backups'."
        ),
      },
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      _meta: APP_ONLY_META,
    },
    async (args) => {
      const state = profiles.getState(args?.view ?? "switchboard");
      return {
        content: [{ type: "text", text: `Loaded ${state.servers.length} server(s).` }],
        structuredContent: state as unknown as Record<string, unknown>,
      };
    }
  );

  appTool(
    "app_refresh_inventory",
    {
      title: "UI Refresh Inventory",
      description:
        "Switchboard UI bridge only (never call from autonomous agents): re-scan all agent config files and refresh Switchboard's local Server Library.",
      inputSchema: {},
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      _meta: APP_ONLY_META,
    },
    async () => {
      const state = profiles.getState("switchboard");
      return {
        content: [
          {
            type: "text",
            text: `Refreshed inventory: ${state.servers.length} servers across ${state.agents.filter((a) => a.exists).length} configured agent(s).`,
          },
        ],
        structuredContent: state as unknown as Record<string, unknown>,
      };
    }
  );

  appTool(
    "app_save_profile",
    {
      title: "UI Save Profile",
      description:
        "Switchboard UI bridge only (never call from autonomous agents): create, update, or duplicate a saved MCP Switchboard profile from the Profile Editor.",
      inputSchema: {
        id: z
          .string()
          .optional()
          .describe(
            "Existing profile ID to update, or custom slug ID for a new profile (auto-generated from name if omitted)."
          ),
        duplicateFrom: z
          .string()
          .optional()
          .describe("Source profile ID or name to clone instead of creating a profile from scratch."),
        name: z
          .string()
          .optional()
          .describe(
            "Human-readable profile name (defaults to 'Untitled Profile' when creating, or '<source> Copy' when duplicating)."
          ),
        description: z
          .string()
          .optional()
          .describe("Optional short summary describing the profile's workflow purpose."),
        enabledServers: z
          .array(z.string())
          .optional()
          .describe("Array of library server IDs enabled in this profile (defaults to empty array)."),
        targetAgents: z
          .array(AgentIdEnum)
          .optional()
          .describe(
            "Target agents for this profile: 'antigravity', 'claude', 'cursor', 'codex', or 'rovo' (defaults to ['antigravity'])."
          ),
        icon: ProfileIconEnum.optional().describe(
          "UI badge icon: 'zap', 'layout', 'database', 'layers', or 'sliders' (defaults to 'sliders')."
        ),
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
      _meta: APP_ONLY_META,
    },
    async (args) => {
      const saved = args.duplicateFrom
        ? profiles.duplicateProfile(args.duplicateFrom, args.name)
        : profiles.saveProfile({
            id: args.id,
            name: args.name ?? "Untitled Profile",
            description: args.description,
            enabledServers: args.enabledServers ?? [],
            targetAgents: args.targetAgents ?? ["antigravity"],
            icon: args.icon,
          });
      const state = profiles.getState("switchboard");
      return {
        content: [{ type: "text", text: `Saved profile "${saved.name}".` }],
        structuredContent: { profile: saved, state } as unknown as Record<string, unknown>,
      };
    }
  );

  appTool(
    "app_delete_profile",
    {
      title: "UI Delete Profile",
      description:
        "Switchboard UI bridge only (never call from autonomous agents): permanently delete a saved MCP Switchboard profile after explicit user confirmation in the UI.",
      inputSchema: {
        id: z.string().describe("Exact saved profile ID to delete from Switchboard's profiles.json."),
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: false,
      },
      _meta: APP_ONLY_META,
    },
    async (args) => {
      const res = profiles.deleteProfile(args.id);
      const state = profiles.getState("switchboard");
      return {
        content: [
          {
            type: "text",
            text: res.deleted ? `Deleted profile "${args.id}".` : `Profile "${args.id}" not found.`,
          },
        ],
        structuredContent: { ...res, state } as unknown as Record<string, unknown>,
      };
    }
  );

  appTool(
    "app_preview_apply",
    {
      title: "UI Preview Apply Diff",
      description:
        "Switchboard UI bridge only (never call from autonomous agents): compute a zero-write dry-run diff and context-token delta for staged profile or server toggles in the UI.",
      inputSchema: {
        profileId: z.string().optional().describe("Optional saved profile ID or name to preview."),
        profileName: z
          .string()
          .optional()
          .describe(
            "Optional display label for the preview diff header (defaults to the profile's name or 'Custom Selection')."
          ),
        enabledServers: z
          .array(z.string())
          .optional()
          .describe("Optional explicit array of library server IDs staged in the UI."),
        targetAgents: z
          .array(AgentIdEnum)
          .optional()
          .describe(
            "Optional subset of target agents to evaluate: 'antigravity', 'claude', 'cursor', 'codex', or 'rovo'."
          ),
      },
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      _meta: APP_ONLY_META,
    },
    async (args) => {
      const preview = profiles.previewApply({
        profileId: args?.profileId,
        profileName: args?.profileName,
        enabledServers: args?.enabledServers,
        targetAgents: args?.targetAgents,
      });
      return {
        content: [{ type: "text", text: `Computed diff for ${preview.profileName}.` }],
        structuredContent: { preview } as unknown as Record<string, unknown>,
      };
    }
  );

  appTool(
    "app_apply_profile",
    {
      title: "UI Apply Profile Atomically",
      description:
        "Switchboard UI bridge only (never call from autonomous agents): atomically apply staged profile or server toggles to target agent configs after creating an automatic rollback backup.",
      inputSchema: {
        profileId: z.string().optional().describe("Optional saved profile ID or name being applied."),
        profileName: z
          .string()
          .optional()
          .describe("Optional display label recorded in the rollback backup metadata and summary."),
        enabledServers: z
          .array(z.string())
          .optional()
          .describe("Optional explicit array of library server IDs to enable across target agents."),
        targetAgents: z
          .array(AgentIdEnum)
          .optional()
          .describe(
            "Optional target agents to update: 'antigravity', 'claude', 'cursor', 'codex', or 'rovo'."
          ),
        reason: z
          .string()
          .optional()
          .describe("Optional human-readable audit reason recorded in the rollback backup snapshot."),
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      _meta: APP_ONLY_META,
    },
    async (args) => {
      const result = profiles.applyProfile({
        profileId: args?.profileId,
        profileName: args?.profileName,
        enabledServers: args?.enabledServers,
        targetAgents: args?.targetAgents,
        reason: args?.reason,
      });
      const state = profiles.getState("switchboard");
      return {
        content: [{ type: "text", text: result.summary }],
        structuredContent: { result, state } as unknown as Record<string, unknown>,
      };
    }
  );

  appTool(
    "app_add_server",
    {
      title: "UI Add Server to Library",
      description:
        "Switchboard UI bridge only (never call from autonomous agents): add or update an MCP server definition in Switchboard's local 0600 Server Library without modifying active agent configs.",
      inputSchema: {
        id: z
          .string()
          .describe(
            "Unique server identifier using letters, digits, dots, hyphens, or underscores (e.g. 'github', 'context7')."
          ),
        command: z
          .string()
          .optional()
          .describe(
            "Executable command for stdio transport (e.g. 'npx', 'node', 'uvx'). Required unless url is provided."
          ),
        args: z
          .array(z.string())
          .optional()
          .describe("Optional command-line arguments passed to command for stdio servers."),
        url: z
          .string()
          .optional()
          .describe(
            "Remote endpoint URL for 'http' or 'sse' transport. Required unless command is provided."
          ),
        transport: TransportEnum.optional().describe(
          "MCP transport protocol: 'stdio', 'http', or 'sse' (auto-inferred from command/url if omitted)."
        ),
        env: z
          .record(z.string(), z.string())
          .optional()
          .describe(
            "Optional key-value environment variables stored with 0600 owner-only permissions and masked in UI outputs."
          ),
        headers: z
          .record(z.string(), z.string())
          .optional()
          .describe("Optional HTTP headers sent to remote 'http' or 'sse' MCP servers."),
        cwd: z
          .string()
          .optional()
          .describe("Optional working directory used when spawning stdio MCP servers."),
        notes: z
          .string()
          .optional()
          .describe("Optional user notes displayed on the Server Library card."),
        tags: z
          .array(ServerTagEnum)
          .optional()
          .describe(
            "Optional category tags ('minimal', 'frontend', 'backend', 'data', 'devops', 'ai', 'design', 'docs', 'utility'); auto-inferred if omitted."
          ),
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      _meta: APP_ONLY_META,
    },
    async (args) => {
      const record = inventory.addOrUpdateLibraryServer({
        id: args.id,
        command: args.command,
        args: args.args,
        url: args.url,
        transport: args.transport,
        env: args.env,
        headers: args.headers,
        cwd: args.cwd,
        notes: args.notes,
        tags: args.tags,
      });
      const state = profiles.getState("switchboard");
      return {
        content: [{ type: "text", text: `Saved server "${record.id}" to Switchboard Library.` }],
        structuredContent: {
          serverId: record.id,
          state,
        } as unknown as Record<string, unknown>,
      };
    }
  );

  appTool(
    "app_rollback_backup",
    {
      title: "UI Rollback Backup Snapshot",
      description:
        "Switchboard UI bridge only (never call from autonomous agents): atomically restore a previous timestamped MCP config backup snapshot after taking a pre-rollback safety snapshot.",
      inputSchema: {
        backupId: z
          .string()
          .describe("Exact timestamped backup snapshot ID from the backups list to restore."),
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: false,
      },
      _meta: APP_ONLY_META,
    },
    async (args) => {
      const result = profiles.rollbackBackup(args.backupId);
      const state = profiles.getState("backups");
      return {
        content: [{ type: "text", text: result.summary }],
        structuredContent: {
          result,
          state,
        } as unknown as Record<string, unknown>,
      };
    }
  );

  return { server, inventory, profiles };
}

export { AGENT_LABELS };
