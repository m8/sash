// A sandbox runs programs that may change one folder only (bubblewrap, `sandbox.rs`). hc reaches it as
// a machine, so its shells, agents, files and git need no special code. Only making and removing it does.
import type { HcMachine } from "./api";
import { store } from "./store";

/** The sandbox behind a machine, or null for a normal machine. A renamed machine keeps its sandbox. */
export function sandboxName(m: Pick<HcMachine, "target"> | undefined): string | null {
  return / --sandbox (box-[a-z0-9-]+) sh -c$/.exec(m?.target ?? "")?.[1] ?? null;
}

export function sandboxOf(machine: string | null): string | null {
  return machine ? sandboxName(store.state.machines.find((m) => m.name === machine)) : null;
}

/** The sandbox that goes away with this Space: its own, when no other Space uses it. */
export function sandboxRemovedWith(space: { id: string; machine: string | null }): string | null {
  if (store.state.spaces.some((s) => s.id !== space.id && s.machine === space.machine)) return null;
  return sandboxOf(space.machine);
}

export const SANDBOX_REMOVE_DETAIL =
  "Programs in the sandbox stop. Your folder stays on your disk.";
