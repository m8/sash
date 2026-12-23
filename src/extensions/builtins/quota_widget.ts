import { api, type QuotaBucket, type SubscriptionProvider, type SubscriptionUsageReport } from "../../api";
import { escapeHtml } from "../../ui/html";
import { uiIcon } from "../../ui/icons";
import { h } from "../../ui/dom";

const DAY_MS = 24 * 60 * 60 * 1000;
const WEEK_MS = 7 * DAY_MS;
const COLLAPSED_KEY = "sash.quotaCollapsed";
const POLL_MS = 5 * 60 * 1000;

export interface QuotaGroupInsight {
  providerId: string;
  providerName: string;
  status: string;
  group: string;
  remainingPct: number;
  fiveHourPct: number | null;
  weeklyResetsAtMs: number | null;
  fiveHourResetsAtMs: number | null;
  timeRemainingMs: number | null;
  timeRemainingPct: number | null;
  surplusPct: number | null;
  burnPerDay: number | null;
  throttled5h: boolean;
}

export interface QuotaInsights {
  groups: QuotaGroupInsight[];
  /** Providers without numbers: the sign-in expired, or the request failed. */
  silentProviders: SubscriptionProvider[];
  recommended: QuotaGroupInsight | null;
}

export function formatResetShort(msRemaining: number | null | undefined, compact = false): string {
  if (msRemaining == null || !Number.isFinite(msRemaining)) return "";
  if (msRemaining <= 0) return "now";
  if (msRemaining < 3_600_000) {
    return `${Math.min(59, Math.max(1, Math.round(msRemaining / 60_000)))}m`;
  }
  if (msRemaining < DAY_MS) {
    const h = Math.floor(msRemaining / 3_600_000);
    const m = Math.floor((msRemaining % 3_600_000) / 60_000);
    if (compact || m === 0) return `${h}h`;
    return `${h}h ${m}m`;
  }
  const d = Math.floor(msRemaining / DAY_MS);
  const h = Math.floor((msRemaining % DAY_MS) / 3_600_000);
  if (compact || h === 0) return `${d}d`;
  return `${d}d ${h}h`;
}

export function computeQuotaInsights(
  providers: SubscriptionProvider[],
  nowMs = Date.now(),
): QuotaInsights {
  const groups: QuotaGroupInsight[] = [];
  const silentProviders: SubscriptionProvider[] = [];

  for (const prov of providers) {
    if (prov.status === "expired" || prov.status === "unavailable") {
      silentProviders.push(prov);
      continue;
    }

    const byGroup = new Map<string, { weekly?: QuotaBucket; fiveHour?: QuotaBucket }>();
    for (const b of prov.buckets) {
      let entry = byGroup.get(b.group);
      if (!entry) {
        entry = {};
        byGroup.set(b.group, entry);
      }
      if (b.window === "weekly") entry.weekly = b;
      else if (b.window === "5h") entry.fiveHour = b;
    }

    for (const [group, pair] of byGroup) {
      const weekly = pair.weekly;
      if (!weekly) continue;
      const fiveHour = pair.fiveHour;
      const remainingPct = Math.round(weekly.remaining_pct);
      const fiveHourPct = fiveHour ? Math.round(fiveHour.remaining_pct) : null;
      const weeklyResetsAtMs = weekly.resets_at_ms ?? null;
      const fiveHourResetsAtMs = fiveHour?.resets_at_ms ?? null;
      const timeRemainingMs =
        weeklyResetsAtMs !== null ? Math.max(0, weeklyResetsAtMs - nowMs) : null;
      const timeRemainingPct =
        timeRemainingMs !== null ? Math.min(100, (timeRemainingMs / WEEK_MS) * 100) : null;
      const surplusPct =
        timeRemainingPct !== null ? Math.round(weekly.remaining_pct - timeRemainingPct) : null;
      const burnPerDay =
        timeRemainingMs !== null
          ? Math.round(weekly.remaining_pct / Math.max(0.25, timeRemainingMs / DAY_MS))
          : null;
      const throttled5h = fiveHourPct !== null && fiveHourPct <= 5;

      groups.push({
        providerId: prov.id,
        providerName: prov.name,
        status: prov.status,
        group,
        remainingPct,
        fiveHourPct,
        weeklyResetsAtMs,
        fiveHourResetsAtMs,
        timeRemainingMs,
        timeRemainingPct,
        surplusPct,
        burnPerDay,
        throttled5h,
      });
    }
  }

  const candidates = groups.filter((g) => !g.throttled5h && g.remainingPct >= 15);
  candidates.sort((a, b) => {
    const sDiff = (b.surplusPct ?? -999) - (a.surplusPct ?? -999);
    if (sDiff !== 0) return sDiff;
    const bDiff = (b.burnPerDay ?? 0) - (a.burnPerDay ?? 0);
    if (bDiff !== 0) return bDiff;
    return b.remainingPct - a.remainingPct;
  });

  return {
    groups,
    silentProviders,
    recommended: candidates[0] ?? null,
  };
}

/** A request that failed once (rate limit, no network) must not hide the numbers we already have. */
export function keepLastNumbers(
  before: SubscriptionProvider[],
  now: SubscriptionProvider[],
): SubscriptionProvider[] {
  return now.map((p) => {
    const last = p.status === "unavailable" ? before.find((b) => b.id === p.id && b.buckets.length > 0) : null;
    return last ? { ...last, status: "cached", detail: p.detail } : p;
  });
}

function formatUpdatedAgo(fetchedAtMs: number): string {
  if (!fetchedAtMs) return "Updated just now";
  const mins = Math.floor((Date.now() - fetchedAtMs) / 60_000);
  if (mins <= 0) return "Updated just now";
  if (mins < 60) return `Updated ${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  return `Updated ${hrs}h ago`;
}

export function createQuotaWidget(opts?: {
  onBeforeOpenPopover?: () => void;
}): {
  el: HTMLDivElement;
  refresh: () => void;
  closePopover: () => void;
  dispose: () => void;
} {
  const el = h("div", "rail-quota");

  let collapsed = false;
  try {
    collapsed = localStorage.getItem(COLLAPSED_KEY) === "1";
  } catch {}

  let report: SubscriptionUsageReport | null = null;
  let loading = false;
  let disposed = false;
  let popover: HTMLDivElement | null = null;

  const head = h("div", "rail-quota-head");

  const titleEl = h("span", "rail-title", { textContent: "Quotas" });

  const refreshBtn = h("button", "icon-btn section-add quota-refresh-btn", {
    type: "button",
    innerHTML: uiIcon("refresh", 11),
    title: "Refresh subscription quotas",
  });

  const collapseBtn = h("button", "icon-btn section-add quota-chev-btn", { type: "button" });

  head.append(titleEl, collapseBtn, refreshBtn); // the refresh icon is last, as in the Memory row

  const list = h("div", "rail-quota-list");

  el.append(head, list);

  const closePopover = () => {
    if (!popover) return;
    popover.remove();
    popover = null;
    window.removeEventListener("mousedown", onOutsideDown, true);
    window.removeEventListener("keydown", onEscKey, true);
  };

  const onOutsideDown = (e: MouseEvent) => {
    const t = e.target as Node | null;
    if (popover && t && !popover.contains(t) && !el.contains(t)) {
      closePopover();
    }
  };

  const onEscKey = (e: KeyboardEvent) => {
    if (e.key === "Escape") {
      closePopover();
    }
  };

  const openPopover = (anchor: HTMLElement) => {
    const wasOpen = popover !== null;
    closePopover();
    if (wasOpen || !report) return;
    opts?.onBeforeOpenPopover?.();

    const nowMs = Date.now();
    const insights = computeQuotaInsights(report.providers, nowMs);
    const rect = anchor.getBoundingClientRect();

    const pop = h("div", "ctx-menu quota-popover");
    pop.style.left = `${Math.max(8, Math.min(rect.left, window.innerWidth - 290))}px`;
    pop.style.bottom = `${Math.max(8, window.innerHeight - rect.top + 8)}px`;

    if (insights.recommended) {
      const rec = insights.recommended;
      const resetTxt = rec.timeRemainingMs !== null ? `resets in ${formatResetShort(rec.timeRemainingMs)}` : "weekly window";
      const surplusTxt =
        rec.surplusPct !== null
          ? `${rec.surplusPct >= 0 ? "+" : ""}${rec.surplusPct}% vs pace`
          : "";
      const burnTxt = rec.burnPerDay !== null ? `~${rec.burnPerDay}%/day` : "";
      const parts = [`${rec.remainingPct}% left`, resetTxt, surplusTxt, burnTxt].filter(Boolean);
      const recBox = h("div", "quota-pop-rec");
      recBox.innerHTML = `
        <div class="quota-pop-rec-kicker">Consume next</div>
        <div class="quota-pop-rec-name">${escapeHtml(rec.group)}</div>
        <div class="quota-pop-rec-meta">${escapeHtml(parts.join(" · "))}</div>
      `;
      pop.appendChild(recBox);
    }

    for (const g of insights.groups) {
      const item = h("div", `quota-pop-group${insights.recommended?.group === g.group ? " rec" : ""}`);
      const wkReset = formatResetShort(g.timeRemainingMs);
      const paceLabel =
        g.surplusPct !== null ? `${g.surplusPct >= 0 ? "+" : ""}${g.surplusPct}% pace` : "";
      const fiveReset =
        g.fiveHourResetsAtMs !== null ? formatResetShort(Math.max(0, g.fiveHourResetsAtMs - nowMs)) : "";

      let html = `
        <div class="quota-pop-ghead">
          <span class="quota-pop-gname">${escapeHtml(g.group)}${g.status === "cached" ? ' <span class="quota-tag">cached</span>' : ""}</span>
          ${paceLabel ? `<span class="quota-pop-pace">${escapeHtml(paceLabel)}</span>` : ""}
        </div>
        <div class="quota-pop-sub">
          <span>Weekly · ${g.remainingPct}% left</span>
          <span>${wkReset ? `resets ${escapeHtml(wkReset)}` : ""}</span>
        </div>
        <div class="quota-bar quota-bar-pop"><div class="quota-bar-fill${insights.recommended?.group === g.group ? " rec" : ""}" style="width:${g.remainingPct}%"></div></div>
      `;
      if (g.fiveHourPct !== null) {
        html += `
          <div class="quota-pop-sub">
            <span>5-hour · ${g.fiveHourPct}% left</span>
            <span>${fiveReset ? `resets ${escapeHtml(fiveReset)}` : ""}</span>
          </div>
          <div class="quota-bar quota-bar-pop"><div class="quota-bar-fill${g.throttled5h ? " warn" : ""}" style="width:${g.fiveHourPct}%"></div></div>
        `;
      }
      item.innerHTML = html;
      pop.appendChild(item);
    }

    for (const exp of insights.silentProviders) {
      const expRow = h("div", "quota-pop-expired");
      const label = exp.plan ? `${exp.name} ${exp.plan}` : exp.name;
      expRow.innerHTML = `
        <span>${escapeHtml(label)}</span>
        <span class="quota-tag">${escapeHtml(exp.detail || "Open CLI to refresh")}</span>
      `;
      pop.appendChild(expRow);
    }

    const popFoot = h("div", "quota-pop-foot");
    const updSpan = h("span", "", { textContent: formatUpdatedAgo(report.fetched_at_ms) });
    const popRef = h("button", "btn-tiny", {
      type: "button",
      textContent: loading ? "Refreshing…" : "Refresh",
      disabled: loading,
    });
    popRef.onclick = (ev) => {
      ev.stopPropagation();
      closePopover();
      refresh();
    };
    popFoot.append(updSpan, popRef);
    pop.appendChild(popFoot);

    document.body.appendChild(pop);
    popover = pop;
    window.addEventListener("mousedown", onOutsideDown, true);
    window.addEventListener("keydown", onEscKey, true);
  };

  const render = () => {
    refreshBtn.classList.toggle("spinning", loading);
    collapseBtn.innerHTML = uiIcon(collapsed ? "chevronRight" : "chevronDown", 11);
    collapseBtn.title = collapsed ? "Expand quotas" : "Collapse quotas";
    list.style.display = collapsed ? "none" : "";

    if (!report) {
      list.innerHTML = `<div class="quota-empty">${loading ? "Checking quotas…" : "Waiting for quota data…"}</div>`;
      return;
    }

    const nowMs = Date.now();
    const insights = computeQuotaInsights(report.providers, nowMs);

    list.innerHTML = "";
    if (insights.groups.length === 0 && insights.silentProviders.length === 0) {
      list.innerHTML = `<div class="quota-empty">No subscription CLIs detected</div>`;
      return;
    }

    if (insights.groups.length > 0) {
      const cols = h("div", "quota-cols", {
        innerHTML: `<span class="quota-pct">5h</span><span class="quota-pct">week</span><span class="quota-reset"></span>`,
      });
      list.appendChild(cols);
    }

    for (const g of insights.groups) {
      const isRec = insights.recommended?.group === g.group;
      const row = h("button", "", { type: "button" });
      row.className = `quota-row${isRec ? " rec" : ""}`;
      const resetShort = formatResetShort(g.timeRemainingMs, true);
      const paceHint =
        g.surplusPct !== null ? `${g.surplusPct >= 0 ? "+" : ""}${g.surplusPct}% vs pace` : "";
      row.title = [
        g.group,
        `Weekly: ${g.remainingPct}% remaining`,
        g.timeRemainingMs !== null ? `Weekly resets in ${formatResetShort(g.timeRemainingMs)}` : "",
        g.fiveHourPct !== null ? `5h: ${g.fiveHourPct}% remaining` : "",
        g.fiveHourResetsAtMs !== null
          ? `5h resets in ${formatResetShort(Math.max(0, g.fiveHourResetsAtMs - nowMs))}`
          : "",
        paceHint,
        g.status === "cached" ? "(cached session)" : "",
      ]
        .filter(Boolean)
        .join(" · ");

      row.innerHTML = `
        <span class="quota-dot${isRec ? " rec" : ""}"></span>
        <span class="quota-name">${escapeHtml(g.group)}</span>
        <span class="quota-pct quota-5h${g.throttled5h ? " low" : ""}">${g.fiveHourPct !== null ? `${g.fiveHourPct}%` : "–"}</span>
        <span class="quota-pct">${g.remainingPct}%</span>
        <span class="quota-reset">${escapeHtml(resetShort)}</span>
      `;
      row.onclick = (e) => {
        e.stopPropagation();
        openPopover(row);
      };
      list.appendChild(row);
    }

    for (const exp of insights.silentProviders) {
      const row = h("button", "quota-row expired", { type: "button" });
      const label = exp.plan ? `${exp.name} ${exp.plan}` : exp.name;
      row.title = exp.detail || "Open CLI to refresh OAuth token";
      row.innerHTML = `
        <span class="quota-dot"></span>
        <span class="quota-name">${escapeHtml(label)}</span>
        <span class="quota-tag">${exp.status === "expired" ? "refresh" : "no answer"}</span>
      `;
      row.onclick = (e) => {
        e.stopPropagation();
        openPopover(row);
      };
      list.appendChild(row);
    }
  };

  const refresh = () => {
    if (disposed || loading) return;
    loading = true;
    render();
    Promise.resolve(api.subscriptionUsage?.())
      .then((res) => {
        if (disposed) return;
        if (res && Array.isArray(res.providers)) {
          report = { ...res, providers: keepLastNumbers(report?.providers ?? [], res.providers) };
        }
      })
      .catch(() => {})
      .finally(() => {
        loading = false;
        if (!disposed) render();
      });
  };

  refreshBtn.onclick = (e) => {
    e.stopPropagation();
    refresh();
  };

  // The whole header toggles (the chevron click bubbles up to it).
  head.onclick = () => {
    collapsed = !collapsed;
    try {
      localStorage.setItem(COLLAPSED_KEY, collapsed ? "1" : "0");
    } catch {}
    render();
  };

  render();

  const initTimer = window.setTimeout(() => {
    if (!disposed) refresh();
  }, 800);

  const pollId = window.setInterval(() => {
    if (!disposed && !document.hidden) refresh();
  }, POLL_MS);

  return {
    el,
    refresh,
    closePopover,
    dispose: () => {
      if (disposed) return;
      disposed = true;
      window.clearTimeout(initTimer);
      window.clearInterval(pollId);
      closePopover();
    },
  };
}
