import { openDone } from "../open_timer";
import { api, basename } from "../api";
import { showToast } from "../ui/dialogs";
import { fileErrorText } from "../ui/error_text";
import { escapeHtml } from "../ui/html";
import { uiIcon } from "../ui/icons";
import { registerPane, type PaneContext, type PaneInstance, type PluginPaneInput } from "./registry";
import { h } from "../ui/dom";
import { trackScroll } from "../ui/scroll_place";
import { createMenu } from "../ui/menu";

const MIME: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  svg: "image/svg+xml",
  bmp: "image/bmp",
};

function bytesToBase64(bytes: Uint8Array): string {
  let bin = "";
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    bin += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return btoa(bin);
}

async function imageToPngBase64(img: HTMLImageElement, rawBytes: Uint8Array | null, ext: string): Promise<string> {
  // Always prefer raw bytes when already PNG so lossless pixels & metadata stay untouched
  if (ext === "png" && rawBytes && rawBytes.length > 0) {
    return bytesToBase64(rawBytes);
  }
  // Render via offscreen canvas to PNG so WebP, SVG, JPEG, GIF, BMP all paste cleanly into any OS app
  const w = img.naturalWidth || img.width;
  const h = img.naturalHeight || img.height;
  if (w > 0 && h > 0) {
    try {
      const canvas = document.createElement("canvas");
      canvas.width = w;
      canvas.height = h;
      const ctx2d = canvas.getContext("2d");
      if (ctx2d) {
        ctx2d.drawImage(img, 0, 0, w, h);
        const dataUrl = canvas.toDataURL("image/png");
        const comma = dataUrl.indexOf(",");
        if (comma >= 0) return dataUrl.slice(comma + 1);
      }
    } catch {}
  }
  if (rawBytes && rawBytes.length > 0) {
    return bytesToBase64(rawBytes);
  }
  throw new Error("image is not loaded yet");
}

/** One zoom step makes the image 25% larger or smaller, between 5% and 1600% of its pixels. */
export const stepImageZoom = (zoom: number, dir: 1 | -1): number =>
  Math.min(16, Math.max(0.05, dir > 0 ? zoom * 1.25 : zoom / 1.25));

export function registerImagePane() {
  registerPane({
    type: "image",
    label: "Image",
    mount(container: HTMLElement, pane: PluginPaneInput, _ctx: PaneContext): PaneInstance {
      const path = String(pane.props.path ?? "");
      const machine = (pane.props.machine as string | null) ?? null;
      const ext = path.split(".").pop()?.toLowerCase() ?? "png";

      const wrap = h("div", "pdf-pane", { tabIndex: 0 });

      const bar = h("div", "pdf-toolbar");

      const info = h("span", "pdf-info", { textContent: basename(path) });

      const spacer = document.createElement("span");
      spacer.style.flex = "1";

      const copyBtn = h("button", "icon-btn", { type: "button" });
      copyBtn.style.width = "auto";
      copyBtn.style.padding = "0 8px";
      copyBtn.style.gap = "5px";
      copyBtn.innerHTML = `${uiIcon("copy", 13)}<span>Copy Image</span>`;
      copyBtn.title = "Copy image to your PC clipboard (Ctrl+C)";

      const dlBtn = h("button", "icon-btn", { type: "button" });
      dlBtn.style.width = "auto";
      dlBtn.style.padding = "0 8px";
      dlBtn.style.gap = "5px";
      dlBtn.innerHTML = `${uiIcon("download", 13)}<span>Download</span>`;
      dlBtn.title = "Save image to ~/Downloads";

      const zoomOut = h("button", "icon-btn", { type: "button", innerHTML: uiIcon("zoomOut", 14), title: "Zoom out (-)" });
      const zoomLabel = h("button", "icon-btn", {
        type: "button",
        textContent: "Fit",
        title: "Fit to the pane (0) · actual size (1) · Ctrl+wheel zooms · drag moves",
      });
      zoomLabel.style.width = "auto";
      zoomLabel.style.padding = "0 6px";
      const zoomIn = h("button", "icon-btn", { type: "button", innerHTML: uiIcon("zoomIn", 14), title: "Zoom in (+)" });

      bar.append(info, spacer, zoomOut, zoomLabel, zoomIn, copyBtn, dlBtn);

      const scroll = h("div", "pdf-scroll");
      scroll.innerHTML = `<div class="pdf-status">Loading image…</div>`;

      wrap.append(bar, scroll);
      container.appendChild(wrap);

      let url: string | null = null;
      let rawBytes: Uint8Array | null = null;
      let loadedImg: HTMLImageElement | null = null;
      let disposed = false;
      let ctxMenu: HTMLDivElement | null = null;

      const closeCtx = () => {
        ctxMenu?.remove();
        ctxMenu = null;
      };
      window.addEventListener("click", closeCtx);

      const copyImageToClipboard = async () => {
        try {
          if (!loadedImg && !rawBytes) {
            await api.clipboardWriteImage({ path, machine });
          } else {
            const bytesB64 = await imageToPngBase64(loadedImg!, rawBytes, ext);
            await api.clipboardWriteImage({ bytesB64 });
          }
          showToast(`Copied ${basename(path)} to clipboard`, "info");
        } catch (err) {
          showToast(`Copy image failed: ${String(err)}`, "error");
        }
      };

      const downloadImage = async () => {
        showToast(`${machine ? "Downloading" : "Copying"} ${basename(path)}…`, "info");
        try {
          const saved = await api.fileDownload(path, machine, null);
          showToast(`Saved to ${saved.replace(/^\/home\/[^/]+/, "~")}`, "info");
        } catch (err) {
          showToast(`Download failed: ${String(err)}`, "error");
        }
      };

      copyBtn.onclick = () => void copyImageToClipboard();
      dlBtn.onclick = () => void downloadImage();

      // Zoom: null fits the image into the pane, a number is the scale of its own pixels (1 = 100%).
      let zoom: number | null = null;
      const naturalWidth = (img: HTMLImageElement) => img.naturalWidth || img.getBoundingClientRect().width || 1;
      const shownZoom = (img: HTMLImageElement) => zoom ?? img.getBoundingClientRect().width / naturalWidth(img);
      /** Sets the zoom and keeps the image point under (x, y) in place; the default is the middle of the pane. */
      const setZoom = (next: number | null, x?: number, y?: number) => {
        const img = loadedImg;
        if (!img) return;
        const box = scroll.getBoundingClientRect();
        const cx = x ?? box.left + box.width / 2;
        const cy = y ?? box.top + box.height / 2;
        const before = img.getBoundingClientRect();
        const fx = before.width ? (cx - before.left) / before.width : 0.5;
        const fy = before.height ? (cy - before.top) / before.height : 0.5;
        zoom = next;
        img.style.maxWidth = img.style.maxHeight = next === null ? "100%" : "none";
        img.style.width = next === null ? "" : `${Math.round(naturalWidth(img) * next)}px`;
        scroll.style.cursor = next === null ? "" : "grab";
        zoomLabel.textContent = next === null ? "Fit" : `${Math.round(next * 100)}%`;
        const after = img.getBoundingClientRect();
        scroll.scrollLeft += after.left + fx * after.width - cx;
        scroll.scrollTop += after.top + fy * after.height - cy;
      };
      const stepZoom = (dir: 1 | -1, x?: number, y?: number) => {
        if (loadedImg) setZoom(stepImageZoom(shownZoom(loadedImg), dir), x, y);
      };
      zoomOut.onclick = () => stepZoom(-1);
      zoomIn.onclick = () => stepZoom(1);
      zoomLabel.onclick = () => setZoom(null);

      const onWheel = (e: WheelEvent) => {
        if (!e.ctrlKey || e.deltaY === 0) return;
        e.preventDefault();
        stepZoom(e.deltaY < 0 ? 1 : -1, e.clientX, e.clientY);
      };
      const untrackScroll = trackScroll(scroll);
      scroll.addEventListener("wheel", onWheel, { passive: false });
      const onDblClick = (e: MouseEvent) => setZoom(zoom === null ? 1 : null, e.clientX, e.clientY);
      scroll.addEventListener("dblclick", onDblClick);

      // Drag moves a zoomed image.
      let drag: { x: number; y: number; left: number; top: number } | null = null;
      const onDragMove = (e: MouseEvent) => {
        if (!drag) return;
        scroll.scrollLeft = drag.left - (e.clientX - drag.x);
        scroll.scrollTop = drag.top - (e.clientY - drag.y);
      };
      const onDragEnd = () => {
        if (!drag) return;
        drag = null;
        scroll.style.cursor = zoom === null ? "" : "grab";
        window.removeEventListener("mousemove", onDragMove);
        window.removeEventListener("mouseup", onDragEnd);
      };
      const onDragStart = (e: MouseEvent) => {
        if (e.button !== 0 || zoom === null || drag) return;
        e.preventDefault();
        wrap.focus({ preventScroll: true });
        drag = { x: e.clientX, y: e.clientY, left: scroll.scrollLeft, top: scroll.scrollTop };
        scroll.style.cursor = "grabbing";
        window.addEventListener("mousemove", onDragMove);
        window.addEventListener("mouseup", onDragEnd);
      };
      scroll.addEventListener("mousedown", onDragStart);

      const onKeyDown = (e: KeyboardEvent) => {
        if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "c") {
          const sel = window.getSelection()?.toString();
          if (sel) return;
          e.preventDefault();
          e.stopPropagation();
          void copyImageToClipboard();
          return;
        }
        if (e.ctrlKey || e.metaKey || e.altKey) return;
        const act: Record<string, () => void> = {
          "+": () => stepZoom(1),
          "=": () => stepZoom(1),
          "-": () => stepZoom(-1),
          "0": () => setZoom(null),
          "1": () => setZoom(1),
        };
        if (!act[e.key]) return;
        e.preventDefault();
        act[e.key]();
      };
      wrap.addEventListener("keydown", onKeyDown);

      const onContextMenu = (e: MouseEvent) => {
        e.preventDefault();
        closeCtx();
        const { el: menu, item: addItem } = createMenu(closeCtx, {
          left: Math.min(e.clientX, window.innerWidth - 190),
          top: Math.min(e.clientY, window.innerHeight - 130),
        });
        addItem("Copy Image", () => void copyImageToClipboard());
        addItem("Download to ~/Downloads", () => void downloadImage());
        addItem("Copy Path", () => {
          void api.clipboardWrite(path);
          showToast("Copied path", "info");
        });
        document.body.appendChild(menu);
        ctxMenu = menu;
      };
      scroll.addEventListener("contextmenu", onContextMenu);

      const showBytes = (bytes: Uint8Array) => {
          rawBytes = bytes;
          const blob = new Blob([bytes.buffer as ArrayBuffer], { type: MIME[ext] ?? "image/png" });
          const old = url;
          url = URL.createObjectURL(blob);
          if (loadedImg) {
            loadedImg.src = url; // a new version of the picture: zoom and place stay
            if (old) URL.revokeObjectURL(old);
            return;
          }
          scroll.innerHTML = "";
          const img = h("img", "", { src: url });
          img.style.maxWidth = "100%";
          img.style.maxHeight = "100%";
          img.style.objectFit = "contain";
          img.style.margin = "auto"; // centred when small, and no part is cut off when larger than the pane
          img.style.flexShrink = "0";
          img.draggable = false;
          img.style.borderRadius = "4px";
          img.onload = () => {
            openDone(path);
            if (!disposed && img.naturalWidth > 0) {
              info.textContent = `${basename(path)} · ${img.naturalWidth} × ${img.naturalHeight}`;
            }
          };
          loadedImg = img;
          scroll.appendChild(img);
      };

      // Agents draw their plots again: look at the file every 2 s (5 s on remote machines) while it is visible.
      let shown = true;
      let checking = false;
      let stamp = "";
      const check = async () => {
        if (disposed || !shown || document.hidden || checking) return;
        checking = true;
        try {
          const now = await api.fileStat(path, machine);
          if (disposed || (now === stamp && loadedImg)) return;
          const bytes = await api.fileReadBytes(path, machine);
          // Empty or half written: the next look finds the finished file.
          if (disposed || (loadedImg && (bytes.length === 0 || now !== (await api.fileStat(path, machine))))) return;
          stamp = now;
          if (!disposed) showBytes(bytes);
        } catch (err) {
          if (!disposed && !loadedImg) {
            scroll.innerHTML = `<div class="pdf-status" style="color:var(--red)">${escapeHtml(fileErrorText(err))}</div>`;
          }
        } finally {
          checking = false;
        }
      };
      const timer = window.setInterval(() => void check(), machine ? 5000 : 2000);
      void check();

      return {
        focus: () => wrap.focus({ preventScroll: true }),
        setVisible: (v) => {
          if (v === shown) return;
          shown = v;
          if (v) void check();
        },
        dispose: () => {
          disposed = true;
          window.clearInterval(timer);
          closeCtx();
          window.removeEventListener("click", closeCtx);
          wrap.removeEventListener("keydown", onKeyDown);
          scroll.removeEventListener("contextmenu", onContextMenu);
          scroll.removeEventListener("wheel", onWheel);
          untrackScroll();
          scroll.removeEventListener("dblclick", onDblClick);
          scroll.removeEventListener("mousedown", onDragStart);
          onDragEnd();
          if (url) URL.revokeObjectURL(url);
        },
      };
    },
  });
}
