import type { SeatInput } from "./stationSetup";

// Circuit membership is exact. Never carry a private room into a different
// audience or grant an orders subscription because of a job title.
export function moveSeat(seats: SeatInput[], id: string, shipId: string) {
  const before = seats.find((s) => s.userId === id);
  if (!before || before.shipId === shipId) return seats;
  return seats.map((s) => {
    if (s.userId === id)
      return {
        ...s,
        shipId,
        circuitId: "",
        role: "",
        orders: !!shipId && s.orders,
      };
    if (s.shipId && (s.shipId === before.shipId || s.shipId === shipId))
      return { ...s, circuitId: "" };
    return s;
  });
}
export type PickedSeat = { id: string; role: string };
export function assignStandby(
  seats: SeatInput[],
  shipId: string,
  picks: PickedSeat[],
) {
  // The picker is advisory. Only the latest joined operation seats may be
  // assigned. A disappearance or transfer must not partially apply a batch.
  const standby = new Set(seats.filter((s) => !s.shipId).map((s) => s.userId));
  if (
    !shipId.trim() ||
    shipId.length > 80 ||
    /[\p{Cc}]/u.test(shipId) ||
    !picks.length ||
    new Set(seats.map((s) => s.userId)).size !== seats.length ||
    picks.some(
      ({ id, role }) =>
        !standby.delete(id) || role.length > 80 || /[\p{Cc}]/u.test(role),
    )
  )
    return;
  const roles = new Map(picks.map(({ id, role }) => [id, role.trim()]));
  return seats.map((s) =>
    roles.has(s.userId)
      ? {
          userId: s.userId,
          shipId,
          role: roles.get(s.userId)!,
          orders: false,
          circuitId: "",
        }
      : s.shipId === shipId
        ? { ...s, circuitId: "" }
        : s,
  );
}
