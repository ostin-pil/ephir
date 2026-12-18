# ephir

*Ephir* is said like "ether" with an f: EH-feer. It is the Russian word for the ether (эфир), the medium once thought to join everything, and for being on air.

**A local app that links a project's inspirations, decisions, documents, work
sessions and assets into one graph you can walk.** Open an entry and see what it
came from and what it led to. Trace an asset back to the ruling that shaped it
and the inspiration behind that.

It reads a project's own files and never writes them. Its own data (notes,
links you add, layouts) lives in a store of its own, outside the project.

## Status

Design only. `docs/design.md` is the spec: the model, the sources it reads, the
four core views (entry page, trace, graph, timeline) and the extensions on top
(hubs, a board). Nothing is built yet.

## Tools

`scripts/namegen.py` generates names from a set of tags, scores them and checks
each on PyPI, npm and GitHub. It shortlisted names for this repository, and the owner chose `ephir` from its variants of *efir*: free on PyPI, npm and GitHub on 2026-12-18.

```
python -I scripts/namegen.py --tags link,trace,graph,timeline --check 20
```

## Licence

MIT.
