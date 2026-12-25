import type { WorkbenchExtension } from "../sdk";
import { store } from "../../store";
import { createDockerPane } from "./docker_pane";

/** Off by default. Nothing runs before its pane is opened. */
export const dockerExtension: WorkbenchExtension = {
  id: "docker",
  name: "Docker",
  description: "Lists the containers of the Space's machine: shell, logs, start, stop, restart. Open it from Ctrl+P.",
  version: "1.0.0",
  defaultEnabled: false,
  activate(ctx) {
    ctx.registerPane({
      type: "docker",
      label: "Docker",
      mount: (el, pane, paneCtx) => createDockerPane(el, pane, paneCtx, ctx),
    });
    ctx.registerCommand("containers", "Docker: Containers", "box", () => {
      const { machine } = store.activeSpace();
      ctx.openPane("docker", machine ? `Docker · ${machine}` : "Docker", { machine }, { asTab: true, dedupeKey: `docker:${machine ?? ""}` });
    });
  },
};
