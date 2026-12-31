import type { HierarchyNode } from "./hierarchyTypes";
import type { DirectoryGroup, Listings, LoungeLayout } from "./layoutTypes";

// After eviction the bridge no longer reports the category, even as withheld.
// Keep known managed IDs in Home state across watcher restarts so a lagging
// Matrix join can't turn one into an unrestricted net. Only a joined snapshot
// can make it usable again; a directory listing alone is not membership.
export function mergeLoungeLayout(previous: LoungeLayout | undefined, next: LoungeLayout): LoungeLayout {
  if (previous?.actor !== next.actor) return next;
  if (previous.revision > next.revision) return previous;
  const withheld = new Set(previous.withheld);
  for (const group of previous.categories) withheld.add(group.id);
  for (const id of next.withheld ?? []) withheld.add(id);
  for (const group of next.categories) withheld.delete(group.id);
  return withheld.size ? { ...next, withheld: [...withheld] } : next;
}

type ListedChannel = DirectoryGroup["channels"][number];
type Group = {
  id: string;
  name: string;
  joined?: HierarchyNode;
  listed?: DirectoryGroup;
  children: (HierarchyNode | ListedChannel)[];
};

// Presentation only. Never pass directory entries to the radio, chat router,
// member list, unread tracker, invitations or any other membership consumer.
export function channelMenu(nodes: HierarchyNode[], listings?: Listings): Group[] {
  const groups = new Map<string, Group>(nodes.map(n => [n.id, {
    id: n.id, name: n.name, joined: n, children: [...n.children],
  }]));
  if (!listings) return [...groups.values()];
  const order = new Map(listings.order.map((id, index) => [id, index]));
  const pos = (entry: {id: string}) => order.get(entry.id) ?? order.size;
  for (const item of listings.available.categories) {
    const group: Group = groups.get(item.id) ?? {id: item.id, name: item.name, children: []};
    group.listed = item;
    const joined = new Set(group.children.map(c => c.id));
    group.children.push(...item.channels.filter(c => !joined.has(c.id)));
    group.children.sort((a, b) => pos(a) - pos(b));
    groups.set(item.id, group);
  }
  return [...groups.values()].sort((a, b) => pos(a) - pos(b));
}
