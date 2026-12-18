"""Generate names for a project from a set of tags, score them, and check
whether each is free on PyPI, npm and GitHub.

    python namegen.py --tags link,trace,graph,timeline,provenance,weave
    python namegen.py --tags ... --check 20 --json out.json

How it works, in four steps:

1. Expand. Each tag becomes a pool of related words: a built-in lexicon of
   metaphor fields (weaving, maps, tracks, archives, stars, roots), plus
   Datamuse's "means like" and "triggers" lists when the network is up.
   Datamuse also gives each word's frequency, used to skip words so common
   every registry already has them.
2. Make. Four kinds of candidate: real words from the pools, Latin and
   Greek roots with a short ending, blends of two words that share letters
   where they meet, and compounds of two short words.
3. Score. Length, syllables, how easily it is said and typed, and how many
   tags led to it. The score is a sort key, not a verdict.
4. Check. The top N are looked up on PyPI and npm (a 404 means free) and in
   GitHub's repository search (repositories with exactly that name, and the
   stars of the biggest one).

Only the generated words are sent to Datamuse, PyPI, npm and GitHub.
Standard library only.
"""

from __future__ import annotations

import argparse
import json
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, field

UA = "namegen/0.1 (name availability check)"

# Metaphor fields. A tag joins a field when it, or one of its Datamuse
# expansions, appears in the field's own word list.
FIELDS: dict[str, list[str]] = {
    "weaving": ["loom", "warp", "weft", "skein", "braid", "thread", "tapestry",
                "shuttle", "heddle", "spindle", "bobbin", "selvage", "twine",
                "weave", "knot", "lattice", "mesh", "web", "strand", "yarn"],
    "maps": ["atlas", "chart", "compass", "meridian", "bearing", "survey",
             "legend", "gazetteer", "cairn", "waymark", "orrery", "plat",
             "map", "navigate", "route", "contour", "datum", "isle"],
    "tracks": ["trace", "spoor", "trail", "track", "tracer", "ley", "vestige",
               "footprint", "scent", "follow", "path", "wake", "tread",
               "lineage", "provenance", "origin", "source", "spring"],
    "archives": ["codex", "folio", "vellum", "palimpsest", "marginalia",
                 "commonplace", "ledger", "index", "annal", "chronicle",
                 "catalogue", "archive", "register", "record", "scroll",
                 "glossary", "timeline", "decision", "bible", "canon"],
    "stars": ["constellation", "asterism", "orbit", "nova", "zenith",
              "nebula", "lodestar", "pleiad", "graph", "node", "cluster",
              "galaxy", "link", "network"],
    "roots": ["rhizome", "root", "graft", "tendril", "mycel", "spore",
              "lichen", "bramble", "arbor", "branch", "seed", "inspiration",
              "influence", "extend", "extension", "grow"],
}

# Latin and Greek roots for "link", "trace", "map", "memory", "thread".
ROOTS = ["nex", "fil", "vest", "graf", "carta", "mnem", "lign", "via", "itin",
         "nod", "tex", "tram", "ord", "seq", "lex", "dex", "orig", "fons",
         "ves", "mapp", "nexo", "fila", "luma", "vinc"]
ENDINGS = ["a", "o", "ix", "is", "um", "ia", "ary", "ory", "ion", "ery", "ra"]

STOP = {"the", "and", "with", "from", "into", "that", "this", "thing",
        "things", "about", "stuff", "very", "more", "other", "make"}

VOWELS = set("aeiouy")


@dataclass
class Cand:
    name: str
    kind: str
    tags: set[str] = field(default_factory=set)
    freq: float = 0.0
    score: float = 0.0
    reach: float = 0.0
    pypi: str = "-"
    npm: str = "-"
    gh_exact: str = "-"
    gh_top_stars: str = "-"


def get_json(url: str, timeout: float = 8.0):
    req = urllib.request.Request(url, headers={"User-Agent": UA,
                                               "Accept": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            return r.status, json.loads(r.read().decode("utf-8"))
    except urllib.error.HTTPError as e:
        return e.code, None
    except (urllib.error.URLError, TimeoutError, OSError):
        return None, None


def datamuse(word: str, rel: str, n: int) -> list[tuple[str, float]]:
    q = urllib.parse.urlencode({rel: word, "max": n, "md": "f"})
    status, data = get_json(f"https://api.datamuse.com/words?{q}")
    if status != 200 or not data:
        return []
    out = []
    for d in data:
        f = 0.0
        for t in d.get("tags", []):
            if t.startswith("f:"):
                f = float(t[2:])
        out.append((d["word"], f))
    return out


def expand(tags: list[str], online: bool, n: int) -> tuple[dict[str, set[str]], dict[str, float]]:
    """Return word -> tags that led to it, and word -> frequency per million."""
    pool: dict[str, set[str]] = {}
    freq: dict[str, float] = {}

    def add(w: str, tag: str, f: float | None = None):
        w = w.lower().strip()
        if not re.fullmatch(r"[a-z]{3,12}", w) or w in STOP:
            return
        pool.setdefault(w, set()).add(tag)
        if f is not None:
            freq[w] = f

    for tag in tags:
        add(tag, tag)
        related = {tag}
        if online:
            for rel in ("ml", "rel_trg"):
                for w, f in datamuse(tag, rel, n):
                    add(w, tag, f)
                    related.add(w)
        for fname, words in FIELDS.items():
            if related & set(words):
                for w in words:
                    add(w, tag)
    return pool, freq


def syllables(w: str) -> int:
    groups = re.findall(r"[aeiouy]+", w)
    n = len(groups)
    if w.endswith("e") and n > 1 and not w.endswith(("le", "ee")):
        n -= 1
    return max(1, n)


def sayable(w: str) -> float:
    """1.0 for easy to say and type, lower for clusters and odd letters."""
    s = 1.0
    if re.search(r"[^aeiouy]{4,}", w):
        s -= 0.5
    elif re.search(r"[^aeiouy]{3}", w) and not re.search(r"(str|thr|spr|scr|ntr|ndr|ght|tch)", w):
        s -= 0.25
    if re.search(r"[aeiou]{3,}", w):
        s -= 0.3
    if re.search(r"(.)\1\1", w):
        s -= 0.5
    if "q" in w and "qu" not in w:
        s -= 0.4
    if re.search(r"[xzjq].*[xzjq]", w):
        s -= 0.2
    if w[-1] in "aeioy":
        s += 0.05
    return max(0.0, s)


def blends(a: str, b: str) -> list[tuple[str, str]]:
    """Join a and b so that both stay recognisable.

    An overlap blend shares letters: a's tail is b's head (atlas + astral
    -> atlastral).
    A seam blend cuts both at the same vowel. Either way each side keeps at
    least half of its word, or the blend is mush.
    """
    out = []
    for k in range(min(len(a), len(b)) - 1, 1, -1):
        if a[-k:] == b[:k]:
            if len(b) - k >= 3 and len(a) - k >= 2:  # each side must add letters of its own
                out.append((a + b[k:], "overlap"))
            break
    half_a, half_b = (len(a) + 1) // 2, (len(b) + 1) // 2
    for i in range(half_a - 1, len(a)):
        if a[i] not in VOWELS:
            continue
        for j in range(0, len(b) - half_b + 1):
            if b[j] == a[i] and j >= 1:
                out.append((a[:i] + b[j:], "seam"))
                break
    return [(w, k) for w, k in out if w not in (a, b) and a not in w[len(a):]]


def make(pool: dict[str, set[str]], freq: dict[str, float],
         lo: int, hi: int, max_freq: float) -> dict[str, Cand]:
    c: dict[str, Cand] = {}

    def put(name: str, kind: str, tags: set[str], reach: float | None = None):
        if not (lo <= len(name) <= hi) or not name.isalpha():
            return
        if name in c:
            if c[name].kind == kind:
                c[name].tags |= tags
            return
        x = Cand(name, kind, set(tags), freq.get(name, 0.0))
        x.reach = len(tags) if reach is None else reach
        c[name] = x

    words = sorted(pool)
    for w in words:
        if freq.get(w, 0.0) <= max_freq:
            put(w, "word", pool[w])

    for r in ROOTS:
        for e in ENDINGS:
            name = r + e if not (r[-1] in VOWELS and e[0] in VOWELS) else r + e[1:]
            put(name, "root", set())

    short = [w for w in words if 3 <= len(w) <= 6]
    for a in short:
        for b in short:
            if a == b or not (pool[a] - pool[b] or pool[b] - pool[a]):
                continue  # blend words that came from different tags
            # a join is as relevant as its two words on average, not their sum
            avg = (len(pool[a]) + len(pool[b])) / 2
            for name, how in blends(a, b):
                put(name, "blend-" + how, pool[a] | pool[b], avg)
            if len(a) + len(b) <= hi and len(a) <= 5 and len(b) <= 5:
                put(a + b, "compound", pool[a] | pool[b], avg)
    return c


def score(cand: Cand, ntags: int) -> float:
    w = cand.name
    n = len(w)
    length = 1.0 if 4 <= n <= 7 else (0.7 if n <= 9 else 0.4)
    syl = syllables(w)
    syl_s = 1.0 if syl in (2, 3) else (0.8 if syl == 1 else 0.5)
    reach = min(1.0, cand.reach / ntags) if ntags else 0.0
    kind = {"word": 1.0, "blend-overlap": 0.95, "blend-seam": 0.8,
            "root": 0.75, "compound": 0.7}[cand.kind]
    # a real word that is everywhere is a weak name: it is taken and unsearchable
    common = 0.6 if cand.freq > 20 else (0.85 if cand.freq > 5 else 1.0)
    return round(100 * length * syl_s * sayable(w) * kind * common * (0.6 + 0.4 * reach), 1)


def check_registries(c: Cand) -> Cand:
    s, _ = get_json(f"https://pypi.org/pypi/{c.name}/json")
    c.pypi = "free" if s == 404 else ("taken" if s == 200 else "?")
    s, _ = get_json(f"https://registry.npmjs.org/{c.name}")
    c.npm = "free" if s == 404 else ("taken" if s == 200 else "?")
    return c


def check_github(c: Cand) -> Cand:
    q = urllib.parse.urlencode({"q": f"{c.name} in:name", "sort": "stars",
                                "per_page": 50})
    s, data = get_json(f"https://api.github.com/search/repositories?{q}")
    if s != 200 or data is None:
        c.gh_exact, c.gh_top_stars = "?", "?"
        return c
    exact = [r for r in data.get("items", []) if r["name"].lower() == c.name]
    c.gh_exact = str(len(exact))
    c.gh_top_stars = str(max((r["stargazers_count"] for r in exact), default=0))
    return c


def main(argv: list[str]) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("--tags", required=True,
                    help="comma-separated tags or features, e.g. link,trace,graph")
    ap.add_argument("--extra", default="",
                    help="comma-separated seed words to add to the pool as they are")
    ap.add_argument("--min", type=int, default=4, dest="lo")
    ap.add_argument("--max", type=int, default=9, dest="hi")
    ap.add_argument("--max-freq", type=float, default=40.0,
                    help="skip real words more common than this, per million")
    ap.add_argument("--expand", type=int, default=25,
                    help="Datamuse words per tag and relation")
    ap.add_argument("--offline", action="store_true",
                    help="no Datamuse expansion and no availability checks")
    ap.add_argument("--top", type=int, default=40, help="rows to print")
    ap.add_argument("--check", type=int, default=15,
                    help="check the top N on PyPI, npm and GitHub (0 for none)")
    ap.add_argument("--kinds", default="word,blend,root,compound")
    ap.add_argument("--json", help="also write every scored candidate here")
    a = ap.parse_args(argv)

    tags = [t.strip().lower() for t in a.tags.split(",") if t.strip()]
    pool, freq = expand(tags, not a.offline, a.expand)
    for w in (x.strip().lower() for x in a.extra.split(",") if x.strip()):
        pool.setdefault(w, set()).add("extra")

    kinds = set(a.kinds.split(","))
    cands = [x for x in make(pool, freq, a.lo, a.hi, a.max_freq).values()
             if x.kind.split("-")[0] in kinds]
    for x in cands:
        x.score = score(x, len(tags))
    cands.sort(key=lambda x: (-x.score, x.name))

    checked = cands[: a.check] if not a.offline else []
    if checked:
        with ThreadPoolExecutor(8) as ex:
            list(ex.map(check_registries, checked))
        for i, x in enumerate(checked):  # unauthenticated search: 10 a minute
            check_github(x)
            if i + 1 < len(checked):
                time.sleep(6.5)

    print(f"{len(pool)} words in the pool from {len(tags)} tags, "
          f"{len(cands)} candidates\n")
    print("| # | name | kind | score | tags | PyPI | npm | GitHub repos | top stars |")
    print("|---|---|---|---|---|---|---|---|---|")
    for i, x in enumerate(cands[: a.top], 1):
        t = ",".join(sorted(x.tags))[:40] or "-"
        print(f"| {i} | {x.name} | {x.kind} | {x.score} | {t} | {x.pypi} | "
              f"{x.npm} | {x.gh_exact} | {x.gh_top_stars} |")

    if a.json:
        with open(a.json, "w", encoding="utf-8") as f:
            json.dump([{**x.__dict__, "tags": sorted(x.tags)} for x in cands],
                      f, indent=1)
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
