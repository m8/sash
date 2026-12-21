import type { WorkbenchExtension } from "../sdk";
import { createQuotaWidget } from "./quota_widget";

/** Off by default: it reads the login files of Claude Code and Codex to ask their servers for the usage numbers. */
export const quotaExtension: WorkbenchExtension = {
  id: "quota",
  name: "Quota display",
  description: "Shows the usage limits of Claude and Codex in the sidebar. Reads their login files.",
  version: "1.0.0",
  defaultEnabled: false,
  activate(ctx) {
    ctx.registerSidebarSection({ id: "quotas", create: (opts) => createQuotaWidget(opts) });
  },
};
