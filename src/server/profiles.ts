import fs from "node:fs";
import path from "node:path";
import {
  AGENT_LABELS,
  ALL_AGENTS,
  type AgentDiffPreview,
  type AgentId,
  type ApplyExecutionResult,
  type ApplyPreviewResult,
  type BackupAgentSnapshot,
  type BackupRecord,
  type LibraryServerRecord,
  type McpServerDefinition,
  type RollbackResult,
  type ServerDiffEntry,
  type SwitchboardProfile,
  type SwitchboardStatePayload,
  type SwitchboardViewTab,
} from "../shared/types.js";
import {
  McpInventory,
  assertSafeConfigPath,
  atomicWriteFile,
  diffServerDefinitions,
  estimateServerTokens,
} from "./inventory.js";

interface ProfilesFileSchema {
  version: 1;
  profiles: SwitchboardProfile[];
  /** Tracks which starter profile IDs the user explicitly customized or deleted so we don't overwrite them. */
  customizedBuiltins?: string[];
}

interface StateFileSchema {
  activeProfileId: string | null;
  updatedAt: string;
}

interface BackupsIndexSchema {
  version: 1;
  backups: BackupRecord[];
}

const MAX_BACKUPS = 50;

function slugify(input: string): string {
  const cleaned = input
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return cleaned || `profile-${Date.now()}`;
}

function dedupeStrings(items: string[]): string[] {
  return Array.from(new Set(items.map((s) => s.trim()).filter(Boolean)));
}

function dedupeAgents(agents: AgentId[]): AgentId[] {
  const valid = new Set<AgentId>(ALL_AGENTS);
  const out: AgentId[] = [];
  for (const a of agents) {
    if (valid.has(a) && !out.includes(a)) out.push(a);
  }
  return out;
}

function buildStarterProfiles(
  library: Record<string, LibraryServerRecord>,
  defaultTargets: AgentId[],
  now: string
): SwitchboardProfile[] {
  const records = Object.values(library).sort((a, b) => a.id.localeCompare(b.id));
  const allIds = records.map((r) => r.id);

  // Minimal / Fast: keep only lightweight / minimal-tagged servers (up to 3 lightest)
  let minimalIds = records
    .filter((r) => r.tags.includes("minimal") || r.estimatedTokens <= 1100)
    .sort((a, b) => a.estimatedTokens - b.estimatedTokens)
    .slice(0, 3)
    .map((r) => r.id);
  if (minimalIds.length === 0 && records.length > 0) {
    minimalIds = [...records]
      .sort((a, b) => a.estimatedTokens - b.estimatedTokens)
      .slice(0, Math.min(2, records.length))
      .map((r) => r.id);
  }

  // Frontend Web: frontend + design + minimal
  const frontendIds = records
    .filter(
      (r) =>
        r.tags.includes("frontend") || r.tags.includes("design") || r.tags.includes("minimal")
    )
    .map((r) => r.id);

  // Backend & Data: backend + data + devops + minimal
  const backendIds = records
    .filter(
      (r) =>
        r.tags.includes("backend") ||
        r.tags.includes("data") ||
        r.tags.includes("devops") ||
        r.tags.includes("minimal")
    )
    .map((r) => r.id);

  const targets: AgentId[] = defaultTargets.length > 0 ? defaultTargets : ["antigravity"];

  return [
    {
      id: "minimal-fast",
      name: "Minimal / Fast",
      description:
        "Ultra-lean context window with only lightweight docs, memory, and core utility servers.",
      enabledServers: minimalIds,
      targetAgents: [...targets],
      builtin: true,
      icon: "zap",
      createdAt: now,
      updatedAt: now,
    },
    {
      id: "frontend-web",
      name: "Frontend Web",
      description:
        "Browser automation, UI design systems, Playwright/DevTools, and web framework MCP servers.",
      enabledServers: frontendIds.length > 0 ? frontendIds : minimalIds,
      targetAgents: [...targets],
      builtin: true,
      icon: "layout",
      createdAt: now,
      updatedAt: now,
    },
    {
      id: "backend-data",
      name: "Backend & Data",
      description:
        "Databases, SQL, cloud infrastructure, GitHub, APIs, and observability MCP servers.",
      enabledServers: backendIds.length > 0 ? backendIds : minimalIds,
      targetAgents: [...targets],
      builtin: true,
      icon: "database",
      createdAt: now,
      updatedAt: now,
    },
    {
      id: "full-stack",
      name: "Full Stack",
      description: "Every MCP server in your Switchboard Library enabled across target agents.",
      enabledServers: allIds,
      targetAgents: [...targets],
      builtin: true,
      icon: "layers",
      createdAt: now,
      updatedAt: now,
    },
  ];
}

export class ProfilesEngine {
  readonly inventory: McpInventory;
  readonly profilesPath: string;
  readonly statePath: string;
  readonly backupsDir: string;
  readonly backupsIndexPath: string;

  constructor(inventory: McpInventory) {
    this.inventory = inventory;
    this.profilesPath = path.join(inventory.dataDir, "profiles.json");
    this.statePath = path.join(inventory.dataDir, "state.json");
    this.backupsDir = path.join(inventory.dataDir, "backups");
    this.backupsIndexPath = path.join(this.backupsDir, "index.json");
  }

  private loadProfilesFile(): ProfilesFileSchema | null {
    if (!fs.existsSync(this.profilesPath)) return null;
    try {
      const parsed = JSON.parse(fs.readFileSync(this.profilesPath, "utf8")) as Partial<ProfilesFileSchema>;
      if (parsed && Array.isArray(parsed.profiles)) {
        return {
          version: 1,
          profiles: parsed.profiles,
          customizedBuiltins: Array.isArray(parsed.customizedBuiltins)
            ? parsed.customizedBuiltins
            : [],
        };
      }
    } catch {
      // Fall through to rebuild
    }
    return null;
  }

  private saveProfilesFile(data: ProfilesFileSchema): void {
    atomicWriteFile(this.profilesPath, `${JSON.stringify(data, null, 2)}\n`, 0o600);
  }

  getActiveProfileId(): string | null {
    if (!fs.existsSync(this.statePath)) return null;
    try {
      const parsed = JSON.parse(fs.readFileSync(this.statePath, "utf8")) as Partial<StateFileSchema>;
      return typeof parsed.activeProfileId === "string" ? parsed.activeProfileId : null;
    } catch {
      return null;
    }
  }

  setActiveProfileId(profileId: string | null): void {
    const payload: StateFileSchema = {
      activeProfileId: profileId,
      updatedAt: new Date().toISOString(),
    };
    atomicWriteFile(this.statePath, `${JSON.stringify(payload, null, 2)}\n`, 0o600);
  }

  ensureProfiles(
    library: Record<string, LibraryServerRecord>,
    detectedAgents?: AgentId[]
  ): SwitchboardProfile[] {
    const now = new Date().toISOString();
    const defaultTargets: AgentId[] =
      detectedAgents && detectedAgents.length > 0 ? detectedAgents : ["antigravity"];
    const starterTemplates = buildStarterProfiles(library, defaultTargets, now);
    const existingFile = this.loadProfilesFile();

    if (!existingFile) {
      const fresh: ProfilesFileSchema = {
        version: 1,
        profiles: starterTemplates,
        customizedBuiltins: [],
      };
      this.saveProfilesFile(fresh);
      return fresh.profiles;
    }

    const customized = new Set(existingFile.customizedBuiltins ?? []);
    let changed = false;

    // Auto-refresh unmodified starter templates if new servers were discovered
    const starterMap = new Map(starterTemplates.map((p) => [p.id, p]));
    const updatedProfiles = existingFile.profiles.map((p) => {
      if (p.builtin && !customized.has(p.id) && starterMap.has(p.id)) {
        const freshStarter = starterMap.get(p.id)!;
        const sameServers =
          p.enabledServers.length === freshStarter.enabledServers.length &&
          p.enabledServers.every((s, idx) => s === freshStarter.enabledServers[idx]);
        if (!sameServers && freshStarter.enabledServers.length > 0 && p.enabledServers.length === 0) {
          changed = true;
          return {
            ...p,
            enabledServers: freshStarter.enabledServers,
            targetAgents: defaultTargets,
            updatedAt: now,
          };
        }
        // Always keep unmodified "full-stack" in sync with newly discovered servers
        if (p.id === "full-stack" && !sameServers) {
          changed = true;
          return {
            ...p,
            enabledServers: freshStarter.enabledServers,
            updatedAt: now,
          };
        }
      }
      return p;
    });

    if (changed) {
      this.saveProfilesFile({
        version: 1,
        profiles: updatedProfiles,
        customizedBuiltins: Array.from(customized),
      });
    }
    return updatedProfiles;
  }

  listProfiles(): SwitchboardProfile[] {
    const scan = this.inventory.scanAndSyncLibrary();
    const presentAgents = scan.agents.filter((a) => a.exists).map((a) => a.agent);
    return this.ensureProfiles(scan.library, presentAgents);
  }

  findProfile(idOrName: string): SwitchboardProfile | undefined {
    const needle = idOrName.trim().toLowerCase();
    if (!needle) return undefined;
    const profiles = this.listProfiles();
    return (
      profiles.find((p) => p.id.toLowerCase() === needle) ??
      profiles.find((p) => p.name.toLowerCase() === needle) ??
      profiles.find((p) => slugify(p.name) === slugify(needle)) ??
      profiles.find((p) => p.id.toLowerCase().startsWith(needle) || p.name.toLowerCase().includes(needle))
    );
  }

  saveProfile(input: {
    id?: string;
    name: string;
    description?: string;
    enabledServers: string[];
    targetAgents: AgentId[];
    icon?: SwitchboardProfile["icon"];
  }): SwitchboardProfile {
    const name = input.name.trim();
    if (!name) throw new Error("Profile name is required.");

    const scan = this.inventory.scanAndSyncLibrary();
    const presentAgents = scan.agents.filter((a) => a.exists).map((a) => a.agent);
    const profiles = this.ensureProfiles(scan.library, presentAgents);
    const fileData = this.loadProfilesFile() ?? {
      version: 1 as const,
      profiles,
      customizedBuiltins: [],
    };
    const customized = new Set(fileData.customizedBuiltins ?? []);

    const targetAgents = dedupeAgents(
      input.targetAgents.length > 0 ? input.targetAgents : ["antigravity"]
    );
    const enabledServers = dedupeStrings(input.enabledServers);
    const now = new Date().toISOString();

    const existingIdx = input.id
      ? fileData.profiles.findIndex((p) => p.id === input.id)
      : -1;

    let saved: SwitchboardProfile;
    if (existingIdx !== -1) {
      const prev = fileData.profiles[existingIdx];
      saved = {
        ...prev,
        name,
        description: input.description?.trim() ?? prev.description,
        enabledServers,
        targetAgents,
        icon: input.icon ?? prev.icon ?? "sliders",
        updatedAt: now,
      };
      fileData.profiles[existingIdx] = saved;
      if (prev.builtin) {
        customized.add(prev.id);
      }
    } else {
      let baseId = input.id ? slugify(input.id) : slugify(name);
      let candidate = baseId;
      let counter = 2;
      while (fileData.profiles.some((p) => p.id === candidate)) {
        candidate = `${baseId}-${counter++}`;
      }
      saved = {
        id: candidate,
        name,
        description:
          input.description?.trim() ||
          `Custom profile with ${enabledServers.length} MCP server(s).`,
        enabledServers,
        targetAgents,
        builtin: false,
        icon: input.icon ?? "sliders",
        createdAt: now,
        updatedAt: now,
      };
      fileData.profiles.push(saved);
    }

    this.saveProfilesFile({
      version: 1,
      profiles: fileData.profiles,
      customizedBuiltins: Array.from(customized),
    });
    return saved;
  }

  duplicateProfile(sourceId: string, newName?: string): SwitchboardProfile {
    const src = this.findProfile(sourceId);
    if (!src) throw new Error(`Profile "${sourceId}" not found.`);
    return this.saveProfile({
      name: newName?.trim() || `${src.name} Copy`,
      description: src.description,
      enabledServers: [...src.enabledServers],
      targetAgents: [...src.targetAgents],
      icon: src.icon ?? "sliders",
    });
  }

  deleteProfile(id: string): { deleted: boolean; id: string } {
    const scan = this.inventory.scanAndSyncLibrary();
    const presentAgents = scan.agents.filter((a) => a.exists).map((a) => a.agent);
    const profiles = this.ensureProfiles(scan.library, presentAgents);
    const fileData = this.loadProfilesFile() ?? {
      version: 1 as const,
      profiles,
      customizedBuiltins: [],
    };
    const customized = new Set(fileData.customizedBuiltins ?? []);
    const target = fileData.profiles.find((p) => p.id === id);
    if (!target) {
      return { deleted: false, id };
    }
    if (target.builtin) {
      customized.add(target.id);
    }
    const nextProfiles = fileData.profiles.filter((p) => p.id !== id);
    this.saveProfilesFile({
      version: 1,
      profiles: nextProfiles,
      customizedBuiltins: Array.from(customized),
    });
    if (this.getActiveProfileId() === id) {
      this.setActiveProfileId(null);
    }
    return { deleted: true, id };
  }

  /**
   * Computes an exact, zero-mutation dry-run diff preview per agent config
   * and estimates the context token-overhead delta before writing anything.
   */
  previewApply(options: {
    profileId?: string;
    profileName?: string;
    enabledServers?: string[];
    targetAgents?: AgentId[];
  }): ApplyPreviewResult {
    const scan = this.inventory.scanAndSyncLibrary();
    const presentAgents = scan.agents.filter((a) => a.exists).map((a) => a.agent);
    this.ensureProfiles(scan.library, presentAgents);

    let profile: SwitchboardProfile | undefined;
    if (options.profileId) {
      profile = this.findProfile(options.profileId);
      if (!profile) {
        throw new Error(`Profile "${options.profileId}" not found.`);
      }
    }

    const enabledServers = dedupeStrings(
      options.enabledServers ?? profile?.enabledServers ?? []
    );
    const targetAgents = dedupeAgents(
      options.targetAgents && options.targetAgents.length > 0
        ? options.targetAgents
        : profile?.targetAgents && profile.targetAgents.length > 0
          ? profile.targetAgents
          : presentAgents.length > 0
            ? presentAgents
            : ["antigravity"]
    );
    const profileName = options.profileName ?? profile?.name ?? "Custom Selection";

    const desiredMap: Record<string, McpServerDefinition> = {};
    const missingFromLibrary: string[] = [];
    for (const id of enabledServers) {
      const rec = scan.library[id];
      if (rec) {
        desiredMap[id] = rec.definition;
      } else {
        missingFromLibrary.push(id);
      }
    }

    let totalAdded = 0;
    let totalDisabled = 0;
    let totalUpdated = 0;
    let totalUnchanged = 0;
    let totalTokenDelta = 0;

    const agentPreviews: AgentDiffPreview[] = targetAgents.map((agent) => {
      const currentScan = scan.scans[agent];
      const currentActive = currentScan.active;
      const allIds = Array.from(
        new Set([...Object.keys(currentActive), ...Object.keys(desiredMap)])
      ).sort((a, b) => a.localeCompare(b));

      const entries: ServerDiffEntry[] = [];
      let beforeTokens = 0;
      let afterTokens = 0;

      for (const id of allIds) {
        const curDef = currentActive[id];
        const desDef = desiredMap[id];
        const tokenWeight =
          scan.library[id]?.estimatedTokens ??
          estimateServerTokens(id, desDef ?? curDef);

        if (curDef) beforeTokens += tokenWeight;
        if (desDef) afterTokens += tokenWeight;

        if (!curDef && desDef) {
          entries.push({ serverId: id, action: "added", tokenDelta: tokenWeight });
          totalAdded++;
        } else if (curDef && !desDef) {
          entries.push({ serverId: id, action: "disabled", tokenDelta: -tokenWeight });
          totalDisabled++;
        } else if (curDef && desDef) {
          const fieldChanges = diffServerDefinitions(curDef, desDef);
          if (fieldChanges.length > 0) {
            entries.push({
              serverId: id,
              action: "updated",
              tokenDelta: 0,
              changes: fieldChanges,
            });
            totalUpdated++;
          } else {
            entries.push({ serverId: id, action: "unchanged", tokenDelta: 0 });
            totalUnchanged++;
          }
        }
      }

      const tokenDelta = afterTokens - beforeTokens;
      totalTokenDelta += tokenDelta;
      const hasChanges = entries.some((e) => e.action !== "unchanged");

      return {
        agent,
        label: AGENT_LABELS[agent],
        configPath: currentScan.configPath,
        configExists: currentScan.exists,
        beforeCount: Object.keys(currentActive).length,
        afterCount: Object.keys(desiredMap).length,
        beforeTokens,
        afterTokens,
        tokenDelta,
        entries,
        hasChanges,
      };
    });

    return {
      profileId: profile?.id,
      profileName,
      targetAgents,
      enabledServers: Object.keys(desiredMap).sort((a, b) => a.localeCompare(b)),
      agents: agentPreviews,
      totalAdded,
      totalDisabled,
      totalUpdated,
      totalUnchanged,
      totalTokenDelta,
      hasAnyChanges: agentPreviews.some((a) => a.hasChanges),
      missingFromLibrary,
    };
  }

  private loadBackupsIndex(): BackupRecord[] {
    if (!fs.existsSync(this.backupsIndexPath)) return [];
    try {
      const parsed = JSON.parse(
        fs.readFileSync(this.backupsIndexPath, "utf8")
      ) as Partial<BackupsIndexSchema>;
      return Array.isArray(parsed.backups) ? parsed.backups : [];
    } catch {
      return [];
    }
  }

  private saveBackupsIndex(backups: BackupRecord[]): void {
    fs.mkdirSync(this.backupsDir, { recursive: true, mode: 0o700 });
    const payload: BackupsIndexSchema = {
      version: 1,
      backups,
    };
    atomicWriteFile(this.backupsIndexPath, `${JSON.stringify(payload, null, 2)}\n`, 0o600);
  }

  listBackups(): BackupRecord[] {
    return this.loadBackupsIndex();
  }

  createBackupSnapshot(options: {
    agents: AgentId[];
    reason: string;
    profileId?: string;
    profileName?: string;
  }): BackupRecord {
    fs.mkdirSync(this.backupsDir, { recursive: true, mode: 0o700 });
    const now = new Date();
    const stamp = now.toISOString().replace(/[:.]/g, "-");
    const suffix = Math.random().toString(36).slice(2, 6);
    const id = `${stamp}_${slugify(options.profileName ?? options.reason).slice(0, 28)}_${suffix}`;
    const snapDir = path.join(this.backupsDir, id);
    fs.mkdirSync(snapDir, { recursive: true, mode: 0o700 });

    const snapshots: BackupAgentSnapshot[] = [];
    for (const agent of dedupeAgents(options.agents)) {
      const configPath = this.inventory.getAgentConfigPath(agent);
      const scan = this.inventory.readAgentConfig(agent);
      const ext = agent === "codex" ? "toml" : "json";
      const backupFile = `${agent}.${ext}.bak`;
      const existed = fs.existsSync(configPath);

      if (existed) {
        const raw = fs.readFileSync(configPath, "utf8");
        atomicWriteFile(path.join(snapDir, backupFile), raw, 0o600);
      }

      snapshots.push({
        agent,
        configPath,
        existed,
        backupFile,
        serverCount: Object.keys(scan.active).length,
      });
    }

    const record: BackupRecord = {
      id,
      createdAt: now.toISOString(),
      reason: options.reason,
      profileId: options.profileId,
      profileName: options.profileName,
      agents: snapshots,
    };

    const existing = this.loadBackupsIndex();
    const next = [record, ...existing];
    // Prune oldest backups beyond MAX_BACKUPS
    const pruned = next.slice(MAX_BACKUPS);
    for (const old of pruned) {
      fs.rmSync(path.join(this.backupsDir, old.id), { recursive: true, force: true });
    }
    this.saveBackupsIndex(next.slice(0, MAX_BACKUPS));
    return record;
  }

  /**
   * Atomically applies a profile or custom server selection across target agents,
   * automatically taking a timestamped rollback snapshot first.
   */
  applyProfile(options: {
    profileId?: string;
    profileName?: string;
    enabledServers?: string[];
    targetAgents?: AgentId[];
    reason?: string;
  }): ApplyExecutionResult {
    const preview = this.previewApply(options);
    if (preview.missingFromLibrary.length > 0 && preview.enabledServers.length === 0) {
      throw new Error(
        `Requested server(s) not found in Switchboard Library: ${preview.missingFromLibrary.join(", ")}`
      );
    }

    const modifiedAgents = preview.agents.filter((a) => a.hasChanges).map((a) => a.agent);

    if (modifiedAgents.length === 0) {
      if (preview.profileId) {
        this.setActiveProfileId(preview.profileId);
      }
      return {
        ok: true,
        backupId: null,
        profileId: preview.profileId,
        profileName: preview.profileName,
        appliedAgents: [],
        summary: `No config changes required — target agent(s) already match "${preview.profileName}".`,
        preview,
      };
    }

    // Build exact desired server definitions from library (with real unmasked secrets preserved locally)
    const library = this.inventory.loadLibrary();
    const desiredMap: Record<string, McpServerDefinition> = {};
    for (const id of preview.enabledServers) {
      if (library[id]) {
        desiredMap[id] = library[id].definition;
      }
    }

    // 1. Always create verbatim rollback backup BEFORE modifying any file!
    const backup = this.createBackupSnapshot({
      agents: modifiedAgents,
      reason: options.reason ?? `Apply profile: ${preview.profileName}`,
      profileId: preview.profileId,
      profileName: preview.profileName,
    });

    // 2. Write each modified agent config atomically
    for (const agent of modifiedAgents) {
      this.inventory.writeAgentMcpConfig(agent, desiredMap);
    }

    if (preview.profileId) {
      this.setActiveProfileId(preview.profileId);
    }

    const deltaSign = preview.totalTokenDelta > 0 ? "+" : "";
    const summary = `Applied "${preview.profileName}" to ${modifiedAgents
      .map((a) => AGENT_LABELS[a])
      .join(", ")} (+${preview.totalAdded} added, -${preview.totalDisabled} disabled, ~${preview.totalUpdated} updated, ${deltaSign}${preview.totalTokenDelta.toLocaleString()} est. tokens). Backup saved: ${backup.id}`;

    return {
      ok: true,
      backupId: backup.id,
      profileId: preview.profileId,
      profileName: preview.profileName,
      appliedAgents: modifiedAgents,
      summary,
      preview,
    };
  }

  /**
   * Synchronizes MCP servers across agents (either mirroring a source agent, syncing the union,
   * or applying an explicit list of server IDs). Supports dry-run preview or atomic apply.
   */
  syncAcrossAgents(options: {
    sourceAgent?: AgentId;
    targetAgents?: AgentId[];
    enabledServers?: string[];
    mode?: "mirror" | "union" | "explicit";
    dryRun?: boolean;
  }): {
    dryRun: boolean;
    preview: ApplyPreviewResult;
    execution?: ApplyExecutionResult;
  } {
    const scan = this.inventory.scanAndSyncLibrary();
    const mode =
      options.mode ??
      (options.enabledServers ? "explicit" : options.sourceAgent ? "mirror" : "union");

    let serversToSync: string[];
    let targetAgents: AgentId[];
    let label: string;

    if (mode === "mirror") {
      const source = options.sourceAgent ?? "antigravity";
      serversToSync = Object.keys(scan.scans[source].active);
      targetAgents = dedupeAgents(
        options.targetAgents && options.targetAgents.length > 0
          ? options.targetAgents.filter((a) => a !== source)
          : ALL_AGENTS.filter((a) => a !== source)
      );
      label = `Mirror ${AGENT_LABELS[source]}`;
    } else if (mode === "union") {
      const unionSet = new Set<string>();
      for (const agent of ALL_AGENTS) {
        for (const id of Object.keys(scan.scans[agent].active)) {
          unionSet.add(id);
        }
      }
      serversToSync = Array.from(unionSet).sort();
      targetAgents = dedupeAgents(
        options.targetAgents && options.targetAgents.length > 0
          ? options.targetAgents
          : [...ALL_AGENTS]
      );
      label = "Cross-Agent Union Sync";
    } else {
      serversToSync = dedupeStrings(options.enabledServers ?? []);
      targetAgents = dedupeAgents(
        options.targetAgents && options.targetAgents.length > 0
          ? options.targetAgents
          : [...ALL_AGENTS]
      );
      label = "Custom Cross-Agent Sync";
    }

    if (options.dryRun) {
      const preview = this.previewApply({
        profileName: label,
        enabledServers: serversToSync,
        targetAgents,
      });
      return { dryRun: true, preview };
    }

    const execution = this.applyProfile({
      profileName: label,
      enabledServers: serversToSync,
      targetAgents,
      reason: `Sync: ${label}`,
    });
    return { dryRun: false, preview: execution.preview, execution };
  }

  /**
   * Restores every agent config recorded in a previous backup snapshot atomically,
   * taking a pre-rollback safety snapshot first so even rollback is reversible.
   */
  rollbackBackup(backupId: string): RollbackResult {
    const backups = this.loadBackupsIndex();
    const target = backups.find((b) => b.id === backupId);
    if (!target) {
      throw new Error(`Backup snapshot "${backupId}" not found.`);
    }

    const snapDir = path.join(this.backupsDir, target.id);
    const affectedAgents = target.agents.map((a) => a.agent);

    // Save a safety snapshot of current state before restoring
    const preRollback = this.createBackupSnapshot({
      agents: affectedAgents,
      reason: `Pre-rollback snapshot before restoring ${target.id}`,
    });

    const restoredAgents: AgentId[] = [];
    for (const snap of target.agents) {
      const configPath = this.inventory.getAgentConfigPath(snap.agent);
      assertSafeConfigPath(snap.agent, configPath);

      if (!snap.existed) {
        if (fs.existsSync(configPath)) {
          fs.rmSync(configPath, { force: true });
        }
        restoredAgents.push(snap.agent);
        continue;
      }

      const backupFilePath = path.join(snapDir, snap.backupFile);
      if (!fs.existsSync(backupFilePath)) {
        throw new Error(`Backup file missing for ${snap.agent}: ${backupFilePath}`);
      }
      const rawContent = fs.readFileSync(backupFilePath, "utf8");
      atomicWriteFile(configPath, rawContent, 0o600);
      restoredAgents.push(snap.agent);
    }

    return {
      ok: true,
      backupId: target.id,
      restoredAgents,
      preRollbackBackupId: preRollback.id,
      summary: `Restored ${restoredAgents
        .map((a) => AGENT_LABELS[a])
        .join(", ")} from snapshot ${target.id} (safety backup: ${preRollback.id}).`,
    };
  }

  getState(view?: SwitchboardViewTab): SwitchboardStatePayload {
    const scan = this.inventory.scanAndSyncLibrary();
    const presentAgents = scan.agents.filter((a) => a.exists).map((a) => a.agent);
    const profiles = this.ensureProfiles(scan.library, presentAgents);
    const backups = this.listBackups();
    const activeProfileId = this.getActiveProfileId();

    return {
      activeProfileId,
      servers: scan.servers,
      agents: scan.agents,
      profiles,
      backups,
      dataDir: this.inventory.dataDir,
      scannedAt: scan.scannedAt,
      totalLibraryTokens: scan.totalLibraryTokens,
      view: view ?? "switchboard",
    };
  }
}
