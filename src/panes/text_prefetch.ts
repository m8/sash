import { api } from "../api";

// Starts reading a file when the user presses the mouse on it, so that the text is there (or on its
// way) when the editor is ready. Each result is used once and only for a short time.

const MAX_AGE_MS = 2000;
const reads = new Map<string, { at: number; text: Promise<string> }>();
const key = (path: string, machine: string | null) => `${machine ?? ""}\n${path}`;

export function prefetchText(path: string, machine: string | null) {
  const now = Date.now();
  for (const [k, r] of reads) if (now - r.at > MAX_AGE_MS) reads.delete(k);
  if (reads.has(key(path, machine))) return;
  const text = api.fileReadText(path, machine);
  text.catch(() => {}); // reported by whoever takes it
  reads.set(key(path, machine), { at: now, text });
}

export function takeText(path: string, machine: string | null): Promise<string> {
  const k = key(path, machine);
  const r = reads.get(k);
  reads.delete(k);
  return r && Date.now() - r.at <= MAX_AGE_MS ? r.text : api.fileReadText(path, machine);
}
