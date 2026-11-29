import { ArrowDown, ArrowUp } from 'lucide-react'
import type { ReactNode } from 'react'

import { Button } from '@/components/ui/button'
import { DisabledReasonTooltip } from '@/components/ui/disabled-reason-tooltip'

/**
 * 목록 줄의 「위로」「아래로」 단추 쌍 — 평가 순서(위에서 아래로 첫 맞는 줄)를 바꾸는 시작 단계·분기 조건 줄이 함께 쓴다.
 * 첫 줄 위로·끝 줄 아래로와 읽기 전용이면 꺼진다. edgeReasons 를 주면 끝에 닿아 꺼진 까닭을 툴팁으로 알린다(읽기 전용일 때는 알리지 않는다).
 * 단추 둘만 돌려준다 — 감싸는 줄(간격·옆 단추)은 부르는 쪽이 둔다. size 는 줄마다 쓰던 단추 크기를 그대로 잇는다.
 */
export function MoveButtons({ index, count, readOnly, size, edgeReasons, onMove }: {
  index: number
  /** 전체 줄 수 — 끝 줄 「아래로」를 끈다 */
  count: number
  readOnly: boolean
  size: 'xs' | 'sm'
  /** 맨 위·맨 아래에서 꺼진 까닭(툴팁) — 없으면 툴팁 없이 단추만 */
  edgeReasons?: { first: string; last: string }
  onMove: (dir: -1 | 1) => void
}) {
  const atFirst = index === 0
  const atLast = index === count - 1
  // 툴팁을 줄 때만 감싼다 — 주지 않는 곳의 DOM(단추 바로 놓임)을 그대로 둔다
  const wrap = (reason: string | undefined, label: string, button: ReactNode) =>
    edgeReasons ? <DisabledReasonTooltip reason={reason ?? null} label={label}>{button}</DisabledReasonTooltip> : button
  return (
    <>
      {wrap(!readOnly && atFirst ? edgeReasons?.first : undefined, '위로',
        <Button type="button" variant="outline" size={size} className="pointer-coarse:h-10" disabled={readOnly || atFirst} onClick={() => onMove(-1)}>
          <ArrowUp aria-hidden="true" />위로
        </Button>,
      )}
      {wrap(!readOnly && atLast ? edgeReasons?.last : undefined, '아래로',
        <Button type="button" variant="outline" size={size} className="pointer-coarse:h-10" disabled={readOnly || atLast} onClick={() => onMove(1)}>
          <ArrowDown aria-hidden="true" />아래로
        </Button>,
      )}
    </>
  )
}
