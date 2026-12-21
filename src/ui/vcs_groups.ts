import type { RepoFile } from "../api";

/** Untracked files of one top folder, under the deepest folder that holds them all. */
export interface UntrackedGroup {
  /** Folder path without a trailing slash; "" for files in the repository root. */
  dir: string;
  files: RepoFile[];
}

/** Splits unstaged files into tracked changes and untracked files, the latter grouped by folder. */
export function groupChanges(unstaged: RepoFile[]): { tracked: RepoFile[]; untracked: UntrackedGroup[] } {
  const tracked: RepoFile[] = [];
  const byTop = new Map<string, RepoFile[]>();
  for (const f of unstaged) {
    if (f.status !== "U") {
      tracked.push(f);
      continue;
    }
    // git names a folder without tracked files as one entry "dir/".
    const path = f.path.replace(/\/$/, "");
    const top = path.includes("/") || f.path.endsWith("/") ? path.split("/")[0] : "";
    (byTop.get(top) ?? byTop.set(top, []).get(top)!).push(f);
  }
  const untracked: UntrackedGroup[] = [];
  for (const [top, files] of byTop) {
    if (!top) {
      untracked.push({ dir: "", files });
      continue;
    }
    // The longest folder path that all files of this top folder share.
    let common = files[0].path.endsWith("/") ? files[0].path.slice(0, -1).split("/") : files[0].path.split("/").slice(0, -1);
    for (const f of files) {
      const parts = f.path.endsWith("/") ? f.path.slice(0, -1).split("/") : f.path.split("/").slice(0, -1);
      let i = 0;
      while (i < common.length && i < parts.length && common[i] === parts[i]) i++;
      common = common.slice(0, i);
    }
    untracked.push({ dir: common.join("/"), files });
  }
  return { tracked, untracked: untracked.sort((a, b) => a.dir.localeCompare(b.dir)) };
}
