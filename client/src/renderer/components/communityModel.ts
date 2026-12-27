import type { HierarchyNode } from "../matrix/hierarchyTypes";
import type { Operation } from "../matrix/operationTypes";
export const preference = (server: string, user: string) =>
  "hf:community:appearance:" + JSON.stringify([server, user]);
export type Route = {
  id: string;
  net: string;
  group: string;
  name: string;
  priority: number;
};
export function roomRoutes(nodes: HierarchyNode[]): Route[] {
  const known = new Set<string>();
  const routes: Route[] = [];
  for (const net of nodes)
    for (const child of net.children) {
      if (child.type !== "voice" || child.netId !== net.id) continue;
      const id = child.voiceRoomId ?? net.id;
      if (
        known.has(id) ||
        (child.voiceRoomId && child.voiceRoomId !== child.id)
      )
        continue;
      known.add(id);
      routes.push({
        id,
        net: net.id,
        group: net.name,
        name: child.name,
        priority: net.priority ?? 0,
      });
    }
  return routes;
}
export function routeLabel(routes: Route[], id: string) {
  const r = routes.find((x) => x.id === id);
  if (!r) return id;
  const alias = `${r.group} / ${r.name}`;
  return routes.some(
    (x) => x.id !== id && x.name === r.name && x.group === r.group,
  )
    ? `${alias} · ${id}`
    : alias;
}
export function canUseRoute(
  routes: Route[],
  id: string,
  joined: (key: string) => boolean,
) {
  const r = routes.find((x) => x.id === id);
  return !!r && joined(r.net) && joined(r.id);
}
export function currentEvent(ops: Operation[], selected: string | null) {
  const available = ops.filter(
    (o) => o.state === "planning" || o.state === "active",
  );
  return (
    available.find((o) => o.id === selected) ??
    available.find((o) => o.state === "active") ??
    available.sort((a, b) =>
      (a.scheduledStart || "~").localeCompare(b.scheduledStart || "~"),
    )[0] ??
    null
  );
}
