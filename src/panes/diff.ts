import { fitDiff } from "./diff_layout";
import { monaco } from "./monaco_slim";
import { smoothDragSelect } from "./drag_select";
import { coalesceWheel } from "./wheel_coalesce";
import { api } from "../api";
import { ensureMonaco, langForPath } from "./editor";
import { subscribeLanguages } from "./languages";
import { registerPane, type PaneContext, type PaneInstance, type PluginPaneInput } from "./registry";
import { uiIcon } from "../ui/icons";
import { guardUnsaved } from "../ui/unsaved_guard";
import { isMissingFile, onSaveKey, saveChecked } from "./file_save";
import { syncWithDisk, updateModelText } from "./disk_sync";
import { trackDoc } from "./unsaved";
import { settings } from "../settings";
import { h } from "../ui/dom";

// VS Code-style Monaco DiffEditor:
// - Working-copy diff (rev empty): parent rev vs editable working file (Ctrl+S saves directly).
// - Commit diff (rev set): parent rev vs rev (read-only).
// Includes Side-by-Side / Inline toggle and Prev/Next Change jump buttons.
export function registerDiffPane() {
  ensureMonaco();

  registerPane({
    type: "diff",
    label: "Diff",
    mount(container: HTMLElement, pane: PluginPaneInput, _ctx: PaneContext): PaneInstance {
      const cwd = String(pane.props.cwd ?? "");
      const relPath = String(pane.props.relPath ?? "");
      const fullPath = String(pane.props.path ?? `${cwd.replace(/\/+$/, "")}/${relPath}`);
      const machine = (pane.props.machine as string | null) ?? null;
      const rev = String(pane.props.rev ?? "");
      const isJj = Boolean(pane.props.isJj);
      const isCommitDiff = rev.length > 0;

      const wrap = h("div", "editor-pane");

      const bar = h("div", "editor-toolbar");

      const status = h("span", "editor-status");
      status.textContent = isCommitDiff
        ? `${relPath} (${rev.slice(0, 8)})`
        : `${relPath} (Working Tree)`;

      const spacer = document.createElement("div");
      spacer.style.flex = "1";

      const prevBtn = h("button", "icon-btn pane-act", { innerHTML: uiIcon("arrowUp", 13), title: "Previous change" });

      const nextBtn = h("button", "icon-btn pane-act", { innerHTML: uiIcon("arrowDown", 13), title: "Next change" });

      let sideBySide = true;
      const modeBtn = h("button", "icon-btn", {
        textContent: "Side-by-Side",
        title: "Toggle Side-by-Side / Inline diff",
      });

      const saveBtn = h("button", "icon-btn", { textContent: "Saved", disabled: true });
      if (isCommitDiff) saveBtn.style.display = "none";

      const reloadBtn = h("button", "icon-btn pane-act", { innerHTML: uiIcon("refresh", 13), title: "Reload diff" });

      bar.append(status, spacer, prevBtn, nextBtn, modeBtn, saveBtn, reloadBtn);

      const host = h("div", "editor-host");

      wrap.append(bar, host);
      container.appendChild(wrap);

      const lang = langForPath(fullPath);
      const origModel = monaco.editor.createModel("", lang);
      const modModel = monaco.editor.createModel("", lang);

      const s0 = settings.value;
      const diffEditor = monaco.editor.createDiffEditor(host, {
        theme: "workbench",
        fontFamily: s0.monoFont,
        fontSize: s0.fontSize,
        fontWeight: s0.fontWeight,
        fontLigatures: s0.fontLigatures,
        lineHeight: 20,
        renderSideBySide: true,
        automaticLayout: false,
        minimap: { enabled: false },
        smoothScrolling: false, // as in the editor
        dragAndDrop: false, // Sash does not load Monaco's drag and drop: a drag inside a selection would do nothing
        scrollBeyondLastLine: false,
        readOnly: true, // the working copy becomes editable once it is loaded
        originalEditable: false,
      });
      diffEditor.setModel({ original: origModel, modified: modModel });

      const stopMouse = [diffEditor.getOriginalEditor(), diffEditor.getModifiedEditor()].flatMap((e) => [coalesceWheel(e), smoothDragSelect(e)]);
      const unsubSettings = settings.subscribe((s) => {
        diffEditor.updateOptions({
          fontFamily: s.monoFont,
          fontSize: s.fontSize,
          fontWeight: s.fontWeight,
          fontLigatures: s.fontLigatures,
        });
      });

      let savedText = "";
      /** Exact file content at load or save time (Monaco may unify line endings in savedText). */
      let diskText = "";
      /** True while a load sets the text, which must not count as an edit (an edit pins a preview tab). */
      let filling = false;
      let dirty = false;
      let saving = false;
      /** True when the last load worked and nothing is loading now. */
      let ready = false;
      let disposed = false;

      const jumpChange = (delta: 1 | -1) => {
        const changes = diffEditor.getLineChanges();
        if (!changes || changes.length === 0) return;
        const modEd = diffEditor.getModifiedEditor();
        const curLine = modEd.getPosition()?.lineNumber ?? 1;
        const starts = changes.map((c) => Math.max(1, c.modifiedStartLineNumber));
        let target: number;
        if (delta > 0) {
          target = starts.find((l) => l > curLine) ?? starts[0];
        } else {
          const prev = [...starts].reverse().find((l) => l < curLine);
          target = prev ?? starts[starts.length - 1];
        }
        modEd.revealLineInCenter(target);
        modEd.setPosition({ lineNumber: target, column: 1 });
        modEd.focus();
      };

      prevBtn.onclick = () => jumpChange(-1);
      nextBtn.onclick = () => jumpChange(1);
      modeBtn.onclick = () => {
        sideBySide = !sideBySide;
        diffEditor.updateOptions({ renderSideBySide: sideBySide });
        modeBtn.textContent = sideBySide ? "Side-by-Side" : "Inline";
      };

      const updateDirty = () => {
        if (isCommitDiff || filling) return;
        dirty = modModel.getValue() !== savedText;
        if (dirty) _ctx.pinSelf?.();
        saveBtn.disabled = !dirty || saving;
        saveBtn.textContent = saving ? "Saving…" : dirty ? "Save ●" : "Saved";
      };

      const showPath = () => {
        status.textContent = isCommitDiff
          ? `${rev.slice(0, 8)} · ${relPath}`
          : machine
            ? `${machine}:${relPath}`
            : relPath;
        status.style.color = "";
      };

      const loadDiff = async () => {
        ready = false;
        showPath();
        try {
          let orig = "";
          let cur = "";
          let deleted = false;
          // A failed read is an error, never an empty side: that would show a false full add or delete.
          if (isCommitDiff) {
            const parentRev = isJj ? `${rev}-` : `${rev}^`;
            [orig, cur] = await Promise.all([
              api.repoFileAt(cwd, parentRev, relPath, machine),
              api.repoFileAt(cwd, rev, relPath, machine),
            ]);
          } else {
            [orig, cur] = await Promise.all([
              api.repoOriginalFile(cwd, relPath, machine),
              api.fileReadText(fullPath, machine).catch((err) => {
                if (!isMissingFile(err)) throw err;
                deleted = true;
                return "";
              }),
            ]);
          }
          if (disposed) return;
          origModel.setValue(orig);
          diskText = cur;
          filling = true;
          modModel.setValue(cur);
          filling = false;
          savedText = modModel.getValue();
          if (!isCommitDiff) diffEditor.getModifiedEditor().updateOptions({ readOnly: deleted });
          ready = true;
          updateDirty();
          requestAnimationFrame(() => {
            if (disposed) return;
            const changes = diffEditor.getLineChanges();
            if (changes && changes.length > 0) {
              const first = Math.max(1, changes[0].modifiedStartLineNumber);
              diffEditor.getModifiedEditor().revealLineInCenter(first);
            }
          });
        } catch (err) {
          if (!disposed) {
            status.textContent = `Diff error: ${String(err)}`;
            status.style.color = "var(--red)";
            if (!isCommitDiff) {
              diffEditor.getModifiedEditor().updateOptions({ readOnly: true });
              saveBtn.disabled = true;
            }
          }
        }
      };

      const disk = isCommitDiff
        ? null
        : syncWithDisk({
            path: fullPath,
            machine,
            base: () => (ready && !saving ? diskText : null),
            isDirty: () => dirty,
            apply: (text) => {
              filling = true;
              updateModelText(modModel, text);
              filling = false;
              diskText = text;
              savedText = modModel.getValue();
              diffEditor.getModifiedEditor().updateOptions({ readOnly: false });
              updateDirty();
            },
            conflict: (on) => {
              if (!on) return showPath();
              status.textContent = "Changed on disk. Your unsaved text is kept; saving will ask first.";
              status.style.color = "var(--yellow)";
            },
          });

      const save = async (): Promise<boolean> => {
        if (isCommitDiff || !dirty) return true;
        if (saving || disposed) return false;
        saving = true;
        updateDirty();
        try {
          const text = modModel.getValue();
          if (!(await saveChecked(fullPath, machine, diskText, text))) return false;
          if (disposed) return true;
          savedText = text;
          diskText = text;
          status.textContent = `Saved ${relPath}`;
          status.style.color = "var(--green)";
          return true;
        } catch (err) {
          if (!disposed) {
            status.textContent = `Save failed: ${String(err)}`;
            status.style.color = "var(--red)";
          }
          return false;
        } finally {
          saving = false;
          if (!disposed) updateDirty();
        }
      };

      const unsubLangs = subscribeLanguages(() => {
        if (disposed) return;
        const nextLang = langForPath(fullPath);
        if (origModel.getLanguageId() !== nextLang) {
          monaco.editor.setModelLanguage(origModel, nextLang);
        }
        if (modModel.getLanguageId() !== nextLang) {
          monaco.editor.setModelLanguage(modModel, nextLang);
        }
      });

      const sub = modModel.onDidChangeContent(updateDirty);
      const removeSaveKey = isCommitDiff ? () => {} : onSaveKey(wrap, () => void save());
      saveBtn.onclick = () => void save();
      reloadBtn.onclick = () => void guardUnsaved([pane.id], () => void loadDiff());
      const untrack = trackDoc(pane.id, { title: relPath, isDirty: () => dirty, save });

      let layoutTimer: number | null = null;
      const ro = new ResizeObserver(() => {
        if (disposed || document.body.classList.contains("is-resizing")) return;
        if (layoutTimer) window.clearTimeout(layoutTimer);
        layoutTimer = window.setTimeout(() => {
          if (!disposed && !document.body.classList.contains("is-resizing")) fitDiff(diffEditor, host);
        }, 40);
      });
      ro.observe(host);

      loadDiff();

      return {
        focus: () => diffEditor.getModifiedEditor().focus(),
        resize: () => fitDiff(diffEditor, host),
        setVisible: (v) => disk?.setVisible(v),
        dispose: () => {
          disposed = true;
          disk?.dispose();
          untrack();
          removeSaveKey();
          unsubSettings();
          for (const stop of stopMouse) stop();
          unsubLangs();
          if (layoutTimer) window.clearTimeout(layoutTimer);
          ro.disconnect();
          sub.dispose();
          diffEditor.dispose();
          origModel.dispose();
          modModel.dispose();
        },
      };
    },
  });
}
