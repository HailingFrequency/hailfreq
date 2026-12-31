import { themeIssue, validTheme, type ThemeSpec } from "./theme";

const maxBytes = 4096;
const sizeError = "Choose a .hftheme file up to 4 KiB.";

export async function readTheme(file: File): Promise<ThemeSpec> {
  if (!/\.hftheme$/i.test(file.name) || !file.size || file.size > maxBytes) throw new Error(sizeError);
  let source: string;
  let input: unknown;
  try {
    source = new TextDecoder("utf-8", { fatal: true }).decode(await file.arrayBuffer());
    input = JSON.parse(source);
  } catch {
    throw new Error("Could not read this file. Choose a UTF-8 JSON theme.");
  }
  if (!validTheme(input)) throw new Error(themeIssue(input));
  // JSON.parse keeps only the last occurrence. No valid v1 string contains a
  // colon, so an extra separator after validation means a shadowed field.
  const fields = Object.keys(input).length + Object.keys(input.colors).length;
  if (source.split(":").length !== fields + 1) throw new Error("Remove duplicate theme fields.");
  return input;
}

export function themeBlob(theme: ThemeSpec) {
  const issue = themeIssue(theme);
  if (issue) throw new Error(issue);
  const blob = new Blob([JSON.stringify(theme, null, 2) + "\n"], { type: "application/json" });
  if (blob.size > maxBytes) throw new Error(sizeError);
  return blob;
}
