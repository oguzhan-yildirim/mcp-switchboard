import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { describe, expect, it } from "vitest";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");

function createTempFixtureHome(): { root: string; homeDir: string; dataDir: string } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "msb-mcp-e2e-"));
  const homeDir = path.join(root, "home");
  const dataDir = path.join(root, "data");

  fs.mkdirSync(path.join(homeDir, ".gemini", "config"), { recursive: true });
  fs.mkdirSync(path.join(homeDir, ".cursor"), { recursive: true });
  fs.mkdirSync(path.join(homeDir, ".codex"), { recursive: true });

  fs.writeFileSync(
    path.join(homeDir, ".gemini", "config", "mcp_config.json"),
    JSON.stringify(
      {
        mcpServers: {
          github: {
            command: "npx",
            args: ["-y", "@modelcontextprotocol/server-github"],
            env: { GITHUB_TOKEN: "ghp_e2eSuperSecret9988" },
          },
          context7: {
            command: "npx",
            args: ["-y", "@upstash/context7-mcp"],
          },
        },
      },
      null,
      2
    )
  );

  fs.writeFileSync(
    path.join(homeDir, ".claude.json"),
    JSON.stringify(
      {
        preservedSetting: "keep-me",
        mcpServers: {
          postgres: {
            command: "npx",
            args: ["-y", "@modelcontextprotocol/server-postgres"],
          },
        },
      },
      null,
      2
    )
  );

  fs.writeFileSync(
    path.join(homeDir, ".codex", "config.toml"),
    'model = "gpt-5"\n\n[mcp_servers.context7]\ncommand = "npx"\nargs = ["-y", "@upstash/context7-mcp"]\n'
  );

  return { root, homeDir, dataDir };
}

describe("MCP Switchboard Server, MCP App Protocol & CLI E2E", () => {
  it("exposes all tools, Antigravity UI entrypoints, ui:// resource, and masked state over stdio", async () => {
    const { root, homeDir, dataDir } = createTempFixtureHome();
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [
        path.join(repoRoot, "dist/server.js"),
        `--data-dir=${dataDir}`,
        `--home=${homeDir}`,
      ],
    });
    const client = new Client({ name: "msb-test-client", version: "1.0.0" });

    try {
      await client.connect(transport);

      const toolsRes = await client.listTools();
      const toolNames = toolsRes.tools.map((t) => t.name);

      // Model tools
      expect(toolNames).toContain("open_mcp_switchboard");
      expect(toolNames).toContain("list_mcp_profiles");
      expect(toolNames).toContain("preview_profile_switch");
      expect(toolNames).toContain("apply_mcp_profile");
      expect(toolNames).toContain("sync_mcp_across_agents");

      // App-only tools
      expect(toolNames).toContain("app_get_state");
      expect(toolNames).toContain("app_save_profile");
      expect(toolNames).toContain("app_delete_profile");
      expect(toolNames).toContain("app_preview_apply");
      expect(toolNames).toContain("app_apply_profile");
      expect(toolNames).toContain("app_add_server");
      expect(toolNames).toContain("app_rollback_backup");
      expect(toolNames).toContain("app_refresh_inventory");

      // Verify Antigravity UI entrypoints on primary tool
      const primaryTool = toolsRes.tools.find((t) => t.name === "open_mcp_switchboard");
      const meta = (primaryTool as { _meta?: Record<string, unknown> })?._meta;
      expect((meta?.ui as { resourceUri?: string })?.resourceUri).toBe(
        "ui://mcp-switchboard/app.html"
      );
      const agyUi = meta?.["com.google.antigravity/ui"] as {
        entrypoints?: Array<{ type: string; title: string }>;
      };
      expect(agyUi?.entrypoints).toEqual([
        { type: "aux_pane", title: "MCP Switchboard" },
        { type: "global", title: "MCP Switchboard" },
      ]);

      // Verify app-only visibility metadata
      const appGetState = toolsRes.tools.find((t) => t.name === "app_get_state");
      const appMeta = (appGetState as { _meta?: { ui?: { visibility?: string[] } } })?._meta;
      expect(appMeta?.ui?.visibility).toEqual(["app"]);

      // Verify ui://mcp-switchboard/app.html resource
      const resourcesRes = await client.listResources();
      const uiRes = resourcesRes.resources.find(
        (r) => r.uri === "ui://mcp-switchboard/app.html"
      );
      expect(uiRes).toBeDefined();
      expect(uiRes?.mimeType).toBe("text/html;profile=mcp-app");

      const htmlRes = await client.readResource({ uri: "ui://mcp-switchboard/app.html" });
      const first = htmlRes.contents[0];
      expect("text" in first && first.text).toContain("<!doctype html>");
      expect("text" in first && first.text.length).toBeGreaterThan(50000);

      // Verify empty-object entrypoint launch `{}` works cleanly & masks secrets
      const launchRes = await client.callTool({
        name: "open_mcp_switchboard",
        arguments: {},
      });
      expect(launchRes.isError).toBeFalsy();
      const rawResponse = JSON.stringify(launchRes);
      expect(rawResponse).not.toContain("ghp_e2eSuperSecret9988");
      expect(rawResponse).toContain("••••9988");

      const sc = launchRes.structuredContent as {
        servers?: Array<{ id: string }>;
        profiles?: Array<{ id: string }>;
      };
      expect(sc.servers?.map((s) => s.id).sort()).toEqual(["context7", "github", "postgres"]);
      expect(sc.profiles?.map((p) => p.id)).toContain("minimal-fast");

      // Preview, Apply, and Rollback over MCP protocol
      const previewRes = await client.callTool({
        name: "preview_profile_switch",
        arguments: { profile: "minimal-fast", targetAgents: ["antigravity", "claude"] },
      });
      expect(previewRes.isError).toBeFalsy();

      const applyRes = await client.callTool({
        name: "apply_mcp_profile",
        arguments: { profile: "minimal-fast", targetAgents: ["claude"] },
      });
      expect(applyRes.isError).toBeFalsy();
      const applySc = applyRes.structuredContent as { backupId?: string; ok?: boolean };
      expect(applySc.ok).toBe(true);
      expect(applySc.backupId).toBeTruthy();

      // Verify Claude preserved sibling key
      const claudeJson = JSON.parse(fs.readFileSync(path.join(homeDir, ".claude.json"), "utf8"));
      expect(claudeJson.preservedSetting).toBe("keep-me");

      // Rollback via app_rollback_backup
      const rbRes = await client.callTool({
        name: "app_rollback_backup",
        arguments: { backupId: applySc.backupId },
      });
      expect(rbRes.isError).toBeFalsy();
      const claudeRestored = JSON.parse(
        fs.readFileSync(path.join(homeDir, ".claude.json"), "utf8")
      );
      expect(claudeRestored.mcpServers.postgres).toBeDefined();
    } finally {
      await client.close();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("supports CLI subcommands (status, profiles, preview, apply, backups, --version, --help)", () => {
    const { root, homeDir, dataDir } = createTempFixtureHome();
    const serverBin = path.join(repoRoot, "dist/server.js");
    const run = (args: string[]) =>
      execFileSync(
        process.execPath,
        [serverBin, ...args, `--data-dir=${dataDir}`, `--home=${homeDir}`],
        { encoding: "utf8" }
      );

    try {
      expect(run(["--version"]).trim()).toBe("1.0.0");
      expect(run(["--help"])).toContain("mcp-switchboard");

      const statusOut = run(["status"]);
      expect(statusOut).toContain("github");
      expect(statusOut).toContain("••••9988");
      expect(statusOut).not.toContain("ghp_e2eSuperSecret9988");

      const profilesOut = run(["profiles"]);
      expect(profilesOut).toContain("Minimal / Fast");
      expect(profilesOut).toContain("Full Stack");

      const previewOut = run(["preview", "minimal-fast", "--targets=antigravity,claude"]);
      expect(previewOut).toContain("Dry-Run Preview");

      const applyOut = run(["apply", "minimal-fast", "--targets=antigravity"]);
      expect(applyOut).toContain("Backup saved:");

      const backupsOut = run(["backups"]);
      expect(backupsOut).toContain("Rollback Backups");
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
