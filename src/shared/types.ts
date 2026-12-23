export type AgentId = "antigravity" | "claude" | "cursor" | "codex" | "rovo";

export const ALL_AGENTS: readonly AgentId[] = [
  "antigravity",
  "claude",
  "cursor",
  "codex",
  "rovo",
] as const;

export const AGENT_LABELS: Record<AgentId, string> = {
  antigravity: "Antigravity",
  claude: "Claude Code",
  cursor: "Cursor",
  codex: "Codex",
  rovo: "Rovo CLI",
};

export type TransportType = "stdio" | "http" | "sse";

export type ServerCategoryTag =
  | "minimal"
  | "frontend"
  | "backend"
  | "data"
  | "devops"
  | "ai"
  | "design"
  | "docs"
  | "utility";

export interface McpServerDefinition {
  command?: string;
  args?: string[];
  url?: string;
  transport?: TransportType;
  env?: Record<string, string>;
  headers?: Record<string, string>;
  cwd?: string;
  disabled?: boolean;
  /** Original non-standard fields preserved across round-trips (e.g. timeout, bearer_token_env_var, __urlKey). */
  extra?: Record<string, unknown>;
}

export interface MaskedEnvEntry {
  key: string;
  maskedValue: string;
  isSecret: boolean;
  isEnvRef: boolean;
}

export interface LibraryServerRecord {
  id: string;
  definition: McpServerDefinition;
  discoveredFrom: AgentId[];
  tags: ServerCategoryTag[];
  estimatedTokens: number;
  notes?: string;
  addedAt: string;
  updatedAt: string;
}

export interface MaskedServerView {
  id: string;
  transport: TransportType;
  command?: string;
  args?: string[];
  url?: string;
  cwd?: string;
  env: MaskedEnvEntry[];
  headers: MaskedEnvEntry[];
  discoveredFrom: AgentId[];
  activeIn: AgentId[];
  driftedIn: AgentId[];
  tags: ServerCategoryTag[];
  estimatedTokens: number;
  notes?: string;
  updatedAt: string;
}

export interface AgentConfigStatus {
  agent: AgentId;
  label: string;
  configPath: string;
  exists: boolean;
  serverCount: number;
  activeServers: string[];
  estimatedTokens: number;
  parseError?: string;
}

export interface SwitchboardProfile {
  id: string;
  name: string;
  description: string;
  enabledServers: string[];
  targetAgents: AgentId[];
  builtin?: boolean;
  icon?: "zap" | "layout" | "database" | "layers" | "sliders";
  createdAt: string;
  updatedAt: string;
}

export type DiffAction = "added" | "disabled" | "updated" | "unchanged";

export interface ServerDiffEntry {
  serverId: string;
  action: DiffAction;
  tokenDelta: number;
  changes?: string[];
}

export interface AgentDiffPreview {
  agent: AgentId;
  label: string;
  configPath: string;
  configExists: boolean;
  beforeCount: number;
  afterCount: number;
  beforeTokens: number;
  afterTokens: number;
  tokenDelta: number;
  entries: ServerDiffEntry[];
  hasChanges: boolean;
}

export interface ApplyPreviewResult {
  profileId?: string;
  profileName: string;
  targetAgents: AgentId[];
  enabledServers: string[];
  agents: AgentDiffPreview[];
  totalAdded: number;
  totalDisabled: number;
  totalUpdated: number;
  totalUnchanged: number;
  totalTokenDelta: number;
  hasAnyChanges: boolean;
  missingFromLibrary: string[];
}

export interface BackupAgentSnapshot {
  agent: AgentId;
  configPath: string;
  existed: boolean;
  backupFile: string;
  serverCount: number;
}

export interface BackupRecord {
  id: string;
  createdAt: string;
  reason: string;
  profileId?: string;
  profileName?: string;
  agents: BackupAgentSnapshot[];
}

export interface ApplyExecutionResult {
  ok: boolean;
  backupId: string | null;
  profileId?: string;
  profileName: string;
  appliedAgents: AgentId[];
  summary: string;
  preview: ApplyPreviewResult;
}

export interface RollbackResult {
  ok: boolean;
  backupId: string;
  restoredAgents: AgentId[];
  preRollbackBackupId: string | null;
  summary: string;
}

export type SwitchboardViewTab = "switchboard" | "sync" | "backups";

export interface SwitchboardStatePayload {
  activeProfileId: string | null;
  servers: MaskedServerView[];
  agents: AgentConfigStatus[];
  profiles: SwitchboardProfile[];
  backups: BackupRecord[];
  dataDir: string;
  scannedAt: string;
  totalLibraryTokens: number;
  view?: SwitchboardViewTab;
}
