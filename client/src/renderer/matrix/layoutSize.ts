import type { Category, Layout, LayoutState, Rules } from "./layoutTypes";

// Authenticated layoutSave limit in hail_registration.py and gateway.caddy.
export const layoutSaveLimit = 1024 * 1024;
// hail_layout.valid_id: ! plus at most 254 printable ASCII characters.
// Synapse-generated room IDs need no JSON escaping.
const roomId = "!" + "x".repeat(254);

type ResolvedImport = {
  layout: Layout;
  adopt: readonly Category[];
  targets: ReadonlyMap<string, Category>;
  kept: ReadonlySet<string>;
  recover?: ReadonlyMap<string, { id: string }>;
  keepRoles: ReadonlyMap<string, string>;
};

/** Bound the final registration POST after planImport has expanded synced rules. */
export function layoutSaveBytes(
  state: LayoutState,
  { layout, adopt, targets, kept, recover, keepRoles }: ResolvedImport,
): number {
  const ids = new Map(keepRoles);
  let revision = state.revision + Number(adopt.length > 0);
  for (const { id } of layout.roles) {
    if (ids.has(id)) continue;
    // hail_roles.py uses token_hex(12). Keep distinct, non-hex placeholders
    // so no generated key can overwrite another rule or a reused role ID.
    ids.set(id, id.padEnd(24, "_"));
    revision++;
  }
  const remap = (rules: Rules) =>
    Object.fromEntries(
      Object.entries(rules).map(([id, rule]) => [ids.get(id) ?? id, rule]),
    );

  const categories = [...state.categories, ...adopt];
  let changed = adopt.length > 0;
  for (const cat of layout.categories) {
    const target = targets.get(cat.id);
    // Recovered children also need a new layout entry. Only kept rooms skip it.
    const channels = cat.channels
      .filter((ch) => !kept.has(ch.id))
      .map((ch) => ({
        ...ch,
        id: recover?.get(ch.id)?.id ?? roomId,
        rules: remap(ch.rules),
      }));
    if (target) {
      if (!channels.length) continue;
      const index = categories.findIndex((c) => c.id === target.id);
      if (index < 0) return Infinity;
      const current = categories[index];
      categories[index] = {
        ...current,
        channels: [...current.channels, ...channels],
      };
    } else {
      categories.push({
        id: roomId,
        name: cat.name,
        rules: remap(cat.rules),
        channels,
      });
    }
    changed = true;
  }
  if (!changed) return 0;
  // Adoption only posts a subset of this layout at an earlier revision.
  const body = JSON.stringify({ action: "layoutSave", revision, categories });
  return new TextEncoder().encode(body).byteLength;
}
