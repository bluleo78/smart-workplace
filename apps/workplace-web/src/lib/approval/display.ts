// 결재 표시 규칙(WP-3194) — 상태·결재란 칸·이력·양식 칸 값의 화면 문구를 순수 함수로 둔다.
import type {
  ApprovalAction,
  ApprovalDocumentSummary,
  DocumentStatus,
  FormField,
  HistoryAction,
  HistoryEntry,
  LineStep,
  StepKind,
} from '../../types/approval'
import { EMPTY_GLYPH } from '../formatters'

/** 처리하려면 의견이 꼭 있어야 하는 동작 — 비면 서버를 부르지 않는다. */
export const COMMENT_REQUIRED: ApprovalAction[] = ['REJECT', 'DISAGREE', 'HOLD']

const STATUS_LABELS: Record<DocumentStatus, string> = {
  DRAFT: '임시 저장',
  IN_PROGRESS: '진행 중',
  APPROVED: '완료',
  REJECTED: '반려',
  WITHDRAWN: '회수',
}

export const statusLabel = (status: DocumentStatus) => STATUS_LABELS[status]

/** 문서 제목 — 임시 저장은 제목 없이도 되므로(WP-3193) 비면 열 수 있는 이름을 준다. */
export const displayTitle = (title: string) => title || '제목 없음'

/** 이름을 모르는 사용자(지워졌거나 디렉터리가 아직 안 옴) — 누구인지 가릴 수 있게 번호를 붙인다. */
export const unknownUserLabel = (id: number) => `알 수 없는 사용자 #${id}`

/** 목록의 진행 칸 — 진행 중이면 n/m, 그 밖은 상태 이름. */
export function progressText(s: Pick<ApprovalDocumentSummary, 'status' | 'doneSteps' | 'totalSteps'>) {
  return s.status === 'IN_PROGRESS' ? `진행 중 ${s.doneSteps}/${s.totalSteps}` : statusLabel(s.status)
}

/** 결재란 머리글 — 결재/합의(참조는 결재란에 없다). */
export const stepHeader = (kind: StepKind) => (kind === 'AGREEMENT' ? '합의' : '결재')

/** 결재란 칸 안의 글 — 처리 결과 또는 지금 차례·대기. */
export function stepCellText(step: Pick<LineStep, 'state' | 'kind' | 'held'>): string {
  switch (step.state) {
    case 'APPROVED':
      return '승인'
    case 'AGREED':
      return '동의'
    case 'REJECTED':
      return '반려'
    case 'DISAGREED':
      return '반대'
    case 'CURRENT':
      if (step.held) return '보류'
      return step.kind === 'AGREEMENT' ? '합의할 차례' : '결재할 차례'
    default:
      return '대기'
  }
}

const ACTION_LABELS: Record<ApprovalAction, string> = {
  APPROVE: '승인',
  AGREE: '동의',
  REJECT: '반려',
  DISAGREE: '반대',
  HOLD: '보류',
  WITHDRAW: '회수',
  REDRAFT: '재기안',
  SUBMIT: '상신',
  DELETE: '삭제',
  EDIT: '수정',
}

export const actionLabel = (action: ApprovalAction) => ACTION_LABELS[action]

// 이력 동작어 — 단추 글과 같되 상신만 이력에서는 「기안」이라 부른다(단추 글 표에서 파생해 용어가 갈라지지 않게).
const HISTORY_VERBS: Record<HistoryAction, string> = { ...ACTION_LABELS, SUBMIT: '기안' }

/** 이력 한 줄 — 처리자가 지워졌으면 「(알 수 없음)」. */
export function historyLine(entry: HistoryEntry): { at: string; text: string } {
  const who = entry.actorName ?? '(알 수 없음)'
  const tail = entry.comment ? ` — ${entry.comment}` : ''
  return { at: entry.at, text: `${who} ${HISTORY_VERBS[entry.action]}${tail}` }
}

const numberFormat = new Intl.NumberFormat('ko-KR')

const isEmpty = (v: unknown) => v == null || v === ''

/**
 * 양식 칸 값을 화면 문구로 — 양식과 어긋난 값(타입이 다름·사용자를 못 찾음·기간 한쪽 빔)도 예외 없이 그린다.
 * userName 은 USER 칸의 사용자 id → 이름 조회(못 찾으면 「#id」).
 */
export function formatFieldValue(
  field: Pick<FormField, 'type'>,
  value: unknown,
  userName: (id: number) => string | undefined,
): string {
  if (isEmpty(value)) return EMPTY_GLYPH
  switch (field.type) {
    case 'MONEY':
      return typeof value === 'number' ? `${numberFormat.format(value)}원` : String(value)
    case 'NUMBER':
      return typeof value === 'number' ? numberFormat.format(value) : String(value)
    case 'DATE_RANGE': {
      if (typeof value !== 'object') return String(value)
      const { start, end } = value as { start?: unknown; end?: unknown }
      if (isEmpty(start) && isEmpty(end)) return EMPTY_GLYPH
      return `${isEmpty(start) ? EMPTY_GLYPH : String(start)} ~ ${isEmpty(end) ? EMPTY_GLYPH : String(end)}`
    }
    case 'USER': {
      const id = Number(value)
      return userName(id) ?? `#${String(value)}`
    }
    default:
      return String(value)
  }
}
