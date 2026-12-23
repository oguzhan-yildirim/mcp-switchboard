import React, { useState } from "react";
import { ArrowRight, GitMerge, Layers, RefreshCw } from "lucide-react";
import {
  AGENT_LABELS,
  ALL_AGENTS,
  type AgentConfigStatus,
  type AgentId,
  type MaskedServerView,
} from "../../shared/types.js";

interface CrossAgentSyncViewProps {
  servers: MaskedServerView[];
  agents: AgentConfigStatus[];
  onPreviewSync: (options: {
    profileName: string;
    enabledServers: string[];
    targetAgents: AgentId[];
  }) => void;
}

export const CrossAgentSyncView: React.FC<CrossAgentSyncViewProps> = ({
  servers,
  agents,
  onPreviewSync,
}) => {
  const [sourceAgent, setSourceAgent] = useState<AgentId>("antigravity");
  const [destAgents, setDestAgents] = useState<AgentId[]>(() => ALL_AGENTS.filter((a) => a !== sourceAgent));

  const toggleDest = (agent: AgentId) => {
    setDestAgents((prev) =>
      prev.includes(agent) ? prev.filter((a) => a !== agent) : [...prev, agent]
    );
  };

  const handleSelectSource = (agent: AgentId) => {
    setSourceAgent(agent);
    setDestAgents(ALL_AGENTS.filter((a) => a !== agent));
  };

  const handleMirror = () => {
    const srcStatus = agents.find((a) => a.agent === sourceAgent);
    const activeIds = srcStatus?.activeServers ?? [];
    const targets = destAgents.filter((a) => a !== sourceAgent);
    if (targets.length === 0) return;
    onPreviewSync({
      profileName: `Mirror ${AGENT_LABELS[sourceAgent]} → ${targets.map((t) => AGENT_LABELS[t]).join(", ")}`,
      enabledServers: activeIds,
      targetAgents: targets,
    });
  };

  const handleUnionSync = () => {
    const unionIds = Array.from(
      new Set(agents.flatMap((a) => a.activeServers))
    ).sort((a, b) => a.localeCompare(b));
    onPreviewSync({
      profileName: "Union Sync Across All Agents",
      enabledServers: unionIds,
      targetAgents: [...ALL_AGENTS],
    });
  };

  const handleAlignDrifted = (agent: AgentId) => {
    const status = agents.find((a) => a.agent === agent);
    onPreviewSync({
      profileName: `Align ${AGENT_LABELS[agent]} with Library`,
      enabledServers: status?.activeServers ?? [],
      targetAgents: [agent],
    });
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
      <div className="sb-sync-controls">
        <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
          <span style={{ fontSize: 11.5, fontWeight: 700, color: "var(--sb-text-muted)" }}>
            MIRROR FROM:
          </span>
          <select
            className="sb-input"
            style={{ width: "auto", minWidth: 135 }}
            value={sourceAgent}
            onChange={(e) => handleSelectSource(e.target.value as AgentId)}
            aria-label="Source agent to mirror"
          >
            {agents.map((a) => (
              <option key={a.agent} value={a.agent}>
                {a.label} ({a.serverCount})
              </option>
            ))}
          </select>

          <ArrowRight size={14} style={{ color: "var(--sb-text-faint)" }} />

          <div style={{ display: "flex", gap: 5, flexWrap: "wrap" }}>
            {ALL_AGENTS.filter((a) => a !== sourceAgent).map((agent) => {
              const on = destAgents.includes(agent);
              return (
                <button
                  key={agent}
                  type="button"
                  className={`sb-agent-chip ${on ? "sb-agent-chip-on" : ""}`}
                  style={{ padding: "3px 9px", fontSize: 11.5 }}
                  onClick={() => toggleDest(agent)}
                >
                  <span className={`sb-led ${on ? "sb-led-indigo" : "sb-led-off"}`} />
                  {AGENT_LABELS[agent]}
                </button>
              );
            })}
          </div>
        </div>

        <div style={{ display: "flex", gap: 7, flexWrap: "wrap" }}>
          <button
            type="button"
            className="sb-btn sb-btn-primary"
            onClick={handleMirror}
            disabled={destAgents.filter((a) => a !== sourceAgent).length === 0}
          >
            <RefreshCw size={13} /> Preview Mirror Sync
          </button>
          <button type="button" className="sb-btn" onClick={handleUnionSync}>
            <GitMerge size={13} /> Sync Union to All {ALL_AGENTS.length}
          </button>
        </div>
      </div>

      {servers.length === 0 ? (
        <div className="sb-empty">
          <Layers size={24} />
          <span>No MCP servers discovered yet across Antigravity, Claude Code, Cursor, Codex, or Rovo CLI.</span>
        </div>
      ) : (
        <div className="sb-table-wrap">
          <table className="sb-table">
            <thead>
              <tr>
                <th>MCP Server</th>
                {agents.map((a) => {
                  const driftCount = servers.filter((s) => s.driftedIn.includes(a.agent)).length;
                  return (
                    <th key={a.agent} className="sb-cell-center">
                      <div
                        style={{
                          display: "flex",
                          flexDirection: "column",
                          alignItems: "center",
                          gap: 3,
                        }}
                      >
                        <span>{a.label}</span>
                        <span style={{ fontFamily: "var(--sb-mono)", fontSize: 10, opacity: 0.8 }}>
                          {a.exists ? `${a.serverCount} active` : "unconfigured"}
                        </span>
                        {driftCount > 0 && (
                          <button
                            type="button"
                            className="sb-btn sb-btn-xs"
                            style={{ marginTop: 2 }}
                            onClick={() => handleAlignDrifted(a.agent)}
                          >
                            Fix {driftCount} drift
                          </button>
                        )}
                      </div>
                    </th>
                  );
                })}
              </tr>
            </thead>
            <tbody>
              {servers.map((srv) => (
                <tr key={srv.id}>
                  <td>
                    <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
                      <span style={{ fontFamily: "var(--sb-mono)", fontWeight: 700 }}>{srv.id}</span>
                      <span style={{ fontSize: 10.5, color: "var(--sb-text-muted)" }}>
                        {srv.transport.toUpperCase()} · ~{srv.estimatedTokens.toLocaleString()} tok
                      </span>
                    </div>
                  </td>
                  {ALL_AGENTS.map((agent) => {
                    const isActive = srv.activeIn.includes(agent);
                    const isDrifted = srv.driftedIn.includes(agent);
                    return (
                      <td key={agent} className="sb-cell-center">
                        {isDrifted ? (
                          <span className="sb-matrix-pill sb-matrix-pill-drift" title="Config differs from canonical Switchboard Library">
                            <span className="sb-led sb-led-amber" />
                            Drifted
                          </span>
                        ) : isActive ? (
                          <span className="sb-matrix-pill sb-matrix-pill-on">
                            <span className="sb-led sb-led-on" />
                            Active
                          </span>
                        ) : (
                          <span className="sb-matrix-pill sb-matrix-pill-off">
                            <span className="sb-led sb-led-off" />
                            Off
                          </span>
                        )}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
};
