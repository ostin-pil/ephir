// Shared by the server and the page, so it imports nothing from Node.

/** A GitHub-style anchor for a heading. */
export function slug(text: string): string {
  return text
    .toLowerCase()
    .replace(/[`*_~[\]()]/g, "")
    .replace(/[^\p{L}\p{N}\s-]/gu, "")
    .trim()
    .replace(/\s/g, "-");
}
