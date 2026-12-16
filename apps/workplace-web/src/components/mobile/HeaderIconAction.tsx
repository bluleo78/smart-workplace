// 모바일 헤더 인라인 주 액션 — 44px 아이콘 버튼(＋ 새 항목·✎ 편집 등). 텍스트 버튼 대신 써서 제목 폭을 지킨다(U1-2).
import type { ReactNode, Ref } from 'react'

import { cn } from '@/lib/utils'

export function HeaderIconAction({
  label,
  onClick,
  disabled,
  softDisabled,
  busy,
  tone = 'primary',
  children,
  'data-testid': testId,
  ref,
}: {
  /** 스크린리더·툴팁용 이름(아이콘만 보이므로 필수). */
  label: string
  onClick: () => void
  disabled?: boolean
  /**
   * 잠그되 초점은 받는 단추(aria-disabled) — disabled 는 focus() 를 거부해, 이 단추로 초점을 돌려야 하는 화면(편집 종료 뒤 「편집」, WP-2594)에서
   * 잠긴 순간 초점이 body 에 남는다. 누르면 아무 일도 하지 않는다.
   */
  softDisabled?: boolean
  /** 누른 동작이 반영되기 전(비긴급 전환 등) — aria-busy 로 알리고 살짝 흐리게 하며, 그동안 눌러도 아무 일도 하지 않는다(WP-2929). */
  busy?: boolean
  /** primary = 화면의 주 동작(보내기·＋), default = 곁 동작(📎 첨부 등) — 주 동작보다 덜 눈에 띄게 기본 글자색. */
  tone?: 'primary' | 'default'
  children: ReactNode
  'data-testid'?: string
  /** 초점 복원 등에서 단추 DOM 을 가리켜야 할 때(React 19 의 prop ref). */
  ref?: Ref<HTMLButtonElement>
}) {
  return (
    <button
      ref={ref}
      type="button"
      data-testid={testId}
      aria-label={label}
      title={label}
      // 잠긴 동안·반영 전(busy)에는 onClick 을 뗀다 — 흐려진 단추가 계속 눌리지 않게(WP-2929 리뷰 후속).
      onClick={softDisabled || busy ? undefined : onClick}
      disabled={disabled}
      aria-disabled={softDisabled || undefined}
      aria-busy={busy || undefined}
      className={cn(
        // 꺼진 상태는 활성 색과 확실히 구분되게 muted 글자색으로(주 색을 흐리게만 하면 켜진 것처럼 보였다).
        'flex h-11 w-11 shrink-0 items-center justify-center disabled:text-muted-foreground disabled:opacity-60 aria-disabled:pointer-events-none aria-disabled:text-muted-foreground aria-disabled:opacity-60 aria-busy:opacity-70 [&_svg]:h-5 [&_svg]:w-5',
        tone === 'primary' ? 'text-primary' : 'text-foreground',
      )}
    >
      {children}
    </button>
  )
}
