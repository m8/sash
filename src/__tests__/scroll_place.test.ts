import { expect, it } from "vitest";
import { restoreScroll, trackScroll } from "../ui/scroll_place";

it("puts a moved element back to where the user scrolled it", () => {
  const root = document.createElement("div");
  const el = document.createElement("div");
  root.append(el);
  document.body.append(root);
  const stop = trackScroll(el);
  el.scrollTop = 400;
  el.dispatchEvent(new Event("scroll"));
  el.scrollTop = 0; // what WebKit does when the element moves; no event yet
  restoreScroll(root);
  expect(el.scrollTop).toBe(400);
  stop();
  el.scrollTop = 0;
  el.dispatchEvent(new Event("scroll"));
  restoreScroll(root);
  expect(el.scrollTop).toBe(400);
  root.remove();
});
