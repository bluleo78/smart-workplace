// 이슈 채팅 메시지 시각 표시: 오늘이면 HH:mm, 어제면 '어제 HH:mm', 그 외는 'M월 D일'.
// 날짜 구분선(DateDivider·getDateKey)·팀 채팅 시각(formatClockTime)처럼 기기(브라우저 로컬) 기준이다(WP-2709) — 같은 채팅의 날짜와 시각을 한 기준으로 모은다(WP-833).
import { localDayRelative, localParts, parseUtcDate } from '../../../../lib/formatters';

const pad2 = (n: number) => String(n).padStart(2, '0');

/** 무효 입력이면 빈 문자열 — 날짜로 읽지 못한 시각을 화면에 내보내지 않는다(WP-2046). */
export function formatChatTimestamp(iso: string, now: Date = new Date()): string {
  const date = parseUtcDate(iso);
  if (Number.isNaN(date.getTime())) return '';
  const t = localParts(date);
  const rel = localDayRelative(t, now);
  if (rel === 'today') return `${pad2(t.h)}:${pad2(t.min)}`;
  if (rel === 'yesterday') return `어제 ${pad2(t.h)}:${pad2(t.min)}`;
  return `${t.m}월 ${t.d}일`;
}
