import { store } from "../../store";
import type { WorkbenchExtension } from "../sdk";

let on = false;

/** True while the extension is on. The machine reconnect code in `main.ts` asks this before it shows or opens a login link. */
export const tailscaleLoginOn = () => on;

export const tailscaleExtension: WorkbenchExtension = {
  id: "tailscale",
  name: "Tailscale login",
  description: "When a machine asks for a Tailscale SSH login, shows an Auth button and opens the login page.",
  version: "1.0.0",
  defaultEnabled: true,
  activate() {
    on = true;
    return () => {
      on = false;
      for (const machine of Object.keys(store.state.machineAuthUrls)) store.setMachineAuthUrl(machine, null);
    };
  },
};
