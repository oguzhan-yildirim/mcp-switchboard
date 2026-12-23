import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { McpInventory, assertSafeConfigPath } from "../src/server/inventory.js";
import { ProfilesEngine } from "../src/server/profiles.js";
import { maskEnvEntry, maskUrlForDisplay } from "../src/server/secrets.js";
import { parseCodexTomlMcpServers, syncCodexTomlMcpServers } from "../src/server/toml.js";

const tempDirs: string[] = [];

function makeSandbox(): { homeDir: string; dataDir: string } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "msb-unit-"));
  tempDirs.push(root);
  const homeDir = path.join(root, "home");
  const dataDir = path.join(root, "data");
  fs.mkdirSync(homeDir, { recursive: true });
  fs.mkdirSync(dataDir, { recursive: true });
  return { homeDir, dataDir };
}

function seedMultiAgentFixtures(homeDir: string): void {
  // 1. Antigravity ~/.gemini/config/mcp_config.json (+ sibling config.json that MUST NEVER be touched)
  const agyDir = path.join(homeDir, ".gemini", "config");
  fs.mkdirSync(agyDir, { recursive: true });
  fs.writeFileSync(
    path.join(agyDir, "config.json"),
    JSON.stringify({ userSettings: { theme: "dark" }, untouched: true }, null, 2)
  );
  fs.writeFileSync(
    path.join(agyDir, "mcp_config.json"),
    JSON.stringify(
      {
        mcpServers: {
          github: {
            command: "npx",
            args: ["-y", "@modelcontextprotocol/server-github"],
            env: {
              GITHUB_TOKEN: "ghp_superSecretTokenValue1234",
              LOG_LEVEL: "info",
            },
          },
          playwright: {
            command: "npx",
            args: ["-y", "@playwright/mcp@latest"],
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

  // 2. Claude Code ~/.claude.json (with rich unrelated keys that MUST be preserved!)
  fs.writeFileSync(
    path.join(homeDir, ".claude.json"),
    JSON.stringify(
      {
        numStartups: 42,
        oauthAccount: { email: "dev@example.com", organizationUuid: "org-123" },
        projects: {
          "/Users/dev/app": { allowedTools: ["Read", "Edit"], hasTrustDialogAccepted: true },
        },
        mcpServers: {
          postgres: {
            command: "npx",
            args: ["-y", "@modelcontextprotocol/server-postgres"],
            env: {
              DATABASE_URL: "postgres://admin:TopSecretPass99@db.internal:5432/prod",
            },
          },
          github: {
            command: "npx",
            args: ["-y", "@modelcontextprotocol/server-github"],
            env: {
              GITHUB_TOKEN: "ghp_superSecretTokenValue1234",
              LOG_LEVEL: "info",
            },
          },
        },
      },
      null,
      2
    )
  );

  // 3. Cursor ~/.cursor/mcp.json
  const cursorDir = path.join(homeDir, ".cursor");
  fs.mkdirSync(cursorDir, { recursive: true });
  fs.writeFileSync(
    path.join(cursorDir, "mcp.json"),
    JSON.stringify(
      {
        mcpServers: {
          figma: {
            url: "https://mcp.figma.com/mcp",
            headers: {
              Authorization: "Bearer figma_pat_live_secret_9876",
            },
          },
        },
      },
      null,
      2
    )
  );

  // 4. Codex ~/.codex/config.toml (with comments, top-level keys, and unrelated tables!)
  const codexDir = path.join(homeDir, ".codex");
  fs.mkdirSync(codexDir, { recursive: true });
  fs.writeFileSync(
    path.join(codexDir, "config.toml"),
    [
      "# User Codex configuration",
      'model = "gpt-5"',
      'approval_policy = "on-request"',
      "",
      "[features]",
      "unified_exec = true",
      "",
      "[mcp_servers.context7]",
      'command = "npx"',
      "args = [",
      '  "-y",',
      '  "@upstash/context7-mcp", # inline comment',
      "]",
      "",
      '[mcp_servers."my.custom-api"]',
      'url = "https://mcp.example.com/v1"',
      'env = { API_KEY = "sk-live-codex-secret-5544", MODE = "${ENV_MODE}" }',
      "",
      '[projects."/Users/dev/app"]',
      'trust_level = "trusted"',
      "",
    ].join("\n")
  );
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("Secret Masking", () => {
  it("masks API keys, tokens, short secrets, and credentialed URLs while keeping env refs", () => {
    const secret = maskEnvEntry("API_KEY", "sk-live-secret-1234");
    expect(secret.isSecret).toBe(true);
    expect(secret.maskedValue).toBe("••••1234");
    expect(secret.maskedValue).not.toContain("sk-live");

    const shortSecret = maskEnvEntry("SECRET_TOKEN", "abc");
    expect(shortSecret.isSecret).toBe(true);
    expect(shortSecret.maskedValue).toBe("••••");

    const envRef = maskEnvEntry("GITHUB_TOKEN", "${GITHUB_TOKEN}");
    expect(envRef.isSecret).toBe(false);
    expect(envRef.isEnvRef).toBe(true);
    expect(envRef.maskedValue).toBe("${GITHUB_TOKEN}");

    const plain = maskEnvEntry("NODE_ENV", "production");
    expect(plain.isSecret).toBe(false);
    expect(plain.maskedValue).toBe("production");

    const dbUrl = maskEnvEntry("DATABASE_URL", "postgres://admin:TopSecretPass99@db.internal:5432/prod");
    expect(dbUrl.isSecret).toBe(true);
    expect(dbUrl.maskedValue).toBe("postgres://admin:••••@db.internal:5432/prod");
    expect(dbUrl.maskedValue).not.toContain("TopSecretPass99");

    const maskedUrl = maskUrlForDisplay("https://mcp.example.com/sse?api_key=mySuperSecret8899");
    expect(maskedUrl).toContain("••••8899");
    expect(maskedUrl).not.toContain("mySuperSecret");
  });
});

describe("Codex TOML Parser & Non-Destructive Sync", () => {
  it("parses multiline arrays, inline env tables, and quoted server names, and syncs cleanly", () => {
    const sample = [
      "# Keep this header comment",
      'model = "o3"',
      "",
      "[features]",
      "web_search = true",
      "",
      "[mcp_servers.old_server]",
      'command = "node"',
      'args = ["old.js"]',
      "",
      '[mcp_servers."dotted.srv"]',
      'url = "https://example.com/mcp"',
      "",
      '[mcp_servers."dotted.srv".env]',
      'API_KEY = "sk-test-9999"',
      "",
      '[projects."/repo"]',
      'trust_level = "trusted"',
      "",
    ].join("\n");

    const parsed = parseCodexTomlMcpServers(sample);
    expect(Object.keys(parsed.active).sort()).toEqual(["dotted.srv", "old_server"]);
    expect(parsed.active["dotted.srv"].env?.API_KEY).toBe("sk-test-9999");

    const synced = syncCodexTomlMcpServers(sample, {
      github: {
        command: "npx",
        args: ["-y", "@modelcontextprotocol/server-github"],
        env: { GITHUB_TOKEN: "ghp_realSecret7777" },
      },
      "my.server": {
        url: "https://mcp.test/http",
        headers: { Authorization: "Bearer tok_12345678" },
      },
    });

    // Preserved top-level keys, comments, and unrelated tables
    expect(synced).toContain("# Keep this header comment");
    expect(synced).toContain('model = "o3"');
    expect(synced).toContain("[features]");
    expect(synced).toContain("web_search = true");
    expect(synced).toContain('[projects."/repo"]');
    expect(synced).toContain('trust_level = "trusted"');

    // Old MCP servers replaced with new ones
    expect(synced).not.toContain("old_server");
    expect(synced).not.toContain("dotted.srv");

    // Re-parse verifies lossless round-trip
    const reparsed = parseCodexTomlMcpServers(synced);
    expect(Object.keys(reparsed.active).sort()).toEqual(["github", "my.server"]);
    expect(reparsed.active.github.env?.GITHUB_TOKEN).toBe("ghp_realSecret7777");
    expect(reparsed.active["my.server"].headers?.Authorization).toBe("Bearer tok_12345678");
  });
});

describe("Multi-Agent Inventory, Safety Guards, Profiles, Diff, Atomic Apply & Rollback", () => {
  it("refuses to touch Antigravity ~/.gemini/config/config.json", () => {
    expect(() =>
      assertSafeConfigPath("antigravity", "/Users/test/.gemini/config/config.json")
    ).toThrow(/Refusing to touch/);
    expect(() =>
      assertSafeConfigPath("antigravity", "/Users/test/.gemini/config/mcp_config.json")
    ).not.toThrow();
  });

  it("discovers all 4 agent configs, masks secrets in views, and stores real configs in 0600 library", () => {
    const { homeDir, dataDir } = makeSandbox();
    seedMultiAgentFixtures(homeDir);

    const inventory = new McpInventory({ homeDir, dataDir });
    const scan = inventory.scanAndSyncLibrary();

    const serverIds = scan.servers.map((s) => s.id).sort();
    expect(serverIds).toEqual([
      "context7",
      "figma",
      "github",
      "my.custom-api",
      "playwright",
      "postgres",
    ]);

    // Check library.json exists with 0600 permissions and preserves real secrets on disk
    const stat = fs.statSync(inventory.libraryPath);
    expect(stat.mode & 0o777).toBe(0o600);
    const lib = inventory.loadLibrary();
    expect(lib.github.definition.env?.GITHUB_TOKEN).toBe("ghp_superSecretTokenValue1234");

    // Check UI/LLM view masks ALL secrets completely!
    const serializedView = JSON.stringify(scan.servers);
    expect(serializedView).not.toContain("ghp_superSecretTokenValue1234");
    expect(serializedView).not.toContain("TopSecretPass99");
    expect(serializedView).not.toContain("figma_pat_live_secret_9876");
    expect(serializedView).not.toContain("sk-live-codex-secret-5544");

    const ghView = scan.servers.find((s) => s.id === "github")!;
    const tokBadge = ghView.env.find((e) => e.key === "GITHUB_TOKEN")!;
    expect(tokBadge.isSecret).toBe(true);
    expect(tokBadge.maskedValue).toBe("••••1234");
  });

  it("computes accurate dry-run diffs, applies atomically without losing Claude/Codex sibling settings, and rolls back cleanly", () => {
    const { homeDir, dataDir } = makeSandbox();
    seedMultiAgentFixtures(homeDir);

    const inventory = new McpInventory({ homeDir, dataDir });
    const engine = new ProfilesEngine(inventory);

    // 1. Starter profiles auto-seeded
    const profiles = engine.listProfiles();
    expect(profiles.map((p) => p.id)).toEqual([
      "minimal-fast",
      "frontend-web",
      "backend-data",
      "full-stack",
    ]);

    // 2. Create custom profile
    const custom = engine.saveProfile({
      name: "Lean GitHub + Context7",
      description: "Only GitHub and Context7 across all 4 agents",
      enabledServers: ["github", "context7"],
      targetAgents: ["antigravity", "claude", "cursor", "codex"],
    });
    expect(custom.id).toBe("lean-github-context7");

    // 3. Dry-run preview must NOT touch disk
    const claudeBefore = fs.readFileSync(path.join(homeDir, ".claude.json"), "utf8");
    const codexBefore = fs.readFileSync(path.join(homeDir, ".codex", "config.toml"), "utf8");
    const agyConfigBefore = fs.readFileSync(
      path.join(homeDir, ".gemini", "config", "config.json"),
      "utf8"
    );

    const preview = engine.previewApply({ profileId: custom.id });
    expect(preview.hasAnyChanges).toBe(true);
    expect(preview.totalAdded).toBeGreaterThan(0);
    expect(preview.totalDisabled).toBeGreaterThan(0);

    // Antigravity: github (=), context7 (=), playwright (-)
    const agyDiff = preview.agents.find((a) => a.agent === "antigravity")!;
    expect(agyDiff.entries.find((e) => e.serverId === "playwright")?.action).toBe("disabled");
    expect(agyDiff.entries.find((e) => e.serverId === "github")?.action).toBe("unchanged");
    expect(agyDiff.tokenDelta).toBeLessThan(0); // Removing playwright saves tokens!

    // Confirm zero disk writes happened during preview
    expect(fs.readFileSync(path.join(homeDir, ".claude.json"), "utf8")).toBe(claudeBefore);
    expect(fs.readFileSync(path.join(homeDir, ".codex", "config.toml"), "utf8")).toBe(codexBefore);

    // 4. Atomic apply with automatic backup
    const applied = engine.applyProfile({ profileId: custom.id });
    expect(applied.ok).toBe(true);
    expect(applied.backupId).toBeTruthy();
    expect(applied.appliedAgents.sort()).toEqual(["antigravity", "claude", "codex", "cursor"]);

    // Verify Antigravity config.json was NEVER touched
    expect(
      fs.readFileSync(path.join(homeDir, ".gemini", "config", "config.json"), "utf8")
    ).toBe(agyConfigBefore);

    // Verify Claude ~/.claude.json preserved ALL non-MCP keys intact!
    const claudeAfter = JSON.parse(fs.readFileSync(path.join(homeDir, ".claude.json"), "utf8"));
    expect(claudeAfter.numStartups).toBe(42);
    expect(claudeAfter.oauthAccount.email).toBe("dev@example.com");
    expect(claudeAfter.projects["/Users/dev/app"].hasTrustDialogAccepted).toBe(true);
    expect(Object.keys(claudeAfter.mcpServers).sort()).toEqual(["context7", "github"]);
    // Real secret preserved on disk!
    expect(claudeAfter.mcpServers.github.env.GITHUB_TOKEN).toBe("ghp_superSecretTokenValue1234");

    // Verify Codex ~/.codex/config.toml preserved non-MCP keys & comments intact!
    const codexAfter = fs.readFileSync(path.join(homeDir, ".codex", "config.toml"), "utf8");
    expect(codexAfter).toContain("# User Codex configuration");
    expect(codexAfter).toContain('model = "gpt-5"');
    expect(codexAfter).toContain("unified_exec = true");
    expect(codexAfter).toContain('[projects."/Users/dev/app"]');
    const codexParsed = parseCodexTomlMcpServers(codexAfter);
    expect(Object.keys(codexParsed.active).sort()).toEqual(["context7", "github"]);
    expect(codexParsed.active.github.env?.GITHUB_TOKEN).toBe("ghp_superSecretTokenValue1234");

    // Verify disabled servers (playwright, postgres, figma) are STILL safe in Switchboard Library!
    const libraryAfter = inventory.loadLibrary();
    expect(libraryAfter.playwright).toBeDefined();
    expect(libraryAfter.postgres.definition.env?.DATABASE_URL).toContain("TopSecretPass99");
    expect(libraryAfter.figma.definition.headers?.Authorization).toContain("figma_pat_live_secret_9876");

    // 5. Rollback restores exact pre-apply state across all 4 agents!
    const rollback = engine.rollbackBackup(applied.backupId!);
    expect(rollback.ok).toBe(true);
    expect(rollback.preRollbackBackupId).toBeTruthy();

    expect(fs.readFileSync(path.join(homeDir, ".claude.json"), "utf8")).toBe(claudeBefore);
    expect(fs.readFileSync(path.join(homeDir, ".codex", "config.toml"), "utf8")).toBe(codexBefore);

    const postRollbackScan = inventory.scanAndSyncLibrary();
    expect(postRollbackScan.scans.antigravity.active.playwright).toBeDefined();
    expect(postRollbackScan.scans.claude.active.postgres).toBeDefined();
    expect(postRollbackScan.scans.cursor.active.figma).toBeDefined();
  });

  it("previews, syncs and rolls back Rovo CLI servers with explicit transports", () => {
    const { homeDir, dataDir } = makeSandbox();
    const inventory = new McpInventory({ homeDir, dataDir });
    const engine = new ProfilesEngine(inventory);
    const config = path.join(homeDir, ".rovo", "mcp.json");
    const stream = { url: "https://example.com/events", transport: "sse", enable_instructions: false };
    const original = JSON.stringify({ other: true, mcpServers: { stream } });
    fs.mkdirSync(path.dirname(config), { recursive: true });
    fs.writeFileSync(config, original);
    const local = { command: "node", args: ["server.js"], env: { MODE: "test" } };
    const headers = { Authorization: "Bearer exampleSecret1234" };
    fs.writeFileSync(path.join(homeDir, ".claude.json"), JSON.stringify({
      mcpServers: { local, remote: { httpUrl: "https://example.com/mcp", headers } },
    }));

    const scan = inventory.scanAndSyncLibrary();
    expect(scan.scans.rovo.active.stream.transport).toBe("sse");
    expect(JSON.stringify(scan.servers)).not.toContain("exampleSecret1234");
    const preview = engine.syncAcrossAgents({ mode: "union", targetAgents: ["rovo"], dryRun: true });
    expect(preview.preview.totalAdded).toBe(2);
    expect(fs.readFileSync(config, "utf8")).toBe(original);

    const result = engine.syncAcrossAgents({ mode: "union", targetAgents: ["rovo"], dryRun: false });
    expect(result.execution?.appliedAgents).toEqual(["rovo"]);
    expect(JSON.parse(fs.readFileSync(config, "utf8"))).toEqual({
      other: true,
      mcpServers: {
        stream,
        local: { ...local, transport: "stdio" },
        remote: { url: "https://example.com/mcp", transport: "http", headers },
      },
    });
    expect(engine.rollbackBackup(result.execution!.backupId!).ok).toBe(true);
    expect(fs.readFileSync(config, "utf8")).toBe(original);
  });

  it("supports cross-agent mirror and union sync with dryRun and live apply", () => {
    const { homeDir, dataDir } = makeSandbox();
    seedMultiAgentFixtures(homeDir);

    const inventory = new McpInventory({ homeDir, dataDir });
    const engine = new ProfilesEngine(inventory);

    const dryMirror = engine.syncAcrossAgents({
      mode: "mirror",
      sourceAgent: "antigravity",
      targetAgents: ["cursor"],
      dryRun: true,
    });
    expect(dryMirror.dryRun).toBe(true);
    expect(dryMirror.preview.agents).toHaveLength(1);
    expect(dryMirror.preview.agents[0].agent).toBe("cursor");
    expect(dryMirror.preview.totalAdded).toBe(3); // github, playwright, context7
    expect(dryMirror.preview.totalDisabled).toBe(1); // figma

    const liveUnion = engine.syncAcrossAgents({
      mode: "union",
      targetAgents: ["antigravity", "cursor"],
      dryRun: false,
    });
    expect(liveUnion.dryRun).toBe(false);
    expect(liveUnion.execution?.backupId).toBeTruthy();

    const scanAfter = inventory.scanAndSyncLibrary();
    expect(Object.keys(scanAfter.scans.antigravity.active).sort()).toEqual([
      "context7",
      "figma",
      "github",
      "my.custom-api",
      "playwright",
      "postgres",
    ]);
    expect(Object.keys(scanAfter.scans.cursor.active).sort()).toEqual([
      "context7",
      "figma",
      "github",
      "my.custom-api",
      "playwright",
      "postgres",
    ]);
  });
});
