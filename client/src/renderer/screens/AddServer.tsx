import { useState } from "react";
import type { ServerEntry } from "@shared/types";
import { Button } from "../components/Button";
import { Input } from "../components/Input";
import { parseInvite, type Received } from "../matrix/inviteLinks";
import { registration } from "../matrix/registration";

interface AddServerProps {
  onAdded: (entry: ServerEntry, invitation?: Received) => void;
  onCancel?: () => void;
  cancellable: boolean;
}

async function probeHomeserver(
  url: string,
): Promise<{ ok: boolean; reason?: string }> {
  try {
    const r = await fetch(`${url}/_matrix/client/versions`, {
      method: "GET",
      credentials: "omit",
      redirect: "error",
      signal: AbortSignal.timeout(12000),
    });
    if (!r.ok) return { ok: false, reason: `HTTP ${r.status}` };
    const body = await r.json();
    if (!Array.isArray(body?.versions))
      return { ok: false, reason: "not a Matrix homeserver" };
    return { ok: true };
  } catch (err) {
    return {
      ok: false,
      reason: err instanceof Error ? err.message : "unreachable",
    };
  }
}

function deriveLabel(url: string): string {
  try {
    const host = new URL(url).hostname;
    const parts = host.split(".");
    const root = parts.length >= 2 ? parts[parts.length - 2] : host;
    return root.charAt(0).toUpperCase() + root.slice(1);
  } catch {
    return url;
  }
}

export function AddServer({ onAdded, onCancel, cancellable }: AddServerProps) {
  const [url, setUrl] = useState("");
  const [invite, setInvite] = useState("");
  const [label, setLabel] = useState("");
  const [labelTouched, setLabelTouched] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const { url: normalized, code } = parseInvite(url, invite);
      const invitation = code
        ? {
            url: normalized,
            code,
            link: await registration(
              { url: normalized },
              { action: "preview", code },
            ),
          }
        : undefined;
      const probe = await probeHomeserver(normalized);
      if (!probe.ok)
        throw new Error(
          `Could not reach Matrix homeserver at ${normalized}: ${probe.reason}`,
        );
      const finalLabel = label.trim() || deriveLabel(normalized);
      const entry = await window.hailfreq.invoke("servers:add", {
        label: finalLabel,
        serverUrl: normalized,
      });
      onAdded(entry, invitation);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to add server");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mx-auto flex h-full max-w-md flex-col justify-center gap-6 p-6">
      <header>
        <h1 className="text-2xl font-semibold text-brand-400">
          {cancellable ? "Add a server" : "Welcome to Hailfreq"}
        </h1>
        <p className="mt-1 text-sm text-slate-400">
          Enter the server address or paste an invitation link. You can preview
          it before joining.
        </p>
      </header>
      <form onSubmit={handleSubmit} className="flex flex-col gap-4">
        <Input
          label="Server URL or invitation link"
          disabled={busy}
          autoComplete="off"
          placeholder="radio.your-guild.com"
          value={url}
          onChange={(e) => {
            setUrl(e.target.value);
            if (!labelTouched) {
              try {
                setLabel(deriveLabel(parseInvite(e.target.value).url));
              } catch {
                setLabel("");
              }
            }
          }}
          autoFocus
          required
        />
        <Input
          label="Invitation code (optional)"
          type="password"
          autoComplete="off"
          value={invite}
          onChange={(e) => setInvite(e.target.value)}
          placeholder="HF2-… if entering the server separately"
          disabled={busy}
        />
        <Input
          label="Display label"
          disabled={busy}
          placeholder="My Guild"
          value={label}
          onChange={(e) => {
            setLabel(e.target.value);
            setLabelTouched(true);
          }}
          hint="Your local nickname in the server sidebar."
          error={error || undefined}
        />
        <div className="flex gap-3">
          <Button type="submit" disabled={!url.trim() || busy}>
            {busy ? "Checking…" : "Add server"}
          </Button>
          {cancellable && (
            <Button
              type="button"
              variant="ghost"
              disabled={busy}
              onClick={onCancel}
            >
              Cancel
            </Button>
          )}
        </div>
      </form>
    </div>
  );
}
