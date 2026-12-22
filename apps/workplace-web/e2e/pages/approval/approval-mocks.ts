// 결재 E2E 공용 응답(WP-3194) — 데이터는 화면 테스트와 같은 팩토리를 쓴다.
import type { Page } from '@playwright/test'

import { createApprovalDocument, createApprovalPage, createApprovalSummary } from '../../../src/test/kits/approval/factories'
import type { ApprovalDocument, LineStep } from '../../../src/types/approval'
import { mockApi } from '../../fixtures/api-mock'

/** 넘침을 일으키기 쉬운 긴 제목 — 끊을 자리가 있어도 한 줄로 길다. */
export const LONG_TITLE = '2027년 상반기 연구 장비 일괄 구매 및 설치 공사 계약 체결 건 — 견적 비교표와 구매 사유서를 함께 첨부합니다'

/** 결재란 5단계 — 합의 1·결재 3·결재 1(지금 차례는 둘째 칸), 참조 1. */
const FIVE_STEPS: LineStep[] = [
  { seq: 0, kind: 'AGREEMENT', userId: 3, userName: '이합의', state: 'AGREED', held: false, comment: null, actedAt: '2026-12-22T04:00:00Z' },
  { seq: 1, kind: 'APPROVAL', userId: 4, userName: '박결재', state: 'CURRENT', held: false, comment: null, actedAt: null },
  { seq: 2, kind: 'APPROVAL', userId: 6, userName: '정팀장', state: 'WAITING', held: false, comment: null, actedAt: null },
  { seq: 3, kind: 'APPROVAL', userId: 7, userName: '한본부장', state: 'WAITING', held: false, comment: null, actedAt: null },
  { seq: 4, kind: 'APPROVAL', userId: 8, userName: '오대표이사', state: 'WAITING', held: false, comment: null, actedAt: null },
  { seq: 5, kind: 'REFERENCE', userId: 5, userName: '최참조', state: 'REFERENCE', held: false, comment: null, actedAt: null },
]

/** 목록(행 3개)과 문서 1번(결재란 5칸, 승인·반려·보류 단추)을 준다. 모든 함이 같은 3건을 돌려준다. */
export async function stubApproval(page: Page, over: Partial<ApprovalDocument> = {}) {
  const rows = [
    createApprovalSummary({ id: 1, title: LONG_TITLE, urgent: true }),
    createApprovalSummary({ id: 2, docNumber: '2026-0002', title: '출장비 정산 요청' }),
    createApprovalSummary({ id: 3, docNumber: null, submittedAt: null, title: '임시 저장한 기안', status: 'DRAFT', doneSteps: 0, totalSteps: 0 }),
  ]
  await mockApi(page, 'GET', '/api/v1/approval/documents', createApprovalPage(rows))
  await mockApi(
    page,
    'GET',
    '/api/v1/approval/documents/1',
    createApprovalDocument({
      title: LONG_TITLE,
      line: FIVE_STEPS,
      myActions: ['APPROVE', 'REJECT', 'HOLD'],
      history: [
        { action: 'SUBMIT', actorId: 2, actorName: '김기안', stepSeq: null, comment: null, at: '2026-12-22T03:00:00Z' },
        { action: 'AGREE', actorId: 3, actorName: '이합의', stepSeq: 0, comment: '검토했습니다', at: '2026-12-22T04:00:00Z' },
      ],
      ...over,
    }),
  )
}
