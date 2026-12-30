import type {
  Category,
  LayoutState,
  Inspection,
  ImportRoom,
  ImportedRoom,
  ChannelAccess,
  ChannelDirectory,
  SidebarReply,
  ChannelRequest,
} from "./layoutTypes";
import {
  validLayout,
  validInspection,
  validImportedRoom,
  validDirectory,
  validSidebar,
  validChannelRequest,
} from "./layoutApi";
import {
  validRoster,
  validCreation,
  type CreationAccess,
  type ServerRoster,
  validSnapshot,
  type RoleState,
  type Edit,
} from "./communityRoles";
import {
  validLink,
  isCode,
  type Invite,
  type Offer,
  type History,
  type Claims,
  type Delivery,
} from "./inviteLinks";
export type RegistrationServer = { url: string; token?: () => string | null };
export type RequestEntry = {
  source?: Invite;
  existing?: boolean;
  id: string;
  username: string;
  display: string;
  note: string;
  at: number;
  expires: number;
};
export type Review = {
  requests: RequestEntry[];
  audit: { username: string; actor: string; action: string; at: number }[];
};
export type RequestStatus = {
  id: string;
  username: string;
  expires: number;
  state:
    | "pending"
    | "approved"
    | "denied"
    | "expired"
    | "created"
    | "creating"
    | "interrupted";
};
import {validProfileReceipt,type ProfileReceipt,type CommunityProfile} from "./communityProfile";
export type Policy = {
  signup?: boolean;
  invitations?: boolean;
  creationPolicy?: boolean;
  layouts?: boolean;
  roleSidebar?: boolean;
  mode: "approval";
  requireNote: boolean;
  days: number;
};
type Actions = {
  communitySave: [{revision:number;profile:CommunityProfile;levels:string[]}, ProfileReceipt];
  layoutState: [{}, LayoutState];
  layoutSidebar: [{known?: number}, SidebarReply];
  layoutAccess: [ChannelAccess & { revision: number }, LayoutState];
  layoutDirectory: [{}, ChannelDirectory];
  layoutRequest: [{ revision: number; roomId: string }, ChannelRequest];
  layoutCreate: [ImportRoom, ImportedRoom];
  layoutSave: [{ revision: number; categories: Category[] }, LayoutState];
  layoutInspect: [{ roomId: string; subject: string }, Inspection];
  serverRoster: [{}, ServerRoster];
  creationAccess: [{}, CreationAccess];
  roleState: [{}, RoleState];
  roleEdit: [Edit & { revision: number }, RoleState];
  issue: [Offer, { id: string; code: string }];
  links: [{}, History];
  revoke: [{ id: string }, { revoked: true }];
  preview: [{ code: string }, Invite];
  redeem: [
    { code: string },
    {
      id: string;
      state: "pending" | "created";
      username: string;
      delivery?: Delivery;
    },
  ];
  mine: [{}, Claims];
  info: [{}, Policy];
  count: [{}, { pending: number }];
  queue: [{}, Review];
  apply: [
    { username: string; display: string; note: string; invite?: string },
    RequestStatus & { receipt: string; id: string },
  ];
  status: [{ receipt: string }, RequestStatus];
  finish: [
    { receipt: string; password: string },
    { state: "created"; username: string; delivery?: Delivery },
  ];
  decide: [
    { id: string; decision: "approve" | "deny" },
    { state: "approved" | "denied"; delivery?: Delivery },
  ];
};
const text = (s: unknown, max: number) =>
  typeof s === "string" && s.length <= max;
const time = (n: unknown) =>
  typeof n === "number" &&
  Number.isSafeInteger(n) &&
  n > 0 &&
  n < 8640000000000000;
const user = (s: unknown) =>
  typeof s === "string" && /^[a-z][a-z0-9._-]{1,31}$/.test(s);
// An authenticated account can predate the local signup naming rules.
const existingUser = (s: unknown) =>
  typeof s === "string" && /^[^:\x00-\x1f\x7f]{1,255}$/u.test(s);
const id = (s: unknown) => typeof s === "string" && /^[a-f0-9]{32}$/.test(s);
export const validReceipt = (s: unknown) =>
  typeof s === "string" && /^[a-zA-Z0-9_-]{43}$/.test(s);
function valid(action: keyof Actions, b: Record<string, unknown>) {
  if (!b || typeof b !== "object") return false;
  switch (action) {
    case "communitySave":
      return validProfileReceipt(b);
    case "serverRoster":
      return validRoster(b);
    case "creationAccess":
      return validCreation(b);
    case "layoutCreate":
      return validImportedRoom(b);
    case "layoutSidebar":
      return validSidebar(b);
    case "layoutDirectory":
      return validDirectory(b);
    case "layoutRequest":
      return validChannelRequest(b);
    case "layoutAccess":
      return validLayout(b) && b.owner && !!b.channelAccess;
    case "layoutState":
    case "layoutSave":
      return validLayout(b);
    case "layoutInspect":
      return validInspection(b);
    case "roleState":
    case "roleEdit":
      return validSnapshot(b);
    case "issue":
      return id(b.id) && isCode(b.code);
    case "links":
      return (
        Array.isArray(b.links) &&
        b.links.length <= 350 &&
        b.links.every(validLink) &&
        Array.isArray(b.events) &&
        b.events.length <= 100 &&
        b.events.every(
          (e) =>
            e &&
            id(e.id) &&
            text(e.actor, 300) &&
            ["issued", "claimed", "accepted", "revoked"].includes(e.event) &&
            time(e.at),
        )
      );
    case "revoke":
      return b.revoked === true;
    case "preview":
      return validLink(b) && !b.revoked;
    case "mine":
      return (
        Array.isArray(b.roles) &&
        b.roles.every((x) => ["Guest", "Recruit", "Member"].includes(x)) &&
        Array.isArray(b.claims) &&
        b.claims.every(
          (c) =>
            c &&
            id(c.id) &&
            id(c.requestId) &&
            text(c.state, 20) &&
            ["none", "sent", "waiting", "incomplete"].includes(c.delivery),
        )
      );
    case "redeem":
      return (
        id(b.id) &&
        existingUser(b.username) &&
        (b.state === "pending" || b.state === "created")
      );
    case "info":
      return (
        b.mode === "approval" &&
        (b.roleSidebar === undefined || typeof b.roleSidebar === "boolean") &&
        (b.signup === undefined || typeof b.signup === "boolean") &&
        (b.creationPolicy === undefined ||
          typeof b.creationPolicy === "boolean") &&
        typeof b.requireNote === "boolean" &&
        typeof b.days === "number" &&
        Number.isInteger(b.days) &&
        b.days >= 1 &&
        b.days <= 30
      );
    case "count":
      return (
        typeof b.pending === "number" &&
        Number.isInteger(b.pending) &&
        b.pending >= 0 &&
        b.pending <= 250
      );
    case "queue":
      return (
        Array.isArray(b.requests) &&
        b.requests.length <= 250 &&
        b.requests.every(
          (r) =>
            r &&
            (r.existing === true
              ? !!r.source && existingUser(r.username)
              : user(r.username)) &&
            id(r.id) &&
            (r.source === undefined ||
              (validLink(r.source) && typeof r.existing === "boolean")) &&
            text(r.display, 64) &&
            text(r.note, 300) &&
            time(r.at) &&
            time(r.expires),
        ) &&
        Array.isArray(b.audit) &&
        b.audit.length <= 100 &&
        b.audit.every(
          (r) =>
            r &&
            existingUser(r.username) &&
            text(r.actor, 300) &&
            time(r.at) &&
            [
              "approved",
              "denied",
              "requested",
              "interrupted",
              "created",
            ].includes(r.action),
        )
      );
    case "status":
      return (
        id(b.id) &&
        user(b.username) &&
        time(b.expires) &&
        typeof b.state === "string" &&
        [
          "created",
          "approved",
          "denied",
          "expired",
          "creating",
          "interrupted",
          "pending",
        ].includes(b.state)
      );
    case "finish":
      return b.state === "created" && user(b.username);
    case "apply":
      return (
        (b.state === "pending" || b.state === "approved") &&
        id(b.id) &&
        user(b.username) &&
        time(b.expires) &&
        validReceipt(b.receipt)
      );
    case "decide":
      return b.state === "approved" || b.state === "denied";
  }
}

export class RegistrationError extends Error {
  constructor(
    message: string,
    readonly status: number | "network" | "signed-out",
    readonly partialRoom?: ImportedRoom,
  ) {
    super(message);
  }
}

export async function registration<K extends keyof Actions>(
  server: RegistrationServer,
  body: { action: K } & Actions[K][0],
  signal?: AbortSignal,
): Promise<Actions[K][1]> {
  const url = new URL(server.url);
  if (
    url.username ||
    url.password ||
    url.pathname !== "/" ||
    url.search ||
    url.hash ||
    (url.protocol !== "https:" &&
      !(
        url.hostname === "127.0.0.1" &&
        url.protocol === "http:" &&
        globalThis.location?.origin === url.origin
      ))
  )
    throw Error("Use the secure server address.");
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  if (
    [
      "layoutState",
      "layoutSidebar",
      "layoutAccess",
      "layoutDirectory",
      "layoutRequest",
      "layoutCreate",
      "layoutInspect",
      "layoutSave",
      "communitySave",
      "serverRoster",
      "creationAccess",
      "roleState",
      "roleEdit",
      "queue",
      "count",
      "decide",
      "links",
      "issue",
      "revoke",
      "mine",
      "redeem",
    ].includes(body.action)
  ) {
    const token = server.token?.();
    if (!token)
      throw new RegistrationError("Please sign in again.", "signed-out");
    headers.Authorization = `Bearer ${token}`;
  }
  const request = fetch(`${url.origin}/_hailfreq/registration`, {
    method: "POST",
    credentials: "omit",
    redirect: "error",
    cache: "no-store",
    referrerPolicy: "no-referrer",
    headers,
    signal: signal
      ? AbortSignal.any([signal, AbortSignal.timeout(15000)])
      : AbortSignal.timeout(15000),
    body: JSON.stringify(body),
  });
  const response = await request.catch(() => {
    throw new RegistrationError(
      "Could not reach the server. Check status before retrying.",
      "network",
    );
  });
  if (!response.ok) {
    // A link can fail after Synapse has created a private room. Keep only
    // validated confirmation fields; never echo an upstream error body.
    if (body.action === "layoutCreate" && response.status === 503) {
      const partial = await response.json().catch(() => null);
      const draft = body as Actions["layoutCreate"][0];
      if (
        partial &&
        validImportedRoom(partial) &&
        draft.parentId &&
        partial.parentId === draft.parentId &&
        partial.revision === draft.revision
      ) {
        const { actor, revision, roomId, parentId } = partial;
        throw new RegistrationError("Room created; link not confirmed.", 503, {
          actor,
          revision,
          roomId,
          parentId,
        });
      }
    }
    if (body.action === "communitySave") {
      throw new RegistrationError(response.status===409 ? "Settings or roles changed. Close and reopen to review the latest version." : response.status===400 ? "Check the community name, theme and level names." : "Community save not confirmed. Refresh before trying again.",response.status);
    }
    if (body.action.startsWith("layout")) {
      const messages: Record<number, string> = {
        400: "Check the layout, room types and permission targets.",
        403:
          body.action === "layoutRequest" || body.action === "layoutDirectory"
            ? "Channel access unavailable. Check your community membership and View permissions."
            : "Only an authorized community owner can make this change. Check your Matrix room permissions.",
        404: "This server needs the channel layout update.",
        409: "The layout or roles changed. Refresh and review before retrying.",
        412: "This channel is still removing members or invitations. It remains archived. Wait for removal to finish, then refresh.",
        413: "The channel layout is too large.",
        429: "The server is busy. Wait before trying again.",
      };
      throw new RegistrationError(
        messages[response.status] ??
          "Layout not confirmed. Refresh to check the server.",
        response.status,
      );
    }
    if (body.action === "serverRoster" || body.action === "creationAccess") {
      const message =
        response.status === 400 || response.status === 404
          ? "This server does not support the new community directory."
          : response.status === 401
            ? "Please sign in again."
            : "Cannot verify community access. Refresh to try again.";
      throw new RegistrationError(message, response.status);
    }
    if (body.action === "roleEdit" || body.action === "roleState") {
      const errors: Record<number, string> = {
        400: "Check the local account, role name and appearance. Names must be unique.",
        401: "Sign in again to manage roles.",
        403: "You no longer have permission for that change.",
        404:
          body.action === "roleEdit"
            ? "Use an active local Matrix account."
            : "This server does not have community roles enabled.",
        409: "Roles changed or the member already exists. Refresh before editing again.",
        412: "Restore archived channels before handing off ownership. The recipient must join every managed room with Matrix invite and removal power. The outgoing owner must retain View or leave first. No room power transfers automatically.",
        429: "Too many requests. Wait a minute and refresh.",
      };
      throw new RegistrationError(
        errors[response.status] ??
          "Could not confirm roles. Refresh before retrying.",
        response.status,
      );
    }
    if (response.status === 410)
      throw Error(
        "This invitation is invalid, expired, revoked or out of uses. Ask for a new one.",
      );
    if (response.status === 409 && body.action === "redeem")
      throw Error(
        "Already used or another request is pending. Check your invitations.",
      );
    if (response.status === 403 && body.action === "issue")
      throw Error(
        "Check your server and room permissions. Room names or access may have changed.",
      );
    if (response.status === 429)
      throw new RegistrationError(
        "Too many requests. Wait a minute before retrying.",
        response.status,
      );
    if (response.status === 409 && body.action === "decide")
      throw Error("That request is no longer pending. Refresh the list.");
    if (response.status === 409 && body.action === "apply")
      throw Error(
        "That username is unavailable. If you already applied, use your request code.",
      );
    if (response.status === 404 && body.action === "status")
      throw Error("Request not found. Check your code and server.");
    if (response.status === 400 && body.action === "finish")
      throw Error(
        "Choose a password that meets this server’s policy or contact an administrator.",
      );
    if (response.status === 400 && body.action === "apply")
      throw Error(
        "Check the username, display name and note. Use plain text on one line.",
      );
    if (response.status === 403 || response.status === 401)
      throw new RegistrationError(
        "Server administrator access required.",
        response.status,
      );
    throw new RegistrationError(
      "Could not confirm this action. Refresh or check status.",
      response.status,
    );
  }
  // Fetch resolves once headers arrive. A subsequent body read may still
  // time out or disconnect. Only a fully read but invalid payload is permanent.
  const text = await response.text().catch(() => {
    throw new RegistrationError(
      "Could not finish reading the response. Check status before retrying.",
      "network",
    );
  });
  let result;
  try {
    result = JSON.parse(text);
  } catch {
    throw Error("Unexpected response from the registration service.");
  }
  if (!valid(body.action, result))
    throw Error("Unexpected response from the registration service.");
  return result;
}
