const maxBytes = 1024 * 1024;
// Never accept arbitrary URLs, request headers, tokens or redirects from the renderer.
export async function readDiscordTemplate(code: unknown) {
  if (
    typeof code !== "string" ||
    code.length === 43 ||
    /^HF2-/i.test(code) ||
    !/^[A-Za-z0-9_-]{2,96}$/.test(code)
  )
    throw Error("Use a Discord server template code, not an invitation.");
  const res = await fetch(
    "https://discord.com/api/v10/guilds/templates/" + code,
    {
      credentials: "omit",
      redirect: "error",
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(12000),
    },
  ).catch(() => null);
  if (!res?.ok || !res.body)
    throw Error(
      "Could not fetch the template. Check its code or import template JSON.",
    );
  const reader = res.body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let text = "",
    length = 0;
  try {
    while (true) {
      const part = await reader.read();
      if (part.done) break;
      length += part.value.length;
      if (length > maxBytes) {
        await reader.cancel().catch(() => {});
        break;
      }
      text += decoder.decode(part.value, { stream: true });
    }
    if (length <= maxBytes) return text + decoder.decode();
  } catch {
    throw Error("Could not read the complete template.");
  } finally {
    reader.releaseLock();
  }
  throw Error("Template too large. Maximum size: 1 MiB.");
}
