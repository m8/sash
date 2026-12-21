import type { WorkbenchExtension } from "../sdk";
import { registerLazyPane, unregisterPane } from "../../panes/registry";

/** The PDF viewer. PDF.js is loaded when the first PDF is opened. */
export const pdfExtension: WorkbenchExtension = {
  id: "pdf",
  name: "PDF viewer",
  description: "Shows PDF files in a tab, with text search.",
  version: "1.0.0",
  defaultEnabled: true,
  activate() {
    let on = true;
    registerLazyPane("pdf", "PDF Viewer", async () => {
      const m = await import("./pdf_viewer");
      if (on) m.registerPdfPane(); // switched off while the viewer was loading: stay off
    });
    return () => {
      on = false;
      unregisterPane("pdf");
    };
  },
};
