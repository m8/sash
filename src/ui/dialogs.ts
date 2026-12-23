import { api } from "../api";
import { h } from "./dom";
import { errorText } from "./error_text";
import { openModal } from "./modal";

/** A dialog with a Cancel button and more buttons. Resolves with `cancelled` when it is closed. */
function dialog<T>(opts: {
  title: string;
  body: HTMLElement[];
  cancelled: T;
  cancelLabel?: string;
  buttons: Array<{ label: string; style?: string; value: () => T }>;
  /** Enter presses the last button. */
  enter?: boolean;
  focus?: HTMLElement;
}): Promise<T> {
  return new Promise((resolve) => {
    let result = opts.cancelled;
    const last = opts.buttons[opts.buttons.length - 1];
    const finish = (value: T) => {
      result = value;
      close();
    };
    const { modal, close } = openModal("dialog-modal", opts.title, {
      onClose: () => resolve(result),
      onEnter: opts.enter ? () => finish(last.value()) : undefined,
    });
    const body = h("div", "dialog-body");
    body.append(...opts.body);
    const foot = h("div", "dialog-foot");
    foot.append(h("button", "btn", { textContent: opts.cancelLabel ?? "Cancel", onclick: close }));
    for (const { label, style, value } of opts.buttons) {
      foot.append(h("button", `btn ${style ?? ""}`.trim(), { textContent: label, onclick: () => finish(value()) }));
    }
    modal.append(body, foot);
    if (opts.enter) (opts.focus ?? (foot.lastElementChild as HTMLElement)).focus();
  });
}

const messageBody = (message: string, detail?: string) => [
  h("div", "dialog-msg", { textContent: message }),
  ...(detail ? [h("div", "dialog-detail", { textContent: detail })] : []),
];

export function confirmDialog(opts: {
  title: string;
  message: string;
  detail?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  danger?: boolean;
}): Promise<boolean> {
  return dialog({
    title: opts.title,
    body: messageBody(opts.message, opts.detail),
    cancelled: false,
    cancelLabel: opts.cancelLabel,
    buttons: [{ label: opts.confirmLabel ?? "Confirm", style: opts.danger ? "danger" : "primary", value: () => true }],
    enter: true,
  });
}

export function choiceDialog<T extends string>(opts: {
  title: string;
  message: string;
  detail?: string;
  choices: Array<{ id: T; label: string; style?: "primary" | "danger" }>;
}): Promise<T | null> {
  return dialog<T | null>({
    title: opts.title,
    body: messageBody(opts.message, opts.detail),
    cancelled: null,
    buttons: opts.choices.map((c) => ({ label: c.label, style: c.style, value: () => c.id })),
  });
}

export function promptDialog(opts: {
  title: string;
  label?: string;
  placeholder?: string;
  defaultValue?: string;
  confirmLabel?: string;
}): Promise<string | null> {
  const input = h("input", "dialog-input", {
    type: "text",
    placeholder: opts.placeholder ?? "",
    value: opts.defaultValue ?? "",
  });
  const answer = dialog<string | null>({
    title: opts.title,
    body: [...(opts.label ? [h("div", "dialog-detail", { textContent: opts.label })] : []), input],
    cancelled: null,
    buttons: [{ label: opts.confirmLabel ?? "Save", style: "primary", value: () => input.value }],
    enter: true,
    focus: input,
  });
  input.select();
  return answer;
}

let toastHost: HTMLDivElement | null = null;

export function showToast(message: string, kind: "info" | "error" = "info") {
  if (!toastHost?.isConnected) {
    toastHost = document.createElement("div");
    toastHost.className = "toast-host";
    document.body.appendChild(toastHost);
  }
  const el = h("div", `toast-item${kind === "error" ? " err" : ""}`, { textContent: errorText(message) });
  if (kind === "error") {
    // It may name a file or a command to run, so it waits. Only the newest: old ones would pile up.
    toastHost.querySelector(".toast-item.err")?.remove();
    el.title = "Click to copy and close";
    el.onclick = () => {
      el.remove();
      void api.clipboardWrite(el.textContent ?? "").then(() => showToast("Copied"));
    };
    toastHost.appendChild(el);
    return;
  }
  toastHost.appendChild(el);
  window.setTimeout(() => {
    el.classList.add("fade");
    window.setTimeout(() => el.remove(), 220);
  }, 3600);
}
