### Task 1: 날짜 묶음 순수 함수 (src/lib/wikiTree.ts, src/lib/wikiTree.test.ts)
**Interfaces — Produces:**
```ts
export const DATE_GROUP_MIN_CHILDREN = 8
export const DATE_GROUP_MIN_RATIO = 0.8
export function parseDateTitle(title: string): { year: number; month: number; day: number } | null // ^YYYY-MM-DD 로 시작, 월 1~12·일 1~31
export interface DateMonthGroup { key: string; year: number; month: number; pages: WikiPageSummary[] } // key 'm:<parentId>:<YYYY-MM>', pages 최신 날짜(일) 내림차순·같으면 position 큰 순
export interface DateYearGroup { key: string; year: number; count: number; months: DateMonthGroup[] } // key 'y:<parentId>:<YYYY>', 연·월 모두 최신 먼저
export function groupDateChildren(parentId: number, children: WikiPageSummary[]): { rest: WikiPageSummary[]; years: DateYearGroup[] } | null // 날짜형이 아니면 null, rest 는 날짜가 아닌 자식을 입력 순서대로
```
- [ ] 실패 테스트 먼저(wikiTree.test.ts): 8개 미만 null, 80% 경계(10개 중 8개 날짜=묶음, 7개=null), 월일 범위 밖 제목은 비날짜, 최신 연·월·일 순서, rest 입력 순서 유지, count 합, key 형식.
- [ ] 구현 후 통과 확인, 커밋.

