import { openDone, openStep } from "../../open_timer";
import * as pdfjsLib from "pdfjs-dist";
import pdfWorkerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import { api } from "../../api";
import { logger } from "../../log";
import { registerPane, type PaneContext, type PaneInstance, type PluginPaneInput } from "../../panes/registry";
import { uiIcon } from "../../ui/icons";
import { h } from "../../ui/dom";
import { trackScroll } from "../../ui/scroll_place";
import { findInPage, foldPage, type PageText } from "./pdf_find";

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

interface PageSlot {
  num: number;
  wrap: HTMLDivElement;
  canvas: HTMLCanvasElement;
  textDiv: HTMLDivElement;
  renderedKey: string;
  renderTask: pdfjsLib.RenderTask | null;
  renderGen: number;
  /** Page size in PDF points. */
  w: number;
  h: number;
  /** One element per text item, once the text layer is ready. */
  textEls: HTMLElement[];
  marks: Range[];
}

interface SearchHit {
  page: number;
  start: number;
  end: number;
}

// The browser paints these ranges (::highlight in style.css), so the selectable text stays untouched.
const makeHighlight = (name: string, priority: number): Highlight | null => {
  if (typeof Highlight === "undefined" || !CSS.highlights) return null;
  const hl = new Highlight();
  hl.priority = priority;
  CSS.highlights.set(name, hl);
  return hl;
};
const allHits = makeHighlight("pdf-hit", 0);
const currentHit = makeHighlight("pdf-hit-current", 1);

const textItems = (content: { items: unknown[] }) =>
  content.items.filter((it): it is { str: string; hasEOL?: boolean } => typeof (it as { str?: string }).str === "string");

const PAGE_MEM_KEY = "workbench.pdfPages.v1";

function loadSavedPage(key: string): number {
  try {
    const map = JSON.parse(localStorage.getItem(PAGE_MEM_KEY) || "{}");
    return Number.isInteger(map[key]) && map[key] >= 1 ? map[key] : 1;
  } catch {
    return 1;
  }
}

function savePage(key: string, page: number) {
  try {
    const map = JSON.parse(localStorage.getItem(PAGE_MEM_KEY) || "{}");
    map[key] = page;
    localStorage.setItem(PAGE_MEM_KEY, JSON.stringify(map));
  } catch {}
}

export function registerPdfPane() {
  registerPane({
    type: "pdf",
    label: "PDF Viewer",
    mount(container: HTMLElement, pane: PluginPaneInput, _ctx: PaneContext): PaneInstance {
      const path = String(pane.props.path ?? "");
      const machine = (pane.props.machine as string | null) ?? null;
      const memKey = `${machine ?? "local"}:${path}`;
      openStep(path, "start");

      const root = h("div", "pdf-pane");

      const toolbar = h("div", "pdf-toolbar");

      const prevBtn = h("button", "icon-btn", { innerHTML: uiIcon("chevronLeft", 14), title: "Previous page" });

      const pageInfo = document.createElement("span");
      pageInfo.style.minWidth = "64px";
      pageInfo.style.textAlign = "center";
      pageInfo.textContent = "…";

      const nextBtn = h("button", "icon-btn", { innerHTML: uiIcon("chevronRight", 14), title: "Next page" });

      const zoomOut = h("button", "icon-btn");
      zoomOut.innerHTML = uiIcon("zoomOut", 14);
      zoomOut.title = "Zoom out";

      const zoomLabel = h("button", "icon-btn", { textContent: "Fit", title: "Reset zoom to fit" });

      const zoomIn = h("button", "icon-btn");
      zoomIn.innerHTML = uiIcon("zoomIn", 14);
      zoomIn.title = "Zoom in";

      const searchInput = h("input", "", { type: "text", placeholder: "Find (Ctrl+F)…" });
      searchInput.title = "Enter: next match · Shift+Enter: previous · Esc: clear";

      const searchStatus = document.createElement("span");
      searchStatus.style.color = "var(--dim)";
      searchStatus.style.fontSize = "11px";

      const spacer = document.createElement("div");
      spacer.style.flex = "1";

      const reloadBtn = h("button", "icon-btn", { innerHTML: uiIcon("refresh", 14), title: "Reload PDF from disk" });

      toolbar.append(
        prevBtn,
        pageInfo,
        nextBtn,
        zoomOut,
        zoomLabel,
        zoomIn,
        searchInput,
        searchStatus,
        spacer,
        reloadBtn,
      );

      const scroll = h("div", "pdf-scroll", { tabIndex: -1 });

      root.append(toolbar, scroll);
      container.appendChild(root);

      let disposed = false;
      let doc: pdfjsLib.PDFDocumentProxy | null = null;
      let slots: PageSlot[] = [];
      let pageTexts: PageText[] = [];
      let currentPage = loadSavedPage(memKey);
      let zoomFactor = 1.0; // relative to fit-width
      let lastStamp = "";
      let lastWidth = 0;
      let hits: SearchHit[] = [];
      let hitIdx = -1;
      let hitQuery = "";
      let searchGen = 0;
      let searchTimer: number | null = null;
      let currentMark: Range | null = null;
      let revealHit = false;
      let docGen = 0;
      let loadGen = 0;
      let scrollRaf = 0;
      let pollInFlight = false;

      const setStatus = (msg: string, isError = false) => {
        scroll.innerHTML = "";
        const d = h("div", "pdf-status");
        if (isError) d.style.color = "var(--red)";
        d.textContent = msg;
        scroll.appendChild(d);
      };

      const computeScale = (pageWidthPts: number) => {
        const avail = Math.max(120, scroll.clientWidth - 40);
        return (avail / pageWidthPts) * zoomFactor;
      };

      const sizeSlot = (slot: PageSlot) => {
        const scale = computeScale(slot.w);
        slot.wrap.style.width = `${slot.w * scale}px`;
        slot.wrap.style.height = `${slot.h * scale}px`;
      };

      const currentRenderKey = () =>
        `${Math.max(120, Math.round(scroll.clientWidth - 40))}:${zoomFactor.toFixed(2)}`;

      const updateToolbar = () => {
        const total = doc?.numPages ?? 0;
        pageInfo.textContent = total ? `${currentPage} / ${total}` : "…";
        zoomLabel.textContent = Math.abs(zoomFactor - 1) < 0.02 ? "Fit" : `${Math.round(zoomFactor * 100)}%`;
      };

      const textLayers = new Map<HTMLDivElement, HTMLDivElement>();
      let isPointerDown = false;
      let prevRange: Range | null = null;

      const resetEndDiv = (endDiv: HTMLDivElement, layer: HTMLDivElement) => {
        if (endDiv.parentNode !== layer || layer.lastChild !== endDiv) {
          layer.append(endDiv);
        }
        endDiv.style.width = "";
        endDiv.style.height = "";
        layer.classList.remove("selecting");
      };

      const resetAllSelections = () => {
        textLayers.forEach(resetEndDiv);
        prevRange = null;
      };

      const onDocPointerDown = (e: PointerEvent) => {
        isPointerDown = true;
        const target = e.target as HTMLElement | null;
        const layer = target?.closest<HTMLDivElement>(".pdf-text-layer");
        if (layer && textLayers.has(layer)) {
          layer.classList.add("selecting");
        }
      };

      const onDocPointerUp = () => {
        isPointerDown = false;
        resetAllSelections();
      };

      const onWinBlur = () => {
        isPointerDown = false;
        resetAllSelections();
      };

      const onDocKeyUp = () => {
        if (!isPointerDown) resetAllSelections();
      };

      // Official PDF.js WebKit/Blink selection-stabilizer:
      // repositions `.endOfContent` right next to the active selection anchor so dragging across
      // whitespace or two-column gaps never jumps selection to the end of the page.
      const onDocSelectionChange = () => {
        if (disposed || textLayers.size === 0) return;
        const sel = document.getSelection();
        if (!sel || sel.rangeCount === 0) {
          resetAllSelections();
          return;
        }
        const activeLayers = new Set<HTMLDivElement>();
        for (let i = 0; i < sel.rangeCount; i++) {
          const r = sel.getRangeAt(i);
          for (const layer of textLayers.keys()) {
            if (!activeLayers.has(layer) && r.intersectsNode(layer)) {
              activeLayers.add(layer);
            }
          }
        }
        if (activeLayers.size === 0) {
          resetAllSelections();
          return;
        }
        for (const [layer, endDiv] of textLayers) {
          if (activeLayers.has(layer)) layer.classList.add("selecting");
          else resetEndDiv(endDiv, layer);
        }

        try {
          const range = sel.getRangeAt(0);
          const modifyStart = Boolean(
            prevRange &&
              (range.compareBoundaryPoints(Range.END_TO_END, prevRange) === 0 ||
                range.compareBoundaryPoints(Range.START_TO_END, prevRange) === 0),
          );
          let anchor: Node | null = modifyStart ? range.startContainer : range.endContainer;
          if (anchor && anchor.nodeType === Node.TEXT_NODE) {
            anchor = anchor.parentNode;
          }
          const anchorEl = anchor as HTMLElement | null;
          const parentLayer = anchorEl?.closest<HTMLDivElement>(".pdf-text-layer") ?? null;
          const endDiv = parentLayer ? textLayers.get(parentLayer) : undefined;
          if (endDiv && parentLayer && anchorEl && anchorEl !== parentLayer && anchorEl.parentElement) {
            endDiv.style.width = parentLayer.style.width;
            endDiv.style.height = parentLayer.style.height;
            anchorEl.parentElement.insertBefore(endDiv, modifyStart ? anchorEl : anchorEl.nextSibling);
          }
          prevRange = range.cloneRange();
        } catch {
          prevRange = null;
        }
      };

      const onScrollCopy = (e: ClipboardEvent) => {
        const sel = document.getSelection();
        if (!sel || sel.isCollapsed) return;
        const text = sel.toString().replace(/\0/g, "");
        if (text && e.clipboardData) {
          e.clipboardData.setData("text/plain", text);
          e.preventDefault();
        }
      };

      document.addEventListener("pointerdown", onDocPointerDown);
      document.addEventListener("pointerup", onDocPointerUp);
      window.addEventListener("blur", onWinBlur);
      document.addEventListener("keyup", onDocKeyUp);
      document.addEventListener("selectionchange", onDocSelectionChange);
      scroll.addEventListener("copy", onScrollCopy);

      const releaseSlotCanvas = (slot: PageSlot) => {
        if (slot.renderTask) {
          try {
            slot.renderTask.cancel();
          } catch {}
          slot.renderTask = null;
        }
        slot.renderGen++;
        if (slot.canvas.width !== 0 || slot.canvas.height !== 0) {
          slot.canvas.width = 0;
          slot.canvas.height = 0;
        }
        textLayers.delete(slot.textDiv);
        slot.renderedKey = "";
      };

      const renderPageSlot = async (slot: PageSlot) => {
        const activeDoc = doc;
        const myDocGen = docGen;
        if (!activeDoc || disposed) return;
        const targetKey = currentRenderKey();
        // Only skip if already rendered for this viewport width + zoom AND the canvas backing store is intact.
        if (
          slot.renderedKey === targetKey &&
          slot.canvas.width > 0 &&
          slot.canvas.height > 0
        ) {
          return;
        }

        // Cancel any superseded render on this page slot
        if (slot.renderTask) {
          try {
            slot.renderTask.cancel();
          } catch {}
          slot.renderTask = null;
        }
        const myGen = ++slot.renderGen;

        try {
          const page = await activeDoc.getPage(slot.num);
          if (disposed || myDocGen !== docGen || myGen !== slot.renderGen) return;

          const baseVp = page.getViewport({ scale: 1 });
          slot.w = baseVp.width;
          slot.h = baseVp.height;
          const scale = computeScale(slot.w);
          const dpr = Math.min(window.devicePixelRatio || 1, 2);
          const vp = page.getViewport({ scale });

          sizeSlot(slot);

          // Double-buffer onto an offscreen canvas so the visible page NEVER flashes blank white
          // if a render is cancelled or interrupted mid-flight!
          const off = document.createElement("canvas");
          const pxW = Math.max(1, Math.floor(vp.width * dpr));
          const pxH = Math.max(1, Math.floor(vp.height * dpr));
          off.width = pxW;
          off.height = pxH;
          // Drawn in normal memory: on the graphics card WebKitGTK loses the scale and colours partway through
          // a page with many small drawings, such as plots with Type 3 fonts.
          const offCtx = off.getContext("2d", { willReadFrequently: true });
          if (!offCtx) return;
          offCtx.setTransform(dpr, 0, 0, dpr, 0, 0);

          const task = page.render({ canvasContext: offCtx, viewport: vp });
          slot.renderTask = task;
          await task.promise;
          if (slot.renderTask === task) slot.renderTask = null;
          if (disposed || myDocGen !== docGen || myGen !== slot.renderGen) return;

          // Blit completed bitmap atomically onto the visible canvas
          slot.canvas.width = pxW;
          slot.canvas.height = pxH;
          slot.canvas.style.width = `${vp.width}px`;
          slot.canvas.style.height = `${vp.height}px`;
          // Kept in normal memory: WebKitGTK loses a canvas on the graphics card when its pane moves in the
          // page, and a page of the same size is not drawn again. It then stays white.
          const visCtx = slot.canvas.getContext("2d", { willReadFrequently: true });
          if (!visCtx) return;
          visCtx.setTransform(1, 0, 0, 1, 0, 0);
          visCtx.drawImage(off, 0, 0);
          openDone(path);
          off.width = 0;
          off.height = 0;

          // Mark renderedKey ONLY after the visible canvas actually holds the painted page!
          slot.renderedKey = targetKey;

          // Selectable TextLayer aligned pixel-for-pixel with the rendered page canvas
          textLayers.delete(slot.textDiv);
          slot.textEls = [];
          markHits(slot);
          slot.textDiv.innerHTML = "";
          slot.textDiv.classList.remove("selecting");
          slot.textDiv.style.width = `${vp.width}px`;
          slot.textDiv.style.height = `${vp.height}px`;
          slot.textDiv.style.setProperty("--scale-factor", String(vp.scale));
          const textContent = await page.getTextContent();
          if (disposed || myDocGen !== docGen || myGen !== slot.renderGen) return;
          pageTexts[slot.num - 1] ??= foldPage(textItems(textContent));

          const tl = new pdfjsLib.TextLayer({
            textContentSource: textContent,
            container: slot.textDiv,
            viewport: vp,
          });
          await tl.render();
          if (disposed || myDocGen !== docGen || myGen !== slot.renderGen) return;
          const endDiv = h("div", "endOfContent");
          slot.textDiv.append(endDiv);
          textLayers.set(slot.textDiv, endDiv);
          slot.textEls = tl.textDivs;
          markHits(slot);

          const annotations = await page.getAnnotations();
          if (disposed || myDocGen !== docGen || myGen !== slot.renderGen) return;
          slot.wrap.querySelectorAll(".pdf-link").forEach((el) => el.remove());
          for (const a of annotations) {
            if (a.subtype !== "Link" || !(a.url || a.dest)) continue;
            const [x1, y1, x2, y2] = vp.convertToViewportRectangle(a.rect);
            const link = h("a", "pdf-link", { title: a.url ?? "" });
            link.style.left = `${Math.min(x1, x2)}px`;
            link.style.top = `${Math.min(y1, y2)}px`;
            link.style.width = `${Math.abs(x2 - x1)}px`;
            link.style.height = `${Math.abs(y2 - y1)}px`;
            link.onclick = () => void (a.url ? api.openExternalUrl(a.url) : goToDest(a.dest)).catch(() => {});
            slot.wrap.append(link);
          }
        } catch (err: unknown) {
          // Ignore expected RenderingCancelledException; leave renderedKey untouched so retries work!
          const name = (err as { name?: string })?.name ?? "";
          if (name !== "RenderingCancelledException") {
            slot.renderedKey = "";
            logger.warn("pdf", `Page ${slot.num} of ${path} was not drawn: ${String(err)}`);
          }
        }
      };

      // Deterministic viewport-driven page renderer + LRU canvas eviction so WebKitGTK never
      // runs out of GPU canvas memory and visible pages never get stuck blank white!
      const syncVisiblePages = () => {
        if (disposed || !doc || slots.length === 0) return;
        const viewTop = scroll.scrollTop;
        const viewH = scroll.clientHeight;
        if (viewH < 40) return;
        // The pane changed its width while the tab was hidden or moved. Size all pages first: drawing only the
        // near ones at the new width would shift the page that the user reads.
        if (scroll.clientWidth >= 100 && Math.abs(scroll.clientWidth - lastWidth) >= 6) return rerenderVisible();
        const viewBot = viewTop + viewH;
        const renderMargin = Math.max(500, viewH);

        let bestPage = currentPage;
        let bestDist = Infinity;
        const viewMid = viewTop + viewH / 2;

        const visibleNums: number[] = [];
        for (const slot of slots) {
          const top = slot.wrap.offsetTop;
          const h = slot.wrap.offsetHeight || 1;
          const bot = top + h;
          if (bot >= viewTop - renderMargin && top <= viewBot + renderMargin) {
            visibleNums.push(slot.num);
          }
          const mid = top + h / 2;
          const dist = Math.abs(mid - viewMid);
          if (dist < bestDist) {
            bestDist = dist;
            bestPage = slot.num;
          }
        }

        if (bestPage !== currentPage) {
          currentPage = bestPage;
          savePage(memKey, currentPage);
          updateToolbar();
        }

        // Render visible + nearby pages (closest to viewport center first)
        const wantSet = new Set<number>(visibleNums);
        wantSet.add(currentPage);
        if (currentPage > 1) wantSet.add(currentPage - 1);
        if (currentPage < slots.length) wantSet.add(currentPage + 1);

        const ordered = [...wantSet].sort(
          (a, b) => Math.abs(a - currentPage) - Math.abs(b - currentPage),
        );
        for (const num of ordered) {
          const slot = slots[num - 1];
          if (slot) renderPageSlot(slot).catch(() => {});
        }

        // Evict distant canvases (> 4 pages away) so WebKitGTK never exhausts GPU canvas memory
        for (const slot of slots) {
          if (Math.abs(slot.num - currentPage) > 4 && !wantSet.has(slot.num)) {
            releaseSlotCanvas(slot);
          }
        }
      };

      const scheduleSyncVisible = () => {
        if (scrollRaf || disposed) return;
        scrollRaf = requestAnimationFrame(() => {
          scrollRaf = 0;
          syncVisiblePages();
        });
      };

      scroll.addEventListener("scroll", scheduleSyncVisible, { passive: true });
      const untrackScroll = trackScroll(scroll);

      /** `y` is the distance from the top of the page in pixels. */
      const jumpToPage = (n: number, y = 0) => {
        if (!doc || slots.length === 0) return;
        const target = Math.max(1, Math.min(doc.numPages, n));
        currentPage = target;
        savePage(memKey, target);
        updateToolbar();
        const slot = slots[target - 1];
        if (slot) {
          scroll.scrollTop = Math.max(0, slot.wrap.offsetTop - 16 + y);
          scheduleSyncVisible();
        }
      };

      /** Follows a link inside the document, such as a citation or a section number. */
      const goToDest = async (dest: string | unknown[]) => {
        const activeDoc = doc;
        const target = typeof dest === "string" ? await activeDoc?.getDestination(dest) : dest;
        if (!activeDoc || !target) return;
        const ref = target[0] as number | Parameters<typeof activeDoc.getPageIndex>[0];
        const num = (typeof ref === "number" ? ref : await activeDoc.getPageIndex(ref)) + 1;
        const page = await activeDoc.getPage(num);
        if (disposed || doc !== activeDoc) return;
        const kind = (target[1] as { name?: string } | undefined)?.name ?? "";
        const top = kind === "XYZ" ? target[3] : kind === "FitH" || kind === "FitBH" ? target[2] : null;
        const vp = page.getViewport({ scale: computeScale(page.getViewport({ scale: 1 }).width) });
        jumpToPage(num, typeof top === "number" ? Math.max(0, vp.convertToViewportPoint(0, top)[1]) : 0);
      };

      const loadPdf = async (preservePage: boolean) => {
        const myLoadGen = ++loadGen;
        const targetPage = preservePage ? currentPage : loadSavedPage(memKey);
        const savedScrollTop = preservePage ? scroll.scrollTop : 0;
        if (!doc) {
          setStatus(machine ? `Copying ${path} from ${machine}…` : `Loading ${path}…`);
        }
        let task: pdfjsLib.PDFDocumentLoadingTask | null = null;
        try {
          const [stamp, bytes] = await Promise.all([
            api.fileStat(path, machine).catch(() => ""),
            api.fileReadBytes(path, machine),
          ]);
          if (disposed || myLoadGen !== loadGen) return;

          openStep(path, "read");
          task = pdfjsLib.getDocument({ data: bytes });
          const nextDoc = await task.promise;
          openStep(path, "parsed");
          if (disposed || myLoadGen !== loadGen) return;
          // Only update lastStamp once the new PDF parsed cleanly (so half-written pdflatex builds retry!)
          lastStamp = stamp;

          const firstPage = await nextDoc.getPage(1);
          if (disposed || myLoadGen !== loadGen) return;
          const firstVp = firstPage.getViewport({ scale: 1 });
          docGen++;
          for (const s of slots) {
            releaseSlotCanvas(s);
            s.textEls = [];
            markHits(s);
          }
          if (doc) doc.destroy();
          doc = nextDoc;
          task = null;
          pageTexts = new Array(doc.numPages);

          scroll.innerHTML = "";
          slots = [];

          lastWidth = scroll.clientWidth;

          for (let i = 1; i <= doc.numPages; i++) {
            const wrap = h("div", "pdf-page-wrap");
            wrap.dataset.pageNum = String(i);

            const canvas = document.createElement("canvas");
            const textDiv = h("div", "pdf-text-layer");
            wrap.append(canvas, textDiv);
            scroll.appendChild(wrap);

            slots.push({
              num: i,
              wrap,
              canvas,
              textDiv,
              renderedKey: "",
              renderTask: null,
              renderGen: 0,
              w: firstVp.width,
              h: firstVp.height,
              textEls: [],
              marks: [],
            });
            sizeSlot(slots[i - 1]);
          }
          if (hitQuery) void runSearch(false);

          currentPage = Math.max(1, Math.min(doc.numPages, targetPage));
          updateToolbar();
          requestAnimationFrame(() => {
            if (disposed || myLoadGen !== loadGen) return;
            if (preservePage && savedScrollTop > 0) {
              scroll.scrollTop = savedScrollTop;
              syncVisiblePages();
            } else {
              jumpToPage(currentPage);
            }
          });
        } catch (err) {
          // On background auto-reload (e.g. pdflatex mid-compile), keep the current valid PDF visible!
          if (!disposed && myLoadGen === loadGen && !doc) {
            setStatus(`Could not open PDF: ${String(err)}`, true);
          }
        } finally {
          // Not shown, for example because LaTeX was still writing the file: its worker would stay for ever.
          void task?.destroy().catch(() => {});
        }
      };

      /** Colors the matches on a page. Does nothing until the text layer of the page is ready. */
      const markHits = (slot: PageSlot) => {
        for (const r of slot.marks) {
          allHits?.delete(r);
          currentHit?.delete(r);
        }
        slot.marks = [];
        const text = pageTexts[slot.num - 1];
        if (!text || slot.textEls.length === 0) return;
        hits.forEach((hit, i) => {
          if (hit.page !== slot.num) return;
          const first = slot.textEls[text.item[hit.start]]?.firstChild;
          const last = slot.textEls[text.item[hit.end - 1]]?.firstChild;
          if (!first || !last) return;
          const r = document.createRange();
          r.setStart(first, text.from[hit.start]);
          r.setEnd(last, text.to[hit.end - 1]);
          slot.marks.push(r);
          allHits?.add(r);
          if (i !== hitIdx) return;
          currentMark = r;
          currentHit?.add(r);
          if (revealHit) scrollToMark(r);
        });
      };

      const scrollToMark = (r: Range) => {
        revealHit = false;
        const box = scroll.getBoundingClientRect();
        const at = r.getBoundingClientRect();
        if (at.top < box.top + 24 || at.bottom > box.bottom - 24) scroll.scrollTop += at.top - box.top - box.height / 3;
        if (at.left < box.left || at.right > box.right) scroll.scrollLeft += at.left - box.left - box.width / 3;
      };

      const showHits = (jump: boolean) => {
        searchStatus.textContent = !hitQuery ? "" : hits.length ? `${hitIdx + 1}/${hits.length}` : "No matches";
        currentMark = null;
        revealHit = jump && hits.length > 0;
        for (const slot of slots) markHits(slot);
        // The page is not drawn yet: go there, and markHits() scrolls to the match when its text is ready.
        if (revealHit && !currentMark) jumpToPage(hits[hitIdx].page);
      };

      const runSearch = async (jump = true) => {
        const myGen = ++searchGen;
        const activeDoc = doc;
        const query = searchInput.value.trim();
        const found: SearchHit[] = [];
        if (activeDoc && query) {
          for (let i = 1; i <= activeDoc.numPages; i++) {
            if (!pageTexts[i - 1]) {
              const content = await (await activeDoc.getPage(i)).getTextContent();
              if (disposed || doc !== activeDoc || myGen !== searchGen) return;
              pageTexts[i - 1] ??= foldPage(textItems(content));
            }
            for (const [start, end] of findInPage(pageTexts[i - 1], query)) found.push({ page: i, start, end });
          }
        }
        hits = found;
        hitQuery = query;
        hitIdx = Math.max(0, found.findIndex((x) => x.page >= currentPage));
        showHits(jump);
      };

      const stepSearch = (step: number) => {
        if (searchTimer !== null) window.clearTimeout(searchTimer);
        searchTimer = null;
        if (searchInput.value.trim() !== hitQuery) {
          runSearch().catch(() => {});
        } else if (hits.length > 0) {
          hitIdx = (hitIdx + step + hits.length) % hits.length;
          showHits(true);
        }
      };

      const rerenderVisible = (force = false) => {
        const w = scroll.clientWidth;
        if (!force && Math.abs(w - lastWidth) < 6) {
          scheduleSyncVisible();
          return;
        }
        if (w < 100) return;
        lastWidth = w;
        updateToolbar();
        // Keep the same spot of the page in the middle of the pane.
        const mid = slots[currentPage - 1]?.wrap;
        const spotY = mid ? (scroll.scrollTop + scroll.clientHeight / 2 - mid.offsetTop) / (mid.offsetHeight || 1) : 0;
        const spotX = (scroll.scrollLeft + w / 2) / (scroll.scrollWidth || 1);
        for (const slot of slots) {
          sizeSlot(slot);
          slot.renderedKey = "";
        }
        if (mid) scroll.scrollTop = mid.offsetTop + spotY * mid.offsetHeight - scroll.clientHeight / 2;
        scroll.scrollLeft = spotX * scroll.scrollWidth - w / 2;
        scheduleSyncVisible();
      };

      prevBtn.onclick = () => jumpToPage(currentPage - 1);
      nextBtn.onclick = () => jumpToPage(currentPage + 1);
      zoomOut.onclick = () => {
        zoomFactor = Math.max(0.5, zoomFactor - 0.15);
        rerenderVisible(true);
      };
      zoomIn.onclick = () => {
        zoomFactor = Math.min(3.0, zoomFactor + 0.15);
        rerenderVisible(true);
      };
      zoomLabel.onclick = () => {
        zoomFactor = 1.0;
        rerenderVisible(true);
      };
      reloadBtn.onclick = () => loadPdf(true);
      searchInput.addEventListener("keydown", (e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          stepSearch(e.shiftKey ? -1 : 1);
        } else if (e.key === "Escape") {
          e.preventDefault();
          searchInput.value = "";
          runSearch(false).catch(() => {});
          scroll.focus({ preventScroll: true });
        }
      });
      searchInput.addEventListener("input", () => {
        if (searchTimer !== null) window.clearTimeout(searchTimer);
        searchTimer = window.setTimeout(() => {
          searchTimer = null;
          if (searchInput.value.trim() !== hitQuery) runSearch().catch(() => {});
        }, 250);
      });
      root.addEventListener("keydown", (e) => {
        if (!e.ctrlKey || e.shiftKey || e.altKey || e.key.toLowerCase() !== "f") return;
        e.preventDefault();
        e.stopPropagation();
        const sel = document.getSelection()?.toString().trim() ?? "";
        if (sel && sel.length <= 80 && !sel.includes("\n") && document.activeElement !== searchInput) {
          searchInput.value = sel;
          runSearch().catch(() => {});
        }
        searchInput.focus();
        searchInput.select();
      });

      let resizeTimer: number | null = null;
      const ro = new ResizeObserver(() => {
        if (resizeTimer) window.clearTimeout(resizeTimer);
        resizeTimer = window.setTimeout(() => {
          if (!disposed && doc && Math.abs(zoomFactor - 1.0) < 0.02) rerenderVisible(false);
        }, 180);
      });
      ro.observe(scroll);

      let isVisible = true;
      let canvasHibernateTimer: number | null = null;

      const checkReloadOnce = async () => {
        if (disposed || !isVisible || document.hidden || pollInFlight) return;
        pollInFlight = true;
        try {
          const st = await api.fileStat(path, machine);
          if (!disposed && lastStamp && st && st !== lastStamp) {
            await loadPdf(true);
          }
        } catch {
        } finally {
          pollInFlight = false;
        }
      };

      // Auto-reload when the PDF changes on disk (local or remote SSH), preserving page!
      // Skips polling completely while the PDF's View or tab is hidden.
      const pollId = window.setInterval(() => {
        void checkReloadOnce();
      }, machine ? 5000 : 2000);

      loadPdf(false);

      return {
        focus: () => {
          scroll.focus({ preventScroll: true });
          scheduleSyncVisible();
        },
        resize: () => {
          if (!isVisible) return;
          if (doc && Math.abs(zoomFactor - 1.0) < 0.02) rerenderVisible(false);
          else scheduleSyncVisible();
        },
        setVisible: (visible: boolean) => {
          if (disposed || visible === isVisible) return;
          isVisible = visible;
          if (!visible) {
            if (canvasHibernateTimer !== null) window.clearTimeout(canvasHibernateTimer);
            canvasHibernateTimer = window.setTimeout(() => {
              canvasHibernateTimer = null;
              if (!disposed && !isVisible) {
                for (const s of slots) releaseSlotCanvas(s);
              }
            }, 2000);
          } else {
            if (canvasHibernateTimer !== null) {
              window.clearTimeout(canvasHibernateTimer);
              canvasHibernateTimer = null;
            }
            scheduleSyncVisible();
            void checkReloadOnce();
          }
        },
        dispose: () => {
          disposed = true;
          docGen++;
          window.clearInterval(pollId);
          if (canvasHibernateTimer !== null) {
            window.clearTimeout(canvasHibernateTimer);
            canvasHibernateTimer = null;
          }
          if (resizeTimer) window.clearTimeout(resizeTimer);
          if (searchTimer !== null) window.clearTimeout(searchTimer);
          if (scrollRaf) cancelAnimationFrame(scrollRaf);
          scroll.removeEventListener("scroll", scheduleSyncVisible);
          untrackScroll();
          scroll.removeEventListener("copy", onScrollCopy);
          document.removeEventListener("pointerdown", onDocPointerDown);
          document.removeEventListener("pointerup", onDocPointerUp);
          window.removeEventListener("blur", onWinBlur);
          document.removeEventListener("keyup", onDocKeyUp);
          document.removeEventListener("selectionchange", onDocSelectionChange);
          textLayers.clear();
          ro.disconnect();
          for (const s of slots) {
            releaseSlotCanvas(s);
            s.textEls = [];
            markHits(s);
          }
          doc?.destroy();
        },
      };
    },
  });
}
