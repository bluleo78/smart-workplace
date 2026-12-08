# SDD ledger — plan: /work/agents/developer8@iacloud.kr/repos/WP/.claude/worktrees/WP-2527/docs/superpowers/plans/2026-12-08-wp-2527-wiki-tree-date-groups.md

Spec: docs/superpowers/specs/2026-12-08-wp-2527-wiki-tree-date-groups-design.md (로컬, 기획안 WP-2521 이 권위)

## Pre-flight (충돌 스캔)
| 쌍/과제 | 생산 vs 소비 | 발견 |
|---|---|---|
| T1↔T2 | T1 groupDateChildren/키 형식 → T2 flattenTree·묶음 상태 키 | 키 'y:<부모>:<연>'·'m:<부모>:<연-월>' 일치. 이상 없음 |
| T2↔T3 | T2 testid 'wiki-tree-group-<key>'·aria-expanded → T3 단언 | 일치 |
| T2↔기존 WP-2526 | shownLimit 키 number→string 변경, moreAfter→rows | wikiSidebar.test.tsx·MoreTouch 가 DOM 으로만 단언 — 회귀 통과 확인을 T2 에 명시 |
| T3↔T4 | 독립 | 이상 없음 |
| T1 | 테스트·코드 자체 일치 | 이상 없음 |
| T2 | 행 모델 확장 vs 기존 DnD(projection) | displayDepth 분리로 논리 depth 유지(plan 에 명시) |
| T3 | vitest+E2E 파일 | e2e wiki-dnd.spec.ts 기존 파일 수정 — 기준선 태그 @input 필요 |
| T4 | 매뉴얼 | manual:check/prose 로 검증 |
Ruling: 충돌 없음 — 계획대로 진행.
Task 1: complete (commits fe53446..5a08902, review clean)
Ruling: 날짜 묶음 부모의 일반(비날짜) 자식 재정렬도 막는다 — 묶음 부모에서는 position 을 날짜순 표시 순서로 계산해 어긋나므로. 비용: 그 부모 아래 비날짜 자식 순서는 화면에서 못 바꾼다(다른 부모로 옮기기·위치 이동 대화상자는 가능)
Ruling: 명시 토글이 열린 페이지가 든 묶음을 접을 수 있다 — 접은 일반 노드와 같은 동작. 페이지를 옮기면 기본값으로 돌아간다
Task 2: complete (commits 5a08902..HEAD, review clean, 2 rulings)
Task 3: complete (commits 321362187, review clean, 1 minor parked: rest 자식 더 보기 전용 테스트 없음)
Task 4: complete (commit bd322d09e, 컨트롤러가 diff 직접 확인 — 작은 문서 변경)
Fix wave (최종 리뷰 지적: 드래그 미리보기 depth): commit a27506afc, 완료 — 그 외 지적 없음(작은 관찰 2건은 시각/드문 순서 — 보류, rest 위치 계산은 Ruling 과 같은 한계)
Final review: 완료. 라이브 검증 (a)~(g) PASS — test-results/exploratory/wp-2527-date-groups/2026-12-08T06-17-37-790Z/screenshots/
