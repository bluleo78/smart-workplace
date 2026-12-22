// 결재 양식 편집 초안 순수 로직(WP-3192) — 화면은 이 초안을 고치고, 저장할 때만 서버 요청 모양으로 바꾼다.
// 서버 검증(칸 이름·선택지·결재선)을 화면에서도 같은 규칙으로 미리 막아 400 을 줄인다.
import type {
  ApprovalFieldType,
  ApprovalForm,
  ApprovalFormField,
  ApprovalFormRequest,
  ApprovalStepKind,
} from '@/types/approval'

/** 칸 종류 라벨 — 편집 화면의 종류 선택에 쓴다. */
export const FIELD_TYPE_LABELS: Record<ApprovalFieldType, string> = {
  TEXT: '한 줄 글',
  TEXTAREA: '여러 줄 글',
  NUMBER: '숫자',
  MONEY: '금액(원)',
  DATE: '날짜',
  DATE_RANGE: '기간',
  SELECT: '선택(하나)',
  USER: '사람',
}

/** 결재선 단계 종류 라벨. */
export const STEP_KIND_LABELS: Record<ApprovalStepKind, string> = {
  APPROVAL: '결재',
  AGREEMENT: '합의',
  REFERENCE: '참조',
}

/** 편집 중인 결재선 단계 — 사람을 아직 못 고른 단계는 userId 가 null. */
export interface ApprovalFormDraftStep {
  kind: ApprovalStepKind
  userId: number | null
}

/** 편집 초안 — 서버 모양과 달리 결재선을 평평하게 들고, 사람 미선택 단계를 허용한다. */
export interface ApprovalFormDraft {
  name: string
  description: string
  bodyTemplate: string
  enabled: boolean
  fields: ApprovalFormField[]
  orgApprovers: boolean
  steps: ApprovalFormDraftStep[]
}

/** 이 세션에서 만든 key 수 — 같은 밀리초에 여러 칸을 더해도 토큰이 겹치지 않게 한다. */
let keySeq = 0

/**
 * 새 칸 key — field_ + 시간(36진수)·일련번호 토큰. 서버 규칙(^[a-z][a-z0-9_]{0,39}$)을 지킨다.
 * 지운 칸의 key 를 다시 쓰지 않는다: 임시 저장 문서에 남은 옛 값이 같은 key 의 새 칸에 붙는 일을 막기 위해서다.
 * 현재 칸과 겹치면 겹치지 않을 때까지 새로 만든다. 기존 칸의 key 는 건드리지 않는다.
 */
export function nextFieldKey(fields: ApprovalFormField[]): string {
  const used = new Set(fields.map((f) => f.key))
  let key: string
  do {
    keySeq += 1
    key = `field_${Date.now().toString(36)}${keySeq.toString(36)}`
  } while (used.has(key))
  return key
}

/** 맨 끝에 더할 빈 칸(한 줄 글). */
export function newField(fields: ApprovalFormField[]): ApprovalFormField {
  return { key: nextFieldKey(fields), label: '', type: 'TEXT', required: false, options: [], help: '' }
}

/** 목록에서 index 항목을 delta(-1 위, +1 아래)만큼 옮긴 새 배열. 경계 밖이면 같은 순서의 복사본. */
export function moveItem<T>(list: T[], index: number, delta: -1 | 1): T[] {
  const copy = [...list]
  const to = index + delta
  if (index < 0 || index >= copy.length || to < 0 || to >= copy.length) return copy
  const [item] = copy.splice(index, 1)
  copy.splice(to, 0, item)
  return copy
}

/** index 항목만 next 로 바꾼 새 배열 — 편집기가 한 행을 고칠 때 쓴다. */
export function replaceAt<T>(list: T[], index: number, next: T): T[] {
  return list.map((item, i) => (i === index ? next : item))
}

/** 칸 종류를 바꾼다 — SELECT 가 아니면 options 를 비워 서버 400(선택 아닌 칸의 선택지)을 막는다. */
export function changeFieldType(field: ApprovalFormField, type: ApprovalFieldType): ApprovalFormField {
  return { ...field, type, options: type === 'SELECT' ? field.options : [] }
}

/** 선택지를 trim 하고 빈 줄을 뺀다. */
function cleanOptions(options: string[]): string[] {
  return options.map((o) => o.trim()).filter((o) => o !== '')
}

/** 저장 전 첫 오류 문구를 돌려준다(없으면 null). 서버가 막는 것만 같은 규칙으로 미리 본다. */
export function validateFormDraft(draft: ApprovalFormDraft): string | null {
  if (draft.name.trim() === '') return '이름을 입력해 주세요'
  for (let i = 0; i < draft.fields.length; i += 1) {
    const f = draft.fields[i]
    const label = f.label.trim()
    if (label === '') return `${i + 1}번째 칸 이름을 입력해 주세요`
    if (f.type === 'SELECT') {
      const options = cleanOptions(f.options)
      if (options.length === 0) return `${label} 칸의 선택지를 한 개 이상 입력해 주세요`
      if (new Set(options).size !== options.length) return `${label} 칸의 선택지가 중복되었습니다`
    }
  }
  const seen = new Set<number>()
  for (let i = 0; i < draft.steps.length; i += 1) {
    const userId = draft.steps[i].userId
    if (userId == null) return `${i + 1}번째 결재선 단계의 사람을 골라 주세요`
    if (seen.has(userId)) return '같은 사람을 결재선에 두 번 넣을 수 없습니다'
    seen.add(userId)
  }
  return null
}

/** 양식(없으면 새 양식)에서 편집 초안을 만든다. 새 양식은 사용 중·조직 결재자 포함이 기본. */
export function draftFromForm(form?: ApprovalForm): ApprovalFormDraft {
  if (!form) {
    return { name: '', description: '', bodyTemplate: '', enabled: true, fields: [], orgApprovers: true, steps: [] }
  }
  return {
    name: form.name,
    description: form.description,
    bodyTemplate: form.bodyTemplate,
    enabled: form.enabled,
    fields: form.fields.map((f) => ({ ...f, options: [...f.options] })),
    orgApprovers: form.defaultLine.orgApprovers,
    steps: form.defaultLine.steps.map((s) => ({ kind: s.kind, userId: s.userId })),
  }
}

/** 초안을 서버 요청으로 바꾼다 — 이름·설명·칸 문자열 trim, 선택지 정리, 사람 있는 단계만. 본문 서식은 서버가 그대로 보관하므로 trim 하지 않는다. version 은 수정(PUT) 때만 싣는다. */
export function draftToRequest(draft: ApprovalFormDraft, version?: number): ApprovalFormRequest {
  const request: ApprovalFormRequest = {
    name: draft.name.trim(),
    description: draft.description.trim(),
    bodyTemplate: draft.bodyTemplate,
    enabled: draft.enabled,
    fields: draft.fields.map((f) => ({
      ...f,
      label: f.label.trim(),
      help: f.help.trim(),
      options: f.type === 'SELECT' ? cleanOptions(f.options) : [],
    })),
    defaultLine: {
      orgApprovers: draft.orgApprovers,
      steps: draft.steps.flatMap((s) => (s.userId == null ? [] : [{ kind: s.kind, userId: s.userId }])),
    },
  }
  if (version !== undefined) request.version = version
  return request
}
