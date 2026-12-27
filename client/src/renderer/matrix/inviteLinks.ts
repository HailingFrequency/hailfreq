export type Starter = "" | "Guest" | "Recruit" | "Member";
export type LinkRoom = { id: string; name: string };
export type Offer = {
  hours: number;
  limit: number;
  review: boolean;
  role: Starter;
  rooms: LinkRoom[];
};
export type Invite = Omit<Offer, "hours"> & {
  id: string;
  issuer: string;
  created: number;
  expires: number;
  used: number;
  revoked: boolean;
};
export type Received = { url: string; code: string; link: Invite };
export type Delivery = "none" | "sent" | "incomplete";
export type History = {
  links: Invite[];
  events: { id: string; actor: string; event: string; at: number }[];
};
export type Claims = {
  roles: Starter[];
  claims: {
    id: string;
    requestId: string;
    state: string;
    delivery: Delivery | "waiting";
  }[];
};
export const isCode = (code: unknown): code is string =>
  typeof code === "string" && /^HF2-[a-zA-Z0-9_-]{24}$/.test(code);
export function validLink(value: unknown): value is Invite {
  if (!value || typeof value !== "object") return false;
  const v = value as Invite;
  return (
    typeof v.id === "string" &&
    /^[a-f0-9]{32}$/.test(v.id) &&
    typeof v.issuer === "string" &&
    /^@[^:]+:.+$/.test(v.issuer) &&
    v.issuer.length <= 300 &&
    Number.isSafeInteger(v.created) &&
    v.created > 0 &&
    Number.isSafeInteger(v.expires) &&
    v.expires >= 0 &&
    v.expires < 8640000000000000 &&
    Number.isSafeInteger(v.limit) &&
    v.limit >= 0 &&
    v.limit <= 100 &&
    Number.isSafeInteger(v.used) &&
    v.used >= 0 &&
    typeof v.review === "boolean" &&
    typeof v.revoked === "boolean" &&
    ["", "Guest", "Recruit", "Member"].includes(v.role) &&
    Array.isArray(v.rooms) &&
    v.rooms.length <= 5 &&
    v.rooms.every(
      (r) =>
        r &&
        typeof r.id === "string" &&
        r.id.startsWith("!") &&
        r.id.length <= 255 &&
        typeof r.name === "string" &&
        r.name.length <= 128,
    )
  );
}
function invalid(): never {
  throw Error(
    "Enter the server address and an HF2 invitation, or paste the full invitation link. Never paste a private request code here.",
  );
}
// No requests, URL discovery or saved settings until we have isolated the origin.
export function parseInvite(
  address: string,
  input = "",
): { url: string; code: string } {
  const raw = address.trim(),
    other = input.trim();
  if (
    !raw ||
    isCode(raw) ||
    /^[a-zA-Z0-9_-]{43}$/.test(raw) ||
    /[\s\\@%?]/.test(raw)
  )
    return invalid();
  const found =
    /^(?:(https?):\/\/)?(\[[0-9a-f:]+\]|[a-z0-9.-]+)(:\d{1,5})?(?:\/|\/invite[#/](HF2-[a-zA-Z0-9_-]{24}))?$/i.exec(
      raw,
    );
  if (!found) return invalid();
  const [, scheme, host, port = "", embedded = ""] = found;
  // Inspect DNS labels, not only the pasted string: wrapping a bearer in
  // https://, a port, a DNS suffix or a path must not turn it into a probe.
  if (
    host
      .split(".")
      .some((label) => /^(?:hf2-[a-z0-9_-]{24}|[a-z0-9_-]{43})$/i.test(label))
  )
    return invalid();
  const prefix = `${scheme?.toLowerCase() || "https"}://${host}${port}`;
  let parsed: URL;
  try {
    parsed = new URL(prefix);
  } catch {
    return invalid();
  }
  if (parsed.hostname !== host.toLowerCase() || !parsed.host) return invalid();
  const url = parsed.origin;
  if (
    parsed.protocol !== "https:" &&
    !(parsed.hostname === "127.0.0.1" && globalThis.location?.origin === url)
  )
    return invalid();
  if (embedded && (!scheme || !isCode(embedded) || other)) return invalid();
  if (other && !isCode(other)) {
    const supplied = parseInvite(other);
    if (supplied.url !== url || !supplied.code)
      throw Error("This invitation is not for the selected server.");
    return supplied;
  }
  return { url, code: embedded || other };
}
export function inviteURL(origin: string, code: string) {
  if (!isCode(code)) return invalid();
  return `${parseInvite(origin).url}/invite#${code}`;
}
