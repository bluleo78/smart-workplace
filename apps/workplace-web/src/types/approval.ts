// 결재 양식 관리 타입(WP-3192) — 서버 DTO(com.workplace.approval)와 1:1.

/** 양식 칸 종류 — 서버 enum 그대로. */
export type ApprovalFieldType = 'TEXT' | 'TEXTAREA' | 'NUMBER' | 'MONEY' | 'DATE' | 'DATE_RANGE' | 'SELECT' | 'USER'

/** 기본 결재선 단계 종류. */
export type ApprovalStepKind = 'APPROVAL' | 'AGREEMENT' | 'REFERENCE'

/** 양식 칸 한 개. key 는 화면에 보이지 않는 식별자, options 는 SELECT 일 때만 채운다(아니면 []). */
export interface ApprovalFormField {
  key: string
  label: string
  type: ApprovalFieldType
  required: boolean
  options: string[]
  help: string
}

/** 양식에 미리 박아 두는 결재선 — orgApprovers 는 조직 결재자 자동 포함 여부. */
export interface ApprovalDefaultLine {
  orgApprovers: boolean
  steps: { kind: ApprovalStepKind; userId: number }[]
}

export interface ApprovalForm {
  id: number
  /** 내장 양식 코드 — 사용자가 만든 양식은 null. */
  builtInCode: string | null
  name: string
  description: string
  bodyTemplate: string
  fields: ApprovalFormField[]
  defaultLine: ApprovalDefaultLine
  enabled: boolean
  sortOrder: number
  /** 낙관적 잠금 — PUT 에 그대로 보내고, 낡으면 서버가 409. */
  version: number
  updatedAt: string
}

/** 양식 등록·수정 요청. PUT 은 version 이 필수. */
export interface ApprovalFormRequest {
  name: string
  description?: string
  bodyTemplate?: string
  fields?: ApprovalFormField[]
  defaultLine?: ApprovalDefaultLine
  enabled?: boolean
  sortOrder?: number
  version?: number
}

/** 문서 번호 접두 설정 — docPrefix 가 null 이면 기본 접두(effectivePrefix)를 쓴다. */
export interface ApprovalSetting {
  docPrefix: string | null
  effectivePrefix: string
}

// 결재 DTO 타입(WP-3194) — 서버 com.workplace.approval.dto 와 필드명이 같다.
export type DocumentStatus = 'DRAFT' | 'IN_PROGRESS' | 'APPROVED' | 'REJECTED' | 'WITHDRAWN'
export type StepKind = 'APPROVAL' | 'AGREEMENT' | 'REFERENCE'
/** 차례가 오는 단계 종류 — 참조는 차례가 없다. */
export type TurnKind = Exclude<StepKind, 'REFERENCE'>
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
  | 'DEPARTMENT'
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

/** 문서 첨부 파일 하나(WP-3193). */
export interface ApprovalAttachment {
  fileId: number
  name: string
  mimeType: string
  sizeBytes: number
}

/** 기안 화면에 미리 채울 기본 결재선(WP-3193) — departments 는 「기안 부서」 선택지, departmentId 는 계산에 쓴 부서(소속이 없으면 null). */
export interface DefaultLineSuggestion {
  departments: { id: number; name: string }[]
  departmentId: number | null
  steps: { kind: StepKind; userId: number; userName: string }[]
}

/** 문서 만들기·고치기·상신 요청(WP-3193) — 빠진 항목은 서버가 지금 값을 유지한다. 고치기·상신은 version 이 필수. */
export interface ApprovalDocumentRequest {
  formId?: number
  title?: string
  body?: string
  fieldValues?: Record<string, unknown>
  urgent?: boolean
  draftDeptId?: number
  line?: { kind: StepKind; userId: number }[]
  /** 첨부 file id(순서대로). 없으면 그대로, 빈 배열이면 모두 뺀다. */
  attachmentFileIds?: number[]
  version?: number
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
  /** 배포가 섞인 동안 옛 서버의 응답에는 없다 — 읽는 쪽이 빈 목록으로 본다. */
  attachments?: ApprovalAttachment[]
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
  /** 내 차례 종류(WP-3196) — 내가 결재 차례면 APPROVAL, 합의 차례면 AGREEMENT, 아니면 null. 목록에서 바로 처리 단추를 고른다. */
  myTurnKind: TurnKind | null
}

/** 목록 한 쪽 — page 는 0부터, total 은 함 전체 건수. */
export interface ApprovalDocumentPage {
  items: ApprovalDocumentSummary[]
  total: number
  page: number
  size: number
}
