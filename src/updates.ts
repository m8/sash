// Is there a newer Sash? Asks GitHub for the latest published release. Installing stays with the user.

import { settings } from "./settings";

export interface BuildInfo {
  version: string;
  /** Short git commit, empty outside a git checkout. */
  commit: string;
  /** Built with source changes that are not in the commit. */
  changed: boolean;
  /** ISO time. */
  time: string;
}

declare const __SASH_BUILD__: BuildInfo | undefined;
/** Set by vite.config.ts; tests have no build. */
export const BUILD: BuildInfo =
  typeof __SASH_BUILD__ === "undefined" ? { version: "0.0.0", commit: "", changed: false, time: "" } : __SASH_BUILD__!;

/** The CSP in electron/csp.ts allows exactly this address. */
const LATEST_URL = "https://api.github.com/repos/m8/sash/releases/latest";
const DEB_URL = "https://github.com/m8/sash/releases/latest/download/sash_amd64.deb";
const APPIMAGE_URL = "https://github.com/m8/sash/releases/latest/download/sash_x86_64.AppImage";
const STORAGE_KEY = "sash.updates.v1";
const DAY = 24 * 60 * 60 * 1000;

export interface UpdateState {
  /** Time of the last answer from GitHub, 0 = never. */
  checkedAt: number;
  /** Latest release, such as "0.2.0"; null when there is none. */
  latest: string | null;
  /** The release the user was already told about. */
  told: string | null;
}

export function updateState(): UpdateState {
  const empty: UpdateState = { checkedAt: 0, latest: null, told: null };
  try {
    return { ...empty, ...JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "{}") };
  } catch {
    return empty;
  }
}

function save(patch: Partial<UpdateState>) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ ...updateState(), ...patch }));
  } catch {}
}

const parts = (v: string) => v.split(".").map(Number);

export function isNewer(a: string, b: string): boolean {
  const [x, y] = [parts(a), parts(b)];
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i];
  return false;
}

/** The newer release, or null when this Sash is up to date. */
export function availableUpdate(): string | null {
  const { latest } = updateState();
  return latest && isNewer(latest, BUILD.version) ? latest : null;
}

/** Asks GitHub now. Throws when there is no usable answer; the last known state then stays. */
export async function checkForUpdate(): Promise<void> {
  const res = await fetch(LATEST_URL, {
    cache: "no-store",
    credentials: "omit",
    referrerPolicy: "no-referrer",
    signal: AbortSignal.timeout(15_000),
  });
  if (res.status === 404) return save({ checkedAt: Date.now(), latest: null }); // no release yet
  if (!res.ok) throw new Error(`GitHub answered ${res.status}`);
  const tag = /^v?(\d+\.\d+\.\d+)$/.exec(String((await res.json()).tag_name));
  if (!tag) throw new Error("GitHub sent an unknown version number");
  save({ checkedAt: Date.now(), latest: tag[1] });
}

/** The automatic check, called every hour: asks at most once a day and names each new release once. */
export async function dailyUpdateCheck(tell: (version: string) => void): Promise<void> {
  if (!settings.value.checkUpdates) return;
  const age = Date.now() - updateState().checkedAt;
  if (age >= 0 && age < DAY) return;
  try {
    await checkForUpdate();
  } catch {
    return; // offline: the next hour tries again
  }
  const version = availableUpdate();
  if (!version || version === updateState().told) return;
  save({ told: version });
  tell(version);
}

/** The command that updates this copy: a source checkout pulls and builds, a package is installed again. */
export function updateCommand(exe: string): string {
  const src = /^(\/.+)\/src-(?:backend|tauri)\/target\/release\/sash(?:-backend)?$/.exec(exe)?.[1];
  if (src) return `cd '${src.replace(/'/g, `'\\''`)}' && git pull && ./install.sh`;
  if (/\.AppImage$/i.test(exe)) {
    // Beside the old file first: a download that stops halfway must not leave a broken Sash.
    const file = `'${exe.replace(/'/g, `'\\''`)}'`;
    return `wget -O ${file}.new ${APPIMAGE_URL} && chmod +x ${file}.new && mv ${file}.new ${file}`;
  }
  return `wget -O /tmp/sash.deb ${DEB_URL} && sudo apt install /tmp/sash.deb`;
}
