import { api, type GitWorktree } from "../api";
import type { SpaceModel } from "../store";
import { confirmDialog, showToast } from "./dialogs";
import { trashOrAsk } from "./trash";
import { escapeHtml } from "./html";
import { uiIcon } from "./icons";
import { h } from "./dom";
import { openModal } from "./modal";

export interface WorktreeModalOpts {
  onOpenSpace: (name: string, machine: string | null, cwd: string) => void;
  onRemoveSpaceByPath?: (machine: string | null, cwd: string) => void;
}

export function openWorktreeModal(space: SpaceModel, opts: WorktreeModalOpts) {
  let closed = false;
  const { modal, close } = openModal("worktree-modal", `Git Worktrees · ${space.name}`, {
    onClose: () => {
      closed = true;
    },
  });

  const body = h("div", "worktree-body");

  const listEl = h("div", "worktree-list");

  const formEl = h("div", "worktree-form");

  const branchIn = h("input", "dialog-input", { placeholder: "New or existing branch name (e.g. feat/eval)" });

  const createLabel = h("label", "herdr-check");
  const createCb = h("input", "", { type: "checkbox", checked: true });
  createLabel.append(createCb, document.createTextNode("Create new branch (-b)"));

  const createBtn = h("button", "btn primary", { innerHTML: `${uiIcon("plus", 12)}<span>Create & Open Space</span>` });

  const formFoot = h("div", "herdr-add-footer");
  formFoot.append(createLabel, createBtn);
  formEl.append(branchIn, formFoot);

  body.append(listEl, formEl);
  modal.append(body);

  const norm = (p: string) => p.replace(/\/+$/, "") || "/";
  const spaceCwdNorm = norm(space.cwd);

  const loadList = async () => {
    listEl.innerHTML = `<div class="set-desc">Loading worktrees…</div>`;
    try {
      const items: GitWorktree[] = await api.repoWorktrees(space.cwd, space.machine);
      if (closed) return;
      listEl.innerHTML = "";
      if (items.length === 0) {
        listEl.innerHTML = `<div class="set-desc">Not a git repository.</div>`;
        return;
      }
      for (const wt of items) {
        const row = h("div", "worktree-row");
        const isCurrent = norm(wt.path) === spaceCwdNorm;
        const label = wt.branch || "(detached)";

        const info = h("div", "worktree-info");
        info.innerHTML = `
          <div class="worktree-top">
            <span class="worktree-branch">${escapeHtml(label)}</span>
            ${wt.is_main ? `<span class="ext-badge">main</span>` : ""}
            ${isCurrent ? `<span class="ext-badge">current</span>` : ""}
          </div>
          <div class="set-desc worktree-path">${escapeHtml(wt.path)}</div>
        `;

        const btns = h("div", "set-pills");

        if (!wt.is_bare && !isCurrent) {
          const openBtn = h("button", "btn herdr-btn", { textContent: "Open Space" });
          openBtn.onclick = () => {
            const spName = `${wt.repo_name}:${label.replace(/^refs\/heads\//, "")}`;
            close();
            opts.onOpenSpace(spName, space.machine, wt.path);
          };
          btns.appendChild(openBtn);
        }

        if (!wt.is_main && !isCurrent) {
          const rmBtn = h("button", "btn danger herdr-btn", { textContent: "Remove" });
          rmBtn.onclick = async () => {
            rmBtn.disabled = true;
            try {
              await api.repoWorktreeRemove({
                cwd: space.cwd,
                worktreePath: wt.path,
                force: false,
                machine: space.machine,
              });
              opts.onRemoveSpaceByPath?.(space.machine, wt.path);
              showToast(`Removed worktree ${label}`);
              await loadList();
            } catch (err) {
              const msg = String(err);
              if (msg.includes("Would be lost:")) {
                const ok = await confirmDialog({
                  title: "Remove Worktree",
                  message: `Remove worktree "${label}" and what is only there?`,
                  detail: `${wt.path}\n${msg.slice(msg.indexOf("Would be lost:")).replace("Would be lost:", "Only there:")}\nThe folder goes to the trash. Commits do not.`,
                  confirmLabel: "Remove",
                  danger: true,
                });
                if (ok) {
                  try {
                    let done = false;
                    await trashOrAsk(
                      async (deleteForever) => {
                        await api.repoWorktreeRemove({ cwd: space.cwd, worktreePath: wt.path, force: true, deleteForever, machine: space.machine });
                        done = true;
                      },
                      `Permanently delete the worktree "${label}" and everything in it?`,
                      wt.path,
                    );
                    if (!done) {
                      rmBtn.disabled = false;
                      return;
                    }
                    opts.onRemoveSpaceByPath?.(space.machine, wt.path);
                    showToast(`Removed worktree ${label}`);
                    await loadList();
                    return;
                  } catch (err2) {
                    showToast(String(err2), "error");
                  }
                }
              } else {
                showToast(msg, "error");
              }
              rmBtn.disabled = false;
            }
          };
          btns.appendChild(rmBtn);
        }

        row.append(info, btns);
        listEl.appendChild(row);
      }
    } catch (err) {
      if (!closed) {
        listEl.innerHTML = `<div class="ext-err">${escapeHtml(String(err))}</div>`;
      }
    }
  };

  const doCreate = async () => {
    const branch = branchIn.value.trim();
    if (!branch) {
      branchIn.focus();
      return;
    }
    createBtn.disabled = true;
    createBtn.textContent = "Creating…";
    try {
      const wtPath = await api.repoWorktreeAdd({
        cwd: space.cwd,
        branch,
        createBranch: createCb.checked,
        machine: space.machine,
      });
      const slug = branch.replace(/\//g, "-");
      close();
      opts.onOpenSpace(`${space.name}:${slug}`, space.machine, wtPath);
      showToast(`Created worktree ${branch}`);
    } catch (err) {
      showToast(`Worktree failed: ${String(err)}`, "error");
      createBtn.disabled = false;
      createBtn.innerHTML = `${uiIcon("plus", 12)}<span>Create & Open Space</span>`;
    }
  };

  createBtn.onclick = doCreate;
  branchIn.onkeydown = (e) => {
    if (e.key === "Enter") void doCreate();
  };

  void loadList();
  branchIn.focus();
}
