// 날짜 구분선 — 날짜가 바뀌는 메시지 사이에 삽입된다.
// Slack/Discord 패턴: 좌우 구분선 + 중앙 날짜 텍스트.
// parseUtcDate 로 서버 LocalDateTime(UTC) 을 정확히 파싱하고, 기기(브라우저 로컬) 날짜를 표시한다(WP-2709).
// 같은 채팅의 메시지 시각과 같은 기준이어야 한다 — 기준이 다르면 구분선과 시각이 다른 날을 가리켰다(WP-833).
// WP-3164: 날짜 글자를 화면 읽기가 읽도록 aria-hidden 을 걷고 장식 선만 숨긴다. 메시지 목록 안에서는 listItem 으로 목록 항목이 된다.

import { localParts, parseUtcDate } from '@/lib/formatters'

interface DateDividerProps {
  /** ISO datetime string (서버 UTC LocalDateTime) */
  date: string
  /** 부모가 role=list 인 메시지 목록일 때 true — 목록 항목 역할을 단다(목록이 아닌 곳에 고아 listitem 이 생기지 않게 기본 false) */
  listItem?: boolean
}

export function DateDivider({ date, listItem = false }: DateDividerProps) {
  const d = parseUtcDate(date)
  // 읽지 못하는 시각이면 그리지 않는다 — 날짜를 알 수 없고, NaN 라벨이 화면에 나가지 않게(WP-2046).
  if (Number.isNaN(d.getTime())) return null
  const t = localParts(d)
  // Intl 대신 부품으로 조립한다 — ICU 로케일 데이터에 기대지 않고(WP-1029), 테스트가 바꾸는 런타임 TZ 를 그대로 따른다.
  const label = `${t.y}년 ${t.m}월 ${t.d}일`

  return (
    <div
      className="flex items-center gap-2 py-2"
      data-testid="date-divider"
      role={listItem ? 'listitem' : undefined}
    >
      <div className="flex-1 border-t" aria-hidden="true" />
      <span className="text-xs text-muted-foreground">{label}</span>
      <div className="flex-1 border-t" aria-hidden="true" />
    </div>
  )
}
