// 기안 폼 규칙(WP-3193) — 화면이 쥔 값 ↔ 서버 칸 값 변환과 저장·상신 전 검증. 화면과 무관한 순수 함수만 둔다.
// 서버 규칙(ApprovalFieldValues·ApprovalDocumentService)과 어긋나면 임시 저장도 400 이 되므로 여기서 먼저 잡는다.
import type { ApprovalDocument, ApprovalForm, FormField, StepKind } from '../../types/approval'
import { parseValidDateKey } from '../formatters'

/** 결재선 편집 중인 단계 — 사람을 아직 고르지 않았으면 userId 가 null. */
export interface ComposeStep {
  kind: StepKind
  userId: number | null
  userName: string | null
}

/** 화면이 쥔 칸 값 — MONEY·NUMBER 는 문자열, USER 는 id. */
export type FieldInput = string | { start: string; end: string } | number | null
export type FieldInputs = Record<string, FieldInput>

/** 검증 결과 — fields 는 칸 key 별 문구. */
export interface ComposeErrors {
  form?: string
  title?: string
  body?: string
  line?: string
  fields: Record<string, string>
}

/** 검증에 필요한 작성 화면의 지금 상태. */
export interface ComposeCheck {
  form: { id: number; enabled: boolean } | null
  title: string
  body: string
  fields: FormField[]
  inputs: FieldInputs
  steps: ComposeStep[]
  drafterId: number
}

// 서버 한도 — 글자 수는 서버처럼 코드 포인트로 센다.
const MAX_TITLE = 200
const MAX_BODY = 100_000
const MAX_TEXT = 200
const MAX_TEXTAREA = 5000
export const MAX_STEPS = 20
const MAX_INTEGER_DIGITS = 30
// 서버는 더 긴 수도 받지만 응답이 JSON 수라, 이보다 길면 다시 열 때 반올림된 값이 원래 값을 덮어쓴다.
const MAX_SIGNIFICANT_DIGITS = 15
const MAX_FRACTION_DIGITS = 10

const length = (text: string) => [...text].length

const isRange = (v: unknown): v is { start?: unknown; end?: unknown } => typeof v === 'object' && v !== null

/** 문자열 칸에 담을 값 — 양식이 바뀌어 모양이 다른 옛 값은 비운다. */
const asText = (v: unknown) => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '')

/**
 * 음수로 붙여 넣은 금액 — 맨 앞의 빼기 기호, 글자 뒤라도 숫자에 바로 붙은 빼기 기호, 회계 표기 「(50,000)」.
 * 「공급가 - 50,000원」 처럼 띄어 쓴 구분 기호는 음수로 보지 않는다. 기호는 '-' 와 − – - ﹣ 를 받는다.
 */
const NEGATIVE_MONEY = /^\s*₩?\s*[-\u2212\u2013\uFF0D\uFE63]|^\D*[-\u2212\u2013\uFF0D\uFE63]₩?\d|^\s*\(\D*\d[^)]*\)\s*원?\s*$/

/**
 * 금액 표시 — 정수부만 세 자리마다 쉼표. 첫 '.' 과 뒤 숫자는 남긴다(치는 중에 지우면 '1.5' 가 '15' 가 된다). 0 이 아닌 소수는 검증이 막는다.
 * 음수 표기(NEGATIVE_MONEY)의 빼기 기호는 남긴다 — 지우면 붙여 넣은 음수가 말없이 양수가 된다. 남은 기호는 검증이 막는다.
 * 큰 수의 자릿수를 지키려고 수로 바꾸지 않는다.
 */
export function formatMoneyInput(raw: string): string {
  const sign = NEGATIVE_MONEY.test(raw) ? '-' : ''
  const [integer, ...rest] = raw.split('.')
  const whole = integer
    .replace(/\D/g, '')
    .replace(/^0+(?=\d)/, '')
    .replace(/\B(?=(\d{3})+(?!\d))/g, ',')
  return sign + (rest.length === 0 ? whole : `${whole}.${rest.join('').replace(/\D/g, '')}`)
}

/**
 * 금액을 다시 꾸민 뒤 커서가 있을 자리 — 커서 뒤의 숫자 수를 지킨다(그대로 두면 끝으로 튀어 다음 숫자가 엉뚱한 자리에 들어간다).
 * 쉼표와 맞닿으면 쉼표 앞에 두어 백스페이스가 쉼표만 지우고 제자리에 머물지 않게 하고, 앞으로 지우기(Delete)는 거꾸로 쉼표 뒤에 둔다.
 */
export function moneyCaret(raw: string, caret: number, formatted: string, forward: boolean): number {
  let after = raw.slice(caret).replace(/[^\d.]/g, '').length
  let at = formatted.length
  while (at > 0 && after > 0) if (formatted[--at] !== ',') after--
  return !forward && formatted[at - 1] === ',' ? at - 1 : at
}

/** 0 이 아닌 소수가 있는 금액인지 — 원 단위라 받지 않는다. */
const hasFraction = (text: string) => /^\d*\.\d*[1-9]\d*$/.test(text.replace(/,/g, '').trim())

/** 금액 입력 → 정확히 담을 수 있는 0 이상 정수(빈 소수·0 뿐인 소수는 뗀다). 아니면 null. */
function parseMoney(text: string): number | null {
  const match = /^(\d+)(?:\.0*)?$/.exec(text.replace(/,/g, '').trim())
  if (!match) return null
  const value = Number(match[1])
  return Number.isSafeInteger(value) ? value : null
}

/** 저장된 칸 값 → 화면 값. 정의의 모든 칸에 값(없으면 종류별 빈 값)을 둔다. */
export function toInputs(fields: FormField[], values: Record<string, unknown>): FieldInputs {
  return Object.fromEntries(
    fields.map((f): [string, FieldInput] => {
      const v = values[f.key]
      switch (f.type) {
        case 'DATE_RANGE':
          return [f.key, isRange(v) ? { start: asText(v.start), end: asText(v.end) } : { start: '', end: '' }]
        case 'USER':
          return [f.key, typeof v === 'number' ? v : null]
        case 'MONEY': {
          // 정확하지 않은 수는 쉼표를 넣다 숫자가 뒤바뀔 수 있어 그대로 두고 검증에서 알린다.
          const text = asText(v)
          return [f.key, parseMoney(text) == null ? text : formatMoneyInput(text)]
        }
        default:
          return [f.key, asText(v)]
      }
    }),
  )
}

/** 비었는지 — 서버처럼 null·공백 문자열·양쪽이 빈 기간을 빈 값으로 본다. */
function isEmpty(input: FieldInput | undefined): boolean {
  if (input == null) return true
  if (typeof input === 'string') return input.trim() === ''
  if (typeof input === 'number') return false
  return input.start === '' && input.end === ''
}

/** 화면 값 → 서버 칸 값. 빈 칸은 뺀다. 모양이 틀린 값은 버리지 않고 그대로 보낸다(검증이 먼저 잡는다). */
export function toFieldValues(fields: FormField[], inputs: FieldInputs): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const f of fields) {
    const input = inputs[f.key]
    if (input == null || isEmpty(input)) continue
    if (f.type === 'MONEY' && typeof input === 'string') out[f.key] = parseMoney(input) ?? input
    // NUMBER 는 문자열 그대로 보낸다 — 수로 바꾸면 큰 수의 자릿수가 깨진다.
    else if (f.type === 'NUMBER' && typeof input === 'string') out[f.key] = input.trim()
    else out[f.key] = input
  }
  return out
}

/** NUMBER 모양·자릿수 — 서버(BigDecimal, 정수부 30·소수부 10자리) 안에서, 다시 열어도 그대로인 유효 숫자까지만. */
function numberError(text: string): string | null {
  const match = /^[+-]?(?=\.?\d)(\d*)(?:\.(\d*))?(?:[eE]([+-]?\d+))?$/.exec(text.trim())
  if (!match) return '숫자를 입력해 주세요'
  const [, integer, fraction = '', exponent = '0'] = match
  const digits = (integer + fraction).replace(/^0+/, '')
  if (digits === '') return null
  // 뒤쪽 0 을 뗀 유효 숫자와 소수 자릿수(음수면 정수부 뒤의 0 개수).
  const significant = digits.replace(/0+$/, '')
  const scale = fraction.length - Number(exponent) - (digits.length - significant.length)
  const tooLong = significant.length - scale > MAX_INTEGER_DIGITS || scale > MAX_FRACTION_DIGITS
  if (tooLong) return '숫자를 입력해 주세요(자릿수가 너무 많습니다)'
  return significant.length > MAX_SIGNIFICANT_DIGITS ? `숫자를 입력해 주세요(${MAX_SIGNIFICANT_DIGITS}자리까지)` : null
}

/** 실제로 있는 날짜(YYYY-MM-DD)인지. */
const isDate = (text: string) => parseValidDateKey(text) !== undefined

const INVALID_DATE = '날짜를 올바르게 입력해 주세요'

/** 비지 않은 칸 하나의 모양 검사 — 문제가 없으면 null. */
function shapeError(f: FormField, input: FieldInput): string | null {
  if (f.type === 'DATE_RANGE') {
    if (!isRange(input)) return INVALID_DATE
    const { start, end } = input
    if (!start || !end) return '시작일과 종료일을 모두 입력해 주세요'
    if (!isDate(start) || !isDate(end)) return INVALID_DATE
    // 같은 모양의 날짜 문자열은 사전순이 곧 날짜순이다.
    return start > end ? '종료일이 시작일보다 빠릅니다' : null
  }
  if (f.type === 'USER') {
    return typeof input === 'number' && Number.isSafeInteger(input) && input > 0 ? null : '사람을 다시 골라 주세요'
  }
  const text = String(input)
  switch (f.type) {
    case 'TEXT':
      return length(text) > MAX_TEXT ? `${MAX_TEXT}자 이내로 입력해 주세요` : null
    case 'TEXTAREA':
      return length(text) > MAX_TEXTAREA ? `${MAX_TEXTAREA}자 이내로 입력해 주세요` : null
    case 'NUMBER':
      return numberError(text)
    case 'MONEY':
      if (parseMoney(text) != null) return null
      if (/^-[\d,.]*\d/.test(text.trim())) return '0 이상의 금액을 입력해 주세요'
      if (hasFraction(text)) return '원 단위로 입력해 주세요'
      return /^[\d,]+(\.0*)?$/.test(text.trim()) ? '숫자를 입력해 주세요(금액이 너무 큽니다)' : '숫자를 입력해 주세요'
    case 'DATE':
      return isDate(text) ? null : INVALID_DATE
    case 'SELECT':
      // 양식의 선택지가 바뀌면 저장해 둔 값이 목록에 없을 수 있다.
      return f.options.includes(text) ? null : '목록에서 다시 골라 주세요'
  }
}

/** 순서가 있는 단계(결재·합의) — 참조는 순서에 들지 않는다. 화면의 번호와 오류 문구의 번호는 이 목록의 자리를 함께 쓴다. */
export function orderedSteps<T extends Pick<ComposeStep, 'kind'>>(steps: T[]): T[] {
  return steps.filter((s) => s.kind !== 'REFERENCE')
}

/**
 * 편집 줄의 이름 — 결재·합의는 orderedSteps 의 번호, 참조는 참조끼리 센 번호를 쓴다(WP-3399).
 * 줄 자리로 세면 참조가 앞에 있을 때 보기 화면·오류 문구의 번호와 다른 줄을 가리킨다.
 */
export function stepLabel(steps: Pick<ComposeStep, 'kind'>[], index: number): string {
  const isReference = steps[index].kind === 'REFERENCE'
  const n = steps.slice(0, index + 1).filter((s) => (s.kind === 'REFERENCE') === isReference).length
  return `${n}번째 ${isReference ? '참조' : '단계'}`
}

/** 사람을 고르지 않은 첫 단계의 자리 — 없으면 -1. 오류 문구와 초점이 같은 줄을 가리키게 함께 쓴다. */
export const firstUnpicked = (steps: Pick<ComposeStep, 'userId'>[]): number => steps.findIndex((s) => s.userId == null)

/** 사람을 고르지 않은 첫 단계를 알리는 문구 — 다 골랐으면 undefined. 기안과 양식 설정이 함께 쓴다. */
export function unpickedError(steps: Pick<ComposeStep, 'kind' | 'userId'>[]): string | undefined {
  const step = steps[firstUnpicked(steps)]
  if (!step) return undefined
  return step.kind === 'REFERENCE'
    ? '참조할 사람을 골라 주세요'
    : `${orderedSteps(steps).indexOf(step) + 1}번째 결재선 단계의 사람을 골라 주세요`
}

/** 사람을 고른 단계만 서버 요청 모양으로 바꾼다. */
export function lineRequest(steps: ComposeStep[]): { kind: StepKind; userId: number }[] {
  return steps.flatMap((s) => (s.userId == null ? [] : [{ kind: s.kind, userId: s.userId }]))
}

/** 서버의 「결재선에 넣을 수 없는 사용자입니다: <id>」 의 id 를 결재선에 보이는 이름으로 — 번호로는 누구를 바꿔야 하는지 모른다. */
export function nameLineUser(message: string, steps: ComposeStep[]): string {
  return message.replace(/^(결재선에 넣을 수 없는 사용자입니다: )(\d+)$/, (whole, head: string, id: string) => {
    const name = steps.find((s) => s.userId === Number(id))?.userName
    return name ? head + name : whole
  })
}

/** 서버의 「선택할 수 없는 사용자입니다: <id>」(사람 칸에 고른 사람이 정지됨 등) 의 id — 그 문구가 아니면 null. */
export function refusedFieldUser(message: string): number | null {
  const match = /^선택할 수 없는 사용자입니다: (\d+)$/.exec(message)
  return match ? Number(match[1]) : null
}

/** 위 문구의 번호를 이름으로 — 이름을 모르거나 다른 문구면 그대로. */
export function nameFieldUser(message: string, userName: (id: number) => string | undefined): string {
  const id = refusedFieldUser(message)
  const name = id == null ? undefined : userName(id)
  return name ? message.replace(/\d+$/, () => name) : message
}

/** 서버가 임시 저장에서도 막는 것들 — 오류가 없으면 fields 만 빈 객체. */
function shapeErrors(c: ComposeCheck): ComposeErrors {
  const errors: ComposeErrors = { fields: {} }
  if (!c.form) errors.form = '양식을 선택해 주세요'
  if (length(c.title.trim()) > MAX_TITLE) errors.title = `제목은 ${MAX_TITLE}자 이내로 입력해 주세요`
  if (length(c.body) > MAX_BODY) errors.body = `본문은 ${MAX_BODY}자 이내로 입력해 주세요`
  if (lineRequest(c.steps).length > MAX_STEPS) errors.line = `결재선은 ${MAX_STEPS}단계까지 만들 수 있습니다`
  for (const f of c.fields) {
    const input = c.inputs[f.key]
    if (input == null || isEmpty(input)) continue
    const message = shapeError(f, input)
    if (message) errors.fields[f.key] = message
  }
  return errors
}

/** 상신 때만 보는 결재선 규칙 — 처음 걸리는 문구 하나. */
function submitLineError(steps: ComposeStep[], drafterId: number): string | undefined {
  const unpicked = unpickedError(steps)
  if (unpicked) return unpicked
  if (!steps.some((s) => s.kind === 'APPROVAL')) return '결재자를 지정해 주세요'
  const users = steps.map((s) => s.userId)
  if (users.includes(drafterId)) return '기안자 본인은 결재선에 넣을 수 없습니다'
  if (new Set(users).size < users.length) return '같은 사람을 결재선에 두 번 넣을 수 없습니다'
  return undefined
}

/** 오류가 하나도 없으면 null. */
export const orNull = (errors: ComposeErrors) =>
  errors.form || errors.title || errors.body || errors.line || Object.keys(errors.fields).length > 0 ? errors : null

/** 임시 저장 검증 — 모양만 본다. 필수 칸·결재자·본인·중복은 상신 때 본다. */
export function validateDraft(c: ComposeCheck): ComposeErrors | null {
  return orNull(shapeErrors(c))
}

/** 상신 검증 — 모양에 더해 양식 사용 여부·제목·필수 칸·결재선. */
export function validateSubmit(c: ComposeCheck): ComposeErrors | null {
  const errors = shapeErrors(c)
  if (c.form && !c.form.enabled) errors.form = '사용이 중지된 양식입니다. 다른 양식을 골라 주세요'
  if (c.title.trim() === '') errors.title = '제목을 입력해 주세요'
  for (const f of c.fields) {
    if (f.required && isEmpty(c.inputs[f.key])) errors.fields[f.key] = `필수 칸을 입력해 주세요: ${f.label}`
  }
  errors.line ??= submitLineError(c.steps, c.drafterId)
  return orNull(errors)
}

/** 양식을 바꿀 때의 본문 — 비었거나 앞 기본 글 그대로일 때만 새 기본 글로 바꾼다. */
export function nextBody(body: string, prevTemplate: string, nextTemplate: string): string {
  return body.trim() === '' || body === prevTemplate ? nextTemplate : body
}

/** 작성 화면이 고를 수 있는 양식 — 꺼진 양식은 문서에 남은 것만으로 만들어 이 항목만 가진다. */
export type ComposeFormChoice = Pick<
  ApprovalForm,
  'id' | 'name' | 'fields' | 'bodyTemplate' | 'enabled' | 'builtInCode' | 'description'
>

/** 작성 중인 내용(첨부 제외) — 저장할 것과 양식을 오갈 때 기억할 것. */
export interface ComposeDraft {
  formId: number
  title: string
  urgent: boolean
  body: string
  /** 양식 id 별 칸 값 — 양식을 바꿨다 돌아와도 그대로 있게 따로 둔다. */
  inputs: Record<number, Record<string, unknown>>
  /** 고른(또는 저장된) 기안 부서 — 내 소속이 아닐 수 있어 쓰기 전에 소속과 맞춰 본다. */
  deptId: number | null
  /** 손댄 결재선 — null 이면 양식·부서의 기본 결재선을 따른다. */
  steps: ComposeStep[] | null
}

/** 새 기안의 첫 내용 — 양식의 기본 글만 채운다. */
export function newDraft(form: ComposeFormChoice): ComposeDraft {
  return { formId: form.id, title: '', urgent: false, body: form.bodyTemplate, inputs: {}, deptId: null, steps: null }
}

/** 임시 저장 문서 → 작성 내용. 결재선이 빈 채 저장됐으면 손대지 않은 것으로 본다(기본 결재선을 보인다). */
export function draftOfDocument(doc: ApprovalDocument): ComposeDraft {
  return {
    formId: doc.formId,
    title: doc.title,
    urgent: doc.urgent,
    body: doc.body ?? '',
    inputs: { [doc.formId]: doc.fieldValues },
    deptId: doc.draftDeptId,
    steps: doc.line.length > 0 ? doc.line.map(({ kind, userId, userName }) => ({ kind, userId, userName })) : null,
  }
}

/**
 * 양식 목록에 없는(꺼진) 양식을 문서에 남은 것으로 만든다 — 기본 글은 알 수 없어 비워 두고, 그래서 본문도 바꾸지 않게 된다.
 * 내장 코드·설명도 문서에 남지 않아 비운다.
 */
export function retiredFormOf(doc: ApprovalDocument): ComposeFormChoice {
  return {
    id: doc.formId,
    name: doc.formName,
    fields: doc.fields,
    bodyTemplate: '',
    enabled: false,
    builtInCode: null,
    description: '',
  }
}

/** 저장할 것이 같은지 — 칸 값은 지금 양식 것만, 화면 표기(쉼표 등)가 아니라 보낼 값으로 비교한다. */
export function isSameDraft(a: ComposeDraft, b: ComposeDraft, fields: FormField[]): boolean {
  const content = (d: ComposeDraft) =>
    JSON.stringify([
      d.formId,
      d.title,
      d.urgent,
      d.body,
      d.deptId,
      d.steps,
      toFieldValues(fields, toInputs(fields, d.inputs[d.formId] ?? {})),
    ])
  return content(a) === content(b)
}
