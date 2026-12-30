import { useState, useRef, useLayoutEffect, useEffect } from "react";
import { ThemeStudio, type ThemeSpec, themeStyle, validTheme } from "../themes";
import { type RegistrationServer, registration } from "../matrix/registration";
import { communityFrom, confirmedProfile, type CommunityProfile } from "../matrix/communityProfile";
import type { LoungeLayout } from "../matrix/layoutTypes";
import { CommunitySetup } from "./CommunitySetup";

function read(key: string) {
  try {
    const value = localStorage.getItem(key);
    const raw = localStorage.getItem(`${key}.custom`);
    const data = raw && raw.length < 8192 ? JSON.parse(raw) : null;
    const custom: ThemeSpec | undefined = validTheme(data) ? data : undefined;
    return {
      value:
        value === "rpk" || value === "community" || (value === "custom" && custom)
          ? value
          : "default",
      custom,
    };
  } catch {
    return { value: "default", custom: undefined };
  }
}
type Panel = {
  kind: "setup" | "publish" | "personal";
  initial: CommunityProfile;
  revision: number;
  actor: string;
  server: RegistrationServer;
};
export function useAppearance(
  key: string,
  actor: string,
  server: RegistrationServer,
  layout: LoungeLayout | undefined,
  refresh: () => void,
) {
  const [settings, setSettings] = useState(() => ({ key, ...read(key) }));
  const [warning, warn] = useState(false);
  const [panel, open] = useState<Panel>();
  const current = key === settings.key ? settings : { key, ...read(key) };
  const [published, remember] = useState<{
    server: RegistrationServer;
    actor: string;
    revision: number;
    profile: CommunityProfile;
  }>();
  const profile =
    published?.actor === actor &&
    published.server === server &&
    (!layout || (layout.owner && layout.revision < published.revision))
      ? published.profile
      : communityFrom(layout);
  const shared = profile?.theme && validTheme(profile.theme) ? profile.theme : undefined;
  const active =
    current.value === "custom"
      ? current.custom
      : current.value === "community"
        ? shared
        : undefined;
  const skin = active ? "custom" : current.value === "rpk" ? "rpk" : "default";
  const style = active ? themeStyle(active) : undefined;
  const shell = useRef<HTMLDivElement>(null);
  // Popovers and the server rail are siblings of Home, not descendants of the chat.
  useLayoutEffect(() => {
    const root = shell.current?.closest<HTMLElement>(".hf-root");
    if (!root || !active) return;
    const previous = new Map<string, string>();
    for (const [name, value] of Object.entries(themeStyle(active))) {
      if (!/^--(?:hf|skin)-[a-z-]+$/.test(name)) continue;
      previous.set(name, root.style.getPropertyValue(name));
      root.style.setProperty(name, String(value));
    }
    return () =>
      previous.forEach((value, name) => {
        if (value) root.style.setProperty(name, value);
        else root.style.removeProperty(name);
      });
  }, [active, shell.current]);
  const gate = useRef<AbortController | null>(null);
  useEffect(
    () => () => {
      gate.current?.abort();
      gate.current = null;
    },
    [server, actor],
  );
  function show(kind: Panel["kind"], revision = -1, source?: CommunityProfile | null) {
    if (kind !== "personal" && source === undefined) return;
    if (kind === "publish" && !source) return;
    open({
      kind,
      actor,
      server,
      revision,
      initial: source ?? {
        name: new URL(server.url).hostname.slice(0, 64),
        welcome: "",
        question: "",
        events: true,
        hangar: true,
        fleet: true,
        theme: null,
      },
    });
  }
  function select(value: string, custom = current.custom) {
    setSettings({ key, value, custom });
    try {
      if (custom) localStorage.setItem(`${key}.custom`, JSON.stringify(custom));
      localStorage.setItem(key, value);
      warn(false);
    } catch {
      warn(true);
    }
  }
  const validPanel = panel && panel.actor === actor && panel.server === server ? panel : undefined;
  function close() {
    open(undefined);
  }
  async function save(next: CommunityProfile, levels: string[]) {
    if (
      !validPanel ||
      validPanel.kind === "personal" ||
      (layout && layout.revision > validPanel.revision) ||
      gate.current
    )
      throw Error("Settings changed. Reopen to review the latest version.");
    const ctl = new AbortController();
    gate.current = ctl;
    try {
      const receipt = await registration(
        server,
        { action: "communitySave", revision: validPanel.revision, profile: next, levels },
        ctl.signal,
      );
      if (ctl.signal.aborted || !confirmedProfile(receipt, actor, validPanel.revision, next))
        throw Error("Settings not confirmed. Refresh before retrying.");
      remember({ server, ...receipt });
      if (validPanel.kind === "publish")
        open({ ...validPanel, revision: receipt.revision, initial: receipt.profile });
      refresh();
    } finally {
      if (gate.current === ctl) gate.current = null;
    }
  }
  const controls = (
    <>
      <label className="hf-theme">
        Theme
        <select aria-label="Theme" value={current.value} onChange={(e) => select(e.target.value)}>
          <option value="default">Dark</option>
          <option value="rpk">Carbon red</option>
          {current.custom && <option value="custom">Personal · {current.custom.name}</option>}
          {(shared || current.value === "community") && (
            <option value="community">
              {shared ? "Community · " + shared.name : "Community unavailable · Dark"}
            </option>
          )}
        </select>
      </label>
      <button type="button" className="hf-studio-link" onClick={() => show("personal")}>
        Open Theme Studio
      </button>
      {warning && <small role="status">Theme not saved</small>}
    </>
  );
  const dialog =
    validPanel &&
    (validPanel.kind === "setup" ? (
      <CommunitySetup
        initial={validPanel.initial}
        server={server}
        actor={actor}
        revision={validPanel.revision}
        save={save}
        close={close}
      />
    ) : (
      <ThemeStudio
        initial={
          validPanel.kind === "publish"
            ? (validPanel.initial.theme ?? undefined)
            : (current.custom ?? shared)
        }
        onApply={(t) => {
          if (validTheme(t)) {
            select("custom", t);
            close();
          }
        }}
        onClose={close}
        onPublish={
          validPanel.kind === "publish"
            ? async (t) => {
                if (!validTheme(t)) throw Error("Invalid theme");
                await save({ ...validPanel.initial, theme: t }, []);
              }
            : undefined
        }
      />
    ));
  return {
    skin,
    shell,
    style,
    profile,
    controls,
    dialog,
    open: !!validPanel,
    customize: (revision: number, source: CommunityProfile | null) =>
      show("setup", revision, source),
    studio: (revision: number, source: CommunityProfile | null) =>
      show("publish", revision, source),
    interests: layout?.enrolled === true && "interests" in layout && layout.interests === true,
  };
}
