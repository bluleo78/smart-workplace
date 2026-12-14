// 이슈 상세·워크플로우 미리 받기(WP-2816)의 기본 응답 — 서버의 처음 핸들러(setupServer 인자)로 깔려 가장 낮은 우선순위다.
// 왜: 목록·알림 행은 호버·포커스·누름만으로 prefetchIssueOnIntent 가 상세·워크플로우를 요청한다. 행을 누르거나 포커스를 옮기는
// 수많은 기존 테스트가 이 요청의 핸들러를 일일이 갖지 않아도 「핸들러 없는 요청」으로 깨지지 않게 한다.
// 이슈 상세를 검증하는 테스트가 server.use 로 같은 경로를 등록하면 그쪽이 먼저 걸리고(나중 등록 우선), resetHandlers 뒤에도 이 기본은 남는다.
import { http, HttpResponse } from 'msw'

import { createIssueDetail } from '../../../e2e/factories/issue.factory'
import { NO_ISSUE_WORKFLOW_RUN } from './baseHandlers'

const API = '/api/v1'

export const issuePrefetchDefaultHandlers = [
  // 이슈 상세 — 번호 자리가 숫자일 때만 걸리게 정규식 경로로 건다. reporters·group-counts 같은 목록 하위 경로는 이 기본에 아예 걸리지 않아
  // 다른 핸들러가 답하거나, 없으면 「핸들러 없는 요청」으로 모여 테스트를 실패시킨다.
  // (resolver 에서 undefined 를 돌려 건너뛰는 방식은 쓰지 않는다 — msw 는 그것을 「걸렸지만 응답 없음」으로 보고 실제 네트워크로 흘려, 누락 검사를 피해 간다.)
  http.get(new RegExp(`${API}/projects/[^/]+/issues/\\d+$`), () => HttpResponse.json(createIssueDetail())),
  http.get(`${API}/issues/:id/workflow`, () => HttpResponse.json(NO_ISSUE_WORKFLOW_RUN)),
]
