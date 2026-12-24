export type RadioFrame = {
  status:
    "MIC OFF" | "MUTED" | "READY" | `${"KEYING" | "TX"} ${"CREW" | "ORDERS"}`;
  crew: string;
  // null: not connected; false: commander's transmit-only orders route.
  orders: string | null | false;
};
export const corners = [
  "Top right",
  "Top left",
  "Bottom right",
  "Bottom left",
] as const;
export type Corner = (typeof corners)[number];
export const width = 320,
  height = 102;
export type HudCommand =
  | { id: string; action: "close" }
  | {
      id: string;
      action: "open" | "update";
      frame: RadioFrame;
      corner: Corner;
    };
const statuses = [
  "MIC OFF",
  "MUTED",
  "READY",
  "KEYING CREW",
  "KEYING ORDERS",
  "TX CREW",
  "TX ORDERS",
];
export function validFrame(input: unknown): input is RadioFrame {
  if (!input || typeof input !== "object" || Object.keys(input).length !== 3)
    return false;
  const { status, crew, orders } = input as RadioFrame;
  const label = (v: unknown) =>
    typeof v === "string" && /^[a-zA-Z0-9._=+\-]{0,16}(?: \+\d{1,3})?$/.test(v);
  return (
    statuses.includes(status) &&
    label(crew) &&
    (orders === null || orders === false || label(orders))
  );
}

// Identical, script-free image for the desktop surface and station preview.
export function hudSvg(frame: RadioFrame) {
  if (!validFrame(frame)) throw Error("Invalid radio display");
  const { status, crew, orders } = frame;
  const tx = status.startsWith("TX ");
  const accent = tx
    ? "#63ffc2"
    : status === "READY"
      ? "#b4dbe5"
      : status.startsWith("KEYING")
        ? "#ffd778"
        : "#ffb277";
  function row(net: string, label: string | null | false, y: number) {
    const sending = status === `TX ${net}`;
    const color = label ? "#79e4ff" : sending ? accent : "#93a8b4";
    const value =
      label ||
      (sending
        ? "On air"
        : label === null
          ? "Off"
          : label === false
            ? "Transmit only"
            : "Listening");
    return `<rect x="16" y="${y - 12}" width="29" height="17" rx="3" fill="${color}" fill-opacity="${label || sending ? 0.2 : 0.07}"/>
   <text x="23" y="${y + 1}" fill="${color}" font-size="11" font-weight="bold">${label ? "RX" : sending ? "TX" : "--"}</text>
   <text x="55" y="${y + 1}" font-size="13" fill="${color}" font-weight="bold">${net}</text>
   <text x="120" y="${y + 1}" font-size="14" fill="${label ? "#f5fcff" : color}">${value}</text>`;
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
 <rect x="1" y="1" width="318" height="100" rx="9" fill="#0a121a" fill-opacity="0.94" stroke="#456071"/>
 <path d="M2 13V34" stroke="${accent}" stroke-width="4"/>
 <g font-family="monospace">
 <path d="M18 20v5m5-10v15m5-19v23m5-18v13m5-10v6" stroke="${accent}" stroke-width="2"/>
 <text x="54" y="27" font-size="13" fill="#d9e8f0" font-weight="bold" letter-spacing="1.6">HAILFREQ</text>
 <text x="303" y="28" text-anchor="end" font-size="17" font-weight="bold" fill="${accent}">${status}</text>
 <path d="M16 42H304" stroke="#354b59"/>
 ${row("CREW", crew, 62)}${row("ORDERS", orders, 86)}</g></svg>`;
}
