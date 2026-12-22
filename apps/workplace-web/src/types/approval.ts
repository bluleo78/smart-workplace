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
