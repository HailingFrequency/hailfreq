import {
  channelRights,
  parseRequirements,
  type LayoutState,
  type Inspection,
  type ChannelDirectory,
  type Rules,
} from "./layoutTypes";
const room = (v: unknown) => typeof v === "string" && /^![!-~]{1,254}$/.test(v);
const name = (v: unknown) =>
  typeof v === "string" &&
  v.length <= 160 &&
  !!v.trim() &&
  !/[\p{Cc}\p{Cf}]/u.test(v);
const object = (v: unknown) =>
  v !== null && typeof v === "object" && !Array.isArray(v);
function validRules(r: Rules, owner: boolean) {
  return (
    object(r) &&
    parseRequirements(r) !== null &&
    Object.entries(r).every(
      ([id, fields]) =>
        owner &&
        !!id &&
        id.length <= 255 &&
        !["__proto__", "constructor", "prototype"].includes(id) &&
        object(fields) &&
        Object.entries(fields).every(
          ([key, v]) =>
            channelRights.includes(key as any) && typeof v === "boolean",
        ),
    )
  );
}
export function validLayout(value: unknown): value is LayoutState {
  if (!object(value)) return false;
  const s = value as LayoutState;
  if (
    typeof s.actor !== "string" ||
    !/^@[^:]+:.+$/.test(s.actor) ||
    !Number.isSafeInteger(s.revision) ||
    s.revision < 0 ||
    typeof s.owner !== "boolean" ||
    (s.importRooms !== undefined &&
      (typeof s.importRooms !== "boolean" || (s.importRooms && !s.owner))) ||
    !Array.isArray(s.categories) ||
    s.categories.length > 50
  )
    return false;
  const ids = new Set<string>();
  let total = 0;
  for (const c of s.categories) {
    if (
      !c ||
      !room(c.id) ||
      ids.has(c.id) ||
      !name(c.name) ||
      !validRules(c.rules, s.owner) ||
      !Array.isArray(c.channels)
    )
      return false;
    ids.add(c.id);
    for (const h of c.channels) {
      if (
        ++total > 200 ||
        !h ||
        !room(h.id) ||
        ids.has(h.id) ||
        !name(h.name) ||
        !validRules(h.rules, s.owner) ||
        !["text", "voice"].includes(h.kind) ||
        typeof h.synced !== "boolean" ||
        (h.synced && Object.keys(h.rules).length > 0)
      )
        return false;
      ids.add(h.id);
    }
  }
  if (s.channelAccess !== undefined) {
    const a = s.channelAccess;
    if (!a || !Array.isArray(a.published) || !Array.isArray(a.archived))
      return false;
    const all = [...a.published, ...a.archived];
    if (
      (!s.owner && all.length) ||
      new Set(all).size !== all.length ||
      all.some((id) => !ids.has(id))
    )
      return false;
    const listed = new Set(a.published);
    if (
      s.categories.some(
        (c) =>
          a.archived.includes(c.id) ||
          (!listed.has(c.id) && c.channels.some((h) => listed.has(h.id))),
      )
    )
      return false;
  }
  return true;
}
export function validDirectory(b: Record<string, unknown>) {
  const d = b as ChannelDirectory;
  if (
    !Array.isArray(d.categories) ||
    d.categories.length > 50 ||
    Object.keys(b).length !== 3
  )
    return false;
  const ids = new Set<string>();
  let count = 0;
  for (const c of d.categories) {
    if (
      !c ||
      !room(c.id) ||
      ids.has(c.id) ||
      !name(c.name) ||
      !Array.isArray(c.channels) ||
      Object.keys(c).length !== 3
    )
      return false;
    ids.add(c.id);
    for (const h of c.channels) {
      if (
        ++count > 200 ||
        !h ||
        !room(h.id) ||
        ids.has(h.id) ||
        !name(h.name) ||
        !["text", "voice"].includes(h.kind) ||
        Object.keys(h).length !== 3
      )
        return false;
      ids.add(h.id);
    }
  }
  return validLayout({
    revision: d.revision,
    actor: d.actor,
    owner: false,
    categories: [],
  });
}
export function validChannelRequest(b: Record<string, unknown>) {
  return (
    Object.keys(b).length === 3 &&
    room(b.roomId) &&
    validLayout({
      revision: b.revision,
      actor: b.actor,
      owner: false,
      categories: [],
    })
  );
}
export function validImportedRoom(b: Record<string, unknown>) {
  return (
    typeof b.actor === "string" &&
    /^@[^:]+:.+$/.test(b.actor) &&
    typeof b.revision === "number" &&
    Number.isSafeInteger(b.revision) &&
    b.revision >= 0 &&
    room(b.roomId) &&
    (b.parentId === "" || room(b.parentId)) &&
    b.parentId !== b.roomId
  );
}
export function validInspection(value: unknown): value is Inspection {
  if (!object(value)) return false;
  const i = value as Inspection;
  return (
    object(i.rights) &&
    object(i.reasons) &&
    channelRights.every(
      (p) =>
        typeof i.rights[p] === "boolean" &&
        typeof i.reasons[p] === "string" &&
        i.reasons[p].length <= 8192,
    )
  );
}

export function validSidebar(b: Record<string, unknown>): boolean {
  if ("unchanged" in b) return b.unchanged === true && Object.keys(b).length === 3 &&
    validLayout({ owner: false, categories: [], actor: b.actor, revision: b.revision });
  const { available, order, withheld, enrolled } = b;
  if (typeof enrolled !== "boolean") return false;
  if (!validLayout(b) || !b.channelAccess || !object(available) ||
      !validDirectory(available as Record<string, unknown>) || !Array.isArray(order) ||
      !Array.isArray(withheld) || withheld.length > 50) return false;
  const d = available as ChannelDirectory;
  if (d.actor !== b.actor || d.revision !== b.revision ||
      (!enrolled && d.categories.length) || (b.owner && (d.categories.length || withheld.length))) return false;
  const ids = new Map<string, string>();
  for (const c of [...b.categories, ...d.categories]) {
    for (const [id, label] of [[c.id, JSON.stringify([c.name])],
      ...c.channels.map(h => [h.id, JSON.stringify([c.id, h.name, h.kind])])]) {
      if (ids.has(id) && ids.get(id) !== label) return false;
      ids.set(id, label);
    }
  }
  return order.length === ids.size && new Set(order).size === order.length &&
    order.every(id => ids.has(id)) && new Set(withheld).size === withheld.length &&
    withheld.every(id => room(id) && !ids.has(id));
}
