/**
 * Gives the diff editor the size of its host. Monaco's own `layout()` measures an inner element whose height it
 * fixed itself, so the height would never change again. A hidden host has no size: then the last one stays.
 */
export function fitDiff(
  editor: { layout: (size: { width: number; height: number }) => void },
  host: { clientWidth: number; clientHeight: number },
) {
  const size = { width: host.clientWidth, height: host.clientHeight };
  if (size.width > 0 && size.height > 0) editor.layout(size);
}
