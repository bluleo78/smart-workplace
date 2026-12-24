// 결재 E2E 공용 응답(WP-3194) — 데이터는 화면 테스트와 같은 팩토리를 쓴다.
import type { Page } from '@playwright/test'

import {
  createApprovalDocument,
  createApprovalForm,
  createApprovalPage,
  createApprovalSummary,
  createDefaultLine,
} from '../../../src/test/kits/approval/factories'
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

/** 띄어쓰기 없이 긴 낱말이 섞인 설명 — 카드의 두 줄 말줄임과 낱말 중간 줄바꿈이 걸려야 한다. */
const LONG_DESCRIPTION =
  'CorporateCardAndPersonalExpenseSettlementIntegratedFormWithMandatoryReceipts 법인카드와개인비용정산을한번에처리하는통합양식으로증빙서류를반드시첨부해야합니다. 정산 기한은 사용일로부터 30일이며 기한이 지나면 사유를 본문에 함께 적어 주세요.'

/** 기안 화면(WP-3193)의 양식 6개 — 첫 양식은 금액 칸, 이름은 카드와 제목이 넘치기 쉽게 길고 짝수 번째는 긴 설명이 있다. */
export const COMPOSE_FORMS = [
  '업무 기안',
  '지출 결의서(법인카드·개인 비용 정산 통합 양식)',
  '휴가 신청서',
  '연구 장비 일괄 구매 및 설치 공사 계약 체결 품의서',
  '국내외 출장 신청 및 여비 지급 요청서',
  '외부 용역 계약 검토 요청서',
].map((name, i) => createApprovalForm({ id: i + 1, name, sortOrder: i, description: i % 2 === 1 ? LONG_DESCRIPTION : '' }))

/** 결재란에서 말줄임이 걸려야 하는 긴 부서·사람 이름 — 띄어쓰기 없이 한 덩어리다. */
export const LONG_DEPT = '차세대플랫폼기술연구개발본부데이터인프라운영혁신추진팀'
export const LONG_APPROVER = '박결재_차세대플랫폼기술연구개발본부데이터인프라운영혁신추진팀장겸본부장직무대행'

/** 기안 화면 응답 — 양식 6개, 긴 이름의 기본 결재선, 만들기·상신 뒤 열리는 문서 9번. 함 목록·문서 1번은 stubApproval 이 준다. */
export async function stubCompose(page: Page) {
  await stubApproval(page)
  await mockApi(page, 'GET', '/api/v1/approval/forms', COMPOSE_FORMS)
  const line = createDefaultLine({
    departments: [
      { id: 10, name: LONG_DEPT },
      { id: 11, name: '경영지원팀' },
    ],
    steps: [
      { kind: 'AGREEMENT', userId: 3, userName: '이합의' },
      { kind: 'APPROVAL', userId: 4, userName: LONG_APPROVER },
      { kind: 'REFERENCE', userId: 5, userName: '최참조' },
    ],
  })
  for (const form of COMPOSE_FORMS) await mockApi(page, 'GET', `/api/v1/approval/forms/${form.id}/default-line`, line)
  const draft = createApprovalDocument({ id: 9, status: 'DRAFT', docNumber: null, submittedAt: null, title: '노트북 구매 요청' })
  const submitted = createApprovalDocument({ id: 9, title: '노트북 구매 요청' })
  const create = await mockApi(page, 'POST', '/api/v1/approval/documents', draft, { capture: true })
  await mockApi(page, 'POST', '/api/v1/approval/documents/9/submit', submitted)
  await mockApi(page, 'GET', '/api/v1/approval/documents/9', submitted)
  // 만들기 요청 — 화면에 친 값이 실려 갔는지 테스트가 본다.
  return { create }
}
