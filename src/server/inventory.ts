import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  AGENT_LABELS,
  ALL_AGENTS,
  type AgentConfigStatus,
  type AgentId,
  type LibraryServerRecord,
  type MaskedServerView,
  type McpServerDefinition,
  type ServerCategoryTag,
  type TransportType,
} from "../shared/types.js";
import {
  maskArgsForDisplay,
  maskDefinitionForDisplay,
  maskEnvEntry,
  maskUrlForDisplay,
} from "./secrets.js";
import { parseCodexTomlMcpServers, syncCodexTomlMcpServers } from "./toml.js";

export interface InventoryOptions {
  dataDir?: string;
  homeDir?: string;
  agentPaths?: Partial<Record<AgentId, string>>;
}

export interface AgentScanResult {
  agent: AgentId;
  label: string;
  configPath: string;
  exists: boolean;
  /** All servers parsed from config (including disabled ones) */
  all: Record<string, McpServerDefinition>;
  /** Only active (enabled) servers */
  active: Record<string, McpServerDefinition>;
  parseError?: string;
}

interface LibraryFileSchema {
  version: 1;
  updatedAt: string;
  servers: Record<string, LibraryServerRecord>;
}

const KNOWN_JSON_KEYS = new Set([
  "command",
  "args",
  "url",
  "serverUrl",
  "httpUrl",
  "env",
  "headers",
  "cwd",
  "disabled",
  "transport",
  "type",
]);

const KNOWN_TOKEN_ESTIMATES: Array<{ pattern: RegExp; tokens: number }> = [
  { pattern: /\bgithub\b/i, tokens: 4200 },
  { pattern: /\b(playwright|puppeteer|chrome-devtools|browser)\b/i, tokens: 3800 },
  { pattern: /\bsupabase\b/i, tokens: 3600 },
  { pattern: /\b(cloudflare|aws|gcp|terraform|kubernetes|k8s)\b/i, tokens: 3400 },
  { pattern: /\bstripe\b/i, tokens: 3200 },
  { pattern: /\b(blender|unreal|unity)\b/i, tokens: 2900 },
  { pattern: /\b(linear|jira|notion|slack|atlassian|confluence)\b/i, tokens: 2800 },
  { pattern: /\b(figma|canva|stitch)\b/i, tokens: 2500 },
  { pattern: /\b(docker|sentry|datadog|vercel|netlify)\b/i, tokens: 2300 },
  { pattern: /\b(filesystem|fs|git)\b/i, tokens: 1800 },
  { pattern: /\b(postgres|postgresql|mysql|sqlite|mongo|redis|prisma|duckdb)\b/i, tokens: 1500 },
  { pattern: /\b(switchboard|find-my-skill|xray|doctor|blackbox)\b/i, tokens: 1100 },
  { pattern: /\b(context7|docs|gemini-api|fetch|memory|sequential|time|brave|exa|tavily)\b/i, tokens: 900 },
];

const TAG_RULES: Array<{ tag: ServerCategoryTag; pattern: RegExp }> = [
  {
    tag: "minimal",
    pattern:
      /\b(context7|memory|sequential|fetch|time|filesystem|docs|search|switchboard|find-my-skill|gemini-api)\b/i,
  },
  {
    tag: "frontend",
    pattern:
      /\b(react|next|vite|playwright|puppeteer|browser|chrome|devtools|css|tailwind|storybook|vercel|netlify|ui|web|frontend|stitch|figma)\b/i,
  },
  {
    tag: "backend",
    pattern:
      /\b(postgres|postgresql|mysql|sqlite|mongo|redis|supabase|prisma|graphql|docker|k8s|kubernetes|aws|gcp|cloudflare|stripe|auth|api|backend|sentry|datadog|linear|jira|github|gitlab)\b/i,
  },
  {
    tag: "data",
    pattern:
      /\b(postgres|postgresql|mysql|sqlite|mongo|redis|supabase|bigquery|snowflake|duckdb|analytics|looker|sql|db|database|data)\b/i,
  },
  {
    tag: "devops",
    pattern:
      /\b(docker|kubernetes|k8s|terraform|aws|gcp|cloudflare|vercel|netlify|github|gitlab|ci|deploy|sentry|datadog)\b/i,
  },
  {
    tag: "design",
    pattern: /\b(figma|canva|stitch|blender|image|design|ui|sketch)\b/i,
  },
  {
    tag: "ai",
    pattern: /\b(gemini|openai|anthropic|huggingface|langchain|vector|pinecone|qdrant|memory|sequential)\b/i,
  },
  {
    tag: "docs",
    pattern: /\b(context7|docs|notion|confluence|wiki|documentation|gemini-api-docs)\b/i,
  },
];

export function atomicWriteFile(filePath: string, content: string, mode = 0o600): void {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = path.join(
    dir,
    `.${path.basename(filePath)}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}.tmp`
  );
  fs.writeFileSync(tmpPath, content, { encoding: "utf8", mode });
  try {
    fs.chmodSync(tmpPath, mode);
  } catch {
    // Ignore chmod failures on filesystems that don't support POSIX permissions
  }
  fs.renameSync(tmpPath, filePath);
}

/**
 * Hard safety invariant: Antigravity's `~/.gemini/config/config.json` must NEVER be written or touched.
 * MCP Switchboard only manages `~/.gemini/config/mcp_config.json`.
 */
export function assertSafeConfigPath(agent: AgentId, targetPath: string): void {
  const normalized = path.resolve(targetPath);
  const base = path.basename(normalized).toLowerCase();
  const parent = path.basename(path.dirname(normalized)).toLowerCase();
  if (agent === "antigravity" && base === "config.json") {
    throw new Error(
      `Refusing to touch Antigravity main settings file (${normalized}). MCP Switchboard only manages mcp_config.json.`
    );
  }
  if (base === "config.json" && parent === "config" && normalized.includes(".gemini")) {
    throw new Error(
      `Refusing to touch Antigravity ~/.gemini/config/config.json (${normalized}).`
    );
  }
}

export function inferTransport(def: McpServerDefinition): TransportType {
  if (def.transport) return def.transport;
  if (def.url && !def.command) {
    return /\/sse(\b|\/|\?|$)/i.test(def.url) ? "sse" : "http";
  }
  return "stdio";
}

export function autoTagServer(id: string, def: McpServerDefinition): ServerCategoryTag[] {
  const haystack = [id, def.command ?? "", ...(def.args ?? []), def.url ?? ""].join(" ");
  const tags: ServerCategoryTag[] = [];
  for (const rule of TAG_RULES) {
    if (rule.pattern.test(haystack)) {
      tags.push(rule.tag);
    }
  }
  if (tags.length === 0) {
    tags.push("utility");
  }
  return tags;
}

export function estimateServerTokens(id: string, def: McpServerDefinition): number {
  const haystack = [id, def.command ?? "", ...(def.args ?? []), def.url ?? ""].join(" ");
  for (const entry of KNOWN_TOKEN_ESTIMATES) {
    if (entry.pattern.test(haystack)) {
      return entry.tokens;
    }
  }
  const base = def.url && !def.command ? 1500 : 1200;
  const envBonus = def.env ? Math.min(600, Object.keys(def.env).length * 150) : 0;
  return base + envBonus;
}

function normalizeStringMap(raw: unknown): Record<string, string> | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (v !== undefined && v !== null) {
      out[k] = String(v);
    }
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function parseJsonServerEntry(raw: unknown): McpServerDefinition | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const rec = raw as Record<string, unknown>;
  const def: McpServerDefinition = {};

  if (typeof rec.command === "string") def.command = rec.command;
  if (Array.isArray(rec.args)) def.args = rec.args.map((a) => String(a));

  if (typeof rec.url === "string") {
    def.url = rec.url;
  } else if (typeof rec.serverUrl === "string") {
    def.url = rec.serverUrl;
    def.extra = { ...(def.extra ?? {}), __urlKey: "serverUrl" };
  } else if (typeof rec.httpUrl === "string") {
    def.url = rec.httpUrl;
    def.extra = { ...(def.extra ?? {}), __urlKey: "httpUrl" };
  }

  if (typeof rec.cwd === "string") def.cwd = rec.cwd;
  const env = normalizeStringMap(rec.env);
  if (env) def.env = env;
  const headers = normalizeStringMap(rec.headers);
  if (headers) def.headers = headers;

  const rawTransport = typeof rec.transport === "string" ? rec.transport : typeof rec.type === "string" ? rec.type : undefined;
  if (rawTransport) {
    const t = rawTransport.toLowerCase();
    if (t === "stdio" || t === "http" || t === "sse") {
      def.transport = t;
    } else if (t === "streamable-http" || t === "streamablehttp") {
      def.transport = "http";
    }
  } else {
    def.transport = inferTransport(def);
  }

  if (rec.disabled === true) {
    def.disabled = true;
  }

  const extra: Record<string, unknown> = { ...(def.extra ?? {}) };
  for (const [k, v] of Object.entries(rec)) {
    if (!KNOWN_JSON_KEYS.has(k) && v !== undefined) {
      extra[k] = v;
    }
  }
  if (Object.keys(extra).length > 0) {
    def.extra = extra;
  }

  if (!def.command && !def.url) return null;
  return def;
}

function serializeJsonServerEntry(agent: AgentId, def: McpServerDefinition): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (def.command !== undefined) out.command = def.command;
  if (def.args && def.args.length > 0) out.args = [...def.args];

  if (def.url !== undefined) {
    const preferredUrlKey =
      agent === "antigravity" && def.extra?.__urlKey === "serverUrl"
        ? "serverUrl"
        : agent !== "rovo" && def.extra?.__urlKey === "httpUrl"
          ? "httpUrl"
          : "url";
    out[preferredUrlKey] = def.url;
  }

  if (def.cwd !== undefined) out.cwd = def.cwd;
  if (def.env && Object.keys(def.env).length > 0) {
    const sortedEnv: Record<string, string> = {};
    for (const k of Object.keys(def.env).sort((a, b) => a.localeCompare(b))) {
      sortedEnv[k] = def.env[k];
    }
    out.env = sortedEnv;
  }
  if (def.headers && Object.keys(def.headers).length > 0) {
    const sortedHeaders: Record<string, string> = {};
    for (const k of Object.keys(def.headers).sort((a, b) => a.localeCompare(b))) {
      sortedHeaders[k] = def.headers[k];
    }
    out.headers = sortedHeaders;
  }
  if (def.extra) {
    for (const [k, v] of Object.entries(def.extra)) {
      if (!k.startsWith("__") && v !== undefined) {
        out[k] = v;
      }
    }
  }
  if (agent === "rovo") out.transport = inferTransport(def);
  return out;
}

function deepEqualStringRecord(a?: Record<string, string>, b?: Record<string, string>): boolean {
  const ka = a ? Object.keys(a).sort() : [];
  const kb = b ? Object.keys(b).sort() : [];
  if (ka.length !== kb.length) return false;
  for (let i = 0; i < ka.length; i++) {
    if (ka[i] !== kb[i] || a![ka[i]] !== b![kb[i]]) return false;
  }
  return true;
}

function deepEqualStringArray(a?: string[], b?: string[]): boolean {
  const aa = a ?? [];
  const bb = b ?? [];
  if (aa.length !== bb.length) return false;
  for (let i = 0; i < aa.length; i++) {
    if (aa[i] !== bb[i]) return false;
  }
  return true;
}

/**
 * Compares two MCP server definitions semantically and returns masked field-level changes.
 * Empty array means the definitions are functionally identical.
 */
export function diffServerDefinitions(
  current: McpServerDefinition,
  desired: McpServerDefinition
): string[] {
  const changes: string[] = [];
  if ((current.command ?? "") !== (desired.command ?? "")) {
    changes.push(`command: "${current.command ?? "none"}" → "${desired.command ?? "none"}"`);
  }
  if (!deepEqualStringArray(current.args, desired.args)) {
    const curMasked = (maskArgsForDisplay(current.args) ?? []).join(" ");
    const desMasked = (maskArgsForDisplay(desired.args) ?? []).join(" ");
    changes.push(`args: [${curMasked}] → [${desMasked}]`);
  }
  if ((current.url ?? "") !== (desired.url ?? "")) {
    changes.push(
      `url: "${maskUrlForDisplay(current.url) ?? "none"}" → "${maskUrlForDisplay(desired.url) ?? "none"}"`
    );
  }
  if ((current.cwd ?? "") !== (desired.cwd ?? "")) {
    changes.push(`cwd: "${current.cwd ?? "none"}" → "${desired.cwd ?? "none"}"`);
  }
  if (!deepEqualStringRecord(current.env, desired.env)) {
    const curEnv = current.env ?? {};
    const desEnv = desired.env ?? {};
    const allKeys = Array.from(new Set([...Object.keys(curEnv), ...Object.keys(desEnv)])).sort();
    for (const k of allKeys) {
      if (!(k in curEnv)) {
        const masked = maskEnvEntry(k, desEnv[k]);
        changes.push(`env.${k} added (${masked.maskedValue})`);
      } else if (!(k in desEnv)) {
        changes.push(`env.${k} removed`);
      } else if (curEnv[k] !== desEnv[k]) {
        const before = maskEnvEntry(k, curEnv[k]);
        const after = maskEnvEntry(k, desEnv[k]);
        changes.push(`env.${k} updated (${before.maskedValue} → ${after.maskedValue})`);
      }
    }
  }
  if (!deepEqualStringRecord(current.headers, desired.headers)) {
    const curH = current.headers ?? {};
    const desH = desired.headers ?? {};
    const allKeys = Array.from(new Set([...Object.keys(curH), ...Object.keys(desH)])).sort();
    for (const k of allKeys) {
      if (!(k in curH)) {
        const masked = maskEnvEntry(k, desH[k]);
        changes.push(`header.${k} added (${masked.maskedValue})`);
      } else if (!(k in desH)) {
        changes.push(`header.${k} removed`);
      } else if (curH[k] !== desH[k]) {
        const before = maskEnvEntry(k, curH[k]);
        const after = maskEnvEntry(k, desH[k]);
        changes.push(`header.${k} updated (${before.maskedValue} → ${after.maskedValue})`);
      }
    }
  }
  return changes;
}

function definitionRichness(def: McpServerDefinition): number {
  let score = 0;
  if (def.command) score += 2;
  if (def.url) score += 2;
  if (def.args) score += def.args.length;
  if (def.env) score += Object.keys(def.env).length * 3;
  if (def.headers) score += Object.keys(def.headers).length * 3;
  if (def.cwd) score += 1;
  return score;
}

export class McpInventory {
  readonly dataDir: string;
  readonly homeDir: string;
  readonly libraryPath: string;
  readonly agentPaths: Record<AgentId, string>;

  constructor(options: InventoryOptions = {}) {
    this.homeDir = options.homeDir
      ? path.resolve(options.homeDir)
      : process.env.MCP_SWITCHBOARD_HOME
        ? path.resolve(process.env.MCP_SWITCHBOARD_HOME)
        : os.homedir();

    this.dataDir = options.dataDir
      ? path.resolve(options.dataDir)
      : path.join(this.homeDir, ".mcp-switchboard");

    this.libraryPath = path.join(this.dataDir, "library.json");

    this.agentPaths = {
      antigravity:
        options.agentPaths?.antigravity ??
        path.join(this.homeDir, ".gemini", "config", "mcp_config.json"),
      claude: options.agentPaths?.claude ?? path.join(this.homeDir, ".claude.json"),
      cursor: options.agentPaths?.cursor ?? path.join(this.homeDir, ".cursor", "mcp.json"),
      rovo: options.agentPaths?.rovo ?? path.join(this.homeDir, ".rovo", "mcp.json"),
      codex: options.agentPaths?.codex ?? path.join(this.homeDir, ".codex", "config.toml"),
    };

    for (const agent of ALL_AGENTS) {
      assertSafeConfigPath(agent, this.agentPaths[agent]);
    }

    fs.mkdirSync(this.dataDir, { recursive: true, mode: 0o700 });
  }

  getAgentConfigPath(agent: AgentId): string {
    return this.agentPaths[agent];
  }

  readAgentConfig(agent: AgentId): AgentScanResult {
    const configPath = this.agentPaths[agent];
    const label = AGENT_LABELS[agent];

    if (!fs.existsSync(configPath)) {
      return { agent, label, configPath, exists: false, all: {}, active: {} };
    }

    try {
      const rawText = fs.readFileSync(configPath, "utf8");
      if (agent === "codex") {
        const parsed = parseCodexTomlMcpServers(rawText);
        return {
          agent,
          label,
          configPath,
          exists: true,
          all: parsed.all,
          active: parsed.active,
        };
      }

      if (!rawText.trim()) {
        return { agent, label, configPath, exists: true, all: {}, active: {} };
      }

      const json = JSON.parse(rawText) as Record<string, unknown>;
      const rawServers =
        json && typeof json === "object" && typeof json.mcpServers === "object" && json.mcpServers !== null
          ? (json.mcpServers as Record<string, unknown>)
          : {};

      const all: Record<string, McpServerDefinition> = {};
      const active: Record<string, McpServerDefinition> = {};

      for (const [name, entry] of Object.entries(rawServers)) {
        const parsed = parseJsonServerEntry(entry);
        if (!parsed) continue;
        all[name] = parsed;
        if (!parsed.disabled) {
          active[name] = parsed;
        }
      }

      return { agent, label, configPath, exists: true, all, active };
    } catch (err) {
      return {
        agent,
        label,
        configPath,
        exists: true,
        all: {},
        active: {},
        parseError: err instanceof Error ? err.message : String(err),
      };
    }
  }

  readAllAgentConfigs(): Record<AgentId, AgentScanResult> {
    return {
      antigravity: this.readAgentConfig("antigravity"),
      claude: this.readAgentConfig("claude"),
      cursor: this.readAgentConfig("cursor"),
      codex: this.readAgentConfig("codex"),
      rovo: this.readAgentConfig("rovo"),
    };
  }

  loadLibrary(): Record<string, LibraryServerRecord> {
    if (!fs.existsSync(this.libraryPath)) {
      return {};
    }
    try {
      const raw = JSON.parse(fs.readFileSync(this.libraryPath, "utf8")) as Partial<LibraryFileSchema>;
      if (raw && typeof raw.servers === "object" && raw.servers !== null) {
        return raw.servers;
      }
    } catch {
      // Corrupt or unreadable library — start clean and re-populate from configs
    }
    return {};
  }

  saveLibrary(servers: Record<string, LibraryServerRecord>): void {
    const payload: LibraryFileSchema = {
      version: 1,
      updatedAt: new Date().toISOString(),
      servers,
    };
    atomicWriteFile(this.libraryPath, `${JSON.stringify(payload, null, 2)}\n`, 0o600);
  }

  /**
   * Scans all agent configs and merges every discovered server into Switchboard's local
   * `library.json` (mode 0600) so toggling a server OFF never loses its configuration.
   */
  scanAndSyncLibrary(): {
    library: Record<string, LibraryServerRecord>;
    scans: Record<AgentId, AgentScanResult>;
    agents: AgentConfigStatus[];
    servers: MaskedServerView[];
    scannedAt: string;
    totalLibraryTokens: number;
  } {
    const now = new Date().toISOString();
    const scans = this.readAllAgentConfigs();
    const library = this.loadLibrary();
    let changed = !fs.existsSync(this.libraryPath);

    for (const agent of ALL_AGENTS) {
      const scan = scans[agent];
      for (const [id, rawDef] of Object.entries(scan.all)) {
        // Strip transient disabled flag when saving canonical definition to library
        const cleanDef: McpServerDefinition = { ...rawDef };
        delete cleanDef.disabled;

        const existing = library[id];
        if (!existing) {
          library[id] = {
            id,
            definition: cleanDef,
            discoveredFrom: [agent],
            tags: autoTagServer(id, cleanDef),
            estimatedTokens: estimateServerTokens(id, cleanDef),
            addedAt: now,
            updatedAt: now,
          };
          changed = true;
        } else {
          if (!existing.discoveredFrom.includes(agent)) {
            existing.discoveredFrom = [...existing.discoveredFrom, agent];
            changed = true;
          }
          // If the discovered definition is strictly richer (e.g. has env vars missing from an earlier stub)
          // and shares the same command/url, enrich missing env keys without overwriting existing values.
          if (
            definitionRichness(cleanDef) > definitionRichness(existing.definition) &&
            (cleanDef.command === existing.definition.command || cleanDef.url === existing.definition.url)
          ) {
            if (cleanDef.env) {
              existing.definition.env = { ...cleanDef.env, ...(existing.definition.env ?? {}) };
              changed = true;
            }
            if (cleanDef.headers) {
              existing.definition.headers = {
                ...cleanDef.headers,
                ...(existing.definition.headers ?? {}),
              };
              changed = true;
            }
          }
        }
      }
    }

    if (changed) {
      this.saveLibrary(library);
    }

    const agents: AgentConfigStatus[] = ALL_AGENTS.map((agent) => {
      const scan = scans[agent];
      const activeServers = Object.keys(scan.active).sort((a, b) => a.localeCompare(b));
      const estimatedTokens = activeServers.reduce((sum, id) => {
        const libRec = library[id];
        return sum + (libRec ? libRec.estimatedTokens : estimateServerTokens(id, scan.active[id]));
      }, 0);
      return {
        agent,
        label: scan.label,
        configPath: scan.configPath,
        exists: scan.exists,
        serverCount: activeServers.length,
        activeServers,
        estimatedTokens,
        parseError: scan.parseError,
      };
    });

    const servers: MaskedServerView[] = Object.values(library)
      .sort((a, b) => a.id.localeCompare(b.id))
      .map((record) => {
        const masked = maskDefinitionForDisplay(record.definition);
        const activeIn: AgentId[] = [];
        const driftedIn: AgentId[] = [];
        for (const agent of ALL_AGENTS) {
          const activeDef = scans[agent].active[record.id];
          if (activeDef) {
            activeIn.push(agent);
            if (diffServerDefinitions(activeDef, record.definition).length > 0) {
              driftedIn.push(agent);
            }
          }
        }
        return {
          id: record.id,
          transport: inferTransport(record.definition),
          command: masked.command,
          args: masked.args,
          url: masked.url,
          cwd: masked.cwd,
          env: masked.env,
          headers: masked.headers,
          discoveredFrom: record.discoveredFrom,
          activeIn,
          driftedIn,
          tags: record.tags,
          estimatedTokens: record.estimatedTokens,
          notes: record.notes,
          updatedAt: record.updatedAt,
        };
      });

    const totalLibraryTokens = servers.reduce((sum, s) => sum + s.estimatedTokens, 0);

    return {
      library,
      scans,
      agents,
      servers,
      scannedAt: now,
      totalLibraryTokens,
    };
  }

  addOrUpdateLibraryServer(input: {
    id: string;
    command?: string;
    args?: string[];
    url?: string;
    transport?: TransportType;
    env?: Record<string, string>;
    headers?: Record<string, string>;
    cwd?: string;
    notes?: string;
    tags?: ServerCategoryTag[];
  }): LibraryServerRecord {
    const id = input.id.trim();
    if (!id || !/^[A-Za-z0-9._-]+$/.test(id)) {
      throw new Error(
        `Invalid server ID "${input.id}". Use letters, numbers, dashes, underscores, or dots.`
      );
    }
    if (!input.command?.trim() && !input.url?.trim()) {
      throw new Error("A server must specify either a stdio command or an HTTP/SSE URL.");
    }

    const now = new Date().toISOString();
    const library = this.loadLibrary();
    const existing = library[id];

    const definition: McpServerDefinition = {};
    if (input.command?.trim()) definition.command = input.command.trim();
    if (input.args && input.args.length > 0) definition.args = input.args.map((a) => String(a));
    if (input.url?.trim()) definition.url = input.url.trim();
    if (input.cwd?.trim()) definition.cwd = input.cwd.trim();
    if (input.env && Object.keys(input.env).length > 0) {
      definition.env = { ...input.env };
    }
    if (input.headers && Object.keys(input.headers).length > 0) {
      definition.headers = { ...input.headers };
    }
    definition.transport = input.transport ?? inferTransport(definition);

    const record: LibraryServerRecord = {
      id,
      definition,
      discoveredFrom: existing?.discoveredFrom ?? [],
      tags: input.tags && input.tags.length > 0 ? input.tags : autoTagServer(id, definition),
      estimatedTokens: estimateServerTokens(id, definition),
      notes: input.notes?.trim() || existing?.notes,
      addedAt: existing?.addedAt ?? now,
      updatedAt: now,
    };

    library[id] = record;
    this.saveLibrary(library);
    return record;
  }

  /**
   * Writes the desired active MCP server map to a specific agent config atomically,
   * preserving every non-MCP setting in JSON (`~/.claude.json`, `~/.gemini/config/mcp_config.json`,
   * `~/.cursor/mcp.json`) and TOML (`~/.codex/config.toml`).
   */
  writeAgentMcpConfig(agent: AgentId, desiredServers: Record<string, McpServerDefinition>): void {
    const configPath = this.agentPaths[agent];
    assertSafeConfigPath(agent, configPath);

    let existingMode = 0o600;
    if (fs.existsSync(configPath)) {
      try {
        existingMode = fs.statSync(configPath).mode & 0o777;
      } catch {
        existingMode = 0o600;
      }
    }

    if (agent === "codex") {
      const existingToml = fs.existsSync(configPath) ? fs.readFileSync(configPath, "utf8") : "";
      const nextToml = syncCodexTomlMcpServers(existingToml, desiredServers);
      atomicWriteFile(configPath, nextToml, existingMode || 0o600);
      return;
    }

    let rootObj: Record<string, unknown> = {};
    if (fs.existsSync(configPath)) {
      const raw = fs.readFileSync(configPath, "utf8").trim();
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          rootObj = parsed as Record<string, unknown>;
        } else {
          throw new Error(
            `Existing config at ${configPath} is not a JSON object; aborting safe merge.`
          );
        }
      }
    }

    const serializedServers: Record<string, unknown> = {};
    for (const name of Object.keys(desiredServers).sort((a, b) => a.localeCompare(b))) {
      serializedServers[name] = serializeJsonServerEntry(agent, desiredServers[name]);
    }

    const updatedRoot: Record<string, unknown> = {
      ...rootObj,
      mcpServers: serializedServers,
    };

    atomicWriteFile(configPath, `${JSON.stringify(updatedRoot, null, 2)}\n`, existingMode || 0o600);
  }
}
