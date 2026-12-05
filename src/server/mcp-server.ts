import fs from "node:fs";
import path from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import {
  AGENT_LABELS,
  type AgentId,
  type ApplyPreviewResult,
  type SwitchboardStatePayload,
} from "../shared/types.js";
import { McpInventory } from "./inventory.js";
import { ProfilesEngine } from "./profiles.js";
import { formatMaskedEnvBadge } from "./secrets.js";

export const APP_URI = "ui://mcp-switchboard/app.html";
export const APP_MIME_TYPE = "text/html;profile=mcp-app";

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

const AgentIdEnum = z.enum(["antigravity", "claude", "cursor", "codex"]);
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
      version: "1.0.0",
    },
    {
      capabilities: {
        resources: {},
        tools: {},
      },
    }
  );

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
      title: "MCP Switchboard",
      description:
        "Open the interactive MCP Switchboard panel to manage MCP server profiles, toggle servers without losing configs, preview diffs & token overhead, sync across Antigravity/Claude/Cursor/Codex, and roll back backups.",
      inputSchema: {
        view: ViewTabEnum.optional().describe(
          "Optional initial tab: switchboard (default), sync, or backups"
        ),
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
        "Scan Antigravity, Claude Code, Cursor, and Codex MCP configs, sync them into Switchboard's local Server Library (with secrets masked), and list all profiles with estimated context-token weights.",
      inputSchema: {},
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
      title: "Preview MCP Profile Switch (Dry-Run Diff)",
      description:
        "Compute an exact dry-run diff (+ added, - disabled, ~ updated, = unchanged) and estimated context-token delta across target agents without writing any files.",
      inputSchema: {
        profile: z
          .string()
          .optional()
          .describe("Profile ID or name (e.g. 'minimal-fast', 'frontend-web', 'backend-data', 'full-stack')"),
        enabledServers: z
          .array(z.string())
          .optional()
          .describe("Optional explicit list of library server IDs to enable instead of a saved profile"),
        targetAgents: z
          .array(AgentIdEnum)
          .optional()
          .describe("Optional override of target agents: antigravity, claude, cursor, codex"),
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
        "Atomically apply an MCP profile (or explicit server list) to target agent configs after saving a timestamped rollback backup. Set dryRun=true to preview without writing.",
      inputSchema: {
        profile: z
          .string()
          .optional()
          .describe("Profile ID or name to apply"),
        enabledServers: z
          .array(z.string())
          .optional()
          .describe("Optional explicit server IDs to enable instead of a saved profile"),
        targetAgents: z
          .array(AgentIdEnum)
          .optional()
          .describe("Optional target agents override: antigravity, claude, cursor, codex"),
        dryRun: z
          .boolean()
          .optional()
          .describe("If true, returns a dry-run diff preview without modifying any files"),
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
        "Synchronize MCP server configurations across Antigravity, Claude Code, Cursor, and Codex by mirroring a source agent, syncing the union of all active servers, or applying an explicit list. Supports dryRun preview and creates an automatic rollback backup before writing.",
      inputSchema: {
        mode: z
          .enum(["mirror", "union", "explicit"])
          .optional()
          .describe("Sync mode: mirror (copy sourceAgent to targets), union (merge all active), or explicit"),
        sourceAgent: AgentIdEnum.optional().describe(
          "Source agent to mirror when mode is 'mirror' (default: antigravity)"
        ),
        targetAgents: z
          .array(AgentIdEnum)
          .optional()
          .describe("Destination agents to update (defaults to all other agents for mirror, or all 4 agents)"),
        enabledServers: z
          .array(z.string())
          .optional()
          .describe("Explicit server IDs when mode is 'explicit'"),
        dryRun: z
          .boolean()
          .optional()
          .describe("If true, computes exact per-agent diff without modifying files (recommended first)"),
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

  server.registerTool(
    "app_get_state",
    {
      title: "UI Get Switchboard State",
      description: "App-only fetch of masked inventory, agent statuses, profiles, and backups",
      inputSchema: {
        view: ViewTabEnum.optional(),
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

  server.registerTool(
    "app_refresh_inventory",
    {
      title: "UI Refresh Inventory",
      description: "App-only re-scan of all 4 agent configs and library sync",
      inputSchema: {},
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

  server.registerTool(
    "app_save_profile",
    {
      title: "UI Save Profile",
      description: "App-only create, edit, or duplicate an MCP Switchboard profile",
      inputSchema: {
        id: z.string().optional(),
        duplicateFrom: z.string().optional(),
        name: z.string().optional(),
        description: z.string().optional(),
        enabledServers: z.array(z.string()).optional(),
        targetAgents: z.array(AgentIdEnum).optional(),
        icon: ProfileIconEnum.optional(),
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

  server.registerTool(
    "app_delete_profile",
    {
      title: "UI Delete Profile",
      description: "App-only delete an MCP Switchboard profile",
      inputSchema: {
        id: z.string(),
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

  server.registerTool(
    "app_preview_apply",
    {
      title: "UI Preview Apply Diff",
      description: "App-only dry-run diff calculation before applying profile or switchboard changes",
      inputSchema: {
        profileId: z.string().optional(),
        profileName: z.string().optional(),
        enabledServers: z.array(z.string()).optional(),
        targetAgents: z.array(AgentIdEnum).optional(),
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

  server.registerTool(
    "app_apply_profile",
    {
      title: "UI Apply Profile Atomically",
      description: "App-only atomic profile apply with automatic rollback backup",
      inputSchema: {
        profileId: z.string().optional(),
        profileName: z.string().optional(),
        enabledServers: z.array(z.string()).optional(),
        targetAgents: z.array(AgentIdEnum).optional(),
        reason: z.string().optional(),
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

  server.registerTool(
    "app_add_server",
    {
      title: "UI Add Server to Library",
      description: "App-only add or update an MCP server in Switchboard's local 0600 library",
      inputSchema: {
        id: z.string(),
        command: z.string().optional(),
        args: z.array(z.string()).optional(),
        url: z.string().optional(),
        transport: TransportEnum.optional(),
        env: z.record(z.string(), z.string()).optional(),
        headers: z.record(z.string(), z.string()).optional(),
        cwd: z.string().optional(),
        notes: z.string().optional(),
        tags: z.array(ServerTagEnum).optional(),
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

  server.registerTool(
    "app_rollback_backup",
    {
      title: "UI Rollback Backup Snapshot",
      description: "App-only restore a previous timestamped MCP config snapshot atomically",
      inputSchema: {
        backupId: z.string(),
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
