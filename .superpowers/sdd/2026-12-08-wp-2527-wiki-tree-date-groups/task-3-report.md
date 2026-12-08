# Task 3 report
Commit 321362187. Files: src/pages/wiki/wikiSidebarDateGroups.test.tsx (9 cases), wikiSidebarDateGroupsMobile.test.tsx (2), e2e/pages/wiki/wiki-dnd.spec.ts (+1 @input).
vitest: 2 files, 11 passed. E2E wiki-dnd.spec.ts: 6 passed. eslint and typecheck:e2e clean.
Mutation checks (production temporarily broken, restored; git status clean of production): year sort, day sort, rest-above, default year/month open, active-URL year/month open, stale toggle, month more-row, ratio, month pages, aria-expanded each fail the intended tests. E2E with groupedParents guard disabled fails (extra move request).
Not mutation-checked: "group not draggable" assertions. No production bug found.
