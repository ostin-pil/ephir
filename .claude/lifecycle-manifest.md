# Lifecycle manifest

ephir's values for lifecycle-kit and knowledge-kit. Built from lifecycle-kit's
`lifecycle-manifest.template.md` with knowledge-kit's `manifest-keys.md` block
appended. See `.claude/rules/public-repo.md` before anything else: this
repository is public.

```yaml
product_name: ephir

# git integration
remote: origin
integration_ref: origin/main
local_main: main
pr_base: main
requires_remote: true

# forge
forge: github
forge_url: https://github.com
forge_repo: ostin-pil/ephir

# branches & worktrees
branch_pattern: "feature/session-{n}-{topic}"
branch_glob: "feature/*"
docs_log_branch: "docs/session-{n}-log"
worktree_dir: .claude/worktrees
worktree_pattern: "session-{n}-{topic}"
worktree_ignore: .git/info/exclude
orphan_branch_globs: ["feature/session-*", "worktree-agent-*", "fix/*"]
claim_command: none

# work items: what is waiting to be built, one file each. A question that
# waits on the owner or on data goes in knowledge/decisions/open-decisions.md.
work_items: work

# session logs
log_dir: sessions
log_archive: sessions/archive
log_index: sessions/INDEX.md
log_pattern: "{date}_session_{n}[_{suffix}].md"
log_glob: "sessions/[0-9]*_session*.md"
log_presence_regex: '^sessions/[0-9]\{4\}-[0-9]\{2\}-[0-9]\{2\}_session.*\.md$'

# build / test gate: run in order, abort on the first failure.
# `npm ci` makes the gate run against the lockfile, not whatever a checkout
# happens to have installed. The build type-checks everything and builds the
# page; the server runs from source under Node's type stripping, so it has no
# build output of its own.
code_globs: ["src/**/*.ts", "web/**/*", "test/**/*.ts", "demo/**/*", "package.json", "package-lock.json", "tsconfig.json", "vite.config.ts"]
build_commands: [npm ci, npm run build]
test_commands:
  - npm test
subpkg_guard: none

# merge
merge_strategy: merge

# prose gate: the user-facing docs, scoped by .prose-mint.toml
prose_gate: uvx --from prose-mint prose-mint bulk --strict .
prose_rule: .claude/rules/prose-style.md

# code review
code_reviewer: none
review_command: none

# commit / PR convention: matches klin and claude-plugins
commit_convention: "prefix(topic): short description"
commit_trailers: "Claude-Session: <url>"
subject_max: 72

# project knowledge & docs
issues_file: knowledge/decisions/issues.md
research_dir: docs/research
reports_dir: reports
jargon_terms: [JSONL, API, CLI, PR, TS]
plan_doc: docs/design.md
workflow_rule: none
scratch_paths: [.claude/settings.local.json, .claude/worktrees/]

# knowledge base (knowledge-audit)
knowledge_dir: knowledge
audit_stale_days: 90

# session archive: off. Transcripts of ephir sessions can quote other
# projects, so they never go anywhere from here (see public-repo.md).
archive_scope_default: cwd
archive_export_dir: none
archive_format: markdown
archive_home_redact: none
archive_scrub_extra: none
archive_dest_default: none
archive_rsync_target: none
archive_gdrive_folder: none
archive_git_repo: none
archive_git_branch: main
archive_retention_days: none
```
