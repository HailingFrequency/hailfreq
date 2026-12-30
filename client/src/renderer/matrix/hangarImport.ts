import { models, type HangarShip } from "./hangar";

// Exact catalogue terms only: partial matches are for the manual search UI.
const byName = new Map(
  models("").flatMap((model) =>
    model.terms
      .filter(
        (term) => term && term !== key(model.make) && term !== key(model.brand),
      )
      .map((term) => [term, model] as const),
  ),
);
function key(value: string) {
  return value
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");
}
// Additional manufacturer names and legacy codes from the same upstream
// ship-codes.json. Most codes already spell the catalogue model after "_".
const makers = new Map([
  ["musashiindustrialstarflightconcern", "misc"],
  ["tumbrillandsystems", "tumbril"],
  ["banusouli", "banu"],
]);
const legacyCodes = new Map([
  ["XNAA_SANTOKY_I", "San'tok.yāi"],
  ["ARGO_MPUV_TRANSPORT", "MPUV Personnel"],
  ["ARGO_MPUV", "MPUV Cargo"],
  ["ANVL_HORNET_F7A", "F7A Hornet"],
  ["ANVL_HORNET_F7C_WILDFIRE", "F7C Hornet Wildfire"],
  ["ANVL_HORNET_F7C", "F7C Hornet"],
  ["ANVL_HORNET_F7CM_HEARTSEEKER", "F7C-M Hornet Heartseeker"],
  ["ANVL_HORNET_F7CM", "F7C-M Super Hornet"],
  ["ANVL_HORNET_F7CR", "F7C-R Hornet Tracker"],
  ["ANVL_HORNET_F7CS", "F7C-S Hornet Ghost"],
  ["ANVL_LIGHTNING_F8C", "F8C Lightning"],
  ["CRUS_STAR_RUNNER", "Mercury Star Runner"],
  ["DRAK_DRAGONFLY_PINK", "Dragonfly Star Kitten"],
  ["DRAK_DRAGONFLY_YELLOW", "Dragonfly Yellowjacket"],
  ["DRAK_DRAGONFLY", "Dragonfly Black"],
  ["MISC_RELIANT", "Reliant Kore"],
  ["RSI_URSA_EMERALD", "Ursa Rover Fortuna"],
  ["XIAN_SCOUT", "Khartu-Al"],
]);
function match(maker: string, name: string, code?: string) {
  // HangarXPLOR.Ships.js redirects some variants to a base code. Prefer
  // the actual model title, never a generic code over a specific variant.
  const title = key(name);
  const model =
    byName.get(title === "600iexplorationmodule" ? "600iexplorer" : title) ??
    (code &&
      byName.get(
        key(
          legacyCodes.get(code.toUpperCase()) ??
            code.replace(/^[a-z0-9]+_/i, ""),
        ),
      ));
  if (!model) return;
  const brand = makers.get(key(maker)) ?? key(maker);
  if (
    brand === key(model.make) ||
    brand === key(model.brand) ||
    (brand === "misc" &&
      ["Razor", "Razor EX", "Razor LX"].includes(model.model)) ||
    (brand === "vanduul" && ["Blade", "Glaive"].includes(model.model))
  )
    return model.label;
}

export type HangarPreview = {
  format: "JSON" | "CSV";
  recognized: string[];
  unknown: number[];
};

export class HangarImportError extends Error {}

function invalid(): never {
  throw new HangarImportError(
    "Not a valid HangarXPLOR ship list. Try Download JSON again from My Hangar.",
  );
}
function field(raw: unknown) {
  if (
    typeof raw !== "string" ||
    raw.length > 160 ||
    !raw.trim() ||
    /[\p{Cc}\p{Cf}\p{Cs}<>]|^\s*[=+@-]/u.test(raw)
  )
    invalid();
  return raw.trim();
}
// Unidentified ships can have an empty .liner. Treat that as unknown,
// never as permission to match a model across all manufacturers.
function manufacturer(value: unknown) {
  return value === "" ? "" : field(value);
}
function checkCount(count: number) {
  if (!count)
    throw new HangarImportError("No ships in this HangarXPLOR export.");
  if (count > 5000)
    throw new HangarImportError(
      "Select up to 5,000 ships in HangarXPLOR and export again.",
    );
}

// dolkensp/HangarXPLOR c65f12f3, src/web_resources/HangarXPLOR.Download.js:
// GetShipList emits one flat row per hull. ship_name can be a private nickname.
function jsonModels(text: string) {
  let rows: unknown;
  try {
    rows = JSON.parse(text);
  } catch {
    invalid(); // Never surface a JSON.parse exception containing file contents.
  }
  if (!Array.isArray(rows)) invalid();
  checkCount(rows.length);
  return rows.map((row) => {
    if (
      !row ||
      typeof row !== "object" ||
      Array.isArray(row) ||
      row.entity_type !== "ship"
    )
      invalid();
    for (const [name, value] of Object.entries(row)) {
      if (
        ["__proto__", "constructor", "prototype"].includes(name) ||
        (value !== null && typeof value === "object")
      )
        invalid();
    }
    return match(
      manufacturer(row.manufacturer_name),
      field(row.name),
      row.ship_code === undefined ? undefined : field(row.ship_code),
    );
  });
}

// DownloadCSV writes eight columns, including quoted pledge and cost fields.
// Consume the entire record (including escaped quotes), never split on commas.
function csvModels(text: string) {
  const cell = /(?:"((?:[^"]|"")*)"|([^",\r\n]*))(,|\r?\n|$)/y;
  const result = [];
  const header = "Manufacturer,Ship,Lti,Warbond,ID,Pledge,Cost,Date";
  let first = true;
  while (cell.lastIndex < text.length) {
    const row: string[] = [];
    for (let i = 0; i < 8; i++) {
      const part = cell.exec(text);
      if (!part || (part[3] === ",") !== i < 7) invalid();
      row.push(part[1]?.replaceAll('""', '"') ?? part[2]);
    }
    if (first) {
      if (row.map((s) => s.trim()).join(",") !== header) invalid();
      first = false;
    } else {
      if (!row.slice(2, 4).every((v) => /^(true|false)$/i.test(v))) invalid();
      result.push(match(manufacturer(row[0]), field(row[1])));
      checkCount(result.length);
    }
  }
  checkCount(result.length);
  return result;
}

export async function readHangarImport(file: File): Promise<HangarPreview> {
  if (!/\.(json|csv)$/i.test(file.name))
    throw new HangarImportError("Choose a HangarXPLOR JSON or CSV file.");
  if (file.size > 2 * 1024 * 1024)
    throw new HangarImportError(
      "Choose a file up to 2 MiB. Export fewer pledges at a time.",
    );
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(
      await file.arrayBuffer(),
    );
  } catch {
    throw new HangarImportError(
      "Cannot read this file. Choose a local UTF-8 export.",
    );
  }
  const format = /\.csv$/i.test(file.name) ? "CSV" : "JSON";
  const result: HangarPreview = { format, recognized: [], unknown: [] };
  const rows = format === "CSV" ? csvModels(text) : jsonModels(text);
  for (const [i, model] of rows.entries()) {
    if (model) result.recognized.push(model);
    else result.unknown.push(i + 1);
  }
  return result;
}
// No pledge identifiers: compare quantities of each exact model (including
// saved aliases). Renaming a call sign or editing crew never creates a copy.
export function planHangarImport(ships: HangarShip[], preview: HangarPreview) {
  const counts = new Map<string, number>();
  for (const label of preview.recognized)
    counts.set(label, (counts.get(label) ?? 0) + 1);
  const labels = ships.map((ship) => byName.get(key(ship.model))?.label);
  return Array.from(counts, ([model, found]) => {
    const saved = labels.filter((label) => label === model).length;
    return { model, found, saved, missing: Math.max(0, found - saved) };
  });
}

export function appendHangarImport(
  ships: HangarShip[],
  preview: HangarPreview,
  selected: ReadonlyMap<string, number>,
) {
  const next = ships.slice();
  const taken = new Set(ships.map((s) => s.callSign.toLowerCase()));
  const plan = planHangarImport(ships, preview);
  if (!selected.size) throw new HangarImportError("Check your selection.");
  for (const [model, count] of selected) {
    const item = byName.get(key(model));
    const limit = plan.find((row) => row.model === model)?.missing ?? 0;
    if (
      !item ||
      item.label !== model ||
      !Number.isInteger(count) ||
      count < 1 ||
      count > limit
    )
      throw new HangarImportError("Check your selection.");
    if (next.length + count > 200)
      throw new HangarImportError("Use up to 200 ships.");
    let suffix = 1;
    for (let i = 0; i < count; i++) {
      let callSign = item.label;
      while (taken.has(callSign.toLowerCase()))
        callSign = `${item.label} ${++suffix}`;
      taken.add(callSign.toLowerCase());
      next.push({
        model: item.label,
        callSign,
        available: true,
        configs: [
          {
            name: "Standard",
            seats: item.positions.map((role) => ({ role, required: false })),
          },
        ],
      });
    }
  }
  return next;
}
