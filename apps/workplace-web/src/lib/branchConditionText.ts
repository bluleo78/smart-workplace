/**
 * 분기 조건(WP-2181)의 문장·간선 라벨 순수 함수 — 비교 키, 출력 유형별 비교 목록, 접힌 줄 문장, 캔버스 간선 라벨.
 * 편집기(pages/projects/workflow)와 게시 모델 그래프(lib/workflowGraphLayout)가 함께 쓰므로 lib 에 둔다 — lib 가 pages 를 부르지 않게.
 * 조사는 값·이름 끝소리에 맞추고, 한글로 끝나지 않으면 「이(가)」「와(과)」처럼 둘 다 적는다(@/lib/utils).
 */
import { andParticle, subjectParticle } from './utils'

/** 분기 조건의 비교 키 — YAML `when` 에 context 와 함께 정확히 하나만 쓴다. empty 는 늘 불리언. */
export type CompareKey = 'equals' | 'contains' | 'gte' | 'lte' | 'gt' | 'lt' | 'empty'

/**
 * 비교 키별 값의 형 — 한 표로 둔다. 수 비교(이상·이하·초과·미만)는 수, 들어 있으면은 글, 비어 있으면은 불리언, 같으면은 무엇이든.
 * 값 옮기기 판정(graphYaml fitsCompare)·기본값(compareValue)·서랍 값 칸 고르기가 이 표를 읽는다.
 */
export const COMPARE_VALUE_KIND: Record<CompareKey, 'number' | 'string' | 'boolean' | 'any'> = {
  equals: 'any',
  contains: 'string',
  gte: 'number',
  lte: 'number',
  gt: 'number',
  lt: 'number',
  empty: 'boolean',
}

/** 게시 모델의 비교 종류(서버 enum 이름, 대문자)를 YAML 비교 키로 — 없으면 옛 꼴(같으면). */
export function compareKeyOfModelOp(op: string | null | undefined): CompareKey {
  return (op ? op.toLowerCase() : 'equals') as CompareKey
}

/** 숫자 비교 키의 말 — 비교 목록(compareOptions)·문장·라벨이 같이 쓴다. 선언 순서가 화면 비교 순서다. */
const NUMBER_WORD = { gte: '이상', lte: '이하', gt: '초과', lt: '미만' } as const satisfies Partial<Record<CompareKey, string>>

/** 비교 하나 — key 는 YAML 의 비교 키, value 는 그 비교가 값을 정해 두는 경우(체크박스·URL·비어 있으면)의 고정 값. */
export interface CompareOption {
  key: CompareKey
  value?: boolean
  label: string
}

/**
 * 출력 유형별 고를 수 있는 비교(설계 「출력 유형별 비교」 표).
 * - 선택: 같으면 하나(문장에서는 숨김), 체크박스: 체크됨/체크 안 됨(equals true/false),
 * - 숫자: 같으면·이상·이하·초과·미만, 텍스트: 같으면·들어 있으면·비어 있으면(empty true),
 * - URL: 있으면(empty false)·없으면(empty true).
 * 모르는 유형은 옛 표기(equals)만 — 서버 검사기가 유형 문제를 따로 알린다.
 */
export function compareOptions(outputType: string): CompareOption[] {
  switch (outputType) {
    case 'number':
      return [
        { key: 'equals', label: '같으면' },
        ...Object.entries(NUMBER_WORD).map(([key, label]) => ({ key: key as CompareKey, label })),
      ]
    case 'string':
      return [
        { key: 'equals', label: '와(과) 같으면' },
        { key: 'contains', label: '이(가) 들어 있으면' },
        { key: 'empty', value: true, label: '비어 있으면' },
      ]
    case 'url':
      return [
        { key: 'empty', value: false, label: '있으면' },
        { key: 'empty', value: true, label: '없으면' },
      ]
    case 'boolean':
      return [
        { key: 'equals', value: true, label: '체크됨' },
        { key: 'equals', value: false, label: '체크 안 됨' },
      ]
    default:
      return [{ key: 'equals', label: '같으면' }]
  }
}

/** 문장·라벨을 만드는 인자 — 노드·출력 이름은 화면 이름(없으면 키)을 부르는 쪽이 넣는다. */
export interface ConditionText {
  nodeName: string
  outputName: string
  outputType: string
  op: CompareKey
  value: unknown
}

/** 간선 라벨 인자 — 라벨은 노드 이름을 보이지 않아 받지 않는다. */
export type EdgeLabelText = Omit<ConditionText, 'nodeName'>

/** 값을 글로 — 비어 있으면(아직 안 적은 새 조건) 빈 글. */
function valueText(value: unknown): string {
  return value === undefined || value === null ? '' : String(value)
}

/**
 * 비교 부분만의 뜻 — 문장과 라벨이 같은 판정을 쓰도록 한 곳에 둔다.
 * 돌려주는 것: 출력 이름 뒤에 붙일 조사(주격 「이/가」 또는 「에」), 그 뒤 꼬리(긴 문장용·짧은 라벨용),
 * subjectForm — 짧은 라벨도 주격 조사로 잇는지(같은 값 꼴: 같으면·체크. 수 비교·포함·비어 있음은 조사 없이 붙인다).
 */
function describe(p: EdgeLabelText): { particle: string; sentence: string; short: string; subjectForm: boolean } {
  const subj = subjectParticle(p.outputName)
  const v = valueText(p.value)
  if (p.op === 'empty') {
    // 체크박스 값이 아닌 empty 는 늘 불리언 — true 는 비어 있음/없음, false 는 들어 있음/있음
    const isEmpty = p.value !== false
    if (p.outputType === 'url') return { particle: subj, sentence: isEmpty ? '없으면' : '있으면', short: isEmpty ? '없음' : '있음', subjectForm: false }
    return { particle: subj, sentence: isEmpty ? '비어 있으면' : '비어 있지 않으면', short: isEmpty ? '비어 있음' : '값 있음', subjectForm: false }
  }
  if (p.op === 'contains') {
    return { particle: '에', sentence: `「${v}」${subjectParticle(v)} 들어 있으면`, short: `${v} 포함`, subjectForm: false }
  }
  if (p.op !== 'equals') {
    const word = NUMBER_WORD[p.op]
    return { particle: subj, sentence: `${v} ${word}이면`, short: `${v} ${word}`, subjectForm: false }
  }
  // equals — 체크박스는 체크됨/체크 안 됨, 텍스트는 「와(과) 같으면」, 선택·숫자·그 밖은 「…이면」
  if (p.outputType === 'boolean' && typeof p.value === 'boolean') {
    const checked = p.value ? '체크됨' : '체크 안 됨'
    return { particle: subj, sentence: `${checked}이면`, short: checked, subjectForm: true }
  }
  if (p.outputType === 'string') return { particle: subj, sentence: `「${v}」${andParticle(v)} 같으면`, short: v, subjectForm: true }
  if (p.outputType === 'number') return { particle: subj, sentence: `${v}이면`, short: v, subjectForm: true }
  return { particle: subj, sentence: `「${v}」이면`, short: v, subjectForm: true }
}

/**
 * 접힌 조건 줄의 문장 앞부분(「→ 노드」 앞) — 예: 「「분류」의 규모가 「큼」이면」, 「「분류」의 예상 시간이 8 이상이면」,
 * 「「분류」의 영역에 「결제」가 들어 있으면」, 「「리뷰」의 PR 주소가 있으면」.
 */
export function conditionSentence(p: ConditionText): string {
  const d = describe(p)
  return `「${p.nodeName}」의 ${p.outputName}${d.particle} ${d.sentence}`
}

/** 간선 라벨 최대 글자 수 — 라벨 배치 계산이 글 길이를 쓰므로 길면 자른다(설계 「간선 라벨」). */
const EDGE_LABEL_MAX = 20

/**
 * 캔버스 분기 간선 라벨 — 노드 이름 없이 짧게(「규모가 큼」「예상 시간 8 이상」). 20자를 넘으면 19자 + 「…」.
 * 숫자 비교·포함·비어 있음 같은 꼬리는 조사 없이 붙이고, 같은 값(같으면·체크)은 주격 조사로 잇는다(describe 의 subjectForm).
 */
export function edgeLabel(p: EdgeLabelText): string {
  const d = describe(p)
  const text = d.subjectForm ? `${p.outputName}${d.particle} ${d.short}` : `${p.outputName} ${d.short}`
  // 값이 빈 새 조건이면 빈 값 자리에 공백이 남는다(끝 「규모가 」, 가운데 「예상 시간  이상」) — 겹친 반각 공백을 하나로, 양 끝 반각 공백은 자른다.
  // 값·이름 안의 전각 공백·줄바꿈 같은 다른 공백은 사용자가 적은 그대로 둔다(\s 로 바꾸면 전각 공백까지 바뀌었다)
  const tidy = text.replace(/ {2,}/g, ' ').replace(/^ +| +$/g, '')
  const chars = [...tidy]
  return chars.length > EDGE_LABEL_MAX ? `${chars.slice(0, EDGE_LABEL_MAX - 1).join('')}…` : tidy
}

/** context 가 가리키는 출력 — 조회 함수가 돌려주는 이름·유형(없으면 이름 없음·모르는 유형). */
export interface ContextOutput {
  name?: string | null
  type?: string | null
}

/** context(`<노드키>.<출력키>`)를 첫 점에서 나눈다 — 노드 키에는 점이 없고 출력 키에는 있을 수 있다. 점이 없으면 출력 키는 빈 글. */
export function splitContext(context: string): { nodeKey: string; outputKey: string } {
  const dot = context.indexOf('.')
  return dot < 0 ? { nodeKey: context, outputKey: '' } : { nodeKey: context.slice(0, dot), outputKey: context.slice(dot + 1) }
}

/**
 * context 를 출력 화면 정보로 — 첫 점에서 나눠 lookup 으로 출력을 찾고, 이름은 공백뿐이거나 없으면 출력 키(그것도 없으면 노드 키),
 * 유형은 모르면 빈 글(같으면 꼴). 간선 라벨(편집기·게시 모델)과 서랍 조건 줄이 같은 규칙을 쓴다.
 */
export function resolveContextOutput(
  context: string,
  lookup: (nodeKey: string, outputKey: string) => ContextOutput | undefined,
): { nodeKey: string; outputKey: string; outputName: string; outputType: string } {
  const { nodeKey, outputKey } = splitContext(context)
  const output = lookup(nodeKey, outputKey)
  const name = output?.name?.trim() ? output.name : undefined
  return { nodeKey, outputKey, outputName: name ?? (outputKey || nodeKey), outputType: output?.type ?? '' }
}

/** context 조건 하나의 간선 라벨 — resolveContextOutput 으로 이름·유형을 찾아 edgeLabel 을 부른다. */
export function conditionLabelFor(
  context: string,
  op: CompareKey,
  value: unknown,
  lookup: (nodeKey: string, outputKey: string) => ContextOutput | undefined,
): string {
  const { outputName, outputType } = resolveContextOutput(context, lookup)
  return edgeLabel({ outputName, outputType, op, value })
}
