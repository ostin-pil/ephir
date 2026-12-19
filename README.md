# ephir

*Ephir* is said like "ether" with an f: EH-feer. It is the Russian word for the ether (эфир), the medium once thought to join everything, and for being on air.

**A local app that links a project's inspirations, decisions, documents, work
sessions and assets into one graph you can walk.** Open an entry and see what it
came from and what it led to. Trace an asset back to the ruling that shaped it
and the inspiration behind that.

It reads a project's own files and never writes them. Its own data (notes,
links you add, layouts) lives in a store of its own, outside the project.

## Status

Steps 1 and 2 of the plan in `docs/design.md` are built. ephir reads a project
through its Markdown, register, decision-log and klin ledger adapters and lays
every entry out on a canvas: each page a frame, its entries cards inside. The
canvas is drawn with WebGL, so ten thousand entries pan and zoom at the
display's refresh rate. Select a card to see its links and open it in the
inspector; Ctrl/Cmd+K finds any entry and flies to it. The same entries are a
sortable table and a wall of pictures, with one shared filter and selection,
and each entry has a full page with its text, pictures, turning 3D models and
every link with the line it was read from. Press T on a card to trace it: the
chain back to what it came from and forward to what it led to lights up on the
canvas and narrows the table and the pictures. The store (hand placement,
notes) and the timeline come next.

## Running it

Node 24 or later.

```
npm install
npm run build
npm start                      # the demo project in demo/
npm start -- path/to/project   # any project with an ephir.json
```

Then open http://127.0.0.1:4870/. Press `?` for the keyboard. `npm run dev`
serves the page through Vite instead, for working on it. `npm test` runs the
tests.

To see it at scale, `node scripts/demo-large.ts` writes a made-up project of
about 10,000 entries and 30,000 links to `.cache/demo-large`; serve that with
`npm run dev -- .cache/demo-large` and open `/bench.html?r=webgl` (or
`?r=pixi`) for the renderer bench. `node scripts/bench-layout.ts` times the
layout engines.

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
