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
import { completionOptions, setCompletionFile } from "./completions";
import { autoSave, inTurn, keepBom, mixedLineEnds, isMissingFile, onSaveKey, saveChecked } from "./file_save";
import { syncWithDisk, updateModelText } from "./disk_sync";
import { markTab, trackDoc } from "./unsaved";
import { errorText, fileErrorText } from "../ui/error_text";
import { REPO_CHANGED, STAGED } from "../store";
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
      const isStaged = rev === STAGED;
      /** Read-only: a commit, or the staged content. */
      const isCommitDiff = rev.length > 0;

      const wrap = h("div", "editor-pane");

      const bar = h("div", "editor-toolbar");

      const status = h("span", "editor-status");
      status.textContent = isCommitDiff
        ? `${relPath} (${isStaged ? "staged" : rev.slice(0, 8)})`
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
        glyphMargin: false,
        renderMarginRevertIcon: false, // it needs the empty column
        lineNumbersMinChars: 3,
        smoothScrolling: false, // as in the editor
        dragAndDrop: false, // Sash does not load Monaco's drag and drop: a drag inside a selection would do nothing
        scrollBeyondLastLine: false,
        readOnly: true, // the working copy becomes editable once it is loaded
        originalEditable: false,
        ...completionOptions(lang),
      });
      if (!isCommitDiff) setCompletionFile(modModel, fullPath, machine);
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
      /** The file was deleted while it was open: the text here is the last copy. */
      let gone = false;
      let saving = false;
      /** True when the last load worked and nothing is loading now. */
      let ready = false;
      let loading = false;
      let loadFailed = false;
      let shown = true;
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
        const was = dirty;
        dirty = gone || modModel.getValue() !== savedText;
        if (dirty !== was) markTab(pane.id, dirty);
        if (dirty) _ctx.pinSelf?.();
        saveBtn.disabled = !dirty || saving;
        saveBtn.textContent = saving ? "Saving…" : dirty ? "Save ●" : "Saved";
      };

      const showPath = () => {
        status.textContent = isCommitDiff
          ? `${isStaged ? "Staged" : rev.slice(0, 8)} · ${relPath}`
          : machine
            ? `${machine}:${relPath}`
            : relPath;
        status.style.color = "";
      };

      const loadDiff = async () => {
        if (loading) return;
        ready = false;
        loading = true;
        // Text typed while it loads would be replaced by the answer.
        if (!isCommitDiff) diffEditor.getModifiedEditor().updateOptions({ readOnly: true });
        if (!loadFailed) showPath(); // a retry keeps the reason on the screen until it works
        try {
          let orig = "";
          let cur = "";
          let deleted = false;
          // A failed read is an error, never an empty side: that would show a false full add or delete.
          if (isCommitDiff) {
            const parentRev = isStaged ? "HEAD" : isJj ? `${rev}-` : `${rev}^`;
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
          gone = false;
          filling = true;
          modModel.setValue(cur);
          filling = false;
          savedText = modModel.getValue();
          if (!isCommitDiff) diffEditor.getModifiedEditor().updateOptions({ readOnly: deleted });
          ready = true;
          if (loadFailed) showPath();
          loadFailed = false;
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
            loadFailed = true;
            status.textContent = `No diff: ${fileErrorText(err)}`;
            status.title = errorText(err);
            status.style.color = "var(--red)";
            if (!isCommitDiff) {
              diffEditor.getModifiedEditor().updateOptions({ readOnly: true });
              saveBtn.disabled = true;
            }
          }
        } finally {
          loading = false;
        }
      };

      /** A commit changes the left side (and staging changes a staged diff) while the diff is open. */
      const refreshBase = async () => {
        if (disposed || !ready || !shown || (isCommitDiff && !isStaged)) return;
        try {
          const [orig, cur] = await Promise.all([
            isStaged ? api.repoFileAt(cwd, "HEAD", relPath, machine) : api.repoOriginalFile(cwd, relPath, machine),
            isStaged ? api.repoFileAt(cwd, STAGED, relPath, machine) : null,
          ]);
          if (disposed || !ready) return;
          updateModelText(origModel, orig);
          if (cur !== null) updateModelText(modModel, cur);
        } catch {
          // Offline: the next change or the next look at the tab tries again.
        }
      };
      const onRepoChanged = () => void refreshBase();
      window.addEventListener(REPO_CHANGED, onRepoChanged);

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
            missing: (on) => {
              if (on && !diskText) return; // it was not there from the start
              gone = on;
              updateDirty();
              if (!on) return showPath();
              status.textContent = "Deleted on disk. The text here is kept; Ctrl+S writes the file again.";
              status.style.color = "var(--yellow)";
            },
            retry: () => {
              if (machine && loadFailed && !loading) void loadDiff();
            },
          });

      const save = inTurn(async (quiet) => {
        if (isCommitDiff || !dirty) return true;
        if (saving || disposed) return false;
        saving = true;
        updateDirty();
        try {
          const shownText = modModel.getValue();
          const text = keepBom(diskText, shownText);
          if (quiet && mixedLineEnds(diskText)) {
            status.textContent = "Not saved: this file has several kinds of line ends. Ctrl+S saves it with one kind.";
            status.style.color = "var(--yellow)";
            return false;
          }
          if (!(await saveChecked(fullPath, machine, diskText, text, quiet))) return false;
          if (disposed) return true;
          savedText = shownText;
          diskText = text;
          gone = false;
          if (quiet) {
            showPath();
            return true;
          }
          status.textContent = `Saved ${relPath}`;
          status.style.color = "var(--green)";
          return true;
        } catch (err) {
          if (!disposed) {
            status.textContent = `Not saved: ${fileErrorText(err)}`;
            status.title = errorText(err);
            status.style.color = "var(--red)";
          }
          return false;
        } finally {
          saving = false;
          if (!disposed) updateDirty();
        }
      });
      const auto = autoSave(wrap, () => dirty, save);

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

      const sub = modModel.onDidChangeContent(() => {
        updateDirty();
        auto.changed();
      });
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
        setVisible: (v) => {
          disk?.setVisible(v);
          if (v && !shown) window.setTimeout(refreshBase, 0);
          shown = v;
        },
        dispose: () => {
          window.removeEventListener(REPO_CHANGED, onRepoChanged);
          disposed = true;
          disk?.dispose();
          untrack();
          removeSaveKey();
          auto.dispose();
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
