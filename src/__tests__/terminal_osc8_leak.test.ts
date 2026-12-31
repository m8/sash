import { describe, expect, it } from "vitest";
import { Terminal } from "@xterm/xterm";
import { installOsc8MarkerGuard, MAX_OSC8_LINKS } from "../panes/terminal";

interface InternalOscLinkService {
  _dataByLinkId: Map<number, { id: number; data: { uri: string; id?: string }; lines: Array<{ line: number }> }>;
  _entriesWithId: Map<string, unknown>;
}

interface InternalBuffer {
  markers: Array<{ line: number; isDisposed: boolean }>;
}

interface InternalTermCore {
  _oscLinkService: InternalOscLinkService;
  _bufferService: {
    buffer: InternalBuffer;
    buffers: { normal: InternalBuffer; alt: InternalBuffer };
  };
}

const writeSync = (term: Terminal, data: string): Promise<void> =>
  new Promise((resolve) => term.write(data, resolve));

describe("xterm.js 5.5.0 OSC 8 hyperlink Marker leak guard", () => {
  it("prunes dead alt-screen OSC 8 markers while preserving live on-screen hyperlinks", async () => {
    const term = new Terminal({ cols: 80, rows: 24, allowProposedApi: true });
    installOsc8MarkerGuard(term);

    // Enter alt screen and simulate 1,026 TUI status-bar repaints with fresh OSC 8 link IDs
    // (the exact Claude Code / Antigravity repaint pattern that leaked ~1.9 KB/marker in xterm 5.5.0).
    await writeSync(term, "\x1b[?1049h");
    const totalRepaints = MAX_OSC8_LINKS * 2 + 2;
    let batch = "";
    for (let i = 0; i < totalRepaints; i++) {
      batch += `\x1b[1;1H\x1b[K\x1b]8;id=repaint-${i};https://example.com/item/${i}\x07Item ${i}\x1b]8;;\x07`;
      if ((i + 1) % 256 === 0 || i === totalRepaints - 1) {
        await writeSync(term, batch);
        batch = "";
      }
    }

    const core = (term as unknown as { _core: InternalTermCore })._core;
    const svc = core._oscLinkService;
    const altMarkers = core._bufferService.buffers.alt.markers;

    // Dead markers were swept down to just the live link(s), well below PRUNE_OSC8_LINKS_TO (256)
    expect(svc._dataByLinkId.size).toBeLessThanOrEqual(MAX_OSC8_LINKS);
    expect(altMarkers.length).toBeLessThan(20);
    expect(svc._entriesWithId.size).toBeLessThan(20);

    // The latest visible hyperlink on row 1 must remain intact and clickable
    const uris = [...svc._dataByLinkId.values()].map((e) => e.data.uri);
    expect(uris).toContain(`https://example.com/item/${totalRepaints - 1}`);
    expect(uris).not.toContain("https://example.com/item/0");

    term.dispose();
  });

  it("enforces hard FIFO cap when scrollback holds more distinct live links than MAX_OSC8_LINKS", async () => {
    const term = new Terminal({ cols: 80, rows: 24, scrollback: 2000, allowProposedApi: true });
    installOsc8MarkerGuard(term);

    let batch = "";
    for (let i = 0; i < 800; i++) {
      batch += `\x1b]8;;https://example.com/row/${i}\x07row ${i}\x1b]8;;\x07\r\n`;
      if ((i + 1) % 200 === 0) {
        await writeSync(term, batch);
        batch = "";
      }
    }

    const core = (term as unknown as { _core: InternalTermCore })._core;
    const svc = core._oscLinkService;
    const normalMarkers = core._bufferService.buffers.normal.markers;

    expect(svc._dataByLinkId.size).toBeLessThanOrEqual(MAX_OSC8_LINKS);
    expect(normalMarkers.length).toBeLessThanOrEqual(MAX_OSC8_LINKS);
    const uris = [...svc._dataByLinkId.values()].map((e) => e.data.uri);
    expect(uris).toContain("https://example.com/row/799");

    term.dispose();
  });
});
