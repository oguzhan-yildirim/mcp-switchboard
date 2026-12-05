import React from "react";
import {
  AlertTriangle,
  CheckCircle2,
  GitCompareArrows,
  Loader2,
  ShieldCheck,
  X,
} from "lucide-react";
import type { ApplyPreviewResult } from "../../shared/types.js";

interface DiffPreviewModalProps {
  open: boolean;
  loading: boolean;
  applying: boolean;
  preview: ApplyPreviewResult | null;
  error: string | null;
  onClose: () => void;
  onConfirmApply: () => void;
}

function formatTokenDelta(delta: number): string {
  if (delta === 0) return "0 tok";
  const sign = delta > 0 ? "+" : "";
  return `${sign}${delta.toLocaleString()} tok`;
}

export const DiffPreviewModal: React.FC<DiffPreviewModalProps> = ({
  open,
  loading,
  applying,
  preview,
  error,
  onClose,
  onConfirmApply,
}) => {
  if (!open) return null;

  return (
    <div className="sb-backdrop" role="dialog" aria-modal="true" aria-label="Preview Diff and Apply">
      <div className="sb-modal">
        <div className="sb-modal-head">
          <h3 className="sb-modal-title">
            <GitCompareArrows size={16} />
            Dry-Run Diff Preview {preview ? `— ${preview.profileName}` : ""}
          </h3>
          <button
            type="button"
            className="sb-icon-btn"
            onClick={onClose}
            aria-label="Close preview modal"
          >
            <X size={16} />
          </button>
        </div>

        <div className="sb-modal-body">
          {loading && (
            <div className="sb-empty">
              <Loader2 size={22} className="sb-spin" />
              <span>Computing exact per-agent configuration diff…</span>
            </div>
          )}

          {error && (
            <div className="sb-callout" style={{ borderColor: "var(--sb-red)", color: "var(--sb-red-text)" }}>
              <AlertTriangle size={15} style={{ flexShrink: 0, marginTop: 1 }} />
              <span>{error}</span>
            </div>
          )}

          {!loading && preview && (
            <>
              <div className="sb-diff-summary">
                <div className="sb-stat-box">
                  <span className="sb-stat-label">Added</span>
                  <span className="sb-stat-val" style={{ color: "var(--sb-green-text)" }}>
                    +{preview.totalAdded}
                  </span>
                </div>
                <div className="sb-stat-box">
                  <span className="sb-stat-label">Disabled</span>
                  <span className="sb-stat-val" style={{ color: "var(--sb-red-text)" }}>
                    -{preview.totalDisabled}
                  </span>
                </div>
                <div className="sb-stat-box">
                  <span className="sb-stat-label">Updated</span>
                  <span className="sb-stat-val" style={{ color: "var(--sb-amber-text)" }}>
                    ~{preview.totalUpdated}
                  </span>
                </div>
                <div className="sb-stat-box">
                  <span className="sb-stat-label">Token Delta</span>
                  <span
                    className="sb-stat-val"
                    style={{
                      color:
                        preview.totalTokenDelta < 0
                          ? "var(--sb-green-text)"
                          : preview.totalTokenDelta > 0
                            ? "var(--sb-amber-text)"
                            : "var(--sb-text-muted)",
                    }}
                  >
                    {formatTokenDelta(preview.totalTokenDelta)}
                  </span>
                </div>
              </div>

              {preview.missingFromLibrary.length > 0 && (
                <div className="sb-callout" style={{ borderColor: "var(--sb-amber)" }}>
                  <AlertTriangle size={15} style={{ color: "var(--sb-amber-text)", flexShrink: 0 }} />
                  <span>
                    Missing from library (skipped):{" "}
                    <strong>{preview.missingFromLibrary.join(", ")}</strong>
                  </span>
                </div>
              )}

              {preview.agents.map((agentDiff) => (
                <div className="sb-diff-agent" key={agentDiff.agent}>
                  <div className="sb-diff-agent-head">
                    <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                      <span>{agentDiff.label}</span>
                      <span className="sb-badge sb-badge-mono">
                        {agentDiff.beforeCount} → {agentDiff.afterCount} servers
                      </span>
                      <span
                        className={`sb-badge sb-badge-mono ${
                          agentDiff.tokenDelta < 0
                            ? "sb-badge-green"
                            : agentDiff.tokenDelta > 0
                              ? "sb-badge-amber"
                              : ""
                        }`}
                      >
                        {formatTokenDelta(agentDiff.tokenDelta)}
                      </span>
                    </div>
                    <span className="sb-diff-path">{agentDiff.configPath}</span>
                  </div>

                  <div className="sb-diff-list">
                    {agentDiff.entries.length === 0 ? (
                      <div className="sb-diff-line sb-diff-unchanged">(no active servers)</div>
                    ) : (
                      agentDiff.entries.map((entry) => {
                        const sym =
                          entry.action === "added"
                            ? "+"
                            : entry.action === "disabled"
                              ? "-"
                              : entry.action === "updated"
                                ? "~"
                                : "=";
                        const cls =
                          entry.action === "added"
                            ? "sb-diff-added"
                            : entry.action === "disabled"
                              ? "sb-diff-disabled"
                              : entry.action === "updated"
                                ? "sb-diff-updated"
                                : "sb-diff-unchanged";
                        return (
                          <div className={`sb-diff-line ${cls}`} key={`${agentDiff.agent}-${entry.serverId}`}>
                            <div style={{ display: "flex", justifyContent: "space-between", gap: 8 }}>
                              <span>
                                <strong>{sym}</strong> {entry.serverId}{" "}
                                <span style={{ opacity: 0.78 }}>[{entry.action}]</span>
                              </span>
                              {entry.tokenDelta !== 0 && (
                                <span>{formatTokenDelta(entry.tokenDelta)}</span>
                              )}
                            </div>
                            {entry.changes && entry.changes.length > 0 && (
                              <div className="sb-diff-sub">{entry.changes.join(" · ")}</div>
                            )}
                          </div>
                        );
                      })
                    )}
                  </div>
                </div>
              ))}

              <div className="sb-callout">
                <ShieldCheck size={16} style={{ color: "var(--sb-green-text)", flexShrink: 0 }} />
                <span>
                  A timestamped rollback backup is saved automatically before writing. Disabled
                  servers remain safely stored inside your local Switchboard Library (`0600`), and
                  unrelated keys in `~/.claude.json` &amp; `~/.codex/config.toml` are preserved.
                </span>
              </div>
            </>
          )}
        </div>

        <div className="sb-modal-foot">
          <span style={{ fontSize: 11.5, color: "var(--sb-text-muted)" }}>
            {preview
              ? preview.hasAnyChanges
                ? `Will update ${preview.agents.filter((a) => a.hasChanges).length} agent config file(s)`
                : "Target agents already match this selection"
              : ""}
          </span>
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <button type="button" className="sb-btn" onClick={onClose} disabled={applying}>
              Cancel
            </button>
            <button
              type="button"
              className="sb-btn sb-btn-primary"
              onClick={onConfirmApply}
              disabled={loading || applying || !preview}
            >
              {applying ? (
                <>
                  <Loader2 size={13} className="sb-spin" /> Applying…
                </>
              ) : (
                <>
                  <CheckCircle2 size={13} />{" "}
                  {preview?.hasAnyChanges ? "Backup & Apply Atomically" : "Set Active Profile"}
                </>
              )}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
