// A sandbox is a Docker container that sees one folder. hc reaches it as a machine, so its shells,
// agents, files and git need no special code. Only making and removing it does.
import type { HcMachine } from "./api";
import { store } from "./store";

/** The container behind a machine, or null for a normal machine. A renamed machine keeps its container. */
export function sandboxContainer(m: Pick<HcMachine, "target"> | undefined): string | null {
  return /^docker exec -i (box-[a-z0-9-]+) sh -c$/.exec(m?.target ?? "")?.[1] ?? null;
}

export function sandboxOf(machine: string | null): string | null {
  return machine ? sandboxContainer(store.state.machines.find((m) => m.name === machine)) : null;
}

/** The container that goes away with this Space: its sandbox, when no other Space uses it. */
export function sandboxRemovedWith(space: { id: string; machine: string | null }): string | null {
  if (store.state.spaces.some((s) => s.id !== space.id && s.machine === space.machine)) return null;
  return sandboxOf(space.machine);
}

export const SANDBOX_REMOVE_DETAIL =
  "Programs in the container stop, and the container is deleted. Your folder stays on your disk.";
