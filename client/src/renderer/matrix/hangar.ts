import catalog from "./shipCatalog.json";
// Offline factual snapshot from the existing Hailing Frequency hangar preview.
export const catalogDate = catalog.date;
export const catalogNotice = catalog.notice;
const compact = (s: string) =>
  s
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");
const entries = catalog.models.map((row) => {
  const label = `${row.make} ${row.model}`;
  const names = [row.model, ...row.aliases].map(compact);
  const brands = [row.make, row.brand].map(compact);
  return {
    ...row,
    label,
    names,
    terms: [
      ...names,
      ...brands,
      ...brands.flatMap((b) => names.map((n) => b + n)),
    ],
  };
});
export const makers = Array.from(new Set(entries.map((e) => e.make))).sort();
export function models(query: string, make = "") {
  const q = compact(query);
  const rank = (item: (typeof entries)[number]) =>
    !q
      ? 0
      : item.terms.includes(q)
        ? 0
        : item.names.some((n) => n.startsWith(q))
          ? 1
          : item.terms.some((n) => n.startsWith(q))
            ? 2
            : 3;
  return entries
    .filter(
      (item) =>
        (!make || item.make === make) && item.terms.some((t) => t.includes(q)),
    )
    .sort((a, b) => rank(a) - rank(b) || a.label.localeCompare(b.label));
}
export type Position = { role: string; required: boolean };
export type Configuration = { name: string; seats: Position[] };
export type HangarShip = {
  model: string;
  callSign: string;
  available: boolean;
  configs: Configuration[];
};
function label(raw: unknown) {
  if (
    typeof raw !== "string" ||
    !raw.trim() ||
    raw.length > 80 ||
    /[\p{Cc}\p{Cf}]/u.test(raw)
  )
    throw Error("Use 1–80 visible characters per name.");
  return raw.trim();
}
function positions(values: unknown): Position[] {
  if (!Array.isArray(values) || values.length > 31)
    throw Error("Use up to 31 positions in addition to the pilot.");
  return values.map((v) => {
    if (typeof v?.required !== "boolean") throw Error("Invalid position");
    return { role: label(v.role), required: v.required };
  });
}
function validate(data: unknown): HangarShip[] {
  if (!Array.isArray(data) || data.length > 200)
    throw Error("Use up to 200 ships.");
  const taken = new Set<string>();
  return data.map((row) => {
    const model = label(row?.model),
      callSign = label(row.callSign || model),
      key = callSign.toLowerCase();
    if (taken.has(key))
      throw Error("Choose a different call sign for this ship.");
    taken.add(key);
    if (
      typeof row.available !== "boolean" ||
      !Array.isArray(row.configs) ||
      row.configs.length < 1 ||
      row.configs.length > 12
    )
      throw Error("Use 1–12 configurations.");
    const names = new Set<string>();
    const configs = row.configs.map((item: Configuration) => {
      const name = label(item?.name);
      if (names.has(name.toLowerCase()))
        throw Error("Give each configuration a unique name.");
      names.add(name.toLowerCase());
      return { name, seats: positions(item.seats) };
    });
    return { model, callSign, available: row.available, configs };
  });
}
function key(owner: string) {
  if (!owner || !owner.startsWith("@")) throw Error("Missing account");
  return `hf.hangar.v1:${JSON.stringify(owner)}`;
}
export function loadHangar(owner: string) {
  return validate(JSON.parse(localStorage.getItem(key(owner)) ?? "[]"));
}
export function saveHangar(
  owner: string,
  before: HangarShip[],
  next: HangarShip[],
) {
  if (JSON.stringify(loadHangar(owner)) !== JSON.stringify(before))
    throw Error("Hangar changed. Reopen before editing.");
  const clean = validate(next);
  if (clean.length) localStorage.setItem(key(owner), JSON.stringify(clean));
  else localStorage.removeItem(key(owner));
  return clean;
}
export function clearHangar(owner: string) {
  try {
    localStorage.removeItem(key(owner));
  } catch {
    /* Do not prevent sign-out if local storage is blocked. */
  }
}
export type ShipOffer = { model: string; callSign: string; seats: Position[] };
export function readOffer(raw: unknown): ShipOffer | undefined {
  if (!raw || typeof raw !== "object") return;
  const value = raw as Record<string, unknown>;
  try {
    return {
      model: label(value.model),
      callSign: label(value.callSign),
      seats: positions(value.seats),
    };
  } catch {
    return;
  }
}
export function makeOffer(ship: HangarShip, configuration: number): ShipOffer {
  const offer = readOffer({
    model: ship.model,
    callSign: ship.callSign,
    seats: ship.configs[configuration]?.seats,
  });
  if (!ship.available || !offer)
    throw Error("Check availability and configuration.");
  return offer;
}
