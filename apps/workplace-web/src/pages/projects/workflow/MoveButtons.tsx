import { ArrowDown, ArrowUp } from 'lucide-react'
import { type ReactNode, useEffect, useRef } from 'react'

import { Button } from '@/components/ui/button'
import { DisabledReasonTooltip } from '@/components/ui/disabled-reason-tooltip'

/**
 * 목록 줄의 「위로」「아래로」 단추 쌍 — 평가 순서(위에서 아래로 첫 맞는 줄)를 바꾸는 시작 단계·분기 조건 줄이 함께 쓴다.
 * 첫 줄 위로·끝 줄 아래로와 읽기 전용이면 꺼진다. edgeReasons 를 주면 끝에 닿아 꺼진 까닭을 툴팁으로 알린다(읽기 전용일 때는 알리지 않는다).
 * 단추 둘만 돌려준다 — 감싸는 줄(간격·옆 단추)은 부르는 쪽이 둔다. size 는 줄마다 쓰던 단추 크기를 그대로 잇는다.
 */
export function MoveButtons({ index, count, readOnly, size, edgeReasons, onMove, focusDir, onFocused }: {
  index: number
  /** 전체 줄 수 — 끝 줄 「아래로」를 끈다 */
  count: number
  readOnly: boolean
  size: 'xs' | 'sm'
  /** 맨 위·맨 아래에서 꺼진 까닭(툴팁) — 없으면 툴팁 없이 단추만 */
  edgeReasons?: { first: string; last: string }
  onMove: (dir: -1 | 1) => void
  /** 줄을 옮긴 직후 초점을 받을 방향(WP-2194) — 그 방향 단추, 꺼졌으면 반대 단추. 받으면 onFocused 로 알린다 */
  focusDir?: -1 | 1
  onFocused?: () => void
}) {
  const upOff = readOnly || index === 0
  const downOff = readOnly || index === count - 1
  const upRef = useRef<HTMLButtonElement>(null)
  const downRef = useRef<HTMLButtonElement>(null)
  // 옮기면 눌렀던 단추는 다른 줄에 남으므로, 옮겨 간 줄의 단추가 초점을 이어받는다 — 키보드 사용자가 초점을 잃지 않게
  useEffect(() => {
    if (focusDir === undefined) return
    // 원하는 방향 단추가 꺼졌으면(맨 위·맨 아래) 반대 단추, 둘 다 꺼졌으면 아무것도 하지 않는다
    const [first, second] = focusDir === -1 ? [[upRef, upOff], [downRef, downOff]] as const : [[downRef, downOff], [upRef, upOff]] as const
    const target = first[1] ? (second[1] ? null : second[0]) : first[0]
    target?.current?.focus()
    onFocused?.()
  }, [focusDir, upOff, downOff, onFocused])
  // 툴팁을 줄 때만 감싼다 — 주지 않는 곳의 DOM(단추 바로 놓임)을 그대로 둔다
  const wrap = (reason: string | undefined, label: string, button: ReactNode) =>
    edgeReasons ? <DisabledReasonTooltip reason={reason ?? null} label={label}>{button}</DisabledReasonTooltip> : button
  return (
    <>
      {wrap(!readOnly && index === 0 ? edgeReasons?.first : undefined, '위로',
        <Button ref={upRef} type="button" variant="outline" size={size} className="pointer-coarse:h-10" disabled={upOff} onClick={() => onMove(-1)}>
          <ArrowUp aria-hidden="true" />위로
        </Button>,
      )}
      {wrap(!readOnly && index === count - 1 ? edgeReasons?.last : undefined, '아래로',
        <Button ref={downRef} type="button" variant="outline" size={size} className="pointer-coarse:h-10" disabled={downOff} onClick={() => onMove(1)}>
          <ArrowDown aria-hidden="true" />아래로
        </Button>,
      )}
    </>
  )
}
