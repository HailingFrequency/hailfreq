import { afterEach, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Hangar } from "@/renderer/components/Hangar";
import { loadHangar, saveHangar } from "@/renderer/matrix/hangar";
import * as importer from "@/renderer/matrix/hangarImport";

// Synthetic rows shaped like HangarXPLOR.Download.js, not account exports.
const galaxy = {
  entity_type: "ship",
  manufacturer_code: "RSI",
  manufacturer_name: "Roberts Space Industries",
  ship_code: "RSI_Galaxy",
  name: "Galaxy",
  ship_name: "Polaris", // Private nickname, not a model.
  pledge_name: "Private bundle",
  pledge_cost: "private price",
  pledge_date: "private date",
  pledge_id: "private ID",
  lti: true,
  warbond: false,
};
const jsonFile = (rows: unknown) =>
  new File([JSON.stringify(rows)], "shiplist.json");
it("previews each JSON hull, not each pledge; retains only exact catalogue models and unknown row numbers", async () => {
  expect(importer.readHangarImport).toBeTypeOf("function");
  const file = jsonFile([
    galaxy,
    galaxy,
    { ...galaxy, name: "Zeus Mk II MR", ship_code: "RSI_Zeus_Mk_II_MR" },
    { ...galaxy, name: "Zeus Mk II", ship_code: "RSI_Zeus_Mk_II" },
    { ...galaxy, name: "Aurora MR", ship_code: "RSI_Aurora_MR" },
    { ...galaxy, name: "Galaxy II", ship_code: "RSI_Galaxy_II" },
  ]);
  expect(await importer.readHangarImport(file)).toEqual({
    format: "JSON",
    recognized: [
      "RSI Galaxy",
      "RSI Galaxy",
      "RSI Zeus Mk II MR",
      "RSI Aurora Mk I MR",
    ],
    unknown: [4, 6],
  });
});

it("fails closed before reading oversized files, invalid bytes, or unsupported extensions", async () => {
  const file = new File([new Uint8Array(2 * 1024 * 1024 + 1)], "shiplist.json");
  file.arrayBuffer = file.text = () => {
    throw Error("should not read");
  };
  await expect(importer.readHangarImport(file)).rejects.toThrow(/2 MiB/);
  const bad = new File([new Uint8Array([0xff])], "bad.json");
  await expect(importer.readHangarImport(bad)).rejects.toThrow(/UTF-8/);
  const renamed = new File([jsonFile([galaxy])], "export.html");
  await expect(importer.readHangarImport(renamed)).rejects.toThrow(
    /JSON or CSV/,
  );
});

it("rejects malformed, nested, unsafe or excessive ship lists without echoing private content", async () => {
  for (const file of [
    new File(["secret not json"], "list.json"),
    jsonFile({ ships: [galaxy] }),
    jsonFile([]),
    jsonFile([galaxy, null]),
    jsonFile([{ name: "Galaxy" }]),
    jsonFile([{ ...galaxy, name: 4 }]),
    jsonFile([{ ...galaxy, entity_type: "paint" }]),
    jsonFile([{ ...galaxy, pledge_name: { secret: true } }]),
    jsonFile([{ ...galaxy, ["__proto__"]: "secret" }]),
    ...[
      "Galaxy\u202e",
      "Gal\u0000axy",
      "<Galaxy>",
      "=Galaxy",
      "A".repeat(161),
    ].map((name) => jsonFile([{ ...galaxy, name }])),
    jsonFile(Array(5001).fill({ ...galaxy, name: "Galaxy" })),
  ]) {
    await expect(importer.readHangarImport(file)).rejects.toThrow(
      /HangarXPLOR|5,000/,
    );
    await expect(importer.readHangarImport(file)).rejects.not.toThrow(
      /secret|private/i,
    );
  }
});

it("uses HangarXPLOR's export redirects, manufacturer names and code fallback, never a JSON nickname", async () => {
  const row = (manufacturer_name: string, name: string, ship_code: string) => ({
    entity_type: "ship",
    manufacturer_name,
    name,
    ship_code,
    ship_name: "Galaxy",
  });
  const result = await importer.readHangarImport(
    jsonFile([
      row(
        "Anvil Aerospace",
        "F8C Lightning: Executive Edition",
        "ANVL_Lightning_F8C",
      ),
      row("Anvil Aerospace", "F8C Lightning Civilian", "ANVL_Lightning_F8C"),
      row("Origin Jumpworks", "600i Exploration Module", "ORIG_600i"),
      row(
        "Musashi Industrial & Starflight Concern",
        "Starlancer MAX",
        "MISC_Starlancer_MAX",
      ),
      row("Tumbril Land Systems", "Cyclone RC", "TMBL_Cyclone_RC"),
      row("Roberts Space Industries", "Unknown", "RSI_Unknown"),
      row("Anvil Aerospace", "Galaxy", "RSI_Galaxy"),
      row("ARGO Astronautics", "A.T.L.S. GEO", "ARGO_ATLS_GEO"),
    ]),
  );
  expect(result.recognized).toEqual([
    "Anvil F8C Lightning Executive Edition",
    "Anvil F8C Lightning",
    "Origin 600i Explorer",
    "MISC Starlancer MAX",
    "Tumbril Cyclone RC",
    "Argo ATLS GEO",
  ]);
  expect(result.unknown).toEqual([6, 7]);
});

const header = "Manufacturer, Ship, Lti, Warbond, ID, Pledge, Cost, Date";
const csv = (s: string) => new File([s], "shiplist.CSV");
const csvHull =
  '"Roberts Space Industries","Galaxy",true,false,123,"Private, ""bundle""","$1,000.00","Jan 1, 2020"';
it("accepts HangarXPLOR CSV, quoted commas, escaped quotes, BOM and CRLF without retaining non-model fields", async () => {
  const result = await importer.readHangarImport(
    csv(
      [
        "\ufeff" + header,
        csvHull,
        csvHull,
        csvHull.replace("Galaxy", "Unknown nickname"),
        '"Crusader Industries","Spirit A1",true,true,42,"Pack","$0","Today"',
        "",
      ].join("\r\n"),
    ),
  );
  expect(result).toEqual({
    format: "CSV",
    recognized: ["RSI Galaxy", "RSI Galaxy", "Crusader A1 Spirit"],
    unknown: [3],
  });
});
it("rejects malformed CSV instead of shifting private columns or accepting a partial file", async () => {
  for (const bad of [
    header.replace("Ship", "Title") + "\n" + csvHull,
    ...[
      csvHull.slice(1),
      csvHull + ",extra",
      "just,a,name",
      csvHull.replace("Galaxy", "=Galaxy"),
      csvHull.replace("true", "not-boolean"),
    ].map((x) => `${header}\n${csvHull}\n${x}`),
  ])
    await expect(importer.readHangarImport(csv(bad))).rejects.toThrow(
      /valid HangarXPLOR/,
    );
});
const existing = {
  model: "Galaxy",
  callSign: "Rook",
  available: false,
  configs: [
    { name: "Survey", seats: [{ role: "Navigator", required: true }] },
    { name: "Solo", seats: [] },
  ],
};
afterEach(() => vi.unstubAllGlobals());
it("appends selected quantities only, preserves edits, avoids call sign conflicts and reimports by model count", async () => {
  let stored = "[]";
  vi.stubGlobal("localStorage", {
    getItem: () => stored,
    setItem: (_: string, value: string) => {
      stored = value;
    },
  });
  const owner = "@rook:example.org";
  const ships = saveHangar(
    owner,
    [],
    [existing, { ...existing, model: "Custom", callSign: "rsi galaxy" }],
  );
  const preview = await importer.readHangarImport(
    jsonFile([
      galaxy,
      galaxy,
      galaxy,
      { ...galaxy, name: "Polaris", ship_code: "RSI_Polaris" },
    ]),
  );
  expect(importer.planHangarImport(ships, preview)).toEqual([
    { model: "RSI Galaxy", found: 3, saved: 1, missing: 2 },
    { model: "RSI Polaris", found: 1, saved: 0, missing: 1 },
  ]);
  const next = importer.appendHangarImport(
    ships,
    preview,
    new Map([["RSI Galaxy", 2]]),
  );
  expect(loadHangar(owner)).toEqual(ships);
  expect(next.slice(0, 2)).toEqual(ships);
  expect(next.slice(2).map((s) => s.callSign)).toEqual([
    "RSI Galaxy 2",
    "RSI Galaxy 3",
  ]);
  expect(next[2].configs[0].seats).toContainEqual({
    role: "Gunner Front",
    required: false,
  });
  expect(next[2].configs).not.toBe(next[3].configs);
  next[2].callSign = "Echo";
  const updated = saveHangar(owner, ships, next);
  expect(stored).not.toMatch(/private|pledge|Polaris/i);
  expect(
    importer.planHangarImport(updated, preview).map((r) => r.missing),
  ).toEqual([0, 1]);
  expect(() => saveHangar(owner, ships, next)).toThrow(/changed/);
  expect(loadHangar(owner)).toEqual(updated);
});
it("rejects stale, forged and over-capacity selections atomically", async () => {
  const preview = await importer.readHangarImport(jsonFile([galaxy, galaxy]));
  const ships = Array.from({ length: 199 }, (_, i) => ({
    ...existing,
    callSign: `Ship ${i}`,
    model: "Other",
  }));
  const add = (model: string, n: number) =>
    importer.appendHangarImport(ships, preview, new Map([[model, n]]));
  for (const n of [0, -1, 0.5, 3, NaN])
    expect(() => add("RSI Galaxy", n)).toThrow(/selection/);
  expect(() => add("RSI Polaris", 1)).toThrow(/selection/);
  expect(() => add("RSI Galaxy", 2)).toThrow(/200/);
  expect(add("RSI Galaxy", 1)).toHaveLength(200);
  expect(ships).toHaveLength(199);
  expect(() =>
    importer.appendHangarImport(
      [existing],
      preview,
      new Map([["RSI Galaxy", 2]]),
    ),
  ).toThrow(/selection/);
});
it("offers a local import from the actual empty My hangar without replacing manual entry", () => {
  vi.stubGlobal("localStorage", { getItem: () => null });
  const markup = renderToStaticMarkup(
    createElement(Hangar, { owner: "@rook:test", close: vi.fn() }),
  );
  expect(markup).toContain(">Add ship</button>");
  expect(markup).toContain(">Import from HangarXPLOR</button>");
  expect(markup).not.toContain("not account sync or file import");
});
it("walks through getting each export and choosing it locally before any save", async () => {
  const { HangarImport } = await import("@/renderer/components/HangarImport");
  const save = vi.fn();
  const markup = renderToStaticMarkup(
    createElement(HangarImport, { ships: [], cancel: vi.fn(), save }),
  );
  for (const text of [
    "robertsspaceindustries.com/account/pledges",
    "Download JSON",
    "Download CSV",
    "shiplist.json",
    "shiplist.csv",
    'type="file"',
    'accept=".json,.csv"',
    "2 MiB",
    "5,000",
    "No upload",
  ]) {
    expect(markup).toContain(text);
  }
  expect(save).not.toHaveBeenCalled();
});
it("previews counts, skips existing hulls and warns when there is no space", async () => {
  const { HangarImportReview } =
    await import("@/renderer/components/HangarImport");
  const preview = await importer.readHangarImport(
    jsonFile([
      galaxy,
      galaxy,
      { ...galaxy, name: "Unknown", ship_code: "RSI_Unknown" },
    ]),
  );
  const render = (ships: (typeof existing)[]) =>
    renderToStaticMarkup(
      createElement(HangarImportReview, {
        ships,
        preview,
        cancel: vi.fn(),
        save: vi.fn(),
        reset: vi.fn(),
      }),
    );
  const markup = render([existing]);
  for (const text of [
    "2 recognized",
    "1 unknown",
    "RSI Galaxy",
    "2 in file",
    "1 saved",
    "Import 1 ship",
  ]) {
    expect(markup).toContain(text);
  }
  expect(markup).not.toMatch(/private|Polaris|Unknown</i);
  const full = render(
    Array.from({ length: 200 }, (_, i) => ({
      ...existing,
      model: "Other",
      callSign: `Ship ${i}`,
    })),
  );
  expect(full).toContain("0 free");
  expect(full).toMatch(/<button[^>]*disabled[^>]*>Import 2 ships/);
  preview.unknown = Array.from({ length: 25 }, (_, i) => i + 3);
  expect(render([])).toContain("25, 26, 27");
});
it("never treats an exact manufacturer or a search fragment as a ship", async () => {
  const result = await importer.readHangarImport(
    jsonFile(
      ["RSI", "Roberts Space Industries", "GAL"].map((name) => ({
        ...galaxy,
        name,
        ship_code: `RSI_${name}`,
      })),
    ),
  );
  expect(result.unknown).toEqual([1, 2, 3]);
});
it("keeps unidentified exports with no manufacturer in the skipped rows, not the saved fleet", async () => {
  const unknown = {
    entity_type: "ship",
    name: "Unknown",
    ship_code: "_Unknown",
    manufacturer_name: "",
    unidentified: "Upstream diagnostic",
    lookup: "unknown",
  };
  const json = await importer.readHangarImport(jsonFile([unknown, galaxy]));
  expect(json.unknown).toEqual([1]);
  expect(json.recognized).toEqual(["RSI Galaxy"]);
  const file = csv(
    `${header}\n${csvHull}\n"","undefined",false,false,42,"Pack","$0","Today"`,
  );
  expect((await importer.readHangarImport(file)).unknown).toEqual([2]);
});
