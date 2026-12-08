### Task 3: 테스트 (src/pages/wiki/wikiSidebarDateGroups.test.tsx 신규, 모바일은 wikiSidebarDateGroupsMobile.test.tsx 신규, e2e/pages/wiki/wiki-dnd.spec.ts 1건)
- [ ] vitest(renderScreen + MSW, 한 파일에 모음): 52개 날짜+「작성 안내」→ 연·월 묶음·개수·최신 먼저·rest 위(5·6), 기본 최신 월만 펼침(7), 지난달 페이지 주소로 열면 그 월 펼침(7), 묶음 행 클릭·Enter·Space 로 aria-expanded 토글·＋⋯ 없음·draggable 아님(8), 월 12개면 「2개 더 보기」(9), 날짜 비율 미달이면 묶이지 않음, 날짜 페이지 하위가 보임, 토글 뒤 다른 페이지로 이동하면 열린 페이지 묶음이 펼침. 모바일 파일: mockViewport() 뒤 같은 묶음·더 보기 누를 수 있음(12).
- [ ] 각 테스트는 로직을 일부러 깨 실패하는지 확인한다.
- [ ] E2E(@input, wiki-dnd.spec.ts): 묶음 안 날짜 페이지를 다른 페이지 아래로 끌면 move 요청이 나가고, 같은 부모 안에 놓으면 요청이 없다. 기존 spec 의 헬퍼·모킹 방식을 따른다. 실행해 통과 확인.
- [ ] 커밋.

