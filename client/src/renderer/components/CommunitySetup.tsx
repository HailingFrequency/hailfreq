import { useEffect, useState } from "react";
import { LoungeDialog } from "./LoungeDialog";
import { registration, type RegistrationServer } from "../matrix/registration";
import { fixed } from "../matrix/communityRoles";
import {
  type CommunityProfile,
  starters,
  levelNames,
  template,
  type Starter,
} from "../matrix/communityProfile";
import "./communitySetup.css";

export function CommunitySetup({
  initial,
  server,
  actor,
  revision,
  save,
  close,
}: {
  initial: CommunityProfile;
  server: RegistrationServer;
  actor: string;
  revision: number;
  save: (next: CommunityProfile, levels: string[]) => Promise<void>;
  close: () => void;
}) {
  const [draft, set] = useState(initial);
  const [levels, change] = useState("");
  const [kind, choose] = useState<Starter>();
  const [mode, select] = useState<"simple" | "hierarchy" | "custom">("simple");
  const [empty, allow] = useState<boolean>();
  const [review, show] = useState(false);
  const [busy, lock] = useState(false);
  const [error, warn] = useState("");
  const [discard, ask] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    registration(server, { action: "roleState" }, controller.signal).then(
      (s) => {
        if (controller.signal.aborted) return;
        if (s.actor !== actor || !s.owner || s.revision !== revision) {
          warn("Settings changed. Close and reopen to refresh.");
          return;
        }
        allow(s.roles.every(fixed));
      },
      () => {
        if (!controller.signal.aborted)
          warn("Unable to verify existing roles. Close and try again.");
      },
    );
    return () => controller.abort();
  }, [server, actor, revision]);
  const names = empty && mode === "hierarchy" ? levelNames(levels) : [];
  const dirty = JSON.stringify(initial) !== JSON.stringify(draft) || !!levels;
  const quit = () => {
    if (!busy) {
      if (dirty && !discard) ask(true);
      else close();
    }
  };
  const flags = {
    events: "Events and operations",
    hangar: "My hangar",
    fleet: "Fleet organizations",
  };
  async function confirm() {
    if (!names || busy || empty === undefined || !review) return;
    lock(true);
    warn("");
    try {
      await save(draft, names);
      close();
    } catch (e) {
      warn(e instanceof Error ? e.message : "Save not confirmed. Refresh before trying again.");
      lock(false);
    }
  }
  return (
    <LoungeDialog
      title="Community setup"
      kicker={new URL(server.url).host}
      close={quit}
      busy={busy || discard}
    >
      <div className="lg-stack hf-setup">
        {error && <p role="alert">{error}</p>}
        {discard ? (
          <>
            <strong>Discard this setup draft?</strong>
            <footer>
              <button onClick={() => ask(false)}>Keep editing</button>
              <button onClick={close}>Discard draft</button>
            </footer>
          </>
        ) : review ? (
          <>
            <h3>Review community settings</h3>
            <section>
              <strong>
                <bdi>{draft.name}</bdi>
              </strong>
              <p>{draft.welcome || "No welcome message"}</p>
              <p>{draft.question || "No role prompt"}</p>
            </section>
            <p>
              Lounge shortcuts:{" "}
              {Object.entries(flags)
                .filter(([k]) => draft[k as keyof typeof flags])
                .map(([, v]) => v)
                .join(", ") || "None"}
            </p>
            <p>
              {names?.length
                ? "Create membership levels, highest first: " + names.join(" → ")
                : "No changes to roles."}
            </p>
            {initial.theme && !draft.theme && <p>Remove the community theme.</p>}
            <p>
              Members can see the community name and welcome text. No accounts, assignments,
              permissions or channels will change.
            </p>
            <footer>
              <button
                disabled={busy}
                onClick={() => {
                  show(false);
                  warn("");
                }}
              >
                Back
              </button>
              <button className="primary" disabled={busy || !!error} onClick={confirm}>
                {busy ? "Saving…" : "Save community"}
              </button>
            </footer>
          </>
        ) : (
          <>
            <p>
              Start with a template or customize this server directly. Templates change the draft
              only.
            </p>
            <label>
              Starter template
              <select
                data-initial
                value={kind ?? ""}
                onChange={(e) => {
                  const key = e.target.value as Starter;
                  const { levels, ...options } = template(key);
                  choose(key);
                  set({ ...draft, ...options });
                  if (empty) {
                    select(levels.length ? "hierarchy" : "simple");
                    change(levels.join("\n"));
                  }
                }}
                disabled={empty === undefined}
              >
                <option value="" disabled>
                  Choose a starting point
                </option>
                {Object.keys(starters).map((s) => (
                  <option key={s}>{s}</option>
                ))}
              </select>
            </label>
            <label>
              Community name
              <input
                maxLength={64}
                value={draft.name}
                onChange={(e) => set({ ...draft, name: e.target.value })}
              />
            </label>
            <label>
              Welcome message
              <input
                placeholder="Where should new members start?"
                maxLength={300}
                value={draft.welcome}
                onChange={(e) => set({ ...draft, welcome: e.target.value })}
              />
            </label>
            <label>
              Role selection prompt
              <input
                maxLength={120}
                placeholder="Which activities interest you?"
                value={draft.question}
                onChange={(e) => set({ ...draft, question: e.target.value })}
              />
            </label>
            {empty === undefined ? (
              <p>Checking existing roles…</p>
            ) : empty ? (
              <>
                <label>
                  Membership structure
                  <select value={mode} onChange={(e) => select(e.target.value as typeof mode)}>
                    <option value="simple">Simple · no levels</option>
                    <option value="hierarchy">Hierarchical · create levels</option>
                    <option value="custom">Custom · configure roles manually</option>
                  </select>
                </label>
                {mode === "hierarchy" ? (
                  <>
                    <label>
                      Levels, highest first
                      <textarea
                        rows={4}
                        placeholder="Coordinator
Participant"
                        value={levels}
                        onChange={(e) => change(e.target.value)}
                      />
                    </label>
                    <p>
                      One name per line, up to 12. No roles are assigned automatically. Names such
                      as Member, Guest and Recruit are reserved invitation labels.
                    </p>
                    {!names && (
                      <p role="alert">Use unique, non-reserved names up to 36 characters.</p>
                    )}
                  </>
                ) : (
                  <p>
                    {mode === "custom"
                      ? "Open Community roles after setup to create roles and per-channel rules."
                      : "Keep the starting labels. No additional ranks will be created."}
                  </p>
                )}
              </>
            ) : (
              <p>
                Existing roles detected. Templates won’t replace them. Use Community roles to
                classify them individually.
              </p>
            )}
            <section>
              <h3>Lounge shortcuts</h3>
              {(Object.keys(flags) as (keyof typeof flags)[]).map((key) => (
                <label className="check" key={key}>
                  <input
                    type="checkbox"
                    checked={draft[key]}
                    onChange={(e) => set({ ...draft, [key]: e.target.checked })}
                  />
                  {flags[key]}
                </label>
              ))}
              <p>
                Hide shortcuts without changing access, deleting events or disconnecting anyone.
              </p>
            </section>
            {initial.theme && (
              <label className="check">
                <input
                  type="checkbox"
                  checked={!draft.theme}
                  onChange={(e) =>
                    set({ ...draft, theme: e.target.checked ? null : initial.theme })
                  }
                />
                Remove community theme
              </label>
            )}
            <footer>
              <button onClick={quit}>Cancel</button>
              <button
                className="primary"
                disabled={
                  empty === undefined ||
                  !draft.name.trim() ||
                  !names ||
                  !!(empty && mode === "hierarchy" && !names.length)
                }
                onClick={() => {
                  show(true);
                  warn("");
                }}
              >
                Review setup
              </button>
            </footer>
          </>
        )}
      </div>
    </LoungeDialog>
  );
}
