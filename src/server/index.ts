import path from "node:path";
import { fileURLToPath } from "node:url";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { ALL_AGENTS, type AgentId } from "../shared/types.js";
import { McpInventory } from "./inventory.js";
import { createSwitchboardServer, VERSION } from "./mcp-server.js";
import { ProfilesEngine } from "./profiles.js";
import { formatMaskedEnvBadge } from "./secrets.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

function parseCliFlags(argv: string[]): {
  command?: string;
  positionals: string[];
  flags: Record<string, string | boolean>;
} {
  const positionals: string[] = [];
  const flags: Record<string, string | boolean> = {};

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg.startsWith("--")) {
      const eq = arg.indexOf("=");
      if (eq !== -1) {
        flags[arg.slice(2, eq)] = arg.slice(eq + 1);
      } else {
        const key = arg.slice(2);
        const next = argv[i + 1];
        if (next && !next.startsWith("-")) {
          flags[key] = next;
          i++;
        } else {
          flags[key] = true;
        }
      }
    } else if (arg === "-h") {
      flags.help = true;
    } else if (arg === "-v") {
      flags.version = true;
    } else {
      positionals.push(arg);
    }
  }

  return {
    command: positionals[0],
    positionals: positionals.slice(1),
    flags,
  };
}

function parseTargetsFlag(raw: string | boolean | undefined): AgentId[] | undefined {
  if (typeof raw !== "string" || !raw.trim()) return undefined;
  const valid = new Set<string>(ALL_AGENTS);
  const parsed: AgentId[] = [];
  for (const part of raw.split(",")) {
    const cleaned = part.trim().toLowerCase();
    if (!cleaned) continue;
    if (!valid.has(cleaned)) {
      throw new Error(
        `Unknown target agent "${cleaned}". Valid targets: ${ALL_AGENTS.join(", ")}`
      );
    }
    if (!parsed.includes(cleaned as AgentId)) {
      parsed.push(cleaned as AgentId);
    }
  }
  return parsed.length > 0 ? parsed : undefined;
}

function printHelp(): void {
  console.log(
    `
mcp-switchboard v${VERSION} — Multi-agent MCP profiles, context budgets, dry-run diffs & rollback

Usage:
  mcp-switchboard                                           Start MCP stdio server (default)
  mcp-switchboard status                                    Show live inventory across Antigravity, Claude, Cursor, Codex, Rovo CLI
  mcp-switchboard profiles                                  List saved MCP profiles and estimated token budgets
  mcp-switchboard preview <profile> [--targets=...]         Dry-run diff preview before modifying any config
  mcp-switchboard apply <profile> [--targets=...]           Atomically apply profile with automatic rollback backup
  mcp-switchboard backups                                   List timestamped rollback backup snapshots
  mcp-switchboard backups restore <backup-id>               Restore a previous backup snapshot atomically

Options:
  --targets=<agents>   Comma-separated agents: antigravity,claude,cursor,codex,rovo
  --data-dir=<path>    Persistent library/profiles/backups dir (default: ~/.mcp-switchboard)
  --home=<path>        Override home directory for config discovery (useful for testing)
  --app-html=<path>    Custom path to built MCP App HTML
  -h, --help           Show help
  -v, --version        Show version
`.trim()
  );
}

function formatDelta(n: number): string {
  if (n === 0) return "0 tok";
  return `${n > 0 ? "+" : ""}${n.toLocaleString()} tok`;
}

async function runCli(
  command: string,
  positionals: string[],
  flags: Record<string, string | boolean>,
  dataDir?: string,
  homeDir?: string
): Promise<void> {
  const inventory = new McpInventory({ dataDir, homeDir });
  const engine = new ProfilesEngine(inventory);

  switch (command) {
    case "status": {
      const state = engine.getState("switchboard");
      console.log(`\nMCP Switchboard v${VERSION} — Live Status`);
      console.log(`Data dir: ${state.dataDir}`);
      console.log(
        `Library:  ${state.servers.length} server(s) (~${state.totalLibraryTokens.toLocaleString()} total est. tokens)`
      );
      if (state.activeProfileId) {
        console.log(`Active:   ${state.activeProfileId}`);
      }
      console.log("\nAgents:");
      for (const a of state.agents) {
        const info = a.parseError
          ? `ERROR (${a.parseError})`
          : !a.exists
            ? "not found"
            : `${a.serverCount} active (~${a.estimatedTokens.toLocaleString()} tok)`;
        console.log(`  ${a.label.padEnd(13)} ${info.padEnd(28)} ${a.configPath}`);
      }

      if (state.servers.length > 0) {
        console.log("\nServers (secrets masked):");
        for (const s of state.servers) {
          const activeList = s.activeIn.length > 0 ? s.activeIn.join(",") : "off";
          const envList =
            s.env.length > 0
              ? `  [${s.env.map(formatMaskedEnvBadge).join(", ")}]`
              : "";
          console.log(
            `  - ${s.id.padEnd(22)} ${s.transport.padEnd(6)} ~${String(s.estimatedTokens).padStart(5)} tok   active: ${activeList}${envList}`
          );
        }
      }
      console.log("");
      return;
    }

    case "profiles": {
      const state = engine.getState("switchboard");
      console.log(`\nSaved MCP Profiles (${state.profiles.length}):\n`);
      for (const p of state.profiles) {
        const marker = state.activeProfileId === p.id ? "* " : "  ";
        const tok = p.enabledServers.reduce((sum, id) => {
          const srv = state.servers.find((s) => s.id === id);
          return sum + (srv?.estimatedTokens ?? 0);
        }, 0);
        console.log(`${marker}${p.name} (${p.id})`);
        console.log(`    ${p.description}`);
        console.log(
          `    Servers (${p.enabledServers.length}, ~${tok.toLocaleString()} tok): ${p.enabledServers.join(", ") || "(none)"}`
        );
        console.log(`    Targets: ${p.targetAgents.join(", ")}\n`);
      }
      return;
    }

    case "preview": {
      const profileName = positionals[0];
      if (!profileName) {
        console.error("Usage: mcp-switchboard preview <profile> [--targets=antigravity,claude,cursor,codex,rovo]");
        process.exit(1);
      }
      const targetAgents = parseTargetsFlag(flags.targets);
      const preview = engine.previewApply({
        profileId: profileName,
        targetAgents,
      });

      console.log(`\nDry-Run Preview: ${preview.profileName}`);
      console.log(
        `Summary: +${preview.totalAdded} added, -${preview.totalDisabled} disabled, ~${preview.totalUpdated} updated, =${preview.totalUnchanged} unchanged (${formatDelta(preview.totalTokenDelta)})\n`
      );
      for (const a of preview.agents) {
        console.log(
          `[${a.label}] ${a.configPath} (${a.beforeCount} -> ${a.afterCount} servers, ${formatDelta(a.tokenDelta)})`
        );
        for (const e of a.entries) {
          const sym =
            e.action === "added"
              ? "+"
              : e.action === "disabled"
                ? "-"
                : e.action === "updated"
                  ? "~"
                  : "=";
          const detail = e.changes && e.changes.length > 0 ? `  (${e.changes.join("; ")})` : "";
          const tok = e.tokenDelta !== 0 ? ` [${formatDelta(e.tokenDelta)}]` : "";
          console.log(`  ${sym} ${e.serverId}${tok}${detail}`);
        }
        console.log("");
      }
      return;
    }

    case "apply": {
      const profileName = positionals[0];
      if (!profileName) {
        console.error("Usage: mcp-switchboard apply <profile> [--targets=antigravity,claude,cursor,codex,rovo]");
        process.exit(1);
      }
      const targetAgents = parseTargetsFlag(flags.targets);
      const result = engine.applyProfile({
        profileId: profileName,
        targetAgents,
      });
      console.log(`\n✓ ${result.summary}\n`);
      return;
    }

    case "backups": {
      if (positionals[0] === "restore") {
        const backupId = positionals[1];
        if (!backupId) {
          console.error("Usage: mcp-switchboard backups restore <backup-id>");
          process.exit(1);
        }
        const res = engine.rollbackBackup(backupId);
        console.log(`\n✓ ${res.summary}\n`);
        return;
      }

      const backups = engine.listBackups();
      if (backups.length === 0) {
        console.log("\nNo rollback backups saved yet. Backups are created automatically before every apply.\n");
        return;
      }
      console.log(`\nRollback Backups (${backups.length}):\n`);
      for (const b of backups) {
        const agentsSummary = b.agents
          .map((a) => `${a.agent}(${a.existed ? `${a.serverCount} srv` : "new"})`)
          .join(", ");
        console.log(`  ${b.id}`);
        console.log(`    Date:   ${b.createdAt}`);
        console.log(`    Reason: ${b.reason}`);
        console.log(`    Agents: ${agentsSummary}\n`);
      }
      return;
    }

    default:
      console.error(`Unknown command: ${command}`);
      printHelp();
      process.exit(1);
  }
}

async function main(): Promise<void> {
  const { command, positionals, flags } = parseCliFlags(process.argv.slice(2));

  if (flags.help) {
    printHelp();
    return;
  }
  if (flags.version) {
    console.log(VERSION);
    return;
  }

  const dataDir =
    typeof flags["data-dir"] === "string"
      ? flags["data-dir"]
      : typeof flags["data_dir"] === "string"
        ? flags["data_dir"]
        : undefined;

  const homeDir = typeof flags.home === "string" ? flags.home : undefined;

  if (command && command !== "serve") {
    await runCli(command, positionals, flags, dataDir, homeDir);
    return;
  }

  // Default: MCP stdio server mode
  const appHtmlPath =
    typeof flags["app-html"] === "string"
      ? path.resolve(flags["app-html"])
      : path.resolve(__dirname, "app.html");

  const { server } = createSwitchboardServer({
    dataDir,
    homeDir,
    appHtmlPath,
  });

  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch((err) => {
  console.error("[mcp-switchboard] Fatal error:", err instanceof Error ? err.message : err);
  process.exit(1);
});
