import { useEffect, useState } from "react";
import type { RoleState } from "../matrix/communityRoles";
import { registration, type Policy, type RegistrationServer } from "../matrix/registration";
import { communityFrom, type CommunityProfile } from "../matrix/communityProfile";
import { LoungeDialog } from "./LoungeDialog";
import { rolePages, type RolePage } from "./CommunityRoles";
import type { QueuePage } from "./RegistrationQueue";
import type { LayoutStart } from "./CommunityLayout";

interface Props {
  name: string;
  actor: string;
  server: RegistrationServer;
  netAdmin: boolean;
  inVoice: boolean;
  close: () => void;
  members: () => void;
  roles: (page: RolePage) => void;
  layout: (page: LayoutStart) => void;
  admin: (tab: "roster" | "bridges") => void;
  queue?: (page: QueuePage) => void;
  invitations: () => void;
  hasInvite?: boolean;
  guide: () => void;
  customize?: (revision: number, profile: CommunityProfile | null) => void;
  studio?: (revision: number, profile: CommunityProfile) => void;
  welcome?: string;
  question?: string;
  communityTitle?: string;
}
interface Access {
  roles?: Pick<RoleState, "actor" | "initialized" | "canSetup" | "owner" | "ownership" | "access" | "roleKinds" | "enrolled"> & {revision?: number; profile?: unknown};
  policy?: Pick<Policy, "invitations" | "signup" | "layouts">;
}

export function ServerSettings(props: Props) {
  const { server, actor } = props;
  const [access, setAccess] = useState<Access>();
  useEffect(() => {
    const ctl = new AbortController();
    // Read on each open. Never infer community rights from the net board or signup badge.
    void Promise.allSettled([
      registration(server, { action: "roleState" }, ctl.signal),
      registration({ url: server.url }, { action: "info" }, ctl.signal),
    ]).then(([roles, policy]) => {
      if (!ctl.signal.aborted) setAccess({
        roles: roles.status === "fulfilled" ? roles.value : undefined,
        policy: policy.status === "fulfilled" ? policy.value : undefined,
      });
    });
    return () => ctl.abort();
  }, [server, actor]);
  return <ServerSettingsView {...props} access={access} />;
}

export function ServerSettingsView(p: Props & { access?: Access }) {
  const roles = p.access?.roles?.actor === p.actor ? p.access.roles : undefined;
  const pages = roles && rolePages(roles);
  const source = roles?.owner && roles.initialized && roles.roleKinds ? communityFrom(roles) : undefined;
  const revision = roles?.revision;
  const policy = p.access?.policy;
  const title = p.communityTitle || p.name;
  const invites = policy?.invitations === true && policy.signup !== false;
  const reviewInvites = invites || p.hasInvite;
  const queue = policy?.signup === false ? undefined : p.queue;
  const accessLabels = [
    roles?.initialized && (roles.owner ? "Community owner" :
      roles.access.length ? "Delegated access" : "Personal access"),
    queue && "Registration reviewer",
    p.netAdmin && "Net administrator",
  ].filter(Boolean);
  function go(action: () => void) {
    return () => {
      p.close();
      action();
    };
  }
  function item(label: string, action: () => void, description?: string, disabled = false) {
    return (
      <button
        aria-label={label}
        disabled={disabled}
        aria-description={description}
        onClick={go(action)}
      >
        <span>{label}</span>
        {description && <small>{description}</small>}
      </button>
    );
  }
  return (
    <LoungeDialog title="Server settings" kicker="LOUNGE" close={p.close}>
      <div className="hf-settings">
        <button className="community-action hf-settings-close" data-initial onClick={p.close}>
          Close
        </button>
        <section aria-label="Overview">
          <h3>Overview</h3>
          <strong><bdi>{title}</bdi></strong> · <bdi>{new URL(p.server.url).host}</bdi>
          {title !== p.name && <p>Local label: <bdi>{p.name}</bdi></p>}
          <p>Signed in as <bdi>{p.actor}</bdi></p>
          {p.welcome && <p><bdi>{p.welcome}</bdi></p>}
          {!!accessLabels.length && <p>{accessLabels.join(" · ")}</p>}
          {!p.access ? <p role="status">Checking your access…</p> : !roles ? (
            <p role="status">Community roles are unavailable on this server.</p>
          ) : !roles.initialized && (
            roles.canSetup ? (
              <div className="hf-settings-setup">
                <p>Choose the first owner to manage roles, set up channels and import a Discord template. Server administration stays separate.</p>
                <button className="community-action" onClick={go(() => p.roles("Roles"))}>
                  Choose a community owner
                </button>
              </div>
            ) : <p>A server administrator needs to choose the first community owner.</p>
          )}
        </section>
        {(roles || reviewInvites) && (
          <section>
            <h3>Community</h3>
            <div className="hf-settings-links">
              {source !== undefined && revision !== undefined && p.customize && item("Community setup", () => p.customize?.(revision, source),
                source === null ? "Save a community profile here before publishing a theme." : "Welcome, starter levels and Lounge shortcuts")}
              {source && revision !== undefined && p.studio && item("Theme Studio", () => p.studio?.(revision, source), "Preview, create or publish a community theme")}
              {pages?.includes("My roles") && item("My roles",()=>p.roles("My roles"),p.question || "Choose your own interests and badges")}
              {roles && item("Server members", p.members, roles.owner ? "Active local accounts" :
                pages?.includes("Members") ? "Community directory" : "Your rank only")}
              {roles?.initialized && item("Community roles", () => p.roles("Roles"),
                roles.access.includes("roles") ? "Manage roles" : "Your access and role hierarchy")}
              {pages?.includes("Members") && item("Role assignments", () => p.roles("Members"),
                roles?.access.includes("assign") ? "Assign eligible roles" : "View assignments")}
              {pages?.includes("History") && item("Role history", () => p.roles("History"))}
              {pages?.includes("Ownership") && item("Ownership", () => p.roles("Ownership"),
                roles?.ownership?.pending ? "Review proposal" : roles?.owner ? "Transfer ownership" : "Recover ownership")}
              {reviewInvites && item("Community invitations", p.invitations,
                p.hasInvite ? "Review invitation" : "Review or use an invitation")}
            </div>
          </section>
        )}
        <section>
          <h3>Channels</h3>
          <div className="hf-settings-links">
            {item("Channel guide", p.guide, "Set up rooms and voice")}
            {roles?.initialized && roles.owner && policy?.layouts === true && (
              <>
                {item("Channel settings", () => p.layout("channels"), "Reorder channels and categories · manage room listings and archives")}
                {item("Voice setup", () => p.layout("Voice setup"), "Check and prepare imported voice channels", p.inVoice)}
                {item("Permissions", () => p.layout("Permissions"))}
                {item("Moderation", () => p.layout("Moderation"))}
                {item("Import from Discord", () => p.layout("discord"), "Preview a server template")}
                {item("Layout backup & restore", () => p.layout("backup"), "Hailing Frequency JSON")}
              </>
            )}
          </div>
        </section>
        {queue && (
          <section>
            <h3>Registration</h3>
            <div className="hf-settings-links">
              {item("Registration requests", () => queue("requests"))}
              {invites && item("Invite links", () => queue("links"), "Create or revoke links")}
              {item("Registration history", () => queue("history"))}
            </div>
          </section>
        )}
        {p.netAdmin && (
          <section>
            <h3>Net administration</h3>
            {p.inVoice && <p>Leave voice to open the admin board or bridges.</p>}
            <div className="hf-settings-links">
              {item("Admin board", () => p.admin("roster"), "Members and nets", p.inVoice)}
              {item("Bridges", () => p.admin("bridges"), undefined, p.inVoice)}
            </div>
          </section>
        )}
      </div>
    </LoungeDialog>
  );
}
