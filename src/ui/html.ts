// Strict HTML & CSS-value escaping helpers for safe DOM rendering.

const HTML_ESC: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

export function escapeHtml(val: unknown): string {
  return String(val ?? "").replace(/[&<>"']/g, (ch) => HTML_ESC[ch] ?? ch);
}
