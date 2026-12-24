// Sets the reader's chosen theme before the first paint, so the page never
// flashes the other one. Runs before any module; web/theme.ts owns the choice.
try {
  const choice = localStorage.getItem("ephir-theme");
  if (choice === "light" || choice === "dark") document.documentElement.dataset.theme = choice;
} catch {
  // No storage: the system's theme it is.
}
