// 메일 할 일 제안(WP-2392) 순수 함수 — 마감 표시·종류별 묶음·같은 메일 건수.

import type { MailTodoKind, MailTodoLikelyDoneKind, MailTodoSuggestion } from '../types/mailTodo';
import { issuePath } from './appUrl';
import { daysBetween } from './closedRange';
import { formatDateOnlyMonthDay, kstDateKey, kstWeekday } from './formatters';
import { parseIssueKeyQuery } from './sendToChat';

export type MailTodoDue = { tone: 'overdue' | 'soon' | 'normal'; label: string };

/** 「12월 6일(토)」 — 날짜 전용 키를 Date 로 파싱하지 않고 요일까지 붙인다(올해가 아니면 연도 포함). */
function monthDayWeekday(key: string, now: Date): string {
  const [y, m, d] = key.split('-').map(Number);
  return `${formatDateOnlyMonthDay(key, now)}(${kstWeekday({ y, m, d })})`;
}

/**
 * 마감일 → 톤·라벨. 오늘(KST)보다 이전이면 overdue(「지남 · 12월 4일(금)」), 오늘~2일 뒤면 soon, 그 밖은 normal.
 * 마감이 없거나 해석할 수 없으면 null.
 */
export function mailTodoDue(dueDate: string | null, now: Date = new Date()): MailTodoDue | null {
  if (!dueDate || !/^\d{4}-\d{2}-\d{2}$/.test(dueDate)) return null;
  const diff = daysBetween(kstDateKey(now), dueDate);
  const label = monthDayWeekday(dueDate, now);
  if (diff < 0) return { tone: 'overdue', label: `지남 · ${label}` };
  return { tone: diff <= 2 ? 'soon' : 'normal', label };
}

const GROUPS: { kind: MailTodoKind; label: '내가 할 일' | '회신 대기' }[] = [
  { kind: 'MY_TASK', label: '내가 할 일' },
  { kind: 'AWAITING_REPLY', label: '회신 대기' },
];

/** 종류별 묶음 — 내가 할 일 → 회신 대기 순, 빈 묶음 제외, 묶음 안은 입력 순서. */
export function groupMailTodos(items: MailTodoSuggestion[]) {
  return GROUPS.map((g) => ({ ...g, items: items.filter((i) => i.kind === g.kind) })).filter((g) => g.items.length > 0);
}

/** messageId → 건수. 종류가 달라도 같은 메일이면 합쳐 센다(「같은 메일에서 N건」). */
export function sameMailCounts(items: MailTodoSuggestion[]): Map<number, number> {
  const counts = new Map<number, number>();
  for (const i of items) counts.set(i.messageId, (counts.get(i.messageId) ?? 0) + 1);
  return counts;
}

/** 이슈 키(WP-12) → 이슈 상세 경로 — 키 해석은 공용 parseIssueKeyQuery 를 쓴다. 해석할 수 없으면 null. */
export function issueKeyPath(issueKey: string): string | null {
  const k = parseIssueKeyQuery(issueKey);
  return k ? issuePath(k.projectKey, k.number) : null;
}

/** 「완료된 듯」 배지 문구 — 종류별(WP-2395). */
export function likelyDoneLabel(kind: MailTodoLikelyDoneKind): string {
  if (kind === 'CANCELED') return '취소된 듯';
  if (kind === 'DONE_BY_OTHER') return '완료된 듯(동료 처리)';
  return '완료된 듯';
}

/**
 * 확정 단추 문구 — 「취소된 듯」은 이슈를 취소 상태로 닫으므로 「취소로 닫기」, 완료·동료 처리는 완료로 닫으므로 「완료 확정」(WP-2395 리뷰 후속).
 * 단추 이름이 실제 동작(닫는 범주)과 맞아야 취소된 일을 완료로 닫는다고 오해하지 않는다.
 */
export function likelyDoneConfirmLabel(kind: MailTodoLikelyDoneKind): string {
  return kind === 'CANCELED' ? '취소로 닫기' : '완료 확정';
}

/** 확정 성공 토스트 — 이번에 닫았으면 닫은 범주(완료·취소)대로, 이미 닫혀 있었으면 표시만 지웠다고 알린다. */
export function likelyDoneConfirmedToast(kind: MailTodoLikelyDoneKind, closed: boolean): string {
  if (!closed) return '이미 닫힌 이슈라 표시만 지웠습니다';
  return kind === 'CANCELED' ? '이슈를 취소로 닫았습니다' : '이슈를 닫았습니다';
}

/** 확정 실패 토스트의 기본 문구(서버 메시지가 없을 때) — 단추 이름과 같은 동작으로 말한다. */
export function likelyDoneConfirmFailed(kind: MailTodoLikelyDoneKind): string {
  return kind === 'CANCELED' ? '취소로 닫지 못했습니다' : '완료로 확정하지 못했습니다';
}

/** 근거 줄 머리 — 완료는 내가 보낸 회신, 취소·동료 처리는 받은 메일이 근거다. */
export function likelyDoneEvidenceHead(kind: MailTodoLikelyDoneKind): string {
  return kind === 'DONE' ? '보낸 회신:' : '받은 메일:';
}
