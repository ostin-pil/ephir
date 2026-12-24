// Light and dark. Every colour is a custom property in style.css, a
// light-dark() pair on one line, so the stylesheet is the only place a colour
// is written. The CSS follows by itself; what is drawn on a canvas asks for a
// colour by name here, and is told when the theme changes.
//
// The system's theme is used until the reader picks one, which is kept in this
// browser (web/public/theme-start.js applies it before the first paint).

export type Theme = "light" | "dark";

const KEY = "ephir-theme";
const system = matchMedia("(prefers-color-scheme: dark)");
const listeners = new Set<() => void>();
const resolved = new Map<string, string>();
let probe: HTMLElement | null = null;

export function theme(): Theme {
  const chosen = document.documentElement.dataset.theme;
  return chosen === "light" || chosen === "dark" ? chosen : system.matches ? "dark" : "light";
}

/** Picks a theme, or null to follow the system's again. */
export function setTheme(choice: Theme | null) {
  if (choice) document.documentElement.dataset.theme = choice;
  else delete document.documentElement.dataset.theme;
  try {
    if (choice) localStorage.setItem(KEY, choice);
    else localStorage.removeItem(KEY);
  } catch {
    // No storage: the choice lasts until the page is closed.
  }
  changed();
}

/** Whether the reader picked a theme, rather than following the system's. */
export const themeChosen = () => document.documentElement.dataset.theme !== undefined;

export function onTheme(fn: () => void) {
  listeners.add(fn);
}

function changed() {
  resolved.clear();
  for (const fn of listeners) fn();
}

system.addEventListener("change", () => {
  if (!themeChosen()) changed();
});

/**
 * A colour of style.css by its custom property, as "#rrggbb" in the current
 * theme. The property itself reads back as an unresolved light-dark() pair, so
 * an element is given the colour and asked what it became.
 */
export function colour(name: string): string {
  let value = resolved.get(name);
  if (value) return value;
  if (!probe) {
    probe = document.createElement("span");
    probe.hidden = true;
    document.documentElement.append(probe);
  }
  probe.style.color = `var(${name})`;
  const parts = getComputedStyle(probe).color.match(/[\d.]+/g) ?? ["0", "0", "0"];
  value = `#${parts.slice(0, 3).map((n) => Math.round(Number(n)).toString(16).padStart(2, "0")).join("")}`;
  resolved.set(name, value);
  return value;
}
