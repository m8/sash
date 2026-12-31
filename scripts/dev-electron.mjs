import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
const run = (cmd, args, opts = {}) =>
  new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { cwd: root, stdio: "inherit", ...opts });
    p.on("exit", (code) => (code === 0 ? resolve() : reject(new Error(`${cmd} exited ${code}`))));
    p.on("error", reject);
  });

const debugBin = path.join(root, "src-backend/target/debug/sash-backend");
const releaseBin = path.join(root, "src-backend/target/release/sash-backend");
if (!fs.existsSync(releaseBin) && !fs.existsSync(debugBin)) {
  await run("cargo", ["build"], { cwd: path.join(root, "src-backend") });
}

await run("node", ["scripts/build-electron.mjs"]);

const vite = spawn("npx", ["vite"], { cwd: root, stdio: "inherit" });
const devUrl = "http://localhost:1420";

for (let i = 0; i < 60; i++) {
  try {
    const r = await fetch(devUrl);
    if (r.ok) break;
  } catch {}
  await new Promise((r) => setTimeout(r, 250));
}

function needsNoSandboxFlag() {
  if (process.platform !== "linux") return false;
  try {
    const restricted = fs
      .readFileSync("/proc/sys/kernel/apparmor_restrict_unprivileged_userns", "utf8")
      .trim();
    if (restricted !== "1") return false;
    const st = fs.statSync(path.join(root, "node_modules/electron/dist/chrome-sandbox"));
    return st.uid !== 0 || (st.mode & 0o4000) === 0;
  } catch {
    return false;
  }
}

const electronArgs = ["electron", "."];
if (needsNoSandboxFlag()) electronArgs.push("--no-sandbox");

const electron = spawn("npx", electronArgs, {
  cwd: root,
  stdio: "inherit",
  env: { ...process.env, SASH_DEV_URL: devUrl },
});

const cleanup = () => {
  try {
    vite.kill();
  } catch {}
};

electron.on("exit", (code) => {
  cleanup();
  process.exit(code ?? 0);
});
process.on("SIGINT", () => {
  cleanup();
  electron.kill();
});
process.on("SIGTERM", () => {
  cleanup();
  electron.kill();
});
