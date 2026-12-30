# Keep watching a project folder that is deleted and made again

- done_when: with the server running, deleting the project folder and making it again is followed by a rebuild, and so is the next edit after it

`Index.watch` in `src/server/app.ts` opens one watcher on the root and never opens another. Seen when regenerating the scale demo. Carried since session 2.
