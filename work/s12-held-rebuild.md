# Take a held-back rebuild when the editor closes

- done_when: a change made to the project while a note or a hand link is being written shows in the inspector and on the entry page once the editor closes, without another rebuild

`rebuilt` in `web/main.ts` skips both while `writingIn` is true, and nothing asks again afterwards, so they stay stale until the next change. From session 9.
