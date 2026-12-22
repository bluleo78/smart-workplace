// 게시판 묶기(WP-3158) — 사이드바 묶음과 「첫 게시판」(/board·글쓰기)이 같은 순서를 쓰게 한곳에 둔다.
import type { BoardSummary } from '@/types/board'

interface BoardGroup {
  key: string
  label: string
  boards: BoardSummary[]
}

/** 「전사」 → 부서 이름 → 「지정」 → 부서가 지워진 「부서 없음」. 묶음 안 순서는 서버 순서를 지키고 빈 묶음은 뺀다. */
export function groupBoards(boards: BoardSummary[]): BoardGroup[] {
  const departments = new Map<number, BoardGroup>()
  const company: BoardSummary[] = []
  const members: BoardSummary[] = []
  const orphans: BoardSummary[] = []
  for (const board of boards) {
    if (board.scope === 'COMPANY') company.push(board)
    else if (board.scope === 'MEMBERS') members.push(board)
    else if (board.departmentId == null) orphans.push(board)
    else {
      const group = departments.get(board.departmentId)
      if (group) group.boards.push(board)
      else {
        departments.set(board.departmentId, {
          key: `department-${board.departmentId}`,
          label: board.departmentName ?? '부서 없음',
          boards: [board],
        })
      }
    }
  }
  return [
    { key: 'company', label: '전사', boards: company },
    ...departments.values(),
    { key: 'members', label: '지정', boards: members },
    { key: 'orphans', label: '부서 없음', boards: orphans },
  ].filter((group) => group.boards.length > 0)
}

/** 범위 표시 — 「전사」·부서 이름·「지정」·「부서 없음」. */
export function boardScopeLabel(board: Pick<BoardSummary, 'scope' | 'departmentName'>): string {
  if (board.scope === 'COMPANY') return '전사'
  if (board.scope === 'MEMBERS') return '지정'
  return board.departmentName ?? '부서 없음'
}
