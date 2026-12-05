import React, { useEffect, useState } from "react";
import { Loader2, Save, Sliders, X } from "lucide-react";
import {
  AGENT_LABELS,
  ALL_AGENTS,
  type AgentId,
  type MaskedServerView,
  type SwitchboardProfile,
} from "../../shared/types.js";

interface ProfileEditorModalProps {
  open: boolean;
  saving: boolean;
  editingProfile: SwitchboardProfile | null;
  initialServers: string[];
  initialTargets: AgentId[];
  allServers: MaskedServerView[];
  onClose: () => void;
  onSave: (payload: {
    id?: string;
    name: string;
    description: string;
    enabledServers: string[];
    targetAgents: AgentId[];
    icon: SwitchboardProfile["icon"];
  }) => void;
}

const ICONS: Array<{ id: NonNullable<SwitchboardProfile["icon"]>; label: string }> = [
  { id: "sliders", label: "Custom" },
  { id: "zap", label: "Fast" },
  { id: "layout", label: "Frontend" },
  { id: "database", label: "Backend" },
  { id: "layers", label: "Full Stack" },
];

export const ProfileEditorModal: React.FC<ProfileEditorModalProps> = ({
  open,
  saving,
  editingProfile,
  initialServers,
  initialTargets,
  allServers,
  onClose,
  onSave,
}) => {
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [selectedServers, setSelectedServers] = useState<string[]>([]);
  const [selectedAgents, setSelectedAgents] = useState<AgentId[]>(["antigravity"]);
  const [icon, setIcon] = useState<NonNullable<SwitchboardProfile["icon"]>>("sliders");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setError(null);
    if (editingProfile) {
      setName(editingProfile.name);
      setDescription(editingProfile.description);
      setSelectedServers([...editingProfile.enabledServers]);
      setSelectedAgents([...editingProfile.targetAgents]);
      setIcon(editingProfile.icon ?? "sliders");
    } else {
      setName("");
      setDescription("");
      setSelectedServers([...initialServers]);
      setSelectedAgents(initialTargets.length > 0 ? [...initialTargets] : ["antigravity"]);
      setIcon("sliders");
    }
  }, [open, editingProfile, initialServers, initialTargets]);

  if (!open) return null;

  const toggleServer = (id: string) => {
    setSelectedServers((prev) =>
      prev.includes(id) ? prev.filter((s) => s !== id) : [...prev, id]
    );
  };

  const toggleAgent = (agent: AgentId) => {
    setSelectedAgents((prev) =>
      prev.includes(agent) ? prev.filter((a) => a !== agent) : [...prev, agent]
    );
  };

  const estTokens = selectedServers.reduce((sum, id) => {
    const found = allServers.find((s) => s.id === id);
    return sum + (found?.estimatedTokens ?? 0);
  }, 0);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) {
      setError("Please enter a profile name.");
      return;
    }
    if (selectedAgents.length === 0) {
      setError("Select at least one target agent.");
      return;
    }
    onSave({
      id: editingProfile?.id,
      name: name.trim(),
      description: description.trim(),
      enabledServers: selectedServers,
      targetAgents: selectedAgents,
      icon,
    });
  };

  return (
    <div className="sb-backdrop" role="dialog" aria-modal="true" aria-label="Profile Editor">
      <form className="sb-modal" onSubmit={handleSubmit}>
        <div className="sb-modal-head">
          <h3 className="sb-modal-title">
            <Sliders size={16} />
            {editingProfile ? `Edit Profile — ${editingProfile.name}` : "Create New Profile"}
          </h3>
          <button type="button" className="sb-icon-btn" onClick={onClose} aria-label="Close">
            <X size={16} />
          </button>
        </div>

        <div className="sb-modal-body">
          {error && (
            <div className="sb-callout" style={{ borderColor: "var(--sb-red)", color: "var(--sb-red-text)" }}>
              {error}
            </div>
          )}

          <div className="sb-row-2">
            <div className="sb-field">
              <label className="sb-label" htmlFor="profile-name">
                Profile Name
              </label>
              <input
                id="profile-name"
                className="sb-input"
                placeholder="e.g. Deep Debugging, Mobile Dev"
                value={name}
                onChange={(e) => setName(e.target.value)}
                autoFocus
              />
            </div>

            <div className="sb-field">
              <label className="sb-label" htmlFor="profile-icon">
                Preset Badge
              </label>
              <select
                id="profile-icon"
                className="sb-input"
                value={icon}
                onChange={(e) =>
                  setIcon(e.target.value as NonNullable<SwitchboardProfile["icon"]>)
                }
              >
                {ICONS.map((opt) => (
                  <option key={opt.id} value={opt.id}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="sb-field">
            <label className="sb-label" htmlFor="profile-desc">
              Description
            </label>
            <input
              id="profile-desc"
              className="sb-input"
              placeholder="When should you switch to this profile?"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
            />
          </div>

          <div className="sb-field">
            <span className="sb-label">Target Agents</span>
            <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
              {ALL_AGENTS.map((agent) => {
                const on = selectedAgents.includes(agent);
                return (
                  <button
                    key={agent}
                    type="button"
                    className={`sb-agent-chip ${on ? "sb-agent-chip-on" : ""}`}
                    onClick={() => toggleAgent(agent)}
                  >
                    <span className={`sb-led ${on ? "sb-led-indigo" : "sb-led-off"}`} />
                    {AGENT_LABELS[agent]}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="sb-field">
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
              <span className="sb-label">
                Enabled Servers ({selectedServers.length}/{allServers.length})
              </span>
              <span className="sb-badge sb-badge-mono">~{estTokens.toLocaleString()} est. tokens</span>
            </div>

            <div
              style={{
                display: "grid",
                gridTemplateColumns: "repeat(auto-fill, minmax(210px, 1fr))",
                gap: 6,
                maxHeight: 220,
                overflowY: "auto",
                padding: 8,
                borderRadius: 9,
                border: "1px solid var(--sb-border)",
                background: "var(--sb-recessed)",
              }}
            >
              {allServers.map((srv) => {
                const checked = selectedServers.includes(srv.id);
                return (
                  <label
                    key={srv.id}
                    style={{
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: 8,
                      padding: "6px 8px",
                      borderRadius: 7,
                      border: `1px solid ${checked ? "var(--sb-indigo)" : "var(--sb-border)"}`,
                      background: checked ? "var(--sb-indigo-soft)" : "var(--sb-surface)",
                      cursor: "pointer",
                      fontSize: 12,
                    }}
                  >
                    <span style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 0 }}>
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => toggleServer(srv.id)}
                      />
                      <span
                        style={{
                          fontFamily: "var(--sb-mono)",
                          fontWeight: 600,
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                          whiteSpace: "nowrap",
                        }}
                      >
                        {srv.id}
                      </span>
                    </span>
                    <span style={{ fontSize: 10.5, color: "var(--sb-text-muted)", flexShrink: 0 }}>
                      ~{(srv.estimatedTokens / 1000).toFixed(1)}k
                    </span>
                  </label>
                );
              })}
              {allServers.length === 0 && (
                <span style={{ fontSize: 11.5, color: "var(--sb-text-muted)" }}>
                  No servers in library yet. Add a server first.
                </span>
              )}
            </div>
          </div>
        </div>

        <div className="sb-modal-foot">
          <span style={{ fontSize: 11, color: "var(--sb-text-muted)" }}>
            Profiles save locally without modifying agent configs until you apply.
          </span>
          <div style={{ display: "flex", gap: 8 }}>
            <button type="button" className="sb-btn" onClick={onClose} disabled={saving}>
              Cancel
            </button>
            <button type="submit" className="sb-btn sb-btn-primary" disabled={saving}>
              {saving ? <Loader2 size={13} className="sb-spin" /> : <Save size={13} />}
              {editingProfile ? "Save Changes" : "Create Profile"}
            </button>
          </div>
        </div>
      </form>
    </div>
  );
};
