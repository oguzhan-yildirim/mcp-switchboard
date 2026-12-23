import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useApp, useHostStyles } from "@modelcontextprotocol/ext-apps/react";
import {
  AlertTriangle,
  BookmarkPlus,
  CheckCircle2,
  Copy,
  Cpu,
  Database,
  GitCompareArrows,
  History,
  KeyRound,
  Layers,
  LayoutGrid,
  Loader2,
  Lock,
  Pencil,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Sliders,
  Trash2,
  Zap,
} from "lucide-react";
import {
  AGENT_LABELS,
  ALL_AGENTS,
  type AgentConfigStatus,
  type AgentId,
  type ApplyExecutionResult,
  type ApplyPreviewResult,
  type BackupRecord,
  type MaskedServerView,
  type RollbackResult,
  type SwitchboardProfile,
  type SwitchboardStatePayload,
  type SwitchboardViewTab,
  type TransportType,
} from "../shared/types.js";
import { AddServerModal } from "./components/AddServerModal.js";
import { BackupsView } from "./components/BackupsView.js";
import { CrossAgentSyncView } from "./components/CrossAgentSyncView.js";
import { DiffPreviewModal } from "./components/DiffPreviewModal.js";
import { ProfileEditorModal } from "./components/ProfileEditorModal.js";

function formatTokensShort(n: number): string {
  if (n >= 1000) return `${(n / 1000).toFixed(1)}k`;
  return String(n);
}

function renderProfileIcon(icon?: SwitchboardProfile["icon"]) {
  switch (icon) {
    case "zap":
      return <Zap size={13} />;
    case "layout":
      return <LayoutGrid size={13} />;
    case "database":
      return <Database size={13} />;
    case "layers":
      return <Layers size={13} />;
    default:
      return <Sliders size={13} />;
  }
}

interface PendingApplyRequest {
  profileId?: string;
  profileName: string;
  enabledServers: string[];
  targetAgents: AgentId[];
  reason?: string;
}

export const AppView: React.FC = () => {
  const [activeTab, setActiveTab] = useState<SwitchboardViewTab>("switchboard");
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [bannerError, setBannerError] = useState<string | null>(null);

  // Server state
  const [servers, setServers] = useState<MaskedServerView[]>([]);
  const [agents, setAgents] = useState<AgentConfigStatus[]>([]);
  const [profiles, setProfiles] = useState<SwitchboardProfile[]>([]);
  const [backups, setBackups] = useState<BackupRecord[]>([]);
  const [activeProfileId, setActiveProfileId] = useState<string | null>(null);

  // Local staged switchboard selection
  const [stagedServers, setStagedServers] = useState<string[]>([]);
  const [selectedTargets, setSelectedTargets] = useState<AgentId[]>(["antigravity"]);
  const [stagedProfileId, setStagedProfileId] = useState<string | null>(null);
  const [stagedProfileName, setStagedProfileName] = useState<string>("Custom Selection");
  const [searchQuery, setSearchQuery] = useState("");
  const [tagFilter, setTagFilter] = useState<string>("all");

  // Preview & Apply modal
  const [previewOpen, setPreviewOpen] = useState(false);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewData, setPreviewData] = useState<ApplyPreviewResult | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [pendingApply, setPendingApply] = useState<PendingApplyRequest | null>(null);
  const [applying, setApplying] = useState(false);

  // Profile editor modal
  const [profileModalOpen, setProfileModalOpen] = useState(false);
  const [editingProfile, setEditingProfile] = useState<SwitchboardProfile | null>(null);
  const [savingProfile, setSavingProfile] = useState(false);

  // Add server modal
  const [addServerOpen, setAddServerOpen] = useState(false);
  const [savingServer, setSavingServer] = useState(false);

  // Backup rollback state
  const [restoringBackupId, setRestoringBackupId] = useState<string | null>(null);

  // Toast
  const [toast, setToast] = useState<{ text: string; isError?: boolean } | null>(null);
  const receivedInitialRef = useRef(false);
  const initializedStagingRef = useRef(false);

  const showToast = useCallback((text: string, isError = false) => {
    setToast({ text, isError });
    window.setTimeout(() => {
      setToast((prev) => (prev?.text === text ? null : prev));
    }, 4500);
  }, []);

  const hydrateState = useCallback(
    (payload: SwitchboardStatePayload, resetStaging = false) => {
      receivedInitialRef.current = true;
      setServers(payload.servers ?? []);
      setAgents(payload.agents ?? []);
      setProfiles(payload.profiles ?? []);
      setBackups(payload.backups ?? []);
      setActiveProfileId(payload.activeProfileId ?? null);
      if (payload.view && !initializedStagingRef.current) {
        setActiveTab(payload.view);
      }

      if (!initializedStagingRef.current || resetStaging) {
        initializedStagingRef.current = true;
        const present = (payload.agents ?? []).filter((a) => a.exists).map((a) => a.agent);
        const defaultTargets: AgentId[] = present.length > 0 ? present : ["antigravity"];
        setSelectedTargets(defaultTargets);

        const primaryAgent = defaultTargets[0];
        const primaryStatus = (payload.agents ?? []).find((a) => a.agent === primaryAgent);
        const initialActive =
          primaryStatus && primaryStatus.activeServers.length > 0
            ? [...primaryStatus.activeServers]
            : (payload.servers ?? []).filter((s) => s.activeIn.length > 0).map((s) => s.id);

        setStagedServers(initialActive);
        setStagedProfileId(payload.activeProfileId ?? null);
        const activeProf = (payload.profiles ?? []).find((p) => p.id === payload.activeProfileId);
        setStagedProfileName(activeProf?.name ?? "Custom Selection");
      }

      setLoading(false);
      setRefreshing(false);
    },
    []
  );

  const { app, isConnected, error: connectError } = useApp({
    appInfo: { name: "MCP Switchboard", version: "1.0.1" },
    capabilities: {},
    onAppCreated: (createdApp) => {
      createdApp.ontoolinput = () => {
        setLoading(true);
      };
      createdApp.ontoolresult = (result) => {
        const sc = result.structuredContent as unknown as SwitchboardStatePayload | undefined;
        if (sc && Array.isArray(sc.servers) && Array.isArray(sc.agents)) {
          hydrateState(sc);
        } else {
          setLoading(false);
        }
      };
      createdApp.ontoolcancelled = () => {
        setLoading(false);
      };
    },
  });

  useHostStyles(app, app?.getHostContext());

  const callTool = useCallback(
    async <T,>(name: string, args: Record<string, unknown>): Promise<T> => {
      if (!app) throw new Error("Not connected to MCP host");
      const res = await app.callServerTool({ name, arguments: args });
      if (res.isError) {
        const errText =
          res.content?.find((c) => c.type === "text")?.text || `Tool ${name} failed`;
        throw new Error(errText);
      }
      return res.structuredContent as unknown as T;
    },
    [app]
  );

  const fetchState = useCallback(
    async (resetStaging = false, isRefresh = false) => {
      if (!app) return;
      if (isRefresh) setRefreshing(true);
      setBannerError(null);
      try {
        const toolName = isRefresh ? "app_refresh_inventory" : "app_get_state";
        const payload = await callTool<SwitchboardStatePayload>(toolName, {});
        hydrateState(payload, resetStaging);
        if (isRefresh) {
          showToast(`Scanned ${payload.servers.length} MCP server(s) across ${ALL_AGENTS.length} agents.`);
        }
      } catch (err) {
        setBannerError(err instanceof Error ? err.message : String(err));
        setLoading(false);
        setRefreshing(false);
      }
    },
    [app, callTool, hydrateState, showToast]
  );

  // Fallback load if host opens view without replaying toolResult
  useEffect(() => {
    if (!isConnected || !app) return;
    const timer = window.setTimeout(() => {
      if (!receivedInitialRef.current) {
        void fetchState(false, false);
      }
    }, 450);
    return () => window.clearTimeout(timer);
  }, [isConnected, app, fetchState]);

  // Derived metrics
  const stagedSet = useMemo(() => new Set(stagedServers), [stagedServers]);

  const stagedTokens = useMemo(() => {
    return servers.reduce((sum, s) => (stagedSet.has(s.id) ? sum + s.estimatedTokens : sum), 0);
  }, [servers, stagedSet]);

  const currentTargetsBaseline = useMemo(() => {
    // Compare stagedServers against each selected target agent
    let additions = 0;
    let removals = 0;
    let currentTokensSum = 0;

    for (const agent of selectedTargets) {
      const status = agents.find((a) => a.agent === agent);
      const activeSet = new Set(status?.activeServers ?? []);
      currentTokensSum += status?.estimatedTokens ?? 0;

      for (const id of stagedServers) {
        if (!activeSet.has(id)) additions++;
      }
      for (const id of activeSet) {
        if (!stagedSet.has(id)) removals++;
      }
    }

    const avgBefore =
      selectedTargets.length > 0 ? Math.round(currentTokensSum / selectedTargets.length) : 0;
    return {
      additions,
      removals,
      hasPending: additions > 0 || removals > 0,
      avgTokenDelta: stagedTokens - avgBefore,
    };
  }, [agents, selectedTargets, stagedServers, stagedSet, stagedTokens]);

  const allTags = useMemo(() => {
    const set = new Set<string>();
    for (const s of servers) {
      for (const t of s.tags) set.add(t);
    }
    return ["all", ...Array.from(set).sort()];
  }, [servers]);

  const filteredServers = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return servers.filter((s) => {
      if (tagFilter !== "all" && !s.tags.includes(tagFilter as never)) return false;
      if (!q) return true;
      const hay = [s.id, s.command ?? "", ...(s.args ?? []), s.url ?? "", ...s.tags, s.notes ?? ""]
        .join(" ")
        .toLowerCase();
      return hay.includes(q);
    });
  }, [servers, searchQuery, tagFilter]);

  // Staging actions
  const handleSelectProfile = (profile: SwitchboardProfile) => {
    setStagedProfileId(profile.id);
    setStagedProfileName(profile.name);
    setStagedServers([...profile.enabledServers]);
    if (profile.targetAgents.length > 0) {
      setSelectedTargets([...profile.targetAgents]);
    }
  };

  const handleToggleServer = (serverId: string) => {
    setStagedProfileId(null);
    setStagedProfileName("Custom Selection");
    setStagedServers((prev) =>
      prev.includes(serverId) ? prev.filter((id) => id !== serverId) : [...prev, serverId]
    );
  };

  const handleToggleTarget = (agent: AgentId) => {
    setSelectedTargets((prev) => {
      if (prev.includes(agent)) {
        return prev.length > 1 ? prev.filter((a) => a !== agent) : prev;
      }
      return [...prev, agent];
    });
  };

  const handleResetStaging = () => {
    const primary = selectedTargets[0] ?? "antigravity";
    const status = agents.find((a) => a.agent === primary);
    setStagedServers([...(status?.activeServers ?? [])]);
    setStagedProfileId(activeProfileId);
    const activeProf = profiles.find((p) => p.id === activeProfileId);
    setStagedProfileName(activeProf?.name ?? "Custom Selection");
  };

  // Preview & Apply flow
  const openDiffPreview = useCallback(
    async (req: PendingApplyRequest) => {
      setPendingApply(req);
      setPreviewOpen(true);
      setPreviewLoading(true);
      setPreviewError(null);
      setPreviewData(null);
      try {
        const res = await callTool<{ preview: ApplyPreviewResult }>("app_preview_apply", {
          profileId: req.profileId,
          profileName: req.profileName,
          enabledServers: req.enabledServers,
          targetAgents: req.targetAgents,
        });
        setPreviewData(res.preview);
      } catch (err) {
        setPreviewError(err instanceof Error ? err.message : String(err));
      } finally {
        setPreviewLoading(false);
      }
    },
    [callTool]
  );

  const handleConfirmApply = async () => {
    if (!pendingApply) return;
    setApplying(true);
    setPreviewError(null);
    try {
      const res = await callTool<{
        result: ApplyExecutionResult;
        state: SwitchboardStatePayload;
      }>("app_apply_profile", {
        profileId: pendingApply.profileId,
        profileName: pendingApply.profileName,
        enabledServers: pendingApply.enabledServers,
        targetAgents: pendingApply.targetAgents,
        reason: pendingApply.reason,
      });
      hydrateState(res.state, false);
      setPreviewOpen(false);
      setPendingApply(null);
      showToast(res.result.summary);
    } catch (err) {
      setPreviewError(err instanceof Error ? err.message : String(err));
    } finally {
      setApplying(false);
    }
  };

  // Profile CRUD
  const handleSaveProfile = async (payload: {
    id?: string;
    name: string;
    description: string;
    enabledServers: string[];
    targetAgents: AgentId[];
    icon: SwitchboardProfile["icon"];
  }) => {
    setSavingProfile(true);
    try {
      const res = await callTool<{
        profile: SwitchboardProfile;
        state: SwitchboardStatePayload;
      }>("app_save_profile", payload);
      hydrateState(res.state, false);
      setStagedProfileId(res.profile.id);
      setStagedProfileName(res.profile.name);
      setStagedServers([...res.profile.enabledServers]);
      setSelectedTargets([...res.profile.targetAgents]);
      setProfileModalOpen(false);
      setEditingProfile(null);
      showToast(`Saved profile "${res.profile.name}".`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err), true);
    } finally {
      setSavingProfile(false);
    }
  };

  const handleDuplicateProfile = async (profile: SwitchboardProfile) => {
    try {
      const res = await callTool<{
        profile: SwitchboardProfile;
        state: SwitchboardStatePayload;
      }>("app_save_profile", {
        duplicateFrom: profile.id,
        name: `${profile.name} Copy`,
      });
      hydrateState(res.state, false);
      showToast(`Duplicated "${profile.name}" → "${res.profile.name}".`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err), true);
    }
  };

  const handleDeleteProfile = async (profile: SwitchboardProfile) => {
    try {
      const res = await callTool<{ deleted: boolean; state: SwitchboardStatePayload }>(
        "app_delete_profile",
        { id: profile.id }
      );
      hydrateState(res.state, false);
      if (stagedProfileId === profile.id) {
        setStagedProfileId(null);
        setStagedProfileName("Custom Selection");
      }
      showToast(`Deleted profile "${profile.name}".`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err), true);
    }
  };

  // Add Server
  const handleAddServer = async (payload: {
    id: string;
    transport: TransportType;
    command?: string;
    args?: string[];
    url?: string;
    env?: Record<string, string>;
    headers?: Record<string, string>;
    notes?: string;
  }) => {
    setSavingServer(true);
    try {
      const res = await callTool<{ serverId: string; state: SwitchboardStatePayload }>(
        "app_add_server",
        payload
      );
      hydrateState(res.state, false);
      setStagedServers((prev) => (prev.includes(res.serverId) ? prev : [...prev, res.serverId]));
      setAddServerOpen(false);
      showToast(`Added "${res.serverId}" to Switchboard Library (0600).`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err), true);
    } finally {
      setSavingServer(false);
    }
  };

  // Rollback Backup
  const handleRestoreBackup = async (backupId: string) => {
    setRestoringBackupId(backupId);
    try {
      const res = await callTool<{
        result: RollbackResult;
        state: SwitchboardStatePayload;
      }>("app_rollback_backup", { backupId });
      hydrateState(res.state, true);
      showToast(res.result.summary);
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err), true);
    } finally {
      setRestoringBackupId(null);
    }
  };

  const configuredAgentCount = agents.filter((a) => a.exists).length;

  return (
    <div className="sb-shell">
      {toast && (
        <div className={`sb-toast ${toast.isError ? "sb-toast-error" : ""}`} role="status">
          {toast.isError ? <AlertTriangle size={15} /> : <CheckCircle2 size={15} />}
          <span>{toast.text}</span>
        </div>
      )}

      {/* Sticky Top Console Header */}
      <header className="sb-header">
        <div className="sb-header-top">
          <div className="sb-brand">
            <svg
              className="sb-brand-icon"
              viewBox="0 0 256 256"
              aria-hidden="true"
            >
              <rect x="12" y="12" width="232" height="232" rx="52" fill="#0F172A" stroke="#6366F1" strokeWidth="10" />
              <rect x="50" y="56" width="116" height="40" rx="20" fill="#6366F1" />
              <circle cx="146" cy="76" r="14" fill="#FFFFFF" />
              <circle cx="194" cy="76" r="10" fill="#818CF8" />
              <rect x="50" y="108" width="116" height="40" rx="20" fill="#1E293B" stroke="#334155" strokeWidth="4" />
              <circle cx="70" cy="128" r="14" fill="#64748B" />
              <circle cx="194" cy="128" r="8" fill="#334155" />
              <rect x="50" y="160" width="116" height="40" rx="20" fill="#F59E0B" />
              <circle cx="146" cy="180" r="14" fill="#FFFFFF" />
              <circle cx="194" cy="180" r="10" fill="#FBBF24" />
            </svg>
            <div>
              <h1 className="sb-brand-title">MCP Switchboard</h1>
              <p className="sb-brand-sub">
                {servers.length} library server{servers.length === 1 ? "" : "s"} ·{" "}
                {configuredAgentCount}/{ALL_AGENTS.length} agents detected
              </p>
            </div>
          </div>

          <div className="sb-header-actions">
            <span className="sb-meter-pill" title="Estimated context overhead of staged servers">
              <span className={`sb-led ${stagedTokens > 12000 ? "sb-led-amber" : "sb-led-on"}`} />
              <Cpu size={12} />
              ~{formatTokensShort(stagedTokens)} tok
            </span>

            <button
              type="button"
              className="sb-btn"
              onClick={() => setAddServerOpen(true)}
            >
              <Plus size={13} /> Add Server
            </button>

            <button
              type="button"
              className="sb-btn"
              onClick={() => void fetchState(false, true)}
              disabled={refreshing}
              title="Re-scan Antigravity, Claude Code, Cursor, Codex, and Rovo CLI configs"
            >
              <RefreshCw size={13} className={refreshing ? "sb-spin" : ""} />
              Scan
            </button>
          </div>
        </div>

        <nav className="sb-tabs" aria-label="Switchboard sections">
          <button
            type="button"
            className={`sb-tab ${activeTab === "switchboard" ? "sb-tab-active" : ""}`}
            onClick={() => setActiveTab("switchboard")}
          >
            <Sliders size={13} />
            Switchboard
            <span className="sb-tab-count">{servers.length}</span>
          </button>
          <button
            type="button"
            className={`sb-tab ${activeTab === "sync" ? "sb-tab-active" : ""}`}
            onClick={() => setActiveTab("sync")}
          >
            <GitCompareArrows size={13} />
            Cross-Agent Sync
          </button>
          <button
            type="button"
            className={`sb-tab ${activeTab === "backups" ? "sb-tab-active" : ""}`}
            onClick={() => setActiveTab("backups")}
          >
            <History size={13} />
            Backups
            <span className="sb-tab-count">{backups.length}</span>
          </button>
        </nav>
      </header>

      <main className="sb-main">
        {(bannerError || connectError) && (
          <div
            className="sb-callout"
            style={{ borderColor: "var(--sb-red)", color: "var(--sb-red-text)" }}
          >
            <AlertTriangle size={15} />
            <span>{bannerError || connectError?.message}</span>
          </div>
        )}

        {loading ? (
          <div className="sb-empty">
            <Loader2 size={24} className="sb-spin" />
            <span>Scanning MCP configs across Antigravity, Claude Code, Cursor, Codex, and Rovo CLI…</span>
          </div>
        ) : activeTab === "sync" ? (
          <CrossAgentSyncView
            servers={servers}
            agents={agents}
            onPreviewSync={(opts) =>
              void openDiffPreview({
                profileName: opts.profileName,
                enabledServers: opts.enabledServers,
                targetAgents: opts.targetAgents,
                reason: `Cross-agent sync: ${opts.profileName}`,
              })
            }
          />
        ) : activeTab === "backups" ? (
          <BackupsView
            backups={backups}
            restoringId={restoringBackupId}
            onRestore={(id) => void handleRestoreBackup(id)}
          />
        ) : (
          <>
            {/* 1. PROFILES BAR */}
            <section aria-label="MCP Profiles">
              <div className="sb-section-head">
                <h2 className="sb-section-title">1-Click Profiles</h2>
                <button
                  type="button"
                  className="sb-btn sb-btn-xs"
                  onClick={() => {
                    setEditingProfile(null);
                    setProfileModalOpen(true);
                  }}
                >
                  <BookmarkPlus size={12} /> Save Current as Profile
                </button>
              </div>

              <div className="sb-profiles-grid">
                {profiles.map((p) => {
                  const isSelected = stagedProfileId === p.id;
                  const isActive = activeProfileId === p.id;
                  const pTokens = p.enabledServers.reduce((sum, id) => {
                    const found = servers.find((s) => s.id === id);
                    return sum + (found?.estimatedTokens ?? 0);
                  }, 0);

                  return (
                    <div
                      key={p.id}
                      role="button"
                      tabIndex={0}
                      className={`sb-profile-card ${isSelected ? "sb-profile-card-selected" : ""}`}
                      onClick={() => handleSelectProfile(p)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          handleSelectProfile(p);
                        }
                      }}
                    >
                      <div className="sb-profile-top">
                        <div className="sb-profile-name-row">
                          <span className="sb-profile-icon-box">{renderProfileIcon(p.icon)}</span>
                          <span className="sb-profile-name" title={p.name}>
                            {p.name}
                          </span>
                        </div>
                        <div
                          className="sb-profile-actions"
                          onClick={(e) => e.stopPropagation()}
                        >
                          <button
                            type="button"
                            className="sb-icon-btn"
                            title="Edit profile"
                            aria-label={`Edit ${p.name}`}
                            onClick={() => {
                              setEditingProfile(p);
                              setProfileModalOpen(true);
                            }}
                          >
                            <Pencil size={12} />
                          </button>
                          <button
                            type="button"
                            className="sb-icon-btn"
                            title="Duplicate profile"
                            aria-label={`Duplicate ${p.name}`}
                            onClick={() => void handleDuplicateProfile(p)}
                          >
                            <Copy size={12} />
                          </button>
                          <button
                            type="button"
                            className="sb-icon-btn"
                            title="Delete profile"
                            aria-label={`Delete ${p.name}`}
                            onClick={() => void handleDeleteProfile(p)}
                          >
                            <Trash2 size={12} />
                          </button>
                        </div>
                      </div>

                      <div className="sb-profile-desc">{p.description}</div>

                      <div className="sb-profile-meta">
                        <span>
                          {p.enabledServers.length} srv · ~{formatTokensShort(pTokens)} tok
                        </span>
                        {isActive ? (
                          <span className="sb-badge sb-badge-green" style={{ padding: "1px 5px" }}>
                            ACTIVE
                          </span>
                        ) : (
                          <span>{p.targetAgents.length} agt</span>
                        )}
                      </div>
                    </div>
                  );
                })}

                <button
                  type="button"
                  className="sb-profile-card sb-profile-card-new"
                  onClick={() => {
                    setEditingProfile(null);
                    setProfileModalOpen(true);
                  }}
                >
                  <Plus size={18} />
                  <span style={{ fontWeight: 700, fontSize: 12 }}>New Profile</span>
                </button>
              </div>
            </section>

            {/* 2. TARGET AGENTS STRIP */}
            <section aria-label="Target Agents">
              <div className="sb-agents-strip">
                <span
                  style={{
                    fontSize: 11,
                    fontWeight: 700,
                    letterSpacing: "0.06em",
                    textTransform: "uppercase",
                    color: "var(--sb-text-muted)",
                    marginRight: 4,
                  }}
                >
                  Apply Targets:
                </span>
                {agents.map((a) => {
                  const on = selectedTargets.includes(a.agent);
                  return (
                    <button
                      key={a.agent}
                      type="button"
                      className={`sb-agent-chip ${on ? "sb-agent-chip-on" : ""}`}
                      onClick={() => handleToggleTarget(a.agent)}
                      title={`${a.configPath} (${a.exists ? `${a.serverCount} active` : "will be created if applied"})`}
                    >
                      <span
                        className={`sb-led ${
                          on ? "sb-led-indigo" : a.exists ? "sb-led-on" : "sb-led-off"
                        }`}
                      />
                      <span>{a.label}</span>
                      <span className="sb-agent-chip-count">
                        {a.exists ? a.serverCount : "new"}
                      </span>
                    </button>
                  );
                })}
              </div>
            </section>

            {/* 3. LIVE SWITCHBOARD MATRIX */}
            <section aria-label="Live Switchboard Matrix">
              <div className="sb-section-head">
                <h2 className="sb-section-title">
                  Live Switchboard Matrix ({stagedServers.length}/{servers.length} ON)
                </h2>
                <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                  <button
                    type="button"
                    className="sb-btn sb-btn-xs"
                    onClick={() => {
                      setStagedProfileId(null);
                      setStagedProfileName("All Servers Enabled");
                      setStagedServers(servers.map((s) => s.id));
                    }}
                  >
                    All On
                  </button>
                  <button
                    type="button"
                    className="sb-btn sb-btn-xs"
                    onClick={() => {
                      setStagedProfileId(null);
                      setStagedProfileName("Zero MCP (Clean Context)");
                      setStagedServers([]);
                    }}
                  >
                    All Off
                  </button>
                </div>
              </div>

              <div className="sb-toolbar" style={{ marginBottom: 10 }}>
                <div className="sb-search-box">
                  <Search size={13} className="sb-search-icon" />
                  <input
                    className="sb-input sb-input-search"
                    placeholder="Filter servers by name, command, or tag…"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                  />
                </div>

                <div style={{ display: "flex", gap: 4, flexWrap: "wrap" }}>
                  {allTags.map((tag) => (
                    <button
                      key={tag}
                      type="button"
                      className={`sb-btn sb-btn-xs ${tagFilter === tag ? "sb-btn-primary" : ""}`}
                      onClick={() => setTagFilter(tag)}
                    >
                      {tag}
                    </button>
                  ))}
                </div>
              </div>

              {filteredServers.length === 0 ? (
                <div className="sb-empty">
                  <Sliders size={24} />
                  <div style={{ fontWeight: 700 }}>
                    {servers.length === 0
                      ? "No MCP servers discovered yet"
                      : "No servers match your filter"}
                  </div>
                  <span>
                    {servers.length === 0
                      ? "Add your first MCP server to Switchboard's local Library, or configure one in Antigravity, Claude Code, Cursor, Codex, or Rovo CLI and click Scan."
                      : "Try clearing the search query or tag filter."}
                  </span>
                  {servers.length === 0 && (
                    <button
                      type="button"
                      className="sb-btn sb-btn-primary"
                      onClick={() => setAddServerOpen(true)}
                    >
                      <Plus size={13} /> Add MCP Server
                    </button>
                  )}
                </div>
              ) : (
                <div className="sb-matrix">
                  {filteredServers.map((srv) => {
                    const isStagedOn = stagedSet.has(srv.id);
                    const activeInSelectedCount = selectedTargets.filter((a) =>
                      srv.activeIn.includes(a)
                    ).length;
                    const isUniformlyActiveInSelected =
                      selectedTargets.length > 0 &&
                      activeInSelectedCount === selectedTargets.length;
                    const isUniformlyOffInSelected = activeInSelectedCount === 0;

                    const isPendingAdd = isStagedOn && !isUniformlyActiveInSelected;
                    const isPendingDisable = !isStagedOn && !isUniformlyOffInSelected;
                    const isPending = isPendingAdd || isPendingDisable;

                    const commandPreview = srv.command
                      ? [srv.command, ...(srv.args ?? [])].join(" ")
                      : srv.url ?? "";

                    return (
                      <div
                        key={srv.id}
                        className={`sb-server-row ${
                          isPending
                            ? "sb-server-row-pending"
                            : isStagedOn
                              ? "sb-server-row-on"
                              : ""
                        }`}
                      >
                        <div className="sb-switch-col">
                          <button
                            type="button"
                            role="switch"
                            aria-checked={isStagedOn}
                            aria-label={`Toggle ${srv.id}`}
                            className={`sb-toggle ${
                              isPending
                                ? `sb-toggle-pending ${isStagedOn ? "sb-toggle-checked" : ""}`
                                : isStagedOn
                                  ? "sb-toggle-on"
                                  : ""
                            }`}
                            onClick={() => handleToggleServer(srv.id)}
                          >
                            <span className="sb-toggle-thumb" />
                          </button>
                          <span
                            className={`sb-led ${
                              isPending
                                ? "sb-led-amber"
                                : isStagedOn
                                  ? "sb-led-on"
                                  : "sb-led-off"
                            }`}
                          />
                        </div>

                        <div className="sb-server-body">
                          <div className="sb-server-top">
                            <div className="sb-server-title-group">
                              <span className="sb-server-id">{srv.id}</span>
                              <span className="sb-badge sb-badge-mono">
                                {srv.transport.toUpperCase()}
                              </span>
                              <span className="sb-badge sb-badge-mono">
                                ~{formatTokensShort(srv.estimatedTokens)} tok
                              </span>
                              {isPendingAdd && (
                                <span className="sb-badge sb-badge-amber">+ WILL ENABLE</span>
                              )}
                              {isPendingDisable && (
                                <span className="sb-badge sb-badge-red">- WILL DISABLE</span>
                              )}
                            </div>

                            <div className="sb-meta-row">
                              {ALL_AGENTS.map((agent) => {
                                const isActive = srv.activeIn.includes(agent);
                                const isDrifted = srv.driftedIn.includes(agent);
                                const isDiscovered = srv.discoveredFrom.includes(agent);
                                if (!isActive && !isDiscovered) return null;
                                return (
                                  <span
                                    key={agent}
                                    className={`sb-badge ${
                                      isDrifted
                                        ? "sb-badge-amber"
                                        : isActive
                                          ? "sb-badge-green"
                                          : ""
                                    }`}
                                    title={
                                      isDrifted
                                        ? `Active in ${AGENT_LABELS[agent]} (differs from Library)`
                                        : isActive
                                          ? `Currently active in ${AGENT_LABELS[agent]}`
                                          : `Imported from ${AGENT_LABELS[agent]} (currently off)`
                                    }
                                  >
                                    {AGENT_LABELS[agent]}
                                  </span>
                                );
                              })}
                            </div>
                          </div>

                          {commandPreview && (
                            <div className="sb-cmd-line" title={commandPreview}>
                              {commandPreview}
                            </div>
                          )}

                          <div className="sb-meta-row">
                            {srv.env.map((e) => (
                              <span
                                key={`env-${e.key}`}
                                className={`sb-badge sb-badge-mono ${
                                  e.isSecret
                                    ? "sb-badge-indigo"
                                    : e.isEnvRef
                                      ? "sb-badge-amber"
                                      : ""
                                }`}
                                title={
                                  e.isSecret
                                    ? "Secret masked in UI; real value safely preserved on disk"
                                    : e.isEnvRef
                                      ? "Environment variable reference"
                                      : "Environment variable"
                                }
                              >
                                {e.isSecret ? (
                                  <Lock size={10} />
                                ) : e.isEnvRef ? (
                                  <KeyRound size={10} />
                                ) : null}
                                {e.key}={e.maskedValue}
                              </span>
                            ))}

                            {srv.headers.map((h) => (
                              <span
                                key={`hdr-${h.key}`}
                                className="sb-badge sb-badge-mono sb-badge-indigo"
                              >
                                <Lock size={10} />
                                {h.key}: {h.maskedValue}
                              </span>
                            ))}

                            {srv.tags.map((tag) => (
                              <span key={tag} className="sb-badge">
                                #{tag}
                              </span>
                            ))}
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </section>
          </>
        )}
      </main>

      {/* Sticky Bottom Action Dock (on Switchboard Tab) */}
      {!loading && activeTab === "switchboard" && (
        <div className="sb-dock">
          <div className="sb-dock-info">
            <span
              className={`sb-led ${
                currentTargetsBaseline.hasPending ? "sb-led-amber" : "sb-led-on"
              }`}
            />
            <strong>{stagedProfileName}</strong>
            <span className="sb-badge sb-badge-mono">
              {stagedServers.length} ON · ~{formatTokensShort(stagedTokens)} tok
            </span>
            <span className="sb-badge sb-badge-mono">
              → {selectedTargets.map((a) => AGENT_LABELS[a]).join(", ")}
            </span>
            {currentTargetsBaseline.hasPending && (
              <span className="sb-badge sb-badge-amber sb-badge-mono">
                +{currentTargetsBaseline.additions} / -{currentTargetsBaseline.removals} pending
              </span>
            )}
          </div>

          <div style={{ display: "flex", alignItems: "center", gap: 7 }}>
            {currentTargetsBaseline.hasPending && (
              <button type="button" className="sb-btn" onClick={handleResetStaging}>
                <RotateCcw size={13} /> Reset
              </button>
            )}
            <button
              type="button"
              className={`sb-btn ${
                currentTargetsBaseline.hasPending ? "sb-btn-amber" : "sb-btn-primary"
              }`}
              onClick={() =>
                void openDiffPreview({
                  profileId: stagedProfileId ?? undefined,
                  profileName: stagedProfileName,
                  enabledServers: stagedServers,
                  targetAgents: selectedTargets,
                })
              }
            >
              <GitCompareArrows size={14} />
              Preview Diff &amp; Apply
            </button>
          </div>
        </div>
      )}

      {/* Modals */}
      <DiffPreviewModal
        open={previewOpen}
        loading={previewLoading}
        applying={applying}
        preview={previewData}
        error={previewError}
        onClose={() => setPreviewOpen(false)}
        onConfirmApply={() => void handleConfirmApply()}
      />

      <ProfileEditorModal
        open={profileModalOpen}
        saving={savingProfile}
        editingProfile={editingProfile}
        initialServers={stagedServers}
        initialTargets={selectedTargets}
        allServers={servers}
        onClose={() => {
          setProfileModalOpen(false);
          setEditingProfile(null);
        }}
        onSave={(payload) => void handleSaveProfile(payload)}
      />

      <AddServerModal
        open={addServerOpen}
        saving={savingServer}
        onClose={() => setAddServerOpen(false)}
        onSave={(payload) => void handleAddServer(payload)}
      />
    </div>
  );
};
