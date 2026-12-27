import {
  channelRights,
  type LayoutState,
  type Inspection,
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
  return true;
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
