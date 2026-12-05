import type { MaskedEnvEntry, McpServerDefinition } from "../shared/types.js";

const ENV_REF_PATTERNS = [
  /^\$\{[A-Za-z_][A-Za-z0-9_]*\}$/,
  /^\$[A-Za-z_][A-Za-z0-9_]*$/,
  /^env:[A-Za-z_][A-Za-z0-9_]*$/,
];

const SENSITIVE_KEY_PATTERN =
  /(key|token|secret|pass|password|pwd|auth|credential|private|cookie|session|jwt|bearer|pat|webhook|dsn|connection_?string|database_?url|db_?url|postgres_?url|redis_?url|mongo_?uri|api|openai|anthropic|gemini|supabase|stripe|github|gitlab|slack|linear|figma|notion|aws_access|aws_secret|sentry|datadog|cloudflare|vercel|netlify)/i;

const SENSITIVE_VALUE_PATTERNS = [
  /^sk-[A-Za-z0-9_-]{12,}$/,
  /^gh[pousr]_[A-Za-z0-9]{16,}$/,
  /^github_pat_[A-Za-z0-9_]{16,}$/,
  /^xox[baprs]-[A-Za-z0-9-]{10,}$/,
  /^AIza[A-Za-z0-9_-]{20,}$/,
  /^sb_(secret|publishable)_[A-Za-z0-9_-]{12,}$/,
  /^eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/,
  /^Bearer\s+\S{8,}/i,
  /^Basic\s+\S{8,}/i,
  /^[a-z][a-z0-9+.-]*:\/\/[^:\s/@]+:[^@\s/]+@/i,
];

export function isEnvReference(value: string): boolean {
  const trimmed = value.trim();
  return ENV_REF_PATTERNS.some((re) => re.test(trimmed));
}

export function isSensitiveKey(key: string): boolean {
  return SENSITIVE_KEY_PATTERN.test(key);
}

export function isSensitiveValue(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed) return false;
  return SENSITIVE_VALUE_PATTERNS.some((re) => re.test(trimmed));
}

/**
 * Masks a sensitive secret string while preserving at most the last 4 characters
 * (only when the secret is at least 8 characters long, so short secrets never leak).
 */
export function maskRawSecret(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) return "••••";

  // Preserve scheme/host on credentialed URLs while masking password cleanly.
  const credUrlMatch = trimmed.match(/^([a-z][a-z0-9+.-]*:\/\/[^:\s/@]+):([^@\s/]+)(@.+)$/i);
  if (credUrlMatch) {
    return `${credUrlMatch[1]}:••••${credUrlMatch[3]}`;
  }

  // Bearer / Basic headers
  const authMatch = trimmed.match(/^(Bearer|Basic)\s+(\S+)$/i);
  if (authMatch) {
    const token = authMatch[2];
    const tail = token.length >= 8 ? token.slice(-4) : "";
    return `${authMatch[1]} ••••${tail}`;
  }

  if (trimmed.length >= 8) {
    return `••••${trimmed.slice(-4)}`;
  }
  return "••••";
}

export function maskEnvEntry(key: string, value: string): MaskedEnvEntry {
  const strVal = String(value ?? "");
  if (isEnvReference(strVal)) {
    return {
      key,
      maskedValue: strVal,
      isSecret: false,
      isEnvRef: true,
    };
  }
  if (isSensitiveKey(key) || isSensitiveValue(strVal)) {
    return {
      key,
      maskedValue: maskRawSecret(strVal),
      isSecret: true,
      isEnvRef: false,
    };
  }
  return {
    key,
    maskedValue: strVal,
    isSecret: false,
    isEnvRef: false,
  };
}

export function maskEnvRecord(record?: Record<string, string>): MaskedEnvEntry[] {
  if (!record) return [];
  return Object.keys(record)
    .sort((a, b) => a.localeCompare(b))
    .map((key) => maskEnvEntry(key, record[key]));
}

export function maskUrlForDisplay(url?: string): string | undefined {
  if (!url) return undefined;
  let result = url;
  // Mask embedded user:pass@ credentials
  result = result.replace(
    /^([a-z][a-z0-9+.-]*:\/\/[^:\s/@]+):([^@\s/]+)(@)/i,
    "$1:••••$3"
  );
  // Mask sensitive query params (?api_key=..., &token=...)
  result = result.replace(
    /([?&](?:api_?key|token|secret|key|auth|password)=)([^&]+)/gi,
    (_m, prefix: string, val: string) => `${prefix}${maskRawSecret(val)}`
  );
  return result;
}

export function maskArgsForDisplay(args?: string[]): string[] | undefined {
  if (!args) return undefined;
  const masked: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    // Handle --api-key=secret or --token=secret
    const flagEq = arg.match(/^(--?[A-Za-z0-9_-]+)=(.+)$/);
    if (flagEq && (isSensitiveKey(flagEq[1]) || isSensitiveValue(flagEq[2]))) {
      masked.push(`${flagEq[1]}=${isEnvReference(flagEq[2]) ? flagEq[2] : maskRawSecret(flagEq[2])}`);
      continue;
    }
    // Handle ["--token", "sk-..."] pair
    if (i > 0 && /^--?[A-Za-z0-9_-]+$/.test(args[i - 1]) && isSensitiveKey(args[i - 1])) {
      masked.push(isEnvReference(arg) ? arg : maskRawSecret(arg));
      continue;
    }
    if (isSensitiveValue(arg)) {
      masked.push(maskRawSecret(arg));
      continue;
    }
    masked.push(arg);
  }
  return masked;
}

export function formatMaskedEnvBadge(entry: MaskedEnvEntry): string {
  return `${entry.key}=${entry.maskedValue}`;
}

export function maskDefinitionForDisplay(def: McpServerDefinition): {
  command?: string;
  args?: string[];
  url?: string;
  cwd?: string;
  env: MaskedEnvEntry[];
  headers: MaskedEnvEntry[];
} {
  return {
    command: def.command,
    args: maskArgsForDisplay(def.args),
    url: maskUrlForDisplay(def.url),
    cwd: def.cwd,
    env: maskEnvRecord(def.env),
    headers: maskEnvRecord(def.headers),
  };
}
