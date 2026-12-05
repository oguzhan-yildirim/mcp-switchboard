import React, { useState } from "react";
import { ArchiveRestore, Clock, History, Loader2, ShieldCheck } from "lucide-react";
import { AGENT_LABELS, type BackupRecord } from "../../shared/types.js";

interface BackupsViewProps {
  backups: BackupRecord[];
  restoringId: string | null;
  onRestore: (backupId: string) => void;
}

function formatDate(iso: string): string {
  try {
    return new Date(iso).toLocaleString();
  } catch {
    return iso;
  }
}

export const BackupsView: React.FC<BackupsViewProps> = ({
  backups,
  restoringId,
  onRestore,
}) => {
  const [confirmId, setConfirmId] = useState<string | null>(null);

  if (backups.length === 0) {
    return (
      <div className="sb-empty">
        <History size={26} />
        <div style={{ fontWeight: 700 }}>No rollback snapshots yet</div>
        <span style={{ maxWidth: 420 }}>
          Switchboard automatically saves a verbatim timestamped backup of every agent config before
          applying a profile or cross-agent sync.
        </span>
      </div>
    );
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
      <div className="sb-callout">
        <ShieldCheck size={16} style={{ color: "var(--sb-green-text)", flexShrink: 0 }} />
        <span>
          Restoring a snapshot automatically creates a safety pre-rollback backup of your current
          configs first — every switch is 100% reversible.
        </span>
      </div>

      {backups.map((b) => {
        const isRestoring = restoringId === b.id;
        const isConfirming = confirmId === b.id;
        return (
          <div className="sb-backup-card" key={b.id}>
            <div style={{ display: "flex", flexDirection: "column", gap: 5, minWidth: 0, flex: 1 }}>
              <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                <span style={{ fontWeight: 700, fontSize: 13 }}>{b.reason}</span>
                {b.profileName && (
                  <span className="sb-badge sb-badge-indigo">{b.profileName}</span>
                )}
              </div>

              <div className="sb-meta-row">
                <span className="sb-badge sb-badge-mono">
                  <Clock size={10} /> {formatDate(b.createdAt)}
                </span>
                {b.agents.map((a) => (
                  <span className="sb-badge sb-badge-mono" key={`${b.id}-${a.agent}`}>
                    {AGENT_LABELS[a.agent]}:{" "}
                    {a.existed ? `${a.serverCount} srv` : "did not exist"}
                  </span>
                ))}
              </div>

              <span style={{ fontSize: 10.5, fontFamily: "var(--sb-mono)", color: "var(--sb-text-faint)" }}>
                ID: {b.id}
              </span>
            </div>

            <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
              {isConfirming ? (
                <>
                  <button
                    type="button"
                    className="sb-btn sb-btn-amber"
                    disabled={isRestoring}
                    onClick={() => {
                      setConfirmId(null);
                      onRestore(b.id);
                    }}
                  >
                    {isRestoring ? (
                      <Loader2 size={13} className="sb-spin" />
                    ) : (
                      <ArchiveRestore size={13} />
                    )}
                    Confirm Restore
                  </button>
                  <button
                    type="button"
                    className="sb-btn"
                    onClick={() => setConfirmId(null)}
                    disabled={isRestoring}
                  >
                    Cancel
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  className="sb-btn"
                  disabled={Boolean(restoringId)}
                  onClick={() => setConfirmId(b.id)}
                >
                  {isRestoring ? (
                    <Loader2 size={13} className="sb-spin" />
                  ) : (
                    <ArchiveRestore size={13} />
                  )}
                  Restore Snapshot
                </button>
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
};
