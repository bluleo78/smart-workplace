// 결재 화면 테스트 데이터(WP-3194) — 서버 DTO(com.workplace.approval.dto)와 같은 모양의 기본값을 만들고 필요한 필드만 덮는다.
import type {
  ApprovalDocument,
  ApprovalDocumentPage,
  ApprovalDocumentSummary,
  ApprovalForm,
  DefaultLineSuggestion,
} from '@/types/approval'

/** 결재 문서 상세 — 단계 순번(seq)은 서버처럼 0부터, 참조 단계도 같은 순번 체계. 진행 중, 합의 CURRENT·결재 WAITING·참조 REFERENCE. */
export function createApprovalDocument(over: Partial<ApprovalDocument> = {}): ApprovalDocument {
  return {
    id: 1,
    docNumber: '2026-0001',
    status: 'IN_PROGRESS',
    formId: 1,
    formName: '업무 기안',
    fields: [{ key: 'amount', label: '금액', type: 'MONEY', required: false, options: [], help: '' }],
    title: '장비 구매 기안',
    body: '노트북 구매를 요청합니다.',
    fieldValues: { amount: 12000 },
    urgent: false,
    drafterId: 2,
    drafterName: '김기안',
    draftDeptId: 10,
    draftDeptName: '경영지원팀',
    sourceDocumentId: null,
    line: [
      { seq: 0, kind: 'AGREEMENT', userId: 3, userName: '이합의', state: 'CURRENT', held: false, comment: null, actedAt: null },
      { seq: 1, kind: 'APPROVAL', userId: 4, userName: '박결재', state: 'WAITING', held: false, comment: null, actedAt: null },
      { seq: 2, kind: 'REFERENCE', userId: 5, userName: '최참조', state: 'REFERENCE', held: false, comment: null, actedAt: null },
    ],
    history: [{ action: 'SUBMIT', actorId: 2, actorName: '김기안', stepSeq: null, comment: null, at: '2026-12-22T03:00:00Z' }],
    version: 1,
    submittedAt: '2026-12-22T03:00:00Z',
    completedAt: null,
    updatedAt: '2026-12-22T03:00:00Z',
    myActions: [],
    attachments: [],
    currentApproverUnavailable: false,
    ...over,
  }
}

/** 사용 중인 양식 — 금액 칸 하나, 조직 결재자 자동 포함. */
export function createApprovalForm(over: Partial<ApprovalForm> = {}): ApprovalForm {
  return {
    id: 1,
    builtInCode: null,
    name: '업무 기안',
    description: '',
    bodyTemplate: '',
    fields: [{ key: 'amount', label: '금액', type: 'MONEY', required: false, options: [], help: '' }],
    defaultLine: { orgApprovers: true, steps: [] },
    enabled: true,
    sortOrder: 0,
    version: 1,
    updatedAt: '2026-12-22T03:00:00Z',
    ...over,
  }
}

/** 기본 결재선 — 부서 하나, 결재자 한 명. */
export function createDefaultLine(over: Partial<DefaultLineSuggestion> = {}): DefaultLineSuggestion {
  return {
    departments: [{ id: 10, name: '경영지원팀' }],
    departmentId: 10,
    steps: [{ kind: 'APPROVAL', userId: 4, userName: '박결재' }],
    ...over,
  }
}

/** 목록 한 줄 — 진행 중 1/2. */
export function createApprovalSummary(over: Partial<ApprovalDocumentSummary> = {}): ApprovalDocumentSummary {
  return {
    id: 1,
    docNumber: '2026-0001',
    formName: '업무 기안',
    title: '장비 구매 기안',
    drafterId: 2,
    drafterName: '김기안',
    status: 'IN_PROGRESS',
    doneSteps: 1,
    totalSteps: 2,
    urgent: false,
    submittedAt: '2026-12-22T03:00:00Z',
    updatedAt: '2026-12-22T03:00:00Z',
    version: 1,
    myTurnKind: null,
    ...over,
  }
}

/** 목록 한 쪽 — total 기본은 items 수. */
export function createApprovalPage(
  items: ApprovalDocumentSummary[],
  over: Partial<ApprovalDocumentPage> = {},
): ApprovalDocumentPage {
  return { items, total: items.length, page: 0, size: 20, ...over }
}
