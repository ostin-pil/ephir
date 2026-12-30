# Dimmed pictures look muddy in the dark theme

- done_when: with a card selected in the dark theme, an unlit picture on the demo's canvas is plainly set back but keeps its own hues, and the light theme looks as it did

Seen in sessions 10 and 11. `buildPictures` in `web/canvas-view.ts` draws an unlit picture at 0.6 alpha, so what is under it shows through. Session 11 had the same trouble with faded cards and mixed their colour with the frame's instead, opaque.
