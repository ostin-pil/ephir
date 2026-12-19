// Every command in one registry: the keyboard, the command palette and the
// `?` help all read it, so a shortcut is shown wherever its command is.

import { h } from "./site.ts";

export interface Action {
  id: string;
  label: string;
  /** Shortcuts, as "mod+k", "shift+1", "/", "escape". `mod` is Ctrl, or Cmd on a Mac. */
  keys: string[];
  run: () => void;
  /** Whether the action applies right now. Absent means always. */
  when?: () => boolean;
  /** Shown in the palette. Default true. */
  palette?: boolean;
}

const actions: Action[] = [];
const MAC = /Mac|iPhone|iPad/.test(navigator.platform);

export function register(...list: Action[]) {
  for (const a of list) {
    const i = actions.findIndex((x) => x.id === a.id);
    if (i >= 0) actions[i] = a;
    else actions.push(a);
  }
}

export function allActions(): Action[] {
  return actions.filter((a) => !a.when || a.when());
}

export function keyLabel(key: string): string {
  return key
    .split("+")
    .map((k) => ({ mod: MAC ? "⌘" : "Ctrl", shift: "Shift", alt: MAC ? "⌥" : "Alt", escape: "Esc", enter: "Enter" })[k] ?? k.toUpperCase())
    .join(MAC ? "" : "+");
}

function eventKey(e: KeyboardEvent): string {
  const parts: string[] = [];
  if (e.ctrlKey || e.metaKey) parts.push("mod");
  if (e.altKey) parts.push("alt");
  let key = e.key.toLowerCase();
  if (key === " ") key = "space";
  // Shift is implied by characters such as "?" and "+", so only name it for letters and digits.
  if (e.shiftKey && /^[a-z0-9]$/.test(key)) parts.push("shift");
  if (e.shiftKey && /^digit\d$/i.test(e.code)) key = e.code.slice(5);
  parts.push(key);
  return parts.join("+");
}

function typing(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  return !!el && (el.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(el.tagName));
}

export function installKeys() {
  window.addEventListener("keydown", (e) => {
    const key = eventKey(e);
    // In a text field only Escape and the mod shortcuts act.
    if (typing(e.target) && key !== "escape" && !key.startsWith("mod+")) return;
    const action = allActions().find((a) => a.keys.includes(key));
    if (!action) return;
    e.preventDefault();
    action.run();
  });
}

let help: HTMLElement | null = null;

export function toggleHelp() {
  if (help) {
    help.remove();
    help = null;
    return;
  }
  help = h("div", { class: "overlay-panel help", role: "dialog", "aria-label": "Keyboard shortcuts" },
    h("h2", {}, "Keyboard"),
    h("dl", {},
      ...allActions()
        .filter((a) => a.keys.length)
        .flatMap((a) => [h("dt", {}, ...a.keys.map((k) => h("kbd", {}, keyLabel(k)))), h("dd", {}, a.label)]),
    ),
  );
  help.addEventListener("click", () => toggleHelp());
  document.body.append(help);
}

export function closeHelp(): boolean {
  if (!help) return false;
  toggleHelp();
  return true;
}
