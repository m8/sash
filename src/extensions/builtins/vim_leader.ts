// The Space-leader keys of the user's Neovim setup, for Sash's Vim mode. Each key runs a command that
// Sash already has (a palette command, or one of the few ids main.ts adds for an editor).

/** Keys typed after Space -> [command id, argument]. */
export const LEADER_KEYS: Record<string, [string, string?]> = {
  " ": ["quickopen"],
  p: ["quickopen"],
  ff: ["quickopen"],
  fo: ["quickopen"], // recent files are the first rows
  ",": ["quickopen"], // open tabs are the first rows
  "/": ["quickopen", "#"],
  fg: ["quickopen", "#"],
  e: ["exp.files"],
  bd: ["doc.close"],
  gs: ["exp.vcs"],
  gl: ["exp.vcs"],
  gg: ["exp.vcs"],
  gd: ["doc.diff"],
  gp: ["editor", "sash.commitPushLines"], // the change under the cursor or the selection
  gc: ["editor", "sash.commitLines"],
  "?": ["help.shortcuts"],
};

/** Single keys in normal mode, as in the Neovim setup. */
export const PLAIN_KEYS: Record<string, [string, string?]> = {
  H: ["doc.prev"],
  L: ["doc.next"],
};

export interface LeaderHost {
  mode: () => string;
  /** Vim waits for nothing: no operator, no half-typed command. */
  idle: () => boolean;
  run: (id: string, arg?: string) => void;
}

/** Reads keys before Vim does. Returns true when the key belongs to a leader command. */
export function createLeaderKeys(host: LeaderHost): (e: KeyboardEvent) => boolean {
  let seq: string | null = null;
  return (e) => {
    if (e.key === "Shift") return false;
    if (e.ctrlKey || e.altKey || e.metaKey || e.key.length !== 1) {
      const was = seq;
      seq = null;
      return was !== null && e.key === "Escape";
    }
    if (seq === null) {
      // Space also starts a command in visual mode, for the commands that use the selection.
      if (host.mode() === "insert" || !host.idle()) return false;
      const plain = host.mode() === "normal" && PLAIN_KEYS[e.key];
      if (plain) {
        host.run(plain[0], plain[1]);
        return true;
      }
      if (e.key !== " ") return false;
      seq = "";
      return true;
    }
    const next = seq + e.key;
    const hit = LEADER_KEYS[next];
    seq = !hit && Object.keys(LEADER_KEYS).some((k) => k.startsWith(next)) ? next : null;
    if (hit) host.run(hit[0], hit[1]);
    return true;
  };
}
