import { openQuietModal, quietViews, setQuietOn } from "../../ui/quiet_tabs";
import type { WorkbenchExtension } from "../sdk";

export function quietExtension(host: Parameters<typeof openQuietModal>[0]): WorkbenchExtension {
  return {
    id: "quiet",
    name: "Quiet tabs",
    description: "Shows the age of tabs that you have not looked at for 2 hours and where nothing runs, and lists them to close.",
    version: "1.0.0",
    defaultEnabled: true,
    activate(ctx) {
      setQuietOn(true);
      ctx.registerCommand("list", "View: Quiet Tabs", "timer", () => {
        if (quietViews().length > 0) openQuietModal(host);
        else ctx.toast("No quiet tabs now");
      }, () => quietViews().length);
      return () => setQuietOn(false);
    },
  };
}
