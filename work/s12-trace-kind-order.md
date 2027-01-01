# A manifest key for the trace's kind order

- done_when: a manifest can name the order of kinds a mention is followed along, a test shows a different order giving a different trace on demo content, and a manifest without the key traces as before

`trace()` in `src/trace.ts` already takes an order; only the default `TRACE_ORDER` ever reaches it. Carried since session 3.
