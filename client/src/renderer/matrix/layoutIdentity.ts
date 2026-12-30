// Mirror hail_roles.folded (NFKC, strip, full default case folding).
// Fold one code point at a time to avoid contextual Greek final sigma.
// Default folding preserves dotless i, expands capital sharp s and uses
// uppercase for Cherokee. Don't locale-match or drop diacritics for ACLs.
export function layoutIdentity(name: string) {
  return Array.from(name.normalize("NFKC").trim(), (ch) => {
    if (ch === "ı") return ch;
    if (ch === "ẞ") return "ss";
    if (/\p{Script=Cherokee}/u.test(ch)) return ch.toUpperCase();
    return ch.toUpperCase().toLowerCase();
  }).join("");
}
