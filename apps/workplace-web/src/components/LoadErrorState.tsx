// 불러오기 실패 상태 — 목록·본문이 첫 조회에 실패했을 때 빈 상태(「…이 없습니다」·「다 확인했습니다」)와 구분해 보인다(WP-865).
// 실패를 빈 상태로 그리면 사용자가 데이터가 사라졌다고 오해하거나 같은 것을 다시 만든다.
// - block: 본문 자리 — 빈 상태와 같은 배치(아이콘·제목·설명·액션)에 에러 아이콘(디자인 시스템 06 §B·§C).
// - inline: 사이드바·카드 안의 좁은 자리 — destructive 안내문 + outline 다시 시도(홈 WidgetError 와 같은 모양).
// - banner: 내용을 가리지 않고 위에 한 줄 — 실패해도 나머지 화면은 쓸 수 있을 때(캘린더 달력 위).
// 다시 부르는 동안은 버튼을 잠그고 돌린다 — 연타가 진행 중 요청을 끊고 다시 보내지 않게.
// 잠금은 disabled 대신 aria-disabled·aria-busy + 누름 무시로 한다 — disabled 로 꺼지면 키보드 초점이 body 로 사라졌다(WP-881, WP-847 과 같은 기준).
// 다시 불러 성공해 안내가 사라질 때 초점이 다시 시도에 있었으면, 안내가 있던 자리 뒤(불러온 목록)의 첫 조작 요소로 옮긴다.
// 「다시 부르던 중에 사라졌다」는 retrying 렌더로만 알 수 없다 — 데이터 없이 실패한 화면은 다시 부르는 순간 안내를 떼어(TanStack 이 pending 으로 되돌림)
// retrying 렌더 없이 사라지므로, 다시 시도를 눌렀다는 사실(retriedRef)도 함께 본다(WP-2580).
// 쿼리를 넘기면(queries) 다시 시도·잠금을 거기서 꺼낸다 — 실패한 쿼리들을 모두 다시 부르고, 하나라도 부르는 중이면 잠근다.

import { AlertTriangle, RefreshCw } from 'lucide-react'
import { type ReactNode, useLayoutEffect, useRef } from 'react'

import { Button } from '@/components/ui/button'
import { koreanServerMessage } from '@/lib/api-error'
import { cn } from '@/lib/utils'

/** 안내가 사라진 뒤 초점을 받을 수 있는 요소. */
const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'

/** 다시 부를 쿼리 — useQuery 결과 그대로 넘긴다. 안내를 감싸 쓰는 컴포넌트(일정 회의록 줄 등)도 같은 모양으로 받는다. */
export type RetryableQuery = { isFetching: boolean; refetch: () => unknown }

/** 다시 시도 연결 — 쿼리를 넘기거나, 직접 onRetry·retrying 을 준다(쿼리가 아닌 곳: 홈 위젯 등). */
type RetryProps =
  | { queries: RetryableQuery[]; onRetry?: never; retrying?: never }
  | { queries?: never; onRetry: () => void; retrying?: boolean }

export function LoadErrorState({
  title,
  description = '일시적인 문제일 수 있어요. 잠시 뒤 다시 시도해 주세요.',
  queries,
  onRetry: onRetryProp,
  retrying: retryingProp = false,
  error,
  action,
  variant = 'block',
  className,
  retryClassName,
  focusAfterRetry,
  testId,
}: {
  /** 「…을(를) 불러오지 못했습니다」 — 무엇이 실패했는지 화면 말로. */
  title: string
  /** block 에서만 보이는 보조 설명. */
  description?: string
  variant?: 'block' | 'inline' | 'banner'
  /**
   * 실패한 조회의 오류 — 서버가 사용자에게 보일 만한 사유(message)를 줬으면 block 은 설명 자리에, inline·banner 는 제목 곁에 그 문구를 보인다(WP-2578).
   * 5xx 내부 영문 문구·message 없음이면 기존대로(block 은 description, 나머지는 제목만).
   */
  error?: unknown
  /** 다시 시도 바로 앞에 둘 해결 경로 단추(예: 메일 계정 설정 링크, WP-2578). */
  action?: ReactNode
  className?: string
  /** 다시 시도 단추에 더할 클래스 — 바텀시트처럼 터치 크기(pointer-coarse:h-11)가 필요한 자리에서 쓴다(WP-1820). */
  retryClassName?: string
  /**
   * 다시 불러 성공해 안내가 사라질 때 초점을 받을 요소를 고른다(새 내용이 그려진 뒤 부른다) — 아래 기본 순서의 2)·3) 대신 쓴다(같은 자리에 아직 실패 안내가 있으면 그 다시 시도가 먼저다).
   * 불러온 것이 안내 앞(같은 목록 안)에 이어 붙는 자리(기록 다음 묶음 등)에서, 기본 순서가 목록 맨 위로 초점을 보내 스크롤을 잃지 않게 한다(WP-1820).
   * 안내가 놓인 자리가 남아 있어도 다시 부르던 중(또는 다시 시도를 누른 뒤)에 사라졌을 때만 옮긴다 — 그사이 주소가 바뀌었거나(뒤로 가기 등) 다시 부르던 중이 아니었으면 아무것도 하지 않는다(WP-2580).
   * 다만 같은 자리에 아직 실패 안내가 남아 있으면 다시 시도 성공이 아니어도, 초점이 body 로 빠졌을 때 그 다시 시도로 옮긴다.
   * 안내가 놓인 자리가 남아 있으면, null 일 때(고를 요소가 없으면) 기본 순서의 2)·3) 으로 내려간다 — 다시 시도 단추는 이미 사라져, 옮기지 않으면 초점이 body 로 빠진다.
   * 안내가 놓인 자리째 사라진 경우(표 행 안의 안내가 목록 행으로 바뀜 등)는 2)·3) 을 찾을 자리가 없어, 다시 부르던 중에 사라졌을 때만
   * 이 함수를 부르고 null 이면 옮기지 않는다(초점이 body 에 남는다) — 고르는 쪽이 늘 대체 대상을 돌려주게 한다. 그사이 주소가 바뀌었으면(뒤로 가기 등) 부르지 않는다(WP-2573).
   */
  focusAfterRetry?: () => HTMLElement | null
  testId: string
} & RetryProps) {
  const onRetry = queries ? () => queries.forEach((q) => void q.refetch()) : onRetryProp
  const retrying = queries ? queries.some((q) => q.isFetching) : retryingProp
  // 서버 사유 — 서버가 쓴 한국어 안내만(error 가 없거나 한글 없는 문구면 없음 → 기본 설명)
  const serverMessage = koreanServerMessage(error)
  const retryRef = useRef<HTMLButtonElement>(null)
  // 정리 함수가 마지막 렌더의 고르기 함수를 읽게 ref 로 둔다(정리 효과를 testId 로만 다시 걸기 위해)
  const focusAfterRetryRef = useRef(focusAfterRetry)
  // 마지막 렌더에 다시 부르는 중이었는지 — 안내가 사라진 까닭이 다시 시도 성공인지(경로 이동·상세 닫힘이 아닌지) 가른다(WP-2573)
  const retryingRef = useRef(retrying)
  // 마지막 렌더 때의 주소 — 다시 부르는 중에 뒤로 가기 등으로 자리째 사라진 것을 성공과 가른다
  const hrefRef = useRef('')
  // 다시 시도를 눌렀는지 — 호출처가 누르는 순간 안내를 떼어 retrying 렌더가 그려지지 않아도 「다시 부르던 중」으로 본다.
  // 누른 뒤 안내가 붙은 채 retrying 이 아닌 렌더가 오면 내린다 — 다시 실패했거나(부르는 중 → 끝남), 오프라인 등으로 다시 부르기가 멈춰
  // (fetchStatus paused) retrying 렌더가 오지 않은 경우다. 그 뒤 안내만 사라지는 건(뒤로 가기 등) 성공이 아니다(WP-2580).
  // 안내가 누르는 순간 떼어지면 이 렌더 자체가 없어 true 로 남는다 — 그게 「누름 직후 떼어짐」이다.
  const retriedRef = useRef(false)
  useLayoutEffect(() => {
    if (!retrying) retriedRef.current = false
    focusAfterRetryRef.current = focusAfterRetry
    retryingRef.current = retrying
    hrefRef.current = window.location.href
  })
  useLayoutEffect(() => {
    const button = retryRef.current
    const root = button?.closest<HTMLElement>(`[data-testid="${testId}"]`)
    // 정리 함수는 React 가 이 안내를 DOM 에서 떼기 전에 부른다 — 그래서 그 안에서 읽는 부모·앞 형제는 아직 떼기 전 자리다.
    return () => {
      const area = root?.parentElement
      if (!button || document.activeElement !== button || !area) return
      const before = root?.previousElementSibling ?? null
      // 새 내용이 그려진 뒤(다음 프레임) 초점을 옮긴다. 순서:
      // 1) 같은 자리에 아직 실패 안내가 있으면(일부만 성공해 배너로 바뀐 경우 등) 그 다시 시도 — 다시 시도 성공 여부와 상관없이
      //    (초점이 body 로 빠지지 않게. 안내 자리가 남을 때만, WP-2580 후속).
      // 2) 안내가 있던 자리 뒤의 첫 조작 요소 — 머리말 버튼(＋ 등)보다 불러온 목록이 먼저다.
      // 3) 그 자리의 첫 조작 요소. 보이지 않는 요소(display:none 등)는 건너뛴다. 없으면 옮기지 않는다.
      const pick = focusAfterRetryRef.current
      // 다시 부르던 중(또는 다시 시도를 누른 뒤)이었고 주소가 그대로일 때만 「다시 시도 성공으로 사라짐」으로 본다.
      // 아니면(경로 이동·상세 닫힘·뒤로 가기 등) 2)·3)·focusAfterRetry 는 건드리지 않고 초점 처리를 화면 전환 쪽에 맡긴다(WP-2580).
      const wasRetrying = (retryingRef.current || retriedRef.current) && hrefRef.current === window.location.href
      requestAnimationFrame(() => {
        if (!area.isConnected) {
          if (!wasRetrying) return
          // 안내가 놓인 자리째 사라졌으면(표 행 안의 안내가 목록 행으로 바뀜 등) 부르는 쪽이 고른 요소로만 옮긴다 —
          // 초점이 떼어진 단추와 함께 body 로 빠졌을 때만(그사이 사용자가 옮긴 초점은 두고)(WP-2573)
          const active = document.activeElement
          if (active && active !== document.body && active.isConnected) return
          pick?.()?.focus()
          return
        }
        const visible = (el: HTMLElement) => el.getClientRects().length > 0
        const stillFailing = area.querySelector<HTMLElement>('[data-load-error-retry]')
        // 다시 시도 성공이 아니어도 초점이 body 로 빠졌을 때는 남은 안내로 옮긴다 — 그사이 화면 전환이 초점을 가져갔으면 두고(WP-2580 후속)
        const active = document.activeElement
        const focusLost = !active || active === document.body || !active.isConnected
        if (stillFailing && visible(stillFailing) && (wasRetrying || focusLost)) {
          stillFailing.focus()
          return
        }
        if (!wasRetrying) return
        // 부르는 쪽이 고른 요소(focusAfterRetry)가 있으면 아래 2)·3) 대신 쓴다 — 고르지 못했으면(null) 2)·3) 으로 내려간다
        const picked = pick?.()
        if (picked) {
          picked.focus()
          return
        }
        const candidates = Array.from(area.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(visible)
        const after = before?.isConnected
          ? candidates.find((el) => !before.contains(el) && before.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING)
          : undefined
        ;(after ?? candidates[0])?.focus()
      })
    }
  }, [testId])
  const retry = (
    // type="button" — 폼 안(일정 창의 회의록 줄 등)에 놓여도 누를 때 폼을 제출하지 않게(WP-1737)
    <Button
      ref={retryRef}
      type="button"
      variant="outline"
      size="sm"
      onClick={() => {
        if (retrying) return
        // 호출처가 곧바로 안내를 떼어도 성공으로 사라진 것을 알아보게 누름을 기억한다(WP-2580)
        retriedRef.current = true
        onRetry()
      }}
      aria-disabled={retrying || undefined}
      aria-busy={retrying || undefined}
      className={cn(retryClassName, retrying && 'cursor-progress opacity-50')}
      data-testid={`${testId}-retry`}
      data-load-error-retry=""
    >
      <RefreshCw className={cn('h-4 w-4', retrying && 'animate-spin')} aria-hidden="true" />
      다시 시도
    </Button>
  )
  if (variant === 'banner') {
    // 해결 단추(action)가 있는 배너만 줄바꿈을 허용한다 — 좁은 폭(모바일 목록·상세)에서 단추 묶음이 다음 줄로 내려가
    // 제목·서버 사유가 한 낱말씩 접히지 않게(WP-2578 리뷰 후속). action 이 없는 배너(내 할 일·사이클 등)는 한 줄 배치 그대로다.
    const wrap = action != null
    return (
      <div
        role="alert"
        className={cn(
          'flex shrink-0 items-center gap-3 border-b bg-destructive/5 px-4 py-2 text-sm',
          wrap && 'flex-wrap gap-y-2',
          className,
        )}
        data-testid={testId}
      >
        <AlertTriangle className="h-4 w-4 shrink-0 text-destructive" aria-hidden="true" />
        <span className={cn('flex-1 text-destructive', wrap ? 'min-w-[10rem] [overflow-wrap:anywhere]' : 'min-w-0')}>
          {title}
          {serverMessage && <span className="block text-xs text-muted-foreground">{serverMessage}</span>}
        </span>
        {wrap ? (
          <div className="ml-auto flex shrink-0 items-center gap-2" data-testid={`${testId}-actions`}>
            {action}
            {retry}
          </div>
        ) : (
          retry
        )}
      </div>
    )
  }
  if (variant === 'inline') {
    return (
      <div role="alert" className={cn('flex flex-col items-center gap-2 px-3 py-4 text-center', className)} data-testid={testId}>
        <p className="text-sm text-destructive">{title}</p>
        {serverMessage && <p className="text-xs text-muted-foreground">{serverMessage}</p>}
        {action}
        {retry}
      </div>
    )
  }
  return (
    <div
      role="alert"
      className={cn('flex flex-col items-center justify-center gap-3 py-16 text-center', className)}
      data-testid={testId}
    >
      <AlertTriangle className="h-10 w-10 text-destructive" aria-hidden="true" />
      <div className="space-y-1">
        <p className="text-sm font-medium">{title}</p>
        <p className="text-xs text-muted-foreground">{serverMessage ?? description}</p>
      </div>
      {action}
      {retry}
    </div>
  )
}
