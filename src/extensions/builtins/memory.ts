import { store } from "../../store";
import type { WorkbenchExtension } from "../sdk";
import type { MemoryRoot } from "./memory_model";
import { createMemorySection } from "./memory_section";

export interface MemoryHost {
  /** The folder of the shared notes, and the machine it is on. */
  root: () => MemoryRoot;
  /** Opens the folder as a Space, at today's log. */
  onOpen: () => void;
}

/**
 * A sidebar row for a folder of notes that agents share through git: new entries, last sync, a sync button.
 * Off by default: it needs such a folder with an `agent-mem` script (`memoryDir` in settings.json, default ~/.config/agents).
 */
export function memoryExtension(host: MemoryHost): WorkbenchExtension {
  return {
    id: "memory",
    name: "Agent memory",
    description: "A sidebar row for a notes folder that your agents share through git.",
    version: "1.0.0",
    defaultEnabled: false,
    activate(ctx) {
      ctx.registerSidebarSection({
        id: "memory",
        create: () =>
          createMemorySection({
            root: host.root,
            peers: () => store.state.machines.filter((m) => m.state === "connected").map((m) => m.name),
            onOpenSpace: host.onOpen,
          }),
      });
    },
  };
}
