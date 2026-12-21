import { describe, expect, it } from "vitest";
import { summarizeScroll } from "../ui/scroll_probe";

describe("scroll test summary", () => {
  it("counts the events Monaco drops and the slow frames", () => {
    const s = summarizeScroll(
      [
        { t: 0, deltaY: 4, deltaMode: 0, wheelDeltaY: -12 },
        { t: 10, deltaY: 0.2, deltaMode: 0, wheelDeltaY: 0 },
        { t: 30, deltaY: -8, deltaMode: 0, wheelDeltaY: 24 },
        { t: 100, deltaY: 3, deltaMode: 1, wheelDeltaY: -120 },
      ],
      [16, 17, 16, 40, 16],
    );
    expect(s).toMatchObject({ events: 4, maxDelta: 8, lineModeEvents: 1, droppedByMonaco: 1, maxEventGap: 70, slowFrames: 1, frames: 5, medianFrame: 16 });
  });
});
