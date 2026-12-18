# ephir is public: nothing from a project enters it

This repository is public on GitHub. ephir is built to read other projects, and
the owner's other projects are private. Nothing from any of them may enter
this repository: not in a file, a commit, a branch, a session log, a test, a
screenshot or a PR.

## What counts as "from a project"

Anything that came out of a repository ephir is pointed at, or out of the
owner's other repositories, including:

- text, quoted or paraphrased: rulings, sections, briefs, register rows, notes,
  session-log lines, commit messages
- names: the project's own name, its characters, places, people, works it
  cites, file and folder names, IDs such as `D-012` that belong to a real log
- pictures, models, audio, ledger records and the files they point at
- paths into a real project, and the shape of its tree when that identifies it
- numbers read from it: entry counts, link counts, timings that name the
  project

The design notes in `docs/design.md` describe the first project only as "a
game", and that is as far as a reference goes.

## How to work with a real project anyway

- **Tests, fixtures and screenshots use the demo project in `demo/`.** Its
  every word, name and picture is invented for ephir.
- **Point the app at a real project from outside.** Run it with the project's
  path; never copy a file from it into this tree, even to a scratch folder
  inside the repository.
- **A bug found on a real project is reproduced in the demo** with invented
  content of the same shape, then fixed and tested there.
- **A session log may say that a real project was read and whether it worked**,
  in general terms ("the decision-log adapter missed entries whose status sat
  after the title"). It never quotes the project, names it or lists its files.
- **The manifest format is generic.** An adapter option is added because some
  project could need it, described with demo examples.

## Before every commit and push

Read the diff. If a line came from somewhere other than ephir's own work or
the demo, it does not go in. When unsure, leave it out and ask the owner.
