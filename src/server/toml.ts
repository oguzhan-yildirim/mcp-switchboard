import type { McpServerDefinition, TransportType } from "../shared/types.js";

export interface ParsedCodexMcpResult {
  /** All discovered servers (including disabled ones) so the library never loses configs. */
  all: Record<string, McpServerDefinition>;
  /** Only active (enabled !== false) servers. */
  active: Record<string, McpServerDefinition>;
}

const KNOWN_SERVER_KEYS = new Set([
  "command",
  "args",
  "url",
  "cwd",
  "env",
  "http_headers",
  "headers",
  "enabled",
  "transport",
]);

function stripComment(line: string): string {
  let inDouble = false;
  let inSingle = false;
  let escaped = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (inDouble && ch === "\\") {
      escaped = true;
      continue;
    }
    if (!inSingle && ch === '"') {
      inDouble = !inDouble;
      continue;
    }
    if (!inDouble && ch === "'") {
      inSingle = !inSingle;
      continue;
    }
    if (!inDouble && !inSingle && ch === "#") {
      return line.slice(0, i);
    }
  }
  return line;
}

function splitDottedPath(raw: string): string[] {
  const parts: string[] = [];
  let cur = "";
  let inDouble = false;
  let inSingle = false;
  let escaped = false;
  let hasQuoted = false;

  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (escaped) {
      cur += unescapeChar(ch);
      escaped = false;
      continue;
    }
    if (inDouble) {
      if (ch === "\\") {
        escaped = true;
      } else if (ch === '"') {
        inDouble = false;
      } else {
        cur += ch;
      }
      continue;
    }
    if (inSingle) {
      if (ch === "'") {
        inSingle = false;
      } else {
        cur += ch;
      }
      continue;
    }
    if (ch === '"') {
      inDouble = true;
      hasQuoted = true;
    } else if (ch === "'") {
      inSingle = true;
      hasQuoted = true;
    } else if (ch === ".") {
      parts.push(hasQuoted ? cur : cur.trim());
      cur = "";
      hasQuoted = false;
    } else {
      cur += ch;
    }
  }
  if (cur.length > 0 || hasQuoted) {
    parts.push(hasQuoted ? cur : cur.trim());
  }
  return parts.filter((p) => p.length > 0);
}

function unescapeChar(ch: string): string {
  switch (ch) {
    case "n":
      return "\n";
    case "r":
      return "\r";
    case "t":
      return "\t";
    case '"':
      return '"';
    case "\\":
      return "\\";
    default:
      return ch;
  }
}

function parseQuotedString(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2) {
    let out = "";
    for (let i = 1; i < trimmed.length - 1; i++) {
      const ch = trimmed[i];
      if (ch === "\\" && i + 1 < trimmed.length - 1) {
        i++;
        out += unescapeChar(trimmed[i]);
      } else {
        out += ch;
      }
    }
    return out;
  }
  if (trimmed.startsWith("'") && trimmed.endsWith("'") && trimmed.length >= 2) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

function splitTopLevel(inner: string, sep: string): string[] {
  const parts: string[] = [];
  let cur = "";
  let inDouble = false;
  let inSingle = false;
  let escaped = false;
  let depthBracket = 0;
  let depthBrace = 0;

  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i];
    if (escaped) {
      cur += ch;
      escaped = false;
      continue;
    }
    if (inDouble && ch === "\\") {
      cur += ch;
      escaped = true;
      continue;
    }
    if (!inSingle && ch === '"') {
      inDouble = !inDouble;
      cur += ch;
      continue;
    }
    if (!inDouble && ch === "'") {
      inSingle = !inSingle;
      cur += ch;
      continue;
    }
    if (!inDouble && !inSingle) {
      if (ch === "[") depthBracket++;
      else if (ch === "]") depthBracket = Math.max(0, depthBracket - 1);
      else if (ch === "{") depthBrace++;
      else if (ch === "}") depthBrace = Math.max(0, depthBrace - 1);
      else if (ch === sep && depthBracket === 0 && depthBrace === 0) {
        parts.push(cur);
        cur = "";
        continue;
      }
    }
    cur += ch;
  }
  if (cur.trim().length > 0) {
    parts.push(cur);
  }
  return parts;
}

function findTopLevelEquals(line: string): number {
  let inDouble = false;
  let inSingle = false;
  let escaped = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (inDouble && ch === "\\") {
      escaped = true;
      continue;
    }
    if (!inSingle && ch === '"') inDouble = !inDouble;
    else if (!inDouble && ch === "'") inSingle = !inSingle;
    else if (!inDouble && !inSingle && ch === "=") return i;
  }
  return -1;
}

function parseTomlValue(raw: string): unknown {
  const v = raw.trim();
  if (!v) return "";
  if (v === "true") return true;
  if (v === "false") return false;
  if (/^[+-]?\d+$/.test(v)) return Number.parseInt(v, 10);
  if (/^[+-]?\d+\.\d+$/.test(v)) return Number.parseFloat(v);
  if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
    return parseQuotedString(v);
  }
  if (v.startsWith("[") && v.endsWith("]")) {
    const inner = v.slice(1, -1).trim();
    if (!inner) return [];
    return splitTopLevel(inner, ",")
      .map((item) => item.trim())
      .filter((item) => item.length > 0)
      .map((item) => parseTomlValue(item));
  }
  if (v.startsWith("{") && v.endsWith("}")) {
    const inner = v.slice(1, -1).trim();
    const obj: Record<string, unknown> = {};
    if (!inner) return obj;
    for (const pair of splitTopLevel(inner, ",")) {
      const eq = findTopLevelEquals(pair);
      if (eq === -1) continue;
      const key = parseQuotedString(pair.slice(0, eq).trim());
      const val = parseTomlValue(pair.slice(eq + 1));
      obj[key] = val;
    }
    return obj;
  }
  return v;
}

function hasUnbalancedDelimiters(text: string): boolean {
  let inDouble = false;
  let inSingle = false;
  let escaped = false;
  let brackets = 0;
  let braces = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (inDouble && ch === "\\") {
      escaped = true;
      continue;
    }
    if (!inSingle && ch === '"') inDouble = !inDouble;
    else if (!inDouble && ch === "'") inSingle = !inSingle;
    else if (!inDouble && !inSingle) {
      if (ch === "[") brackets++;
      else if (ch === "]") brackets--;
      else if (ch === "{") braces++;
      else if (ch === "}") braces--;
    }
  }
  return brackets > 0 || braces > 0;
}

function parseTableHeader(line: string): string[] | null {
  const trimmed = line.trim();
  if (!trimmed.startsWith("[") || !trimmed.endsWith("]")) return null;
  if (trimmed.startsWith("[[") && trimmed.endsWith("]]")) {
    return splitDottedPath(trimmed.slice(2, -2).trim());
  }
  return splitDottedPath(trimmed.slice(1, -1).trim());
}

/**
 * Parses `[mcp_servers.<name>]` sections (plus `.env` and `.http_headers` subtables)
 * from a Codex `~/.codex/config.toml` document.
 */
export function parseCodexTomlMcpServers(content: string): ParsedCodexMcpResult {
  const rawServers: Record<string, Record<string, unknown>> = {};
  const lines = content.split(/\r?\n/);

  let currentSection: string[] = [];

  for (let i = 0; i < lines.length; i++) {
    let cleaned = stripComment(lines[i]).trim();
    if (!cleaned) continue;

    const header = parseTableHeader(cleaned);
    if (header) {
      currentSection = header;
      if (currentSection[0] === "mcp_servers" && currentSection[1]) {
        rawServers[currentSection[1]] ??= {};
      }
      continue;
    }

    if (currentSection[0] !== "mcp_servers" || !currentSection[1]) {
      continue;
    }

    // Collect multiline array/inline-table values cleanly
    while (hasUnbalancedDelimiters(cleaned) && i + 1 < lines.length) {
      i++;
      cleaned += " " + stripComment(lines[i]).trim();
    }

    const eq = findTopLevelEquals(cleaned);
    if (eq === -1) continue;

    const key = parseQuotedString(cleaned.slice(0, eq).trim());
    const val = parseTomlValue(cleaned.slice(eq + 1));
    const serverName = currentSection[1];
    rawServers[serverName] ??= {};

    if (currentSection.length === 2) {
      rawServers[serverName][key] = val;
    } else if (currentSection.length === 3) {
      const sub = currentSection[2];
      const existingSub =
        typeof rawServers[serverName][sub] === "object" &&
        rawServers[serverName][sub] !== null &&
        !Array.isArray(rawServers[serverName][sub])
          ? (rawServers[serverName][sub] as Record<string, unknown>)
          : {};
      existingSub[key] = val;
      rawServers[serverName][sub] = existingSub;
    }
  }

  const all: Record<string, McpServerDefinition> = {};
  const active: Record<string, McpServerDefinition> = {};

  for (const [name, raw] of Object.entries(rawServers)) {
    const def: McpServerDefinition = {};
    if (typeof raw.command === "string") def.command = raw.command;
    if (Array.isArray(raw.args)) def.args = raw.args.map((a) => String(a));
    if (typeof raw.url === "string") def.url = raw.url;
    if (typeof raw.cwd === "string") def.cwd = raw.cwd;

    if (typeof raw.env === "object" && raw.env !== null && !Array.isArray(raw.env)) {
      const envObj: Record<string, string> = {};
      for (const [k, v] of Object.entries(raw.env as Record<string, unknown>)) {
        envObj[k] = String(v ?? "");
      }
      if (Object.keys(envObj).length > 0) def.env = envObj;
    }

    const rawHeaders = raw.http_headers ?? raw.headers;
    if (typeof rawHeaders === "object" && rawHeaders !== null && !Array.isArray(rawHeaders)) {
      const hdrObj: Record<string, string> = {};
      for (const [k, v] of Object.entries(rawHeaders as Record<string, unknown>)) {
        hdrObj[k] = String(v ?? "");
      }
      if (Object.keys(hdrObj).length > 0) def.headers = hdrObj;
    }

    if (typeof raw.transport === "string") {
      const t = raw.transport.toLowerCase();
      if (t === "stdio" || t === "http" || t === "sse") {
        def.transport = t as TransportType;
      }
    } else if (def.url && !def.command) {
      def.transport = def.url.includes("/sse") ? "sse" : "http";
    } else {
      def.transport = "stdio";
    }

    const isDisabled = raw.enabled === false;
    if (isDisabled) {
      def.disabled = true;
    }

    const extra: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(raw)) {
      if (!KNOWN_SERVER_KEYS.has(k)) {
        extra[k] = v;
      }
    }
    if (Object.keys(extra).length > 0) {
      def.extra = extra;
    }

    all[name] = def;
    if (!isDisabled) {
      active[name] = def;
    }
  }

  return { all, active };
}

function formatTomlKey(key: string): string {
  if (/^[A-Za-z0-9_-]+$/.test(key)) return key;
  return `"${escapeTomlString(key)}"`;
}

function escapeTomlString(value: string): string {
  return value
    .replace(/\\/g, "\\\\")
    .replace(/"/g, '\\"')
    .replace(/\n/g, "\\n")
    .replace(/\r/g, "\\r")
    .replace(/\t/g, "\\t");
}

function serializeTomlValue(value: unknown): string {
  if (typeof value === "string") {
    return `"${escapeTomlString(value)}"`;
  }
  if (typeof value === "boolean") {
    return value ? "true" : "false";
  }
  if (typeof value === "number" && Number.isFinite(value)) {
    return String(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => serializeTomlValue(item)).join(", ")}]`;
  }
  if (typeof value === "object" && value !== null) {
    const entries = Object.entries(value as Record<string, unknown>).map(
      ([k, v]) => `${formatTomlKey(k)} = ${serializeTomlValue(v)}`
    );
    return `{ ${entries.join(", ")} }`;
  }
  return `"${escapeTomlString(String(value ?? ""))}"`;
}

function serializeMcpServerSection(name: string, def: McpServerDefinition): string {
  const key = formatTomlKey(name);
  const lines: string[] = [`[mcp_servers.${key}]`];

  if (def.command !== undefined) {
    lines.push(`command = ${serializeTomlValue(def.command)}`);
  }
  if (def.args && def.args.length > 0) {
    lines.push(`args = ${serializeTomlValue(def.args)}`);
  }
  if (def.url !== undefined) {
    lines.push(`url = ${serializeTomlValue(def.url)}`);
  }
  if (def.cwd !== undefined) {
    lines.push(`cwd = ${serializeTomlValue(def.cwd)}`);
  }

  if (def.extra) {
    for (const [k, v] of Object.entries(def.extra)) {
      if (k.startsWith("__") || v === undefined || v === null) continue;
      if (typeof v === "object" && !Array.isArray(v)) continue; // handled below if needed
      lines.push(`${formatTomlKey(k)} = ${serializeTomlValue(v)}`);
    }
  }

  if (def.env && Object.keys(def.env).length > 0) {
    lines.push("");
    lines.push(`[mcp_servers.${key}.env]`);
    for (const envKey of Object.keys(def.env).sort((a, b) => a.localeCompare(b))) {
      lines.push(`${formatTomlKey(envKey)} = ${serializeTomlValue(def.env[envKey])}`);
    }
  }

  if (def.headers && Object.keys(def.headers).length > 0) {
    lines.push("");
    lines.push(`[mcp_servers.${key}.http_headers]`);
    for (const hKey of Object.keys(def.headers).sort((a, b) => a.localeCompare(b))) {
      lines.push(`${formatTomlKey(hKey)} = ${serializeTomlValue(def.headers[hKey])}`);
    }
  }

  return lines.join("\n");
}

/**
 * Cleanly replaces all `[mcp_servers.*]` sections in a Codex `config.toml` file
 * while preserving every other top-level setting, comment, and unrelated TOML table verbatim.
 */
export function syncCodexTomlMcpServers(
  existingContent: string,
  desiredServers: Record<string, McpServerDefinition>
): string {
  const lines = existingContent.length > 0 ? existingContent.split(/\r?\n/) : [];
  const keptLines: string[] = [];
  let inMcpSection = false;

  for (let i = 0; i < lines.length; i++) {
    const rawLine = lines[i];
    const cleaned = stripComment(rawLine).trim();
    const header = cleaned ? parseTableHeader(cleaned) : null;

    if (header) {
      if (header[0] === "mcp_servers") {
        inMcpSection = true;
        // Also pop a single blank line directly preceding a stripped mcp_servers header if needed
        continue;
      } else {
        inMcpSection = false;
        keptLines.push(rawLine);
        continue;
      }
    }

    if (!inMcpSection) {
      keptLines.push(rawLine);
    }
  }

  // Trim trailing empty lines from preserved content
  while (keptLines.length > 0 && keptLines[keptLines.length - 1].trim() === "") {
    keptLines.pop();
  }

  const sortedNames = Object.keys(desiredServers).sort((a, b) => a.localeCompare(b));
  const sections = sortedNames.map((name) => serializeMcpServerSection(name, desiredServers[name]));

  const blocks: string[] = [];
  if (keptLines.length > 0) {
    blocks.push(keptLines.join("\n"));
  }
  if (sections.length > 0) {
    blocks.push(sections.join("\n\n"));
  }

  return blocks.length > 0 ? `${blocks.join("\n\n")}\n` : "";
}
