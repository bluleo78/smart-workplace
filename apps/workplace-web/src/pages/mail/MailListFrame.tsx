// 메일 목록 칸(받은편지함·임시보관함·예약함 공용) — 오른쪽 경계선을 끌어 목록↔상세 폭을 바꾸게 하는 틀(WP-2268).
// 데스크톱(lg, 1024px+)만 폭을 적용하고 손잡이를 보인다. 모바일은 기존처럼 전체 폭 목록이다.
import { type ComponentProps, useEffect, useRef, useState } from 'react'

import { resizeHandleClass, useResizeHandle } from '@/hooks/useResizeHandle'
import { cn } from '@/lib/utils'

import {
  clearMailListWidth,
  MAIL_LIST_DEFAULT_WIDTH,
  MAIL_LIST_MIN_WIDTH,
  mailListMaxFor,
  readSavedMailListWidth,
  writeMailListWidth,
} from './mailListWidth'

/** 훅의 고정 최대(aria-valuemax 기본값) — 실제 상한은 부모 폭 기준 cap 이 정한다. */
const FIXED_MAX = 4000

/**
 * 기존 목록 칸 div 를 대신한다. div props(data-testid·className 등)는 그대로 펼친다.
 * 폭은 CSS 변수 --mail-list-w 로 주고 lg: 클래스로만 적용한다(모바일 영향 없음).
 * 상한은 틀의 부모(메일 영역 flex 줄) 폭의 60% — 저장값은 두고 표시만 CSS(lg:max-w-[60%])가 줄인다.
 * 손잡이는 훅이 handle.parentElement 폭을 재므로 틀의 직계 마지막 자식으로 둔다.
 */
// ref 는 내부 측정용 frameRef 가 쓰므로 받지 않는다(넘기면 조용히 버려지는 대신 타입에서 막는다).
export function MailListFrame({ className, style, children, ...rest }: Omit<ComponentProps<'div'>, 'ref'>) {
  // 저장된 폭 — null 이면 조절한 적 없음(예전 flex 배치: min(448, 50%)), 숫자면 고정 폭. 마운트 때 한 번만 읽는다.
  // 폭·고정 여부는 이 한 값에서 파생해 두 상태가 어긋날 수 없게 한다.
  // 저장 폭은 영역이 다시 넓어진 뒤 보이는 하한(CSS 가 320 으로 보여 줌)보다 작게 남을 수 있다 — 좁은 영역에서 사용자가 고른 값이라 의도한 동작이다.
  const [saved, setSaved] = useState<number | null>(readSavedMailListWidth)
  const custom = saved !== null
  const width = saved ?? MAIL_LIST_DEFAULT_WIDTH
  const frameRef = useRef<HTMLDivElement>(null)

  // 부모 폭이 바뀔 때(창 크기·AI 패널 열고 닫기) 상한을 다시 재어 aria-valuemax 와 끌기·키보드 cap 이 보이는 값을 따르게 한다.
  // 잴 수 없으면(부모 폭 0) 훅의 고정 최대를 쓴다.
  const [limit, setLimit] = useState(FIXED_MAX)
  // 틀이 실제로 보이는 폭(반올림) — 조절 전(flex 배치)에만 재며, min(448, 영역의 50%)라 상태 폭과 다르다. 잴 수 없으면 0.
  const [visible, setVisible] = useState(0)
  useEffect(() => {
    const frame = frameRef.current
    const container = frame?.parentElement
    if (!frame || !container) return
    const measure = () => {
      setLimit(container.clientWidth ? mailListMaxFor(container.clientWidth) : FIXED_MAX)
      // 고정 폭이면 aria-valuenow 가 상태 폭이라 틀 폭은 잴 필요 없다(custom 이 바뀌면 이 효과가 다시 돈다).
      if (!custom) setVisible(Math.round(frame.getBoundingClientRect().width))
    }
    measure()
    // ResizeObserver 가 없는 환경(구형·테스트)은 한 번만 재고 관찰은 건너뛴다.
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(container)
    if (!custom) observer.observe(frame)
    return () => observer.disconnect()
  }, [custom])

  // 끌기 시작 직전의 저장 폭 — undefined 는 끌기 중이 아님. 끌다가 제자리로 돌아와 확정 없이 끝나면 미리보기로 바꾼 값을 되돌린다.
  const beforeDrag = useRef<number | null | undefined>(undefined)

  // 실제 하한 — 메일 영역이 좁아 60% 상한이 320 보다 작으면 상한이 이긴다(CSS min(20rem,60%) 와 같은 값). 끌기 clamp·aria 가 이를 따른다.
  const minWidth = Math.min(MAIL_LIST_MIN_WIDTH, limit)
  const handleProps = useResizeHandle({
    edge: 'right',
    width,
    min: minWidth,
    max: FIXED_MAX,
    cap: () => limit,
    defaultWidth: MAIL_LIST_DEFAULT_WIDTH,
    // 끄는 동안은 고정 폭으로 바꾼다 — 훅이 보이는 폭(측정)에서 시작하므로 첫 끌기도 튀지 않는다.
    onPreview: (next) => {
      if (beforeDrag.current === undefined) beforeDrag.current = saved
      setSaved(next)
    },
    // 확정 폭 저장 — 기본 폭(448)에서 끝나도 고정 폭을 유지한다(flex 배치로 돌아가면 좁은 창에서 포인터에서 튄다).
    onCommit: (next) => {
      beforeDrag.current = undefined
      setSaved(next)
      writeMailListWidth(next)
    },
    // 끌었지만 시작 폭으로 돌아와 확정하지 않은 경우 — 끌기 전 상태 복원.
    onCancel: () => {
      const prev = beforeDrag.current
      beforeDrag.current = undefined
      if (prev !== undefined) setSaved(prev)
    },
    // 더블클릭만 예전 flex 배치로 돌리고 저장 키를 지운다.
    onReset: () => {
      beforeDrag.current = undefined
      setSaved(null)
      clearMailListWidth()
    },
    label: '메일 목록 폭 조절',
  })

  // aria-valuenow — 조절 전에는 실제로 보이는 폭(측정 가능할 때), 조절 후에는 상태 폭. 늘 valuemin~valuemax 안으로 맞춘다.
  const shown = !custom && visible > 0 ? visible : width

  return (
    <div
      ref={frameRef}
      {...rest}
      style={{ ...style, ['--mail-list-w' as string]: `${width}px` }}
      className={cn(
        'relative flex min-w-0 flex-1 flex-col border-r',
        // 조절 전: 예전과 같은 flex 배치(WP-2268). 조절 후: 고정 폭 + 메일 영역 60% 상한 + 320 하한.
        // 하한도 min(320, 60%) — 좁은 영역에서 min-width 가 max-width 를 이기지 않게 상한이 먼저 걸리도록.
        custom ? 'lg:w-[var(--mail-list-w)] lg:max-w-[60%] lg:min-w-[min(20rem,60%)] lg:flex-none' : 'lg:max-w-md',
        className,
      )}
    >
      {children}
      <div
        data-testid="mail-list-resize-handle"
        {...handleProps}
        aria-valuemax={limit}
        aria-valuenow={Math.min(Math.max(shown, minWidth), limit)}
        className={`${resizeHandleClass} hidden lg:block -right-0.5`}
      />
    </div>
  )
}
