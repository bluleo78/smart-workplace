// 이슈 상세·워크플로우 요청 계수기(WP-2816) — 행 미리 받기 테스트가 「몇 번, 어느 주소로」 요청이 나갔는지 센다.
// 왜 와일드카드인가: 특정 주소(/projects/WP/issues/3)만 세면 식별자 없는 행이 /projects/null/issues/null 로 잘못 요청해도
// 센 값이 0 이라 통과한다(기본 핸들러가 그 요청에 답한다). 그래서 번호 자리에 무엇이 오든(null 포함) 받아 issueLike 로 센다.
// detail 은 그중 번호가 숫자인 진짜 상세만 센다 — children 같은 하위 경로는 정규식이 아예 받지 않아 어느 쪽으로도 세지 않고 답하지도 않는다.
import { http, HttpResponse } from 'msw'

import { server } from './server'

/** 이슈 상세·워크플로우 요청 수와 요청 경로. 경로는 도착 순서대로 쌓인다. */
export interface IssueRequestCounts {
  /** 번호 자리가 숫자인 상세 요청 수. */
  detail: number
  /** 번호 자리가 무엇이든(null·문자열 포함) 이슈 상세 모양(/projects/키/issues/값)인 요청 수 — detail 의 상위 집합. */
  issueLike: number
  workflow: number
  paths: string[]
}

/** 이슈 요청이 하나도 없어야 하는 부정 단언용 기대값 — 잘못된 주소(null 등)로 나간 요청도 issueLike 로 잡혀 실패한다. */
export const NO_ISSUE_REQUESTS: IssueRequestCounts = { detail: 0, issueLike: 0, workflow: 0, paths: [] }

const API = '/api/v1'
const ISSUE_LIKE = new RegExp(`${API}/projects/[^/]+/issues/[^/]+$`)
const NUMERIC_DETAIL = /\/issues\/\d+$/

/**
 * 이슈 상세 모양 주소·워크플로우 요청을 와일드카드로 모두 세는 핸들러를 건다.
 * 응답은 호출자가 준 상세 본문·워크플로우 본문. server.use 라 테스트가 끝나면 setup.ts 가 되돌린다.
 */
export function countIssueRequests(detail: unknown, workflow: unknown = { runId: 9, status: 'WAITING', revision: 1 }): IssueRequestCounts {
  const counts: IssueRequestCounts = { detail: 0, issueLike: 0, workflow: 0, paths: [] }
  server.use(
    http.get(ISSUE_LIKE, ({ request }) => {
      const path = new URL(request.url).pathname
      counts.issueLike += 1
      if (NUMERIC_DETAIL.test(path)) counts.detail += 1
      counts.paths.push(path)
      return HttpResponse.json(detail as object)
    }),
    http.get(`${API}/issues/*/workflow`, ({ request }) => {
      counts.workflow += 1
      counts.paths.push(new URL(request.url).pathname)
      return HttpResponse.json(workflow as object)
    }),
  )
  return counts
}
