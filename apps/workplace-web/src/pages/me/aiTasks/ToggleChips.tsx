// 둥근 토글 칩 줄 — AI 위임 작업의 이슈별 빠른 필터 칩(WP-377)과 AI별 상태 칩(WP-1201)이 함께 쓴다.
// 메일 「안 읽은 메일만」과 같은 둥근 토글 + 건수. 모바일은 줄바꿈 대신 가로 스크롤.
// 줄이 넘치면(스크롤바는 숨김이라 단서가 없다) 오른쪽 끝에 페이드를 얹어 칩이 더 있음을 알린다(WP-3009).
import { useLayoutEffect, useRef } from 'react'

import { useCanScrollRight } from '@/hooks/useCanScrollRight'
import { revealInScrollX } from '@/lib/revealInScrollX'
import { SCROLL_FADE_RIGHT } from '@/lib/scrollStyles'
import { TOGGLE_ON_CLASS } from '@/lib/selectionStyles'
import { cn } from '@/lib/utils'
import { HIDE_SCROLLBAR } from '@/pages/projects/components/mobile/chipStyles'

export interface ToggleChip {
  /** testid 끝말 — 칩은 `${testIds.chip}-${key}`, 건수는 `${testIds.count}-${key}`. */
  key: string
  label: string
  on: boolean
  /** 건수 — 아직 못 받았으면 생략(숫자를 비운다). */
  count?: number
  onClick: () => void
}

export function ToggleChips({
  chips,
  label,
  testIds,
}: {
  chips: ToggleChip[]
  /** 칩 묶음의 접근성 이름(role=group). */
  label: string
  testIds: { row: string; chip: string; count: string }
}) {
  // WP-676: 켜진 칩이 줄 밖(모바일 가로 스크롤)에 있으면 그 칩까지 줄을 굴린다 — 「완료」·「다음 회차 대기」로 열면 어떤 보기인지 안 보였다.
  // 켜진 칩이 바뀌면 언제나 맞추고, 그 뒤 칩이나 줄의 폭이 바뀌면(건수 도착·웹폰트 적용·화면 회전) 다시 맞춘다 — 한 번만 맞추면 늦게 넓어진
  // 칩에 밀려 잘렸다. 다만 사람이 줄을 민 뒤에는 그 자리를 둔다(WP-3361) — 건수가 도착할 때마다 민 줄이 켜진 칩으로 튀어 돌아갔다.
  // 데스크톱처럼 다 보이면 아무것도 하지 않는다.
  const rowRef = useRef<HTMLDivElement>(null)
  // 행이 오른쪽으로 더 스크롤될 수 있을 때만 true — 끝에 닿으면 false(FilterLine 과 같은 훅)
  const canScrollRight = useCanScrollRight(rowRef)
  const onKey = chips.find((c) => c.on)?.key
  useLayoutEffect(() => {
    const row = rowRef.current
    if (!row) return
    // 마지막으로 맞춰 둔 자리 — 굴린 뒤 다시 읽어 브라우저가 범위 안으로 당긴 값을 담는다
    let settled = 0
    const reveal = () => {
      const on = row.querySelector<HTMLElement>('[aria-pressed="true"]')
      if (on) revealInScrollX(row, on)
      settled = row.scrollLeft
    }
    reveal()
    if (typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(() => {
      // 맞춰 둔 자리에서 벗어나 있으면 사람이 민 것이다(소수 픽셀 때문에 1px 오차 허용). 폭이 바뀌어 브라우저가 최댓값으로 당긴 것은
      // 민 것이 아니다 — 민 자리가 그렇게 당겨져 사라졌을 때도 켜진 칩에 다시 맞춘다.
      const expected = Math.min(settled, row.scrollWidth - row.clientWidth)
      if (Math.abs(row.scrollLeft - expected) > 1) return
      reveal()
    })
    for (const chip of Array.from(row.children)) ro.observe(chip)
    // 줄도 지켜본다 — 화면을 돌려 당겨진 자리를 settled 에 담아 두지 않으면, 되돌렸을 때 사람이 민 것으로 보인다.
    ro.observe(row)
    return () => ro.disconnect()
  }, [onKey])

  // 모바일은 py-2 로 칩 터치 영역(::after)이 스크롤 영역에 잘리지 않게 하고 래퍼의 -my-2 로 레이아웃 높이는 그대로 둔다.
  // pr-1(WP-1521): 칩 폭 합이 소수 픽셀이면 scrollLeft 최댓값(정수)으로 끝까지 굴려도 마지막 칩이 1px 남짓 잘렸다 —
  // 끝 여백을 두어 마지막 칩까지 온전히 보이게 한다(flex 스크롤 영역의 끝 padding 은 스크롤 범위에 들어간다).
  // 바깥 래퍼(relative)는 넘침 페이드를 행 위에 얹는 자리다(WP-3009). -my-2 는 래퍼가 맡아 부모(space-y)와의 간격을 예전과 같게 둔다 —
  // 행에 두면 래퍼 안에 갇혀 위아래 간격이 넓어진다. 페이드는 py-2 여백까지 덮지만 그 자리는 바탕색이라 보이지 않는다.
  return (
    <div className="relative min-w-0 max-lg:-my-2">
      <div
        ref={rowRef}
        className={cn('flex items-center gap-2 overflow-x-auto max-lg:py-2 max-lg:pr-1', HIDE_SCROLLBAR)}
        role="group"
        aria-label={label}
        data-testid={testIds.row}
      >
        {chips.map((c) => (
          <button
            key={c.key}
            type="button"
            aria-pressed={c.on}
            data-testid={`${testIds.chip}-${c.key}`}
            onClick={c.onClick}
            className={cn(
              // 보이는 높이는 h-8(32px, 툴바 단추와 같은 높이 — WP-3110) — 모바일은 보이지 않는 ::after 를 위아래 6px 넓혀 터치 44px(디자인 시스템 I).
              'relative inline-flex h-8 shrink-0 items-center gap-1.5 rounded-full border px-3 text-xs outline-none transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring', // 가로 스크롤 줄에 링이 잘리지 않게 안쪽에 그린다(WP-3186)
              "max-lg:after:absolute max-lg:after:inset-x-0 max-lg:after:-inset-y-1.5 max-lg:after:content-['']",
              c.on ? cn(TOGGLE_ON_CLASS, 'font-medium') : 'text-muted-foreground hover:bg-accent/50 hover:text-foreground',
            )}
          >
            {c.label}
            {c.count != null && (
              <span className={cn('tabular-nums', c.on ? 'text-primary' : 'text-muted-foreground')} data-testid={`${testIds.count}-${c.key}`}>
                {c.count}
              </span>
            )}
          </button>
        ))}
      </div>
      {canScrollRight && <div data-testid={`${testIds.row}-fade`} className={SCROLL_FADE_RIGHT} aria-hidden="true" />}
    </div>
  )
}
