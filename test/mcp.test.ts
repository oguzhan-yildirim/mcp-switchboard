import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import {
  APP_MIME_TYPE,
  APP_TOOLS,
  PUBLIC_TOOLS,
  VERSION,
  createSwitchboardServer,
} from "../src/server/mcp-server.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");
const UI_EXTENSION_ID = "io.modelcontextprotocol/ui";
const UI_CAPABILITIES = {
  extensions: {
    [UI_EXTENSION_ID]: {
      mimeTypes: [APP_MIME_TYPE],
    },
  },
};

type ToolResult = {
  content: Array<{ type?: string; text?: string }>;
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
};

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
  it("exposes all 13 tools, Antigravity UI entrypoints, ui:// resource, TDQS schemas, and masked state to UI-capable clients over stdio", async () => {
    const { root, homeDir, dataDir } = createTempFixtureHome();
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [
        path.join(repoRoot, "dist/server.js"),
        `--data-dir=${dataDir}`,
        `--home=${homeDir}`,
      ],
    });
    const client = new Client(
      { name: "msb-test-client", version: VERSION },
      { capabilities: UI_CAPABILITIES }
    );

    try {
      await client.connect(transport);
      await client.ping();

      const toolsRes = await client.listTools();
      const toolNames = toolsRes.tools.map((t) => t.name);

      // 5 public + 8 app_* = 13 tools
      expect(toolNames).toHaveLength(PUBLIC_TOOLS.length + APP_TOOLS.length);
      for (const name of [...PUBLIC_TOOLS, ...APP_TOOLS]) {
        expect(toolNames).toContain(name);
      }

      // Verify TDQS quality across all exposed tools: crisp title, description, annotations, and param descriptions
      for (const tool of toolsRes.tools) {
        expect(tool.title?.trim().length).toBeGreaterThan(3);
        expect(tool.description?.trim().length).toBeGreaterThan(20);
        expect(tool.annotations).toBeDefined();
        expect(typeof tool.annotations?.readOnlyHint).toBe("boolean");
        expect(typeof tool.annotations?.destructiveHint).toBe("boolean");
        expect(typeof tool.annotations?.idempotentHint).toBe("boolean");
        expect(typeof tool.annotations?.openWorldHint).toBe("boolean");

        const props = (tool.inputSchema?.properties ?? {}) as Record<
          string,
          { description?: string }
        >;
        for (const [paramName, schema] of Object.entries(props)) {
          expect(
            schema.description?.trim().length,
            `missing description for ${tool.name}.${paramName}`
          ).toBeGreaterThan(10);
        }
      }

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
        arguments: { profile: "minimal-fast", targetAgents: ["antigravity", "claude", "rovo"] },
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

  it("exposes ONLY the 5 public tools to a generic headless client over stdio", async () => {
    const { root, homeDir, dataDir } = createTempFixtureHome();
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [
        path.join(repoRoot, "dist/server.js"),
        `--data-dir=${dataDir}`,
        `--home=${homeDir}`,
      ],
    });
    const client = new Client({ name: "glama-scanner", version: "1.0.0" });

    try {
      await client.connect(transport);
      await client.ping();

      const toolsRes = await client.listTools();
      const toolNames = toolsRes.tools.map((t) => t.name);
      expect(toolNames.sort()).toEqual([...PUBLIC_TOOLS].sort());
      expect(toolNames.filter((n) => n.startsWith("app_"))).toEqual([]);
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
      expect(run(["--version"]).trim()).toBe("1.0.1");
      expect(run(["--help"])).toContain("mcp-switchboard");

      const statusOut = run(["status"]);
      expect(statusOut).toContain("github");
      expect(statusOut).toContain("••••9988");
      expect(statusOut).not.toContain("ghp_e2eSuperSecret9988");

      const profilesOut = run(["profiles"]);
      expect(profilesOut).toContain("Minimal / Fast");
      expect(profilesOut).toContain("Full Stack");

      const previewOut = run(["preview", "minimal-fast", "--targets=antigravity,claude,rovo"]);
      expect(previewOut).toContain("Dry-Run Preview");
      expect(previewOut).toContain("[Rovo CLI]");
      expect(fs.existsSync(path.join(homeDir, ".rovo"))).toBe(false);

      const applyOut = run(["apply", "minimal-fast", "--targets=antigravity"]);
      expect(applyOut).toContain("Backup saved:");

      const backupsOut = run(["backups"]);
      expect(backupsOut).toContain("Rollback Backups");
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("app-only UI bridge tools are default-deny gated by client", () => {
  const { root, homeDir, dataDir } = createTempFixtureHome();
  const appHtmlPath = path.join(repoRoot, "dist/app.html");
  const open: Array<() => Promise<void>> = [];

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  afterAll(async () => {
    for (const close of open) await close();
    fs.rmSync(root, { recursive: true, force: true });
  });

  async function connect(name: string, capabilities: Record<string, unknown> = {}) {
    const { server } = createSwitchboardServer({ dataDir, homeDir, appHtmlPath });
    const [ct, st] = InMemoryTransport.createLinkedPair();
    await server.connect(st);
    const client = new Client({ name, version: "1.0.0" }, { capabilities });
    await client.connect(ct);
    open.push(async () => {
      await client.close();
      await server.close();
    });
    // Round-trip once so the server has processed notifications/initialized.
    await client.ping();
    return { client, server };
  }

  const listToolNames = async (client: Client) =>
    (await client.listTools()).tools.map((t) => t.name);

  /** A disabled tool may surface as a thrown McpError or an isError result depending on the SDK. */
  async function callOutcome(client: Client, name: string, args: Record<string, unknown>) {
    try {
      const r = (await client.callTool({ name, arguments: args })) as ToolResult;
      return { isError: r.isError === true, text: r.content.map((c) => c.text ?? "").join("\n") };
    } catch (e) {
      return { isError: true, text: e instanceof Error ? e.message : String(e) };
    }
  }

  it.each([
    "claude-code",
    "Codex",
    "cursor-agent",
    "gemini-cli-mcp-client",
    "windsurf",
    "cline",
    "glama-scanner",
    "unknown-agent",
  ])("generic headless client %s sees ONLY the 5 public tools (0 app_* tools)", async (name) => {
    const { client } = await connect(name);
    const names = await listToolNames(client);
    expect(names).toHaveLength(5);
    expect(names.sort()).toEqual([...PUBLIC_TOOLS].sort());
    expect(names.filter((n) => n.startsWith("app_"))).toEqual([]);
  });

  it("blocks headless clients from calling mutating or UI app_* tools while keeping public tools working", async () => {
    for (const host of ["claude-code", "glama-scanner", "unknown-agent"]) {
      const { client } = await connect(host);

      const del = await callOutcome(client, "app_delete_profile", { id: "minimal-fast" });
      expect(del.isError).toBe(true);
      expect(del.text).toMatch(/disabled/i);

      const rb = await callOutcome(client, "app_rollback_backup", { backupId: "fake-id" });
      expect(rb.isError).toBe(true);
      expect(rb.text).toMatch(/disabled/i);

      const apply = await callOutcome(client, "app_apply_profile", { profileId: "minimal-fast" });
      expect(apply.isError).toBe(true);
      expect(apply.text).toMatch(/disabled/i);

      const state = await callOutcome(client, "app_get_state", {});
      expect(state.isError).toBe(true);
      expect(state.text).toMatch(/disabled/i);

      // Public tools remain callable
      expect((await callOutcome(client, "list_mcp_profiles", {})).isError).toBe(false);
    }
  });

  it("client advertising io.modelcontextprotocol/ui capability sees all 13 tools", async () => {
    const { client, server } = await connect("claude-code", UI_CAPABILITIES);
    expect(server.server.getClientCapabilities()?.extensions?.[UI_EXTENSION_ID]).toEqual({
      mimeTypes: [APP_MIME_TYPE],
    });
    const names = await listToolNames(client);
    expect(names).toHaveLength(13);
    expect(names.sort()).toEqual([...PUBLIC_TOOLS, ...APP_TOOLS].sort());
    expect((await callOutcome(client, "app_get_state", {})).isError).toBe(false);
  });

  it.each(["antigravity", "mcp-switchboard"])(
    "known MCP App UI client %s sees all 13 tools without explicit extension capability",
    async (name) => {
      const { client } = await connect(name);
      const names = await listToolNames(client);
      expect(names).toHaveLength(13);
      expect(names.sort()).toEqual([...PUBLIC_TOOLS, ...APP_TOOLS].sort());
      expect((await callOutcome(client, "app_get_state", {})).isError).toBe(false);
    }
  );

  it("MCP_SWITCHBOARD_FORCE_APP_TOOLS=1 exposes all 13 tools to headless clients", async () => {
    vi.stubEnv("MCP_SWITCHBOARD_FORCE_APP_TOOLS", "1");
    const { client } = await connect("codex");
    const names = await listToolNames(client);
    expect(names).toHaveLength(13);
    expect(names.sort()).toEqual([...PUBLIC_TOOLS, ...APP_TOOLS].sort());
    expect((await callOutcome(client, "app_get_state", {})).isError).toBe(false);
  });
});
