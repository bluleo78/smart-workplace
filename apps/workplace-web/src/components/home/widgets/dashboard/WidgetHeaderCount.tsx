// 홈 위젯 제목 옆 빨간 건수 배지(WP-3196) — 「확인하지 않은 필독」·「결재 대기」가 함께 쓴다.
import { CountBadge } from '@/components/CountBadge'

/** 보이는 행 수가 아니라 전체 수(total)를 보인다. 0 이면 없다. 낭독은 맨 숫자 대신 「N건」. */
export function WidgetHeaderCount({ total, testId }: { total: number; testId: string }) {
  if (total <= 0) return null
  return (
    <>
      <span aria-hidden="true" className="inline-flex">
        <CountBadge count={total} data-testid={testId} />
      </span>
      {/* 앞 공백 — 낭독 이름이 「필독23건」으로 붙지 않게(flex 안 공백 글자는 자리를 차지하지 않는다). */}
      {' '}
      <span className="sr-only">{total}건</span>
    </>
  )
}
