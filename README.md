# ephir

*Ephir* is said like "ether" with an f: EH-feer. It is the Russian word for the ether (эфир), the medium once thought to join everything, and for being on air.

**A local app that links a project's inspirations, decisions, documents, work
sessions and assets into one graph you can walk.** Open an entry and see what it
came from and what it led to. Trace an asset back to the ruling that shaped it
and the inspiration behind that.

It reads a project's own files and never writes them. Its own data (notes,
links you add, layouts) lives in a store of its own, outside the project.

## Status

Step 1 of the plan in `docs/design.md` is built: the index and the entry page.
ephir reads a project through its Markdown, register, decision-log and klin
ledger adapters, resolves every ID, tag, wikilink and path to an entry, and
serves a page that lists every entry and opens each one with its text, its
pictures, and what it links to and what links to it, each link with the line
it was read from. The trace, the graph, the timeline and the store come next.

## Running it

Node 24 or later.

```
npm install
npm run build
npm start                      # the demo project in demo/
npm start -- path/to/project   # any project with an ephir.json
```

Then open http://127.0.0.1:4870/. `npm run dev` serves the page through Vite
instead, for working on it. `npm test` runs the tests.

A project describes its sources in an `ephir.json` at its root; `demo/ephir.json`
is an example. The demo project, Fernhollow, is made up, so the tests and
screenshots never need a real one.

## Tools

`scripts/namegen.py` generates names from a set of tags, scores them and checks
each on PyPI, npm and GitHub. It shortlisted names for this repository, and the owner chose `ephir` from its variants of *efir*: free on PyPI, npm and GitHub on 2026-12-18.

```
python -I scripts/namegen.py --tags link,trace,graph,timeline --check 20
```

## Licence

MIT.
