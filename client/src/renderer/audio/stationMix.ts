export type SpeakerMix = { level: number; muted: boolean };
export function defaultMix() {
  return {
    master: 100,
    crew: 100,
    orders: 100,
    crewPan: 0,
    ordersPan: 0,
    priority: true,
    reduction: 60,
    speakers: new Map<string, SpeakerMix>(),
  };
}
export type Mix = ReturnType<typeof defaultMix>;
export function speakerMix(mix: Mix, id: string) {
  return mix.speakers.get(id) ?? { level: 100, muted: false };
}
const key = (listener: string) => `hf.station.mix.v1:${listener}`;
export function saveMix(listener: string, mix: Mix) {
  try {
    localStorage.setItem(
      key(listener),
      JSON.stringify({ ...mix, speakers: [...mix.speakers] }),
    );
    return true;
  } catch {
    return false;
  }
}
export function clearMix(listener: string) {
  try {
    localStorage.removeItem(key(listener));
  } catch {
    /* storage unavailable */
  }
}
export function loadMix(listener: string): Mix {
  const mix = defaultMix();
  const percent = (n: unknown, fallback: number, min = 0) =>
    typeof n === "number" && Number.isFinite(n)
      ? Math.min(100, Math.max(min, Math.round(n)))
      : fallback;
  try {
    const raw = JSON.parse(localStorage.getItem(key(listener)) || "null");
    if (!raw) return mix;
    for (const k of [
      "master",
      "crew",
      "orders",
      "reduction",
      "crewPan",
      "ordersPan",
    ] as const)
      mix[k] = percent(raw[k], mix[k], k.endsWith("Pan") ? -100 : 0);
    if (typeof raw.priority === "boolean") mix.priority = raw.priority;
    if (Array.isArray(raw.speakers))
      for (const entry of raw.speakers) {
        if (!Array.isArray(entry)) continue;
        const [id, v] = entry;
        if (
          typeof id !== "string" ||
          !id.startsWith("@") ||
          !v ||
          typeof v !== "object"
        )
          continue;
        mix.speakers.set(id, {
          level: percent(v.level, 100),
          muted: v.muted === true,
        });
      }
  } catch {
    /* Private storage or corrupt preferences. */
  }
  return mix;
}
