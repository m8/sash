import { store } from "../../store";
import type { WorkbenchExtension } from "../sdk";
import { createMemorySync, type MemoryRoot } from "./memory_sync";

export interface MemoryHost {
  /** The folder of the shared notes, and the machine it is on. */
  root: () => MemoryRoot;
  /** Opens the folder as a Space, at its index. */
  onOpen: () => void;
}

/**
 * Opens and syncs a folder of notes that agents share through git.
 * Off by default: it needs such a folder with an `agent-mem` script (`memoryDir` in settings.json, default ~/.config/agents).
 */
export function memoryExtension(host: MemoryHost): WorkbenchExtension {
  return {
    id: "memory",
    name: "Agent memory",
    description: "Opens a notes folder that your agents share through git, and syncs it on all connected machines.",
    version: "1.0.0",
    defaultEnabled: false,
    activate(ctx) {
      const memory = createMemorySync({
        root: host.root,
        peers: () => store.state.machines.filter((m) => m.state === "connected").map((m) => m.name),
        onChange: () => ctx.refreshCommands(),
      });
      ctx.registerCommand("open", "Memory: Open Notes", "memory", host.onOpen);
      ctx.registerCommand(
        "sync",
        "Memory: Sync",
        "refresh",
        () =>
          void memory.sync().then(() => {
            const { ok, text, reason } = memory.last();
            ctx.toast(`Memory: ${text}${reason ? `: ${reason}` : ""}`, ok ? "info" : "error");
          }),
        memory.problem,
      );
      return memory.dispose;
    },
  };
}
