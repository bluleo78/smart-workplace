import { Minus, Plus, X } from 'lucide-react'
import type { MouseEvent, Ref } from 'react'
import { useImperativeHandle, useRef } from 'react'

import { Button } from '@/components/ui/button'
import { canZoomIn, canZoomOut, MAIL_ZOOM_DEFAULT, zoomBarFocusTarget, zoomIn, zoomOut } from '@/lib/mailZoom'

/**
 * 키보드(Enter·Space)로 누른 클릭인가 — 키보드가 낸 click 은 detail 이 0, 마우스·터치는 누른 횟수(1 이상).
 * 마우스로 끝에 닿았을 때까지 초점을 반대 단추로 옮기면 이어 누른 Space 가 의도치 않게 반대로 움직이므로 키보드일 때만 옮긴다.
 * (Chrome 은 마우스로 눌러도 단추에 초점을 주므로 document.activeElement 로는 가를 수 없다.)
 */
function isKeyboardClick(e: MouseEvent<HTMLButtonElement>) {
  return e.detail === 0
}

/** 확대 막대에서 「켜진 단추로 초점」을 바깥(더보기 메뉴 닫힘)이 부를 수 있게 내놓는 손잡이. */
export type ZoomBarFocusHandle = { focus: () => void }

/**
 * 메일 본문 확대·축소 단추 묶음(WP-2276) — 「− 120% +」.
 * 가운데 비율 단추를 누르면 100% 로 돌아간다. 80/200% 끝에서는 해당 쪽이 disabled.
 * 비율 상태는 부모(MessageDetailPanel)가 메일별로 들고 있고, 여기는 표시·변경 요청만 맡는다.
 * focusRef 의 focus() 는 zoomBarFocusTarget(pct) 가 고른 켜진 단추로 초점을 옮긴다(꺼진 단추는 초점을 못 받으므로).
 * 키보드로 +/− 를 눌러 끝(200/80%)에 닿으면 초점이 있던 단추가 disabled 가 되어 body 로 떨어지므로,
 * 같은 ref 로 반대 단추에 초점을 넘긴다.
 */
export function MailBodyZoomControls({ pct, onChange, focusRef }: { pct: number; onChange: (pct: number) => void; focusRef?: Ref<ZoomBarFocusHandle> }) {
  const outRef = useRef<HTMLButtonElement>(null)
  const inRef = useRef<HTMLButtonElement>(null)
  useImperativeHandle(focusRef, () => ({ focus: () => (zoomBarFocusTarget(pct) === 'in' ? inRef : outRef).current?.focus() }), [pct])
  return (
    <div role="group" aria-label="본문 확대·축소" className="flex items-center">
      <Button
        type="button"
        variant="ghost"
        size="sm"
        ref={outRef}
        data-testid="mail-zoom-out"
        aria-label="본문 축소"
        disabled={!canZoomOut(pct)}
        onClick={(e) => {
          const next = zoomOut(pct)
          onChange(next)
          // 키보드로 − 를 눌러 80% 에 닿으면 꺼질 단추 대신 + 로 초점을 넘긴다.
          if (!canZoomOut(next) && isKeyboardClick(e)) inRef.current?.focus()
        }}
      >
        <Minus aria-hidden />
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        data-testid="mail-zoom-reset"
        aria-label={`본문 확대 비율 ${pct}% — 눌러서 100%로`}
        className="min-w-12 tabular-nums"
        onClick={() => onChange(MAIL_ZOOM_DEFAULT)}
      >
        {pct}%
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        ref={inRef}
        data-testid="mail-zoom-in"
        aria-label="본문 확대"
        disabled={!canZoomIn(pct)}
        onClick={(e) => {
          const next = zoomIn(pct)
          onChange(next)
          // 키보드로 + 를 눌러 200% 에 닿으면 꺼질 단추 대신 − 로 초점을 넘긴다.
          if (!canZoomIn(next) && isKeyboardClick(e)) outRef.current?.focus()
        }}
      >
        <Plus aria-hidden />
      </Button>
    </div>
  )
}

/**
 * 본문 확대 막대(WP-2276·2278) — 「− 120% +」 + 닫기 ×. 모바일 ⋯ 메뉴·데스크톱 ⋯ 더보기의 「본문 확대」가 본문 맨 위에 연다.
 * sticky — 본문을 읽느라 스크롤한 뒤 열어도 막대가 화면 위에 붙어 보이게 한다. 닫아도 비율은 부모가 유지한다.
 */
export function MailZoomBar({
  pct,
  onChange,
  onClose,
  focusRef,
}: {
  pct: number
  onChange: (pct: number) => void
  onClose: () => void
  /** 초점 받을 켜진 단추(+ → − → 비율 순) — 데스크톱 더보기 「본문 확대」로 열었을 때 초점을 여기로 옮긴다. */
  focusRef?: Ref<ZoomBarFocusHandle>
}) {
  return (
    <div data-testid="mail-zoom-bar" className="sticky top-0 z-10 mb-2 flex shrink-0 items-center justify-between rounded-md border bg-muted px-1">
      <MailBodyZoomControls pct={pct} onChange={onChange} focusRef={focusRef} />
      <Button type="button" variant="ghost" size="sm" data-testid="mail-zoom-bar-close" aria-label="본문 확대 닫기" onClick={onClose}>
        <X aria-hidden />
      </Button>
    </div>
  )
}
