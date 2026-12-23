/** Compile an already authorized snapshot. Room membership and device trust are not inferred here. */
export interface Fleet {
  scope: string;
  ships: { id: string; crew: string[] }[];
  broadcasts: { id: string; ship: string; speaker: string; recipients: string[] }[];
}
export interface Route {
  net: string;
  publish: boolean;
  receiveFrom: string[];
  audience: string[];
}
export interface Station {
  primary: string;
  routes: Route[];
}

export function compileFleet(fleet: Fleet): Map<string, Station> {
  const valid = (id: string) => typeof id === "string" && /^[a-zA-Z0-9_-]{1,64}$/.test(id);
  const ships = new Map<string, string[]>();
  const casts = new Set<string>();
  if (!valid(fleet.scope)) throw Error("Invalid fleet scope");
  const plans = new Map<string, Station>();
  for (const ship of fleet.ships) {
    if (!valid(ship.id) || ships.has(ship.id) || !ship.crew.length) throw Error("Invalid fleet ship");
    ships.set(ship.id, ship.crew);
    const net = `${fleet.scope}/crew/${ship.id}`;
    for (const id of ship.crew) {
      if (!valid(id) || plans.has(id)) throw Error("Invalid fleet seat");
      const peers = ship.crew.filter((p) => p !== id);
      plans.set(id, {
        primary: net,
        routes: [{ net, publish: true, receiveFrom: peers, audience: [...peers] }],
      });
    }
  }
  for (const cast of fleet.broadcasts) {
    if (!valid(cast.id) || casts.has(cast.id) || !ships.get(cast.ship)?.includes(cast.speaker)) {
      throw Error("Invalid fleet broadcast");
    }
    casts.add(cast.id);
    if (
      !cast.recipients.length ||
      new Set(cast.recipients).size !== cast.recipients.length ||
      cast.recipients.some((p) => p === cast.speaker || !plans.has(p))
    ) {
      throw Error("Invalid fleet recipients");
    }
    const net = `${fleet.scope}/cast/${cast.id}`;
    plans
      .get(cast.speaker)!
      .routes.push({ net, publish: true, receiveFrom: [], audience: [...cast.recipients] });
    for (const id of cast.recipients) {
      plans.get(id)!.routes.push({ net, publish: false, receiveFrom: [cast.speaker], audience: [] });
    }
  }
  return plans;
}
