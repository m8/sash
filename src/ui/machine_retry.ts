import type { HcMachine, HcMachineReconnectResult } from "../api";

/** Minimum time between two automatic probes of one offline machine. */
export const RETRY_GAP_MS = 10_000;

const isOnline = (m: HcMachine) => m.state === "connected" || m.state === "online";
const isOffline = (m: HcMachine) => m.state === "unreachable" || m.state === "needs_login";

/**
 * Decides which offline machines to probe again. A machine that does not answer is retried, because
 * the network (Tailscale) may come back later. A machine that needs the user is not: every new
 * probe would ask for another login.
 */
export class MachineRetry {
  private offline = new Map<string, { nextAt: number; needsUser: boolean }>();

  /** Machines to probe now. Each returned machine waits RETRY_GAP_MS before it is due again. */
  due(machines: HcMachine[], now: number): string[] {
    const names = new Set(machines.map((m) => m.name));
    for (const name of this.offline.keys()) if (!names.has(name)) this.offline.delete(name);
    const out: string[] = [];
    for (const m of machines) {
      if (isOnline(m)) this.offline.delete(m.name);
      if (!isOffline(m)) continue;
      const e = this.offline.get(m.name);
      if (e && (e.needsUser || now < e.nextAt)) continue;
      this.offline.set(m.name, { nextAt: now + RETRY_GAP_MS, needsUser: false });
      out.push(m.name);
    }
    return out;
  }

  /** Records a probe result. */
  result(machine: string, res: HcMachineReconnectResult): void {
    const e = this.offline.get(machine);
    if (!e) return;
    const refused = /permission denied|host key verification failed/i.test(res.detail ?? "");
    if (res.status === "auth_required" || refused) e.needsUser = true;
  }

  /** The machine is reachable again, or the user logged in. */
  clear(machine: string): void {
    this.offline.delete(machine);
  }

  /** True while at least one machine waits for another automatic probe. */
  waiting(): boolean {
    return [...this.offline.values()].some((e) => !e.needsUser);
  }
}
