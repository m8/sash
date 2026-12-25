import { openQuietModal, quietCount, setQuietOn } from "../../ui/quiet_tabs";
import type { WorkbenchExtension } from "../sdk";

export function quietExtension(host: Parameters<typeof openQuietModal>[0]): WorkbenchExtension {
  return {
    id: "quiet",
    name: "Quiet tabs",
    description: "Lists the tabs and Spaces that you have not looked at for 2 hours and where nothing runs, to close or archive them.",
    version: "1.0.0",
    defaultEnabled: true,
    activate(ctx) {
      setQuietOn(true);
      ctx.registerCommand("list", "View: Quiet Tabs and Spaces", "timer", () => {
        if (quietCount() > 0) openQuietModal(host);
        else ctx.toast("No quiet tabs or Spaces now");
      }, quietCount);
      return () => setQuietOn(false);
    },
  };
}
