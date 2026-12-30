import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { registration, type RegistrationServer } from "../matrix/registration";
import type { ServerRoster } from "../matrix/communityRoles";
import "./communityRoles.css";

export function ServerMembers({
  server,
  close,
  roles,
  message,
}: {
  server: RegistrationServer;
  close: () => void;
  roles: (manage: boolean) => void;
  message: (account: string) => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [list, setList] = useState<ServerRoster>();
  const [profile, showProfile] = useState<string>();
  const [filter, setFilter] = useState("");
  const [error, setError] = useState("");
  const [version, reload] = useState(0);
  const [busy, setBusy] = useState(true);
  useLayoutEffect(() => {
    const el = ref.current!;
    el.showModal();
    el.querySelector("input")?.focus();
    return () => el.close();
  }, []);
  useEffect(() => {
    const ctl = new AbortController();
    let pending = false;
    async function load() {
      if (pending || document.hidden) return;
      pending = true;
      setBusy(true);
      try {
        const next = await registration(
          server,
          { action: "serverRoster" },
          ctl.signal,
        );
        if (!ctl.signal.aborted) {
          setList(next);
          setError("");
        }
      } catch (e) {
        if (!ctl.signal.aborted) {
          setList(undefined);
          setError(e instanceof Error ? e.message : "Could not load members.");
        }
      } finally {
        pending = false;
        if (!ctl.signal.aborted) setBusy(false);
      }
    }
    void load();
    const timer = window.setInterval(load, 30000);
    document.addEventListener("visibilitychange", load);
    return () => {
      ctl.abort();
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", load);
    };
  }, [server, version]);
  const q = filter.trim().toLocaleLowerCase();
  const visible =
    list?.members.filter((m) =>
      [m.account, m.display, m.rank].some((v) =>
        v.toLocaleLowerCase().includes(q),
      ),
    ) ?? [];
  return (
    <dialog
      ref={ref}
      aria-label="Server members"
      className="rk-panel sm-directory"
      onCancel={(e) => {
        e.preventDefault();
        close();
      }}
    >
      <header className="rk-title">
        <div>
          <small>{new URL(server.url).host}</small>
          <h2>Server members</h2>
        </div>
        <div className="rk-actions">
          <button disabled={busy} onClick={() => reload((n) => n + 1)}>
            Refresh
          </button>
          <button aria-label="Close members" onClick={close}>
            ✕
          </button>
        </div>
      </header>
      <div className="sm-controls">
        <input
          placeholder="Search by name, account or rank"
          aria-label="Search server members"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
        />
        <p role="status">
          {error ||
            (list
              ? list.scope === "self"
                ? "Your rank only. Ask the owner for View member list to see the community."
                : list.scope === "community"
                  ? "Community directory · highest rank first"
                  : "Active local accounts · highest rank first"
              : "Loading members…")}
        </p>
      </div>
      {list && (
        <>
          <div className="sm-head">
            <span>
              {visible.length} of {list.members.length} · People
            </span>
            <span>Current rank</span>
          </div>
          <ul className="sm-list" aria-label="People by rank">
            {visible.map((m) => {
              const name =
                m.display || m.account.slice(1, m.account.indexOf(":"));
              return (
                <li key={m.account} onContextMenu={e => {
                  if (m.account === list.actor) return;
                  e.preventDefault();
                  showProfile(m.account);
                }}>
                  <span
                    className="sm-avatar"
                    aria-hidden="true"
                    style={{ borderColor: m.color }}
                  >
                    {Array.from(name)[0]?.toUpperCase()}
                  </span>
                  <div>
                    {m.account === list.actor ? (
                      <><strong><bdi>{name}</bdi></strong><em>You</em><small><bdi>{m.account}</bdi></small></>
                    ) : (
                      <>
                        <button className="dm-person" aria-expanded={profile === m.account}
                          onClick={() => showProfile(profile === m.account ? undefined : m.account)}>
                          <strong><bdi>{name}</bdi></strong>
                          <small><bdi>{m.account}</bdi> ▾</small>
                        </button>
                        {profile === m.account && (
                          <button className="dm-member" aria-label={`Message ${m.account}`}
                            onClick={() => message(m.account)}>Message</button>
                        )}
                      </>
                    )}
                  </div>
                  <span className="rk-chip">
                    <i style={{ background: m.color }} />
                    {m.icon && <bdi aria-hidden="true">{m.icon}</bdi>}
                    <bdi>{m.rank}</bdi>
                  </span>
                </li>
              );
            })}
          </ul>
          {!visible.length && <p className="sm-empty">No matching members.</p>}
        </>
      )}
      <footer className="sm-footer">
        <small>Rank follows role order, not your seat in a mission.</small>
        {list?.scope === "server" ? (
          <button onClick={() => roles(true)}>Manage members</button>
        ) : (
          <button onClick={() => roles(false)}>Community roles</button>
        )}
      </footer>
    </dialog>
  );
}
