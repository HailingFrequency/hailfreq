import { useEffect, useMemo, useState } from "react";
import type { MatrixClient } from "matrix-js-sdk";
import type { LayoutState } from "../matrix/layoutTypes";
import { inspectCall, managedCalls, type CallStatus } from "../matrix/managedVoice";

export function ManagedVoice({ client, state, busy, connected, prepare }: {
  client: MatrixClient;
  state: LayoutState;
  busy: boolean;
  connected: boolean;
  prepare: (ids: string[]) => Promise<void>;
}) {
  const calls = useMemo(() => managedCalls(state), [state]);
  const [checks, setChecks] = useState(new Map<string, CallStatus>());
  const [selected, select] = useState<string[]>([]);
  const [confirmed, confirm] = useState(false);
  const [scan, repeat] = useState(0);
  const [filter, search] = useState("");
  const shown = calls.filter(c => `${c.category} ${c.name}`.toLowerCase().includes(filter.trim().toLowerCase()));
  const missing = shown.filter(c => checks.get(c.id) === "Needs setup");
  const disabled = busy || connected || checks.size !== calls.length;
  function choose(ids: string[]) {
    select(ids);
    confirm(false);
  }
  function recheck() {
    choose([]);
    setChecks(new Map());
    repeat(n => n + 1);
  }
  useEffect(() => {
    let active = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    async function scanOnce(left: number) {
      const rows = await Promise.all(calls.map(async c => [c.id, await inspectCall(client, state.actor, c)] as const));
      if (!active) return;
      // Give cold-start sync a chance to finish before the operator selects rooms.
      if (left && rows.some(([,status]) => status === "Check access or sync")) {
        timer = setTimeout(() => void scanOnce(left - 1), 500);
      } else setChecks(new Map(rows));
    }
    void scanOnce(6);
    return () => { active = false; clearTimeout(timer); };
  }, [client, state, calls, scan]);
  return (
    <div className="cl-grid">
      <section>
        <h3>Encrypted voice</h3>
        <p>Check independent voice rooms on this device. Ready rooms are skipped. If a key isn’t visible in recent history, setup publishes a fresh one to the room’s joined members.</p>
        <p>No invitations or permission changes. Ask anyone in the selected calls to disconnect first. Reconnect after setup.</p>
        {connected && <p role="alert">Leave voice before preparing channels.</p>}
        {calls.length > 0 && <>
          <label>Find a voice channel
            <input type="search" value={filter} disabled={busy} onChange={e => { search(e.target.value); choose([]); }} />
          </label>
          <div className="cl-buttons">
            <button disabled={disabled || !missing.length} onClick={() => choose(missing.map(c => c.id))}>Select all needing setup</button>
            <button disabled={busy} onClick={recheck}>Check again</button>
          </div>
          <label>
            <input type="checkbox" checked={confirmed} disabled={disabled || !selected.length}
              onChange={e => confirm(e.target.checked)} />
            I reviewed the selected voice channels
          </label>
          <p>{selected.length} selected · {missing.length} shown needing setup</p>
          <button className="cl-primary" disabled={disabled || !selected.length || !confirmed}
            onClick={async () => { await prepare(selected); recheck(); }}>Prepare selected</button>
        </>}
        <p>If a new member can’t listen to a ready room, use Channel guide → Invite to net → Finish voice setup after they join. Main calls also use that flow.</p>
      </section>
      <section>
        <h3>Voice channels</h3>
        {!shown.length && <p>{calls.length ? "No matching voice channels." : "No managed independent calls."}</p>}
        {shown.map(c => <article key={c.id}>
          <label>
            <input type="checkbox" disabled={disabled || checks.get(c.id) !== "Needs setup"}
              checked={selected.includes(c.id)} onChange={e => choose(e.target.checked ? [...selected, c.id] : selected.filter(id => id !== c.id))} />
            <bdi>{c.category} / {c.name}</bdi>
          </label>
          <small>{checks.get(c.id) ?? "Checking…"}</small>
        </article>)}
      </section>
    </div>
  );
}
