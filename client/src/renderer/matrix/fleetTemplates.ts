import type { SeatInput } from "./stationSetup";
type Placement = { userId: string; shipId: string; role: string };
export type FleetTemplate = {
  name: string;
  ships: string[];
  crew: Placement[];
};
export function snapshot(
  name: string,
  ships: string[],
  seats: SeatInput[],
): FleetTemplate {
  return {
    name: name.trim(),
    ships: [...ships],
    crew: seats
      .filter((s) => s.shipId)
      .map(({ userId, shipId, role }) => ({
        userId,
        shipId,
        role: role ?? "",
      })),
  };
}

// Resolve against today's operation members only. Never resurrect a previous audience.
export function restore(
  template: FleetTemplate,
  seats: SeatInput[],
): SeatInput[] {
  const saved = new Map(template.crew.map((s) => [s.userId, s]));
  return seats.map(({ userId }) => {
    const row = saved.get(userId);
    return {
      userId,
      shipId: row?.shipId ?? "",
      role: row?.role ?? "",
      orders: false,
      circuitId: "",
    };
  });
}
const prefix = (owner: string) => `hf.fleet.v1:${JSON.stringify(owner)}:`;
const label = (s: unknown) =>
  typeof s === "string" &&
  !!s.trim() &&
  s.length <= 80 &&
  !/[\x00-\x1f\x7f]/.test(s);
function validate(data: unknown): FleetTemplate[] {
  if (!Array.isArray(data) || data.length > 40)
    throw Error("Invalid template library");
  const names = new Set<string>();
  return data.map(({ name, ships, crew }: FleetTemplate) => {
    if (
      !label(name) ||
      names.has(name.trim().toLowerCase()) ||
      !Array.isArray(ships) ||
      !ships.length ||
      ships.length > 256 ||
      !ships.every(label) ||
      new Set(ships).size !== ships.length ||
      !Array.isArray(crew) ||
      crew.length > 256
    )
      throw Error("Invalid fleet");
    names.add(name.trim().toLowerCase());
    const members = new Set<string>();
    const safeCrew = crew.map(({ userId, shipId, role }) => {
      if (
        typeof userId !== "string" ||
        !userId.startsWith("@") ||
        userId.length > 255 ||
        members.has(userId) ||
        !ships.includes(shipId) ||
        (role !== "" && !label(role))
      )
        throw Error("Invalid assignment");
      members.add(userId);
      return { userId, shipId, role };
    });
    return { name: name.trim(), ships: [...ships], crew: safeCrew };
  });
}
export function loadTemplates(owner: string, org: string) {
  return validate(
    JSON.parse(localStorage.getItem(prefix(owner) + org) ?? "[]"),
  );
}
export function saveTemplates(
  owner: string,
  org: string,
  before: FleetTemplate[],
  next: FleetTemplate[],
) {
  if (
    !owner ||
    !org ||
    JSON.stringify(loadTemplates(owner, org)) !== JSON.stringify(before)
  )
    throw Error("Library changed");
  const checked = validate(next);
  if (checked.length)
    localStorage.setItem(prefix(owner) + org, JSON.stringify(checked));
  else localStorage.removeItem(prefix(owner) + org);
  return checked;
}
export function clearTemplates(owner: string) {
  try {
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const key = localStorage.key(i);
      if (key?.startsWith(prefix(owner))) localStorage.removeItem(key);
    }
  } catch {
    /* Blocked local storage must not prevent Matrix sign-out. */
  }
}
