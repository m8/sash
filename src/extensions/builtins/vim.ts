import type { EditorHandle } from "../../panes/editor_addons";
import type { WorkbenchExtension } from "../sdk";
import { createLeaderKeys } from "./vim_leader";
import { createSurroundKeys } from "./vim_surround";

/** The parts of monaco-vim's untyped Vim object that Sash uses. */
interface VimApi {
  defineEx: (name: string, short: string, fn: (cm: { editor: unknown }) => void) => void;
  unmap: (keys: string, ctx?: string) => void;
  defineAction: (name: string, fn: (cm: VimAdapter, args: { repeat?: number }) => void) => void;
  mapCommand: (keys: string, type: string, name: string, args: object, extra: object) => void;
  handleKey: (cm: VimAdapter, key: string) => void;
  exitVisualMode: (cm: VimAdapter) => void;
}

/** monaco-vim's editor wrapper, as far as Sash reads it. */
interface VimAdapter {
  editor: EditorHandle["editor"];
  state?: { vim?: { visualMode?: boolean; insertMode?: boolean; inputState?: { operator?: string | null; keyBuffer?: string | unknown[] } } };
  dispose: () => void;
}

const handles = new Map<unknown, EditorHandle>();
let ready = false;

function setUp(vim: VimApi) {
  if (ready) return;
  ready = true;
  const ex = (name: string, short: string, fn: (h: EditorHandle) => void) =>
    vim.defineEx(name, short, (cm) => {
      const h = handles.get(cm.editor);
      if (h) fn(h);
    });
  const saveAndClose = (h: EditorHandle) => void h.save().then((ok) => ok && h.close());
  ex("write", "w", (h) => void h.save());
  ex("quit", "q", (h) => h.close()); // asks first when there is unsaved text
  ex("wq", "wq", saveAndClose);
  ex("xit", "x", saveAndClose);
  // Ctrl+C keeps copying the selection; Esc and Ctrl+[ leave a mode.
  vim.unmap("<C-c>");
  vim.unmap("<C-c>", "insert");
  // gcc (with a count) and gc on a selection switch line comments, with Monaco's own comment command.
  vim.defineAction("sashComment", (cm, args) => {
    const ed = cm.editor;
    const pos = ed.getPosition();
    if (!cm.state?.vim?.visualMode && pos && (args.repeat ?? 1) > 1) {
      const last = Math.min(ed.getModel()?.getLineCount() ?? pos.lineNumber, pos.lineNumber + args.repeat! - 1);
      ed.setSelection({ startLineNumber: pos.lineNumber, startColumn: 1, endLineNumber: last, endColumn: 1 });
    }
    ed.trigger("vim", "editor.action.commentLine", null);
    if (cm.state?.vim?.visualMode) vim.exitVisualMode(cm);
    else if (pos) ed.setPosition(pos);
  });
  vim.mapCommand("gcc", "action", "sashComment", {}, { context: "normal", isEdit: true });
  vim.mapCommand("gc", "action", "sashComment", {}, { context: "visual", isEdit: true });
}

const modeOf = (cm: VimAdapter) =>
  cm.state?.vim?.insertMode ? "insert" : cm.state?.vim?.visualMode ? "visual" : "normal";

/** Space-leader keys, H and L (see vim_leader.ts). */
function leaderKeys(cm: VimAdapter, editor: { trigger: (source: string, id: string, payload: unknown) => void }) {
  return createLeaderKeys({
    mode: () => modeOf(cm),
    idle: () => {
      const st = cm.state?.vim?.inputState;
      return !st?.operator && !st?.keyBuffer?.length;
    },
    run: (id, arg) =>
      id === "editor" && arg
        ? editor.trigger("vim", arg, null) // an action of this editor
        : window.dispatchEvent(new CustomEvent("sash:command", { detail: { id, arg } })),
  });
}

/** ds, cs, ys and visual S: read before Vim sees the key (see vim_surround.ts). */
function surroundKeys(vim: VimApi, cm: VimAdapter) {
  const ed = cm.editor;
  const offset = (p: { lineNumber: number; column: number } | null) => (p ? (ed.getModel()?.getOffsetAt(p) ?? 0) : 0);
  return createSurroundKeys({
    mode: () => modeOf(cm),
    pendingOperator: () => cm.state?.vim?.inputState?.operator ?? null,
    escape: () => vim.handleKey(cm, "<Esc>"),
    text: () => ed.getModel()?.getValue() ?? "",
    cursor: () => offset(ed.getPosition()),
    selection: () => {
      const s = ed.getSelection();
      return s ? [offset(s.getStartPosition()), offset(s.getEndPosition())] : [0, 0];
    },
    apply: (edits, cursor) => {
      const model = ed.getModel();
      if (!model) return;
      const at = (o: number) => model.getPositionAt(o);
      ed.pushUndoStop();
      ed.executeEdits(
        "vim-surround",
        edits.map((e) => {
          const a = at(e.start);
          const b = at(e.end);
          return {
            range: { startLineNumber: a.lineNumber, startColumn: a.column, endLineNumber: b.lineNumber, endColumn: b.column },
            text: e.text,
            forceMoveMarkers: true,
          };
        }),
      );
      ed.pushUndoStop();
      ed.setPosition(at(cursor));
    },
  });
}

export const vimExtension: WorkbenchExtension = {
  id: "vim",
  name: "Vim mode",
  description: "Vim keys in the editor, with :w, :q, :wq, surround (ds, cs, ys), gc and Space-leader keys.",
  version: "1.0.0",
  defaultEnabled: false,
  activate(ctx) {
    ctx.registerEditorAddon((h) => {
      let disposed = false;
      let vim: VimAdapter | null = null;
      let onSurroundKey: ((e: KeyboardEvent) => boolean) | null = null;
      let onLeaderKey: ((e: KeyboardEvent) => boolean) | null = null;
      // Capture phase: Vim ignores a key that is already handled.
      const onKeyDown = (e: KeyboardEvent) => {
        if (onSurroundKey?.(e) || onLeaderKey?.(e)) {
          e.preventDefault();
          e.stopPropagation();
        }
      };
      h.el.addEventListener("keydown", onKeyDown, true);
      const bar = document.createElement("div");
      bar.className = "vim-status";
      h.el.appendChild(bar);
      handles.set(h.editor, h);
      // Loaded on first use, so it costs nothing while the extension is off.
      import("monaco-vim")
        .then(({ initVimMode, VimMode }) => {
          if (disposed) return;
          const api = (VimMode as unknown as { Vim: VimApi }).Vim;
          setUp(api);
          vim = initVimMode(h.editor, bar) as unknown as VimAdapter;
          onSurroundKey = surroundKeys(api, vim);
          onLeaderKey = leaderKeys(vim, h.editor);
        })
        .catch((err) => ctx.log.error(`Could not load Vim mode: ${String(err)}`));
      return () => {
        disposed = true;
        h.el.removeEventListener("keydown", onKeyDown, true);
        handles.delete(h.editor);
        vim?.dispose();
        bar.remove();
      };
    });
  },
};
