// New account drafts only. Unicode case folding could turn invalid input
// (such as the Kelvin sign) into a different, valid ASCII login.
export function requestName(typed: string, display: string) {
  const username = typed.replace(/[A-Z]/g, (letter) => letter.toLowerCase());
  let error = "";
  if (username.length < 2 || username.length > 32)
    error = "Use 2–32 characters for your username.";
  else if (!/^[a-z]/.test(username))
    error = "Start with a letter (A–Z or a–z).";
  else if (!/^[a-z][a-z0-9._-]{1,31}$/.test(username))
    error = "Use only A–Z, a–z, 0–9, dots, underscores or hyphens. No spaces.";
  return { username, display: display.trim() || typed, error };
}
