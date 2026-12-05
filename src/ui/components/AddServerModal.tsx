import React, { useEffect, useState } from "react";
import { Loader2, PlusCircle, ShieldCheck, X } from "lucide-react";
import type { TransportType } from "../../shared/types.js";

interface AddServerModalProps {
  open: boolean;
  saving: boolean;
  onClose: () => void;
  onSave: (payload: {
    id: string;
    transport: TransportType;
    command?: string;
    args?: string[];
    url?: string;
    env?: Record<string, string>;
    headers?: Record<string, string>;
    notes?: string;
  }) => void;
}

function parseKeyValueLines(raw: string): Record<string, string> | undefined {
  const out: Record<string, string> = {};
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq <= 0) continue;
    const key = trimmed.slice(0, eq).trim();
    const val = trimmed.slice(eq + 1).trim();
    if (key) out[key] = val;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function parseArgsInput(raw: string): string[] | undefined {
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  // Support JSON array OR simple whitespace/quoted tokens
  if (trimmed.startsWith("[")) {
    try {
      const parsed = JSON.parse(trimmed);
      if (Array.isArray(parsed)) return parsed.map(String);
    } catch {
      // Fallback to shell-like split
    }
  }
  const tokens: string[] = [];
  let cur = "";
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i];
    if (quote) {
      if (ch === quote) quote = null;
      else cur += ch;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (/\s/.test(ch)) {
      if (cur) {
        tokens.push(cur);
        cur = "";
      }
    } else {
      cur += ch;
    }
  }
  if (cur) tokens.push(cur);
  return tokens.length > 0 ? tokens : undefined;
}

export const AddServerModal: React.FC<AddServerModalProps> = ({
  open,
  saving,
  onClose,
  onSave,
}) => {
  const [id, setId] = useState("");
  const [transport, setTransport] = useState<TransportType>("stdio");
  const [command, setCommand] = useState("npx");
  const [argsText, setArgsText] = useState("");
  const [url, setUrl] = useState("");
  const [envText, setEnvText] = useState("");
  const [headersText, setHeadersText] = useState("");
  const [notes, setNotes] = useState("");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setId("");
    setTransport("stdio");
    setCommand("npx");
    setArgsText("");
    setUrl("");
    setEnvText("");
    setHeadersText("");
    setNotes("");
    setError(null);
  }, [open]);

  if (!open) return null;

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const cleanedId = id.trim();
    if (!cleanedId || !/^[A-Za-z0-9._-]+$/.test(cleanedId)) {
      setError("Server ID must contain only letters, numbers, dashes, underscores, or dots.");
      return;
    }
    if (transport === "stdio" && !command.trim()) {
      setError("Stdio servers require a command (e.g. npx, uvx, node).");
      return;
    }
    if (transport !== "stdio" && !url.trim()) {
      setError("Remote HTTP/SSE servers require a URL.");
      return;
    }

    onSave({
      id: cleanedId,
      transport,
      command: transport === "stdio" ? command.trim() : undefined,
      args: transport === "stdio" ? parseArgsInput(argsText) : undefined,
      url: transport !== "stdio" ? url.trim() : undefined,
      env: parseKeyValueLines(envText),
      headers: transport !== "stdio" ? parseKeyValueLines(headersText) : undefined,
      notes: notes.trim() || undefined,
    });
  };

  return (
    <div className="sb-backdrop" role="dialog" aria-modal="true" aria-label="Add MCP Server">
      <form className="sb-modal" onSubmit={handleSubmit}>
        <div className="sb-modal-head">
          <h3 className="sb-modal-title">
            <PlusCircle size={16} />
            Add MCP Server to Library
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
              <label className="sb-label" htmlFor="srv-id">
                Server Key / ID
              </label>
              <input
                id="srv-id"
                className="sb-input"
                placeholder="e.g. github, playwright, postgres"
                value={id}
                onChange={(e) => setId(e.target.value)}
                autoFocus
              />
            </div>

            <div className="sb-field">
              <label className="sb-label" htmlFor="srv-transport">
                Transport
              </label>
              <select
                id="srv-transport"
                className="sb-input"
                value={transport}
                onChange={(e) => setTransport(e.target.value as TransportType)}
              >
                <option value="stdio">stdio (local process)</option>
                <option value="http">http (Streamable HTTP)</option>
                <option value="sse">sse (Server-Sent Events)</option>
              </select>
            </div>
          </div>

          {transport === "stdio" ? (
            <div className="sb-row-2">
              <div className="sb-field">
                <label className="sb-label" htmlFor="srv-cmd">
                  Command
                </label>
                <input
                  id="srv-cmd"
                  className="sb-input"
                  placeholder="npx"
                  value={command}
                  onChange={(e) => setCommand(e.target.value)}
                />
              </div>

              <div className="sb-field">
                <label className="sb-label" htmlFor="srv-args">
                  Arguments
                </label>
                <input
                  id="srv-args"
                  className="sb-input"
                  placeholder="-y @modelcontextprotocol/server-github"
                  value={argsText}
                  onChange={(e) => setArgsText(e.target.value)}
                />
              </div>
            </div>
          ) : (
            <>
              <div className="sb-field">
                <label className="sb-label" htmlFor="srv-url">
                  Endpoint URL
                </label>
                <input
                  id="srv-url"
                  className="sb-input"
                  placeholder="https://mcp.example.com/mcp"
                  value={url}
                  onChange={(e) => setUrl(e.target.value)}
                />
              </div>
              <div className="sb-field">
                <label className="sb-label" htmlFor="srv-headers">
                  HTTP Headers (one KEY=VALUE per line)
                </label>
                <textarea
                  id="srv-headers"
                  rows={2}
                  className="sb-textarea"
                  placeholder="Authorization=Bearer ${API_TOKEN}"
                  value={headersText}
                  onChange={(e) => setHeadersText(e.target.value)}
                />
              </div>
            </>
          )}

          <div className="sb-field">
            <label className="sb-label" htmlFor="srv-env">
              Environment Variables (one KEY=VALUE per line)
            </label>
            <textarea
              id="srv-env"
              rows={3}
              className="sb-textarea"
              placeholder={"GITHUB_PERSONAL_ACCESS_TOKEN=${GITHUB_TOKEN}\nNODE_ENV=production"}
              value={envText}
              onChange={(e) => setEnvText(e.target.value)}
            />
          </div>

          <div className="sb-field">
            <label className="sb-label" htmlFor="srv-notes">
              Notes (optional)
            </label>
            <input
              id="srv-notes"
              className="sb-input"
              placeholder="e.g. Production database read-only replica"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
            />
          </div>

          <div className="sb-callout">
            <ShieldCheck size={15} style={{ color: "var(--sb-green-text)", flexShrink: 0 }} />
            <span>
              Saved locally inside <code>library.json</code> (mode <code>0600</code>). Secret values
              are automatically masked in the UI and LLM outputs while preserved intact on disk.
            </span>
          </div>
        </div>

        <div className="sb-modal-foot">
          <span style={{ fontSize: 11, color: "var(--sb-text-muted)" }}>
            Enable the server in the Switchboard Matrix after adding.
          </span>
          <div style={{ display: "flex", gap: 8 }}>
            <button type="button" className="sb-btn" onClick={onClose} disabled={saving}>
              Cancel
            </button>
            <button type="submit" className="sb-btn sb-btn-primary" disabled={saving}>
              {saving ? <Loader2 size={13} className="sb-spin" /> : <PlusCircle size={13} />}
              Save to Library
            </button>
          </div>
        </div>
      </form>
    </div>
  );
};
