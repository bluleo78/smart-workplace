// 결재 DTO 타입(WP-3194) — 서버 com.workplace.approval.dto 와 필드명이 같다.
export type DocumentStatus = 'DRAFT' | 'IN_PROGRESS' | 'APPROVED' | 'REJECTED' | 'WITHDRAWN'
export type StepKind = 'APPROVAL' | 'AGREEMENT' | 'REFERENCE'
export type StepState = 'WAITING' | 'CURRENT' | 'APPROVED' | 'AGREED' | 'REJECTED' | 'DISAGREED' | 'REFERENCE'
export type HistoryAction = 'SUBMIT' | 'APPROVE' | 'AGREE' | 'DISAGREE' | 'REJECT' | 'HOLD' | 'WITHDRAW' | 'REDRAFT'
export type ApprovalBox =
  | 'PENDING'
  | 'UPCOMING'
  | 'REFERENCE'
  | 'DONE'
  | 'MY_IN_PROGRESS'
  | 'MY_APPROVED'
  | 'MY_REJECTED'
  | 'MY_WITHDRAWN'
  | 'MY_DRAFTS'
export type FieldType = 'TEXT' | 'TEXTAREA' | 'NUMBER' | 'MONEY' | 'DATE' | 'DATE_RANGE' | 'SELECT' | 'USER'

/** 서버가 문서마다 내려주는 「지금 내가 할 수 있는 동작」 — 처리 단추는 이 값으로만 보인다. */
export type ApprovalAction =
  | 'EDIT'
  | 'DELETE'
  | 'SUBMIT'
  | 'APPROVE'
  | 'AGREE'
  | 'REJECT'
  | 'DISAGREE'
  | 'HOLD'
  | 'WITHDRAW'
  | 'REDRAFT'

/** 양식 칸 하나. */
export interface FormField {
  key: string
  label: string
  type: FieldType
  required: boolean
  options: string[]
  help: string
}

/** 결재선 단계 한 칸. */
export interface LineStep {
  seq: number
  kind: StepKind
  userId: number
  userName: string
  state: StepState
  held: boolean
  comment: string | null
  actedAt: string | null
}

/** 처리 이력 한 줄 — 처리자가 지워졌으면 actorId·actorName 이 null. */
export interface HistoryEntry {
  action: HistoryAction
  actorId: number | null
  actorName: string | null
  stepSeq: number | null
  comment: string | null
  at: string
}

/** 결재 문서 상세. docNumber·submittedAt 은 상신 전 null. */
export interface ApprovalDocument {
  id: number
  docNumber: string | null
  status: DocumentStatus
  formId: number
  formName: string
  fields: FormField[]
  title: string
  body: string | null
  fieldValues: Record<string, unknown>
  urgent: boolean
  drafterId: number
  drafterName: string
  draftDeptId: number | null
  draftDeptName: string | null
  sourceDocumentId: number | null
  line: LineStep[]
  history: HistoryEntry[]
  version: number
  submittedAt: string | null
  completedAt: string | null
  updatedAt: string
  myActions: ApprovalAction[]
  currentApproverUnavailable: boolean
}

/** 목록 한 줄. */
export interface ApprovalDocumentSummary {
  id: number
  docNumber: string | null
  formName: string
  title: string
  drafterId: number
  drafterName: string
  status: DocumentStatus
  doneSteps: number
  totalSteps: number
  urgent: boolean
  submittedAt: string | null
  updatedAt: string
  version: number
}

/** 목록 한 쪽 — page 는 0부터, total 은 함 전체 건수. */
export interface ApprovalDocumentPage {
  items: ApprovalDocumentSummary[]
  total: number
  page: number
  size: number
}
