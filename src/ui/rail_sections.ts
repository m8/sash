/** Sidebar sections that an extension adds below the Extensions row. The sidebar mounts and removes them. */
export interface RailSectionInstance {
  /** The first child is the header: click collapses, drag reorders. */
  el: HTMLElement;
  closePopover?: () => void;
  dispose: () => void;
}

export interface RailSectionSpec {
  id: string;
  create: (opts: { onBeforeOpenPopover: () => void }) => RailSectionInstance;
}

const specs = new Map<string, RailSectionSpec>();
const listeners = new Set<() => void>();

/** A section that fails must not stop the others, nor the extension that registered it. */
function notify() {
  for (const fn of [...listeners]) {
    try {
      fn();
    } catch (e) {
      console.error("sidebar section", e);
    }
  }
}

export function registerRailSection(spec: RailSectionSpec): () => void {
  specs.set(spec.id, spec);
  notify();
  return () => {
    if (specs.get(spec.id) !== spec) return;
    specs.delete(spec.id);
    notify();
  };
}

export function listRailSections(): RailSectionSpec[] {
  return [...specs.values()];
}

export function subscribeRailSections(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
