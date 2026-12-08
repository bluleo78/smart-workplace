// 사이클 결과(WP-2504) 화면 테스트 공용 MSW 응답 — 프로젝트·유형·결과 조회를 한꺼번에 준다.
// review 는 호출 수(calls)를 세어 「잘못된 id 는 서버를 부르지 않는다」를 단언한다.
import { http, HttpResponse } from 'msw'

import type { CycleReviewItem, CycleReviewResponse } from '@/types/cycle'

import { createCycle } from '../../../e2e/factories/cycle.factory'
import { systemTypes } from '../../../e2e/factories/issueType.factory'
import { createProject } from '../../../e2e/factories/project.factory'

export const KEY = 'WP'
const BASE = `/api/v1/projects/${KEY}`

/** 결과 항목 한 건 — 기본은 완료(DONE) 태스크. */
export function reviewItem(over: Partial<CycleReviewItem> & { number: number }): CycleReviewItem {
  return {
    key: `${KEY}-${over.number}`,
    title: `이슈 ${over.number}`,
    type: { id: 1, name: 'TASK', colorToken: 'BLUE', icon: 'Circle' },
    status: 'DONE',
    statusId: 3,
    statusName: '완료',
    statusColor: null,
    closedAt: null,
    assignees: [],
    parent: null,
    outcome: null,
    targetCycle: null,
    ...over,
  }
}

/** 결과 응답 — 요약 건수는 항목 수로 채우되 덮어쓸 수 있다. */
export function reviewResponse(over: Partial<CycleReviewResponse> = {}): CycleReviewResponse {
  const completed = over.completed ?? []
  const rest = over.rest ?? []
  return {
    cycle: createCycle({ id: 7, name: '스프린트 13', status: 'COMPLETED' }),
    ended: true,
    cutoff: null,
    summary: { total: completed.length + rest.length, completed: completed.length, rest: rest.length, notCarried: 0, carriedTo: [] },
    completed,
    rest,
    ...over,
  }
}

/** review 응답을 status 와 본문으로 고른다 — 기본 200. */
export function cycleReviewApi(body: CycleReviewResponse | null, status = 200) {
  const calls = { review: 0 }
  const handlers = [
    http.get(BASE, () => HttpResponse.json(createProject())),
    http.get(`${BASE}/types`, () => HttpResponse.json(systemTypes())),
    http.get(`${BASE}/cycles/:id/review`, () => {
      calls.review += 1
      return status === 200 ? HttpResponse.json(body) : HttpResponse.json({ message: 'x' }, { status })
    }),
  ]
  return { handlers, calls }
}
