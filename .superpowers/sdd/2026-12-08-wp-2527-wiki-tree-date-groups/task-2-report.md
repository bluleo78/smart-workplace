# Task 2 report
Status: DONE_WITH_CONCERNS
Commit: 61ebd1d89 feat(web): 노트 트리 날짜 제목 자식을 연·월 묶음 행으로 그리고 묶음 안 재정렬 드롭을 막는다 (WP-2527)
Implemented: WikiSidebar.flattenTree -> {items, rows, groupedParents}; FlatItem.displayDepth; string shownLimit keys; groupToggle Map{open,atActive}; visibleRows (drag skips descendants by displayDepth + hides more rows); handleDragEnd guard; WikiGroupRow.tsx (new); WikiMoreRow (moreKey, data-more-key, data-more-parent only for page parents; testid wiki-tree-show-more-<parentId ?? key>).
Tests: existing wikiSidebar + wikiSidebarMoreTouch + lib/wikiTree: 101 passed. Added minimal wikiSidebarDateGroups.test.tsx (1 passed). tsc -b --noEmit clean; eslint clean (one pre-existing warning elsewhere). TDD RED step not captured separately (test written after implementation).
Concerns: moving a page into a grouped parent computes position from display order (date-desc), not position order; hidden siblings already had this caveat. Group rows not hidden during drag (only descendants/more rows).

## 수정 웨이브 — 드래그 미리보기 depth

- 변경: 순수 함수 dragPreviewDepth(wikiDragPreviewDepth.ts) 추가, WikiSidebar 의 active 행 depth 가 이를 쓰도록 변경. 투영 부모가 바뀌면 부모 화면 depth + 1 (+ 묶음 부모면 2), 루트 0, 부모 같으면 제자리 displayDepth, 부모 못 찾으면 projected.depth.
- 테스트: wikiDragPreviewDepth.test.ts 6건(RED 확인 후 GREEN). wikiSidebar* 포함 5 파일 97건 통과, wiki-dnd e2e 6건 통과, eslint --fix 후 깨끗, typecheck 통과.

## 2차 수정 (code-review)
- 묶음 부모 아래로 다른 부모에서 드롭하면 position=MOVE_TO_END 로 보낸다(wikiDragPosition.ts, 단위 테스트 4건 RED→GREEN). 나머지 경우는 그대로.
- WikiGroupRow 단추에 aria-label="{라벨} {개수}개 페이지" 추가, wikiSidebarDateGroups 테스트에 getByRole 단언 추가.
- 검증: wiki vitest 85파일 통과, typecheck·eslint 통과, wiki-dnd E2E 6건 통과(E2E 확장은 생략).
