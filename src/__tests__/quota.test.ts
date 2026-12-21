import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { installLeakTracker } from "./leak_tracker";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async () => ({ fetched_at_ms: Date.now(), providers: [] })),
  Channel: class {},
}));
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async () => () => {}),
}));

import type { SubscriptionProvider } from "../api";
import { computeQuotaInsights, createQuotaWidget, formatResetShort } from "../extensions/builtins/quota_widget";

const DAY_MS = 24 * 60 * 60 * 1000;

describe("Subscription quota insights & widget", () => {
  let tracker: ReturnType<typeof installLeakTracker>;

  beforeEach(() => {
    document.body.innerHTML = "";
    tracker = installLeakTracker();
  });

  afterEach(() => {
    vi.useRealTimers();
    tracker.restore();
  });

  it("formatResetShort formats minutes, hours, and days cleanly", () => {
    expect(formatResetShort(null)).toBe("");
    expect(formatResetShort(0)).toBe("now");
    expect(formatResetShort(42 * 60_000)).toBe("42m");
    expect(formatResetShort(3 * 3600_000 + 25 * 60_000)).toBe("3h 25m");
    expect(formatResetShort(3 * 3600_000 + 25 * 60_000, true)).toBe("3h");
    expect(formatResetShort(4 * DAY_MS + 9 * 3600_000)).toBe("4d 9h");
    expect(formatResetShort(4 * DAY_MS + 9 * 3600_000, true)).toBe("4d");
  });

  it("computeQuotaInsights recommends the pool most ahead of weekly pace and separates expired CLIs", () => {
    const now = 1_797_407_641_000; // ~3d before Codex reset, ~4.4d before AGY Gemini reset, ~6.1d before Cl/GPT reset
    const providers: SubscriptionProvider[] = [
      {
        id: "antigravity",
        name: "Antigravity",
        plan: null,
        status: "ok",
        buckets: [
          {
            id: "gemini-weekly",
            group: "AGY Gemini",
            window: "weekly",
            remaining_pct: 38.4,
            resets_at_ms: now + 4.4 * DAY_MS,
          },
          {
            id: "gemini-5h",
            group: "AGY Gemini",
            window: "5h",
            remaining_pct: 98.0,
            resets_at_ms: now + 4.9 * 3600_000,
          },
          {
            id: "3p-weekly",
            group: "AGY Cl/GPT",
            window: "weekly",
            remaining_pct: 50.0,
            resets_at_ms: now + 6.1 * DAY_MS,
          },
          {
            id: "3p-5h",
            group: "AGY Cl/GPT",
            window: "5h",
            remaining_pct: 100.0,
            resets_at_ms: null,
          },
        ],
      },
      {
        id: "codex",
        name: "Codex",
        plan: "Plus",
        status: "ok",
        buckets: [
          {
            id: "codex-5h",
            group: "Codex Plus",
            window: "5h",
            remaining_pct: 100.0,
            resets_at_ms: now + 5 * 3600_000,
          },
          {
            id: "codex-weekly",
            group: "Codex Plus",
            window: "weekly",
            remaining_pct: 75.0,
            resets_at_ms: now + 3.05 * DAY_MS,
          },
        ],
      },
      {
        id: "claude",
        name: "Claude",
        plan: "Max 20x",
        status: "expired",
        detail: "Open claude to refresh",
        buckets: [],
      },
    ];

    const insights = computeQuotaInsights(providers, now);
    expect(insights.groups).toHaveLength(3);
    expect(insights.silentProviders).toHaveLength(1);
    expect(insights.silentProviders[0].plan).toBe("Max 20x");

    // Codex Plus: 75% remaining with 3.05/7 = 43.6% of week left -> +31% ahead of pace!
    expect(insights.recommended?.group).toBe("Codex Plus");
    expect(insights.recommended?.surplusPct).toBe(31);
    expect(insights.recommended?.throttled5h).toBe(false);
  });

  it("computeQuotaInsights skips pools currently throttled in their 5h window", () => {
    const now = 1_797_407_641_000;
    const providers: SubscriptionProvider[] = [
      {
        id: "codex",
        name: "Codex",
        plan: "Plus",
        status: "ok",
        buckets: [
          { id: "codex-5h", group: "Codex Plus", window: "5h", remaining_pct: 2.0 },
          {
            id: "codex-weekly",
            group: "Codex Plus",
            window: "weekly",
            remaining_pct: 80.0,
            resets_at_ms: now + 2 * DAY_MS,
          },
        ],
      },
      {
        id: "antigravity",
        name: "Antigravity",
        plan: null,
        status: "ok",
        buckets: [
          { id: "gemini-5h", group: "AGY Gemini", window: "5h", remaining_pct: 90.0 },
          {
            id: "gemini-weekly",
            group: "AGY Gemini",
            window: "weekly",
            remaining_pct: 55.0,
            resets_at_ms: now + 3 * DAY_MS,
          },
        ],
      },
    ];

    const insights = computeQuotaInsights(providers, now);
    expect(insights.groups[0].throttled5h).toBe(true);
    expect(insights.recommended?.group).toBe("AGY Gemini");
  });

  it("shows the 5-hour and the weekly value in each row", async () => {
    vi.useFakeTimers();
    const { invoke } = await import("@tauri-apps/api/core");
    vi.mocked(invoke).mockResolvedValueOnce({
      fetched_at_ms: Date.now(),
      providers: [
        {
          id: "codex",
          name: "Codex",
          plan: "Plus",
          status: "ok",
          buckets: [
            { id: "codex-5h", group: "Codex Plus", window: "5h", remaining_pct: 3 },
            { id: "codex-weekly", group: "Codex Plus", window: "weekly", remaining_pct: 80 },
          ],
        },
        {
          id: "x",
          name: "X",
          plan: null,
          status: "ok",
          buckets: [{ id: "x-weekly", group: "X", window: "weekly", remaining_pct: 60 }],
        },
      ],
    });
    const w = createQuotaWidget();
    await vi.advanceTimersByTimeAsync(900);
    const rows = [...w.el.querySelectorAll(".quota-row")].map((r) =>
      [...r.querySelectorAll(".quota-pct")].map((c) => c.textContent),
    );
    expect(rows).toEqual([["3%", "80%"], ["–", "60%"]]);
    expect(w.el.querySelectorAll(".quota-5h.low")).toHaveLength(1);
    w.dispose();
  });

  it("keeps the Claude row when its request fails, with the last numbers if there are any", async () => {
    vi.useFakeTimers();
    const { invoke } = await import("@tauri-apps/api/core");
    const claude = (status: string, buckets: unknown[], detail?: string) => ({
      fetched_at_ms: Date.now(),
      providers: [{ id: "claude", name: "Claude", plan: "Max 20x", status, detail, buckets }],
    });
    const failed = claude("unavailable", [], "HTTP 429");
    const good = claude("ok", [{ id: "w", group: "Claude Max 20x", window: "weekly", remaining_pct: 63 }]);
    vi.mocked(invoke).mockResolvedValueOnce(failed).mockResolvedValueOnce(good).mockResolvedValueOnce(failed);
    const w = createQuotaWidget();
    const row = () => w.el.querySelector(".quota-row")!.textContent!.replace(/\s+/g, " ").trim();
    await vi.advanceTimersByTimeAsync(900);
    expect(row()).toBe("Claude Max 20x no answer");
    for (let i = 0; i < 2; i++) {
      w.refresh();
      await vi.advanceTimersByTimeAsync(10);
      expect(row()).toBe("Claude Max 20x – 63%");
    }
    w.dispose();
  });

  it("createQuotaWidget cleans up timers and listeners cleanly on dispose", () => {
    const baseInt = tracker.activeIntervals();
    const w = createQuotaWidget();
    document.body.appendChild(w.el);
    expect(tracker.activeIntervals()).toBe(baseInt + 1);
    w.dispose();
    expect(tracker.activeIntervals()).toBe(baseInt);
  });
});
