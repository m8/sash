/** An error for the user: the reason first, without hc's JSON around it. */
export function errorText(err: unknown): string {
  const text = err instanceof Error ? err.message : String(err);
  const at = text.indexOf('{"error"');
  if (at >= 0) {
    try {
      const e = JSON.parse(text.slice(at)).error;
      const message = typeof e === "string" ? e : e?.message;
      if (message) return `${text.slice(0, at)}${message}`;
    } catch {
      // cut off, or more text behind it: show it as it is
    }
  }
  return text;
}

/** Why a file could not be read or written, short enough for the line above the text. */
export function fileErrorText(err: unknown): string {
  const text = errorText(err);
  if (/permission denied|os error 13\b/i.test(text)) return "No permission for this file";
  if (/valid utf-?8|not utf-?8/i.test(text)) return "Not a UTF-8 text file";
  if (/\(os error 2\)|\bno file \//.test(text)) return "This file does not exist";
  // Rust puts the path first, and the end with the reason is cut off.
  return text.replace(/^\/[^:]*: /, "");
}
