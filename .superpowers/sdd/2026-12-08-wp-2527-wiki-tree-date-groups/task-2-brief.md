### Task 2: 행 모델·묶음 렌더·DnD 가드 (WikiSidebar.tsx, WikiGroupRow.tsx 신규, WikiTreeRow.tsx 필요 시, WikiMoreRow.tsx)
**Interfaces — Consumes:** Task 1 함수. **Produces:** 화면 동작(완료 기준 5~9, 11).
- [ ] flattenTree 를 rows(page|group|more)+items(page 만, DnD 용)로 확장: FlatItem 에 displayDepth(묶음 안 페이지는 논리 depth+2, 아니면 depth)를 더한다. 논리 depth·parentId 는 묶이지 않은 형제와 같다. 한도 상태 shownLimit 키를 문자열('p:<id>' / 월 key)로 바꾸고 showMore·포커스 effect(data-more-parent 는 부모 id, 월 묶음 더 보기는 data-more-key 로 찾음)를 맞춘다. 더 보기 행은 rows 의 한 종류가 된다(moreAfter 제거). 묶음 열림은 {open, atActive} 명시 토글 Map 으로 기본값(최신 연·월 + 열린 페이지가 든 연·월)을 덮되 atActive 가 지금 activePageId 와 다르면 무시.
- [ ] WikiGroupRow.tsx: button(aria-expanded, data-testid 'wiki-tree-group-<key>'), 쉐브론, 라벨(「2026년」「12월」), 오른쪽 개수, 들여쓰기 depth*16. ＋·⋯·드래그 핸들 없음.
- [ ] 렌더: rows 순회(드래그 중에는 activeId 의 후손 행과 more 행을 건너뜀). SortableContext items 는 페이지 id 만. 행 표시 depth 는 displayDepth(드래그 중 active 는 투영 parentId 가 현재와 같으면 displayDepth, 다르면 projected.depth).
- [ ] handleDragEnd: 투영 parentId 가 현재 parentId 와 같고 그 부모가 날짜 묶음 부모(자식이 묶여 보이는 부모)이면 요청 없이 return.
- [ ] 기존 wikiSidebar.test.tsx·wikiSidebarMoreTouch.test.tsx 회귀 통과 확인, 커밋.

