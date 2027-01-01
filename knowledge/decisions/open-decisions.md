<!-- prose-check: skip bold-colon-opener -->
# Open Decisions

Tracks matters surfaced and acknowledged but not yet decided. Distinct from:

- **`issues.md`**, concrete bugs or regressions with a fix shape. Move an entry
  here to `issues.md` once the decision is made and the work is scoped.
- **Session logs**, what happened in a given session.

An entry belongs here when *we know it exists* but *we have not yet decided what
to do about it*. Close it (delete or strike through) once decided, leaving a
one-line resolution note pointing to the resulting `ISS-NNN`, commit, or session
log. The knowledge-audit skill points unpromoted session learnings here.

## Format

```
## OD-NNN: Short title
**Surfaced**: session N / commit / report
**Status**: needs data | needs decision | needs scope | parked
**Trigger to revisit**: the empirical or external event that should unblock the decision

**Context**: what surfaced this and why it isn't a one-liner.

**Options**:
- A: …
- B: …

**Open question**: the single thing a person needs to answer.
```

## Status values

- `needs data`, answer is empirical; revisit after the next measurement or run.
- `needs decision`, non-empirical; a person has to choose.
- `needs scope`, work shape is unclear (effort vs payoff TBD).
- `parked`, known and deliberately deferred; the trigger event is in the future.

---

<!-- Add entries below. Number them sequentially: OD-001, OD-002, ... -->

## OD-001: Is the canvas fast enough on a slower machine?
**Surfaced**: session 1, carried to session 8
**Status**: needs data
**Trigger to revisit**: a machine without a fast GPU is at hand

**Context**: every number in `docs/design.md` and `docs/research/canvas-media.md` comes from one laptop with a fast GPU. `web/bench.html` and the media pans have to be run somewhere slower before the margin can be relied on, and no session can do that from here.

**Options**:
- A: the frame times hold, and the note in the design is replaced by the numbers.
- B: they don't, and the live turn of a hovered model goes first, as the research suggests.

**Open question**: which slower machine can the bench be run on?

## OD-002: How to date a change made while the server was stopped
**Surfaced**: session 6, carried to session 9
**Status**: needs scope
**Trigger to revisit**: a wrong date on the timeline gets in the way

**Context**: such a change is dated by its page's last save (`observe` in `src/seen.ts`), which is late if the page was edited again since. Session 6 suggested comparing the page's old and new text at start-up, but text carries no time, so it isn't clear what that would gain.

**Options**:
- A: leave it, since a commit gives the change its real date.
- B: show it as somewhere between ephir's last look and the page's save, which is all that is known.
- C: keep each page's text to compare at start-up.

**Open question**: is a late date worth a second kind of mark on the timeline?

## OD-003: Mark a grown frame that lands on one placed by hand?
**Surfaced**: session 4, narrowed in session 7
**Status**: parked
**Trigger to revisit**: an overlap bothers someone

**Context**: a frame that grows pushes the frames below and beside it, but never one placed by hand, so it can come to overlap it. `docs/design.md` allows that.

**Options**:
- A: leave it.
- B: mark the overlap on the board.

**Open question**: does it happen often enough to be worth a mark?
