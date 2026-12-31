import { api, type SashPerfStats } from "../api";
import { logger, type LogLevel } from "../log";
import { showToast } from "./dialogs";
import { escapeHtml } from "./html";
import { h } from "./dom";

function fmtMb(kb: number): string {
  if (!kb || kb <= 0) return "0 MB";
  const mb = kb / 1024;
  return mb >= 100 ? `${Math.round(mb)} MB` : `${mb.toFixed(1)} MB`;
}

function fmtMs(ms: number): string {
  if (ms >= 1000) return `${(ms / 1000).toFixed(2)}s`;
  if (ms >= 10) return `${Math.round(ms)}ms`;
  return `${ms.toFixed(1)}ms`;
}

/**
 * Mounts the live Diagnostics (Performance & Logs) view inside Settings.
 * All polling, rAF sampling, and subscriptions stop immediately on cleanup().
 */
export function mountDiagnosticsTab(container: HTMLElement): () => void {
  const root = h("div", "perf-pane perf-in-settings");

  let disposed = false;
  let tab: "perf" | "logs" = "perf";
  let sortMode: "max" | "total" | "calls" = "max";
  let minLogLevel: LogLevel = "debug";
  let logFilter = "";
  let pollInFlight = false;
  let rafId = 0;
  let ipcTimer = 0;
  let lastFrameTs = 0;
  const frameDeltas: number[] = [];
  const maxSamples = 60;

  let latestOs: SashPerfStats = {
    rss_kb: 0,
    webkit_rss_kb: 0,
    webkit_procs: 0,
    open_fds: 0,
    threads: 0,
    active_ptys: 0,
  };

  const head = h("div", "perf-head");

  const tabsWrap = h("div", "perf-tabs");

  const tabPerf = h("button", "host-pill active", { textContent: "Performance" });

  const tabLogs = h("button", "host-pill", { textContent: "Logs" });

  tabsWrap.append(tabPerf, tabLogs);

  const headSpacer = document.createElement("div");
  headSpacer.style.flex = "1";

  const sortSel = h("select", "perf-select");
  sortSel.innerHTML = `
    <option value="max">Sort: Slowest Max</option>
    <option value="total">Sort: Total Time</option>
    <option value="calls">Sort: Call Count</option>
  `;
  sortSel.onchange = () => {
    sortMode = sortSel.value as "max" | "total" | "calls";
    render();
  };

  const levelSel = h("select", "perf-select");
  levelSel.innerHTML = `
    <option value="debug">Level: All</option>
    <option value="info">Level: Info+</option>
    <option value="warn">Level: Warn+</option>
    <option value="error">Level: Error</option>
  `;
  levelSel.style.display = "none";
  levelSel.onchange = () => {
    minLogLevel = levelSel.value as LogLevel;
    render();
  };

  const filterIn = h("input", "perf-filter", { type: "text", placeholder: "Filter logs…" });
  filterIn.style.display = "none";
  filterIn.oninput = () => {
    logFilter = filterIn.value.trim().toLowerCase();
    render();
  };

  const copyBtn = h("button", "btn", { textContent: "Copy" });
  copyBtn.style.display = "none";
  copyBtn.onclick = () => {
    api.clipboardWrite(logger.formatText(minLogLevel)).catch(() => {});
    showToast("Copied logs to clipboard");
  };

  const resetBtn = h("button", "btn", { textContent: "Reset" });
  resetBtn.onclick = () => {
    if (tab === "perf") {
      logger.clearIpcMetrics();
      frameDeltas.length = 0;
    } else {
      logger.clear();
    }
    render();
  };

  head.append(tabsWrap, headSpacer, sortSel, levelSel, filterIn, copyBtn, resetBtn);

  const cards = h("div", "perf-cards");

  const bodyWrap = h("div", "perf-table-wrap");

  root.append(head, cards, bodyWrap);
  container.appendChild(root);

  const frameStats = () => {
    if (frameDeltas.length === 0) return { fps: 0, p95: 0, max: 0 };
    const sorted = [...frameDeltas].sort((a, b) => a - b);
    const avg = frameDeltas.reduce((s, v) => s + v, 0) / frameDeltas.length;
    const p95 = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))];
    const max = sorted[sorted.length - 1];
    return { fps: avg > 0 ? Math.min(240, Math.round(1000 / avg)) : 0, p95, max };
  };

  const buildSparkline = (): string => {
    if (frameDeltas.length < 2) return "";
    const w = 160;
    const h = 26;
    const cap = Math.max(33, ...frameDeltas);
    const pts = frameDeltas
      .map((v, i) => {
        const x = (i / (frameDeltas.length - 1)) * w;
        const y = h - Math.min(1, v / cap) * (h - 4) - 2;
        return `${x.toFixed(1)},${y.toFixed(1)}`;
      })
      .join(" ");
    const refY = (h - Math.min(1, 16.7 / cap) * (h - 4) - 2).toFixed(1);
    return `<svg class="perf-spark" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">
      <line x1="0" y1="${refY}" x2="${w}" y2="${refY}" stroke="currentColor" stroke-opacity="0.2" stroke-dasharray="2,2"/>
      <polyline fill="none" stroke="var(--accent)" stroke-width="1.5" points="${pts}"/>
    </svg>`;
  };

  const syncControls = () => {
    tabPerf.className = `host-pill${tab === "perf" ? " active" : ""}`;
    tabLogs.className = `host-pill${tab === "logs" ? " active" : ""}`;
    sortSel.style.display = tab === "perf" ? "" : "none";
    cards.style.display = tab === "perf" ? "" : "none";
    levelSel.style.display = tab === "logs" ? "" : "none";
    filterIn.style.display = tab === "logs" ? "" : "none";
    copyBtn.style.display = tab === "logs" ? "" : "none";
    resetBtn.textContent = tab === "perf" ? "Reset" : "Clear";
  };

  const render = () => {
    if (disposed) return;
    const allLogs = logger.entries();
    const errCnt = allLogs.filter((e) => e.level === "error").length;
    tabLogs.textContent =
      errCnt > 0 ? `Logs (${allLogs.length} · ${errCnt} err)` : `Logs (${allLogs.length})`;

    if (tab === "logs") {
      const rank: Record<LogLevel, number> = { debug: 0, info: 1, warn: 2, error: 3 };
      const cut = rank[minLogLevel];
      const filtered = allLogs
        .filter((e) => {
          if (rank[e.level] < cut) return false;
          if (!logFilter) return true;
          return (
            e.scope.toLowerCase().includes(logFilter) ||
            e.message.toLowerCase().includes(logFilter)
          );
        })
        .slice()
        .reverse();

      if (filtered.length === 0) {
        bodyWrap.innerHTML = `<div class="perf-empty">No matching log entries.</div>`;
        return;
      }

      bodyWrap.innerHTML = `<div class="perf-log-list">${filtered
        .map((e) => {
          const d = new Date(e.ts);
          const ts = `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}:${String(d.getSeconds()).padStart(2, "0")}`;
          const dur =
            e.durationMs !== undefined ? `<span class="perf-log-dur">${fmtMs(e.durationMs)}</span>` : "";
          return `<div class="perf-log-row lvl-${e.level}">
            <span class="perf-log-ts">${ts}</span>
            <span class="perf-log-lvl">${e.level}</span>
            <span class="perf-log-scope">${escapeHtml(e.scope)}</span>
            <span class="perf-log-msg">${escapeHtml(e.message)}</span>
            ${dur}
          </div>`;
        })
        .join("")}</div>`;
      return;
    }

    const fs = frameStats();
    const totalMem = latestOs.rss_kb + latestOs.webkit_rss_kb;
    const domNodes = document.getElementsByTagName("*").length;
    const panesCount = document.querySelectorAll("[data-pane-id]").length;
    const canvasCount = document.querySelectorAll("canvas").length;
    const jankCls = fs.p95 > 40 ? "warn" : fs.p95 > 22 ? "mild" : "";

    cards.innerHTML = `
      <div class="perf-card">
        <div class="perf-card-lbl">UI Frame Health</div>
        <div class="perf-card-val ${jankCls}">${fs.fps ? `${fs.fps} fps` : "sampling…"}</div>
        <div class="perf-card-sub">p95 ${fmtMs(fs.p95)} · max ${fmtMs(fs.max)}</div>
        ${buildSparkline()}
      </div>
      <div class="perf-card">
        <div class="perf-card-lbl">Process Memory (RSS)</div>
        <div class="perf-card-val">${fmtMb(totalMem)}</div>
        <div class="perf-card-sub">Rust ${fmtMb(latestOs.rss_kb)} · Electron (${latestOs.webkit_procs}) ${fmtMb(latestOs.webkit_rss_kb)}</div>
      </div>
      <div class="perf-card">
        <div class="perf-card-lbl">System & DOM Resources</div>
        <div class="perf-card-val">${latestOs.open_fds} FDs · ${latestOs.threads} thr</div>
        <div class="perf-card-sub">${latestOs.active_ptys} PTYs · ${panesCount} panes · ${canvasCount} canvases · ${domNodes} DOM</div>
      </div>
    `;

    const rows = logger.ipcMetrics().sort((a, b) => {
      if (sortMode === "total") return b.totalMs - a.totalMs;
      if (sortMode === "calls") return b.calls - a.calls;
      return b.maxMs - a.maxMs;
    });

    if (rows.length === 0) {
      bodyWrap.innerHTML = `<div class="perf-empty">No IPC calls recorded yet.</div>`;
      return;
    }

    const trs = rows
      .slice(0, 30)
      .map((r) => {
        const avg = r.calls > 0 ? r.totalMs / r.calls : 0;
        const slowCls = r.maxMs >= 400 ? "perf-slow" : r.maxMs >= 100 ? "perf-mild" : "";
        return `<tr>
          <td class="perf-cmd">${escapeHtml(r.cmd)}</td>
          <td>${r.calls}</td>
          <td>${fmtMs(avg)}</td>
          <td class="${slowCls}">${fmtMs(r.maxMs)}</td>
          <td>${fmtMs(r.lastMs)}</td>
          <td class="${r.errors ? "perf-slow" : ""}">${r.errors}</td>
        </tr>`;
      })
      .join("");

    bodyWrap.innerHTML = `
      <table class="perf-table">
        <thead>
          <tr><th>IPC Command</th><th>Calls</th><th>Avg</th><th>Max</th><th>Last</th><th>Err</th></tr>
        </thead>
        <tbody>${trs}</tbody>
      </table>
    `;
  };

  tabPerf.onclick = () => {
    tab = "perf";
    syncControls();
    render();
  };
  tabLogs.onclick = () => {
    tab = "logs";
    syncControls();
    render();
  };

  const loop = (ts: number) => {
    if (disposed) {
      rafId = 0;
      return;
    }
    if (lastFrameTs > 0) {
      const dt = ts - lastFrameTs;
      if (dt > 0 && dt < 5000) {
        frameDeltas.push(dt);
        if (frameDeltas.length > maxSamples) frameDeltas.shift();
      }
    }
    lastFrameTs = ts;
    rafId = requestAnimationFrame(loop);
  };
  rafId = requestAnimationFrame(loop);

  const sampleOs = async () => {
    if (disposed || pollInFlight || document.hidden) return;
    pollInFlight = true;
    try {
      const next = await api.sashPerfStats();
      if (!disposed) latestOs = next;
    } catch {
    } finally {
      pollInFlight = false;
      if (!disposed) render();
    }
  };

  const pollId = window.setInterval(sampleOs, 1500);
  const unsubLogs = logger.subscribe(() => {
    if (!disposed) render();
  });
  const unsubIpc = logger.subscribeIpc(() => {
    if (disposed || tab !== "perf" || ipcTimer) return;
    ipcTimer = window.setTimeout(() => {
      ipcTimer = 0;
      if (!disposed && tab === "perf") render();
    }, 150);
  });

  syncControls();
  render();
  sampleOs();

  return () => {
    if (disposed) return;
    disposed = true;
    window.clearInterval(pollId);
    if (rafId) {
      cancelAnimationFrame(rafId);
      rafId = 0;
    }
    if (ipcTimer) {
      window.clearTimeout(ipcTimer);
      ipcTimer = 0;
    }
    unsubLogs();
    unsubIpc();
    root.remove();
  };
}
