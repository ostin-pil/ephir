# Dimmed pictures look muddy in the dark theme

- done_when: with a card selected in the dark theme, an unlit picture on the demo's canvas is plainly set back but keeps its own hues, and the light theme looks as it did
- after: s12-blocks-zoom

Seen in session 10. `buildPictures` in `web/canvas-view.ts` draws an unlit picture at 0.6 alpha, so what is under it shows through.
