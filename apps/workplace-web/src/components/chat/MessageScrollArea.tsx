// 메시지 스크롤 영역 — overflow 컨테이너를 소유하고 하단 고정(useStickToBottom)을 적용한다.
// ChannelPage/DmPage 의 기존 `<div className="min-h-0 flex-1 overflow-y-auto">` 를 대체.
// older 를 주면 위쪽 끝에 이전 메시지 로더(sentinel)를 두고, 앞 페이지가 붙어도 보던 위치를 지킨다(WP-1471).
import type { InfiniteData, UseInfiniteQueryResult } from '@tanstack/react-query'
import { type ReactNode, useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react'

import { MessageScrollContext } from '@/components/chat/messageScrollContext'
import { LoadMoreFooter } from '@/components/ui/load-more-footer'
import type { LoadMoreQuery } from '@/hooks/useLoadMoreSentinel'
import { useStickToBottom } from '@/hooks/useStickToBottom'
import type { EntryAnchor } from '@/lib/chatEntryAnchor'
import { isSentinelEnabled } from '@/lib/sentinelEnabled'

// 이전 메시지 무한 조회 — useChannelMessages 결과를 그대로 넘길 수 있는 모양.
type OlderMessagesQuery = LoadMoreQuery &
  Pick<UseInfiniteQueryResult<InfiniteData<unknown>, Error>, 'isFetchingNextPage' | 'data'>

interface MessageScrollAreaProps {
  // 하단 고정 트리거 — 보통 마지막 메시지 id + 개수 조합.
  depKey: unknown
  // 최초 진입 시 이 앵커로 스크롤(미읽음 구분선=center, 상단 캐치업 카드=start). 미전달이면 하단.
  initialAnchor?: EntryAnchor
  // 앵커 여부를 아직 판단할 수 없으면 true — 하단으로 확정하지 않고 기다린다(예: DM 상세 미로드).
  anchorPending?: boolean
  // 이전 메시지(앞 페이지) 무한 조회 — 주면 맨 위로 올렸을 때 앞 페이지를 받아 위에 붙인다(WP-1471). 없으면 로더 없음.
  older?: OlderMessagesQuery
  // 메시지 행을 다 그렸는지(WP-2550) — false 면 위쪽 sentinel 을 끈다. 행을 나눠 그리는 동안 scrollHeight 가 커져
  // sentinel 이 화면 안에 들어오면 앞 페이지를 불필요하게 받기 때문이다. 기본 true(나눠 그리지 않는 화면은 그대로).
  contentReady?: boolean
  children: ReactNode
}

export function MessageScrollArea({ depKey, initialAnchor, anchorPending, older, contentReady = true, children }: MessageScrollAreaProps) {
  // 최초 위치 잡기(앵커 스크롤 또는 하단 이동)가 끝났는지 — 이 뒤에만 위쪽 sentinel 을 켠다.
  // 첫 렌더(scrollTop 0)·앵커 대기 중에 켜면 sentinel 이 화면(여유 200px) 안이라 앞 페이지를 줄줄이 받는다.
  const [positioned, setPositioned] = useState(false)
  const markPositioned = useCallback(() => setPositioned(true), [])
  // 행을 다 그렸는지도 하단 고정 트리거에 넣는다(WP-2550) — 나눠 그리기가 끝나면 최초 위치 잡기를 한 번 더 돌려, 첫 묶음이 화면을
  // 못 채워 확정이 미뤄진 경우도 여기서 확정한다(안 그러면 뒤늦은 메시지·앞 페이지 도착 때 위로 올려 읽던 사람이 바닥으로 끌려간다).
  const stickRef = useStickToBottom(`${String(depKey)}:${contentReady}`, undefined, initialAnchor, anchorPending, markPositioned)

  // 스크롤 컨테이너 요소 — sentinel 의 IntersectionObserver root 로 쓰려고 state 로도 잡는다.
  // root 가 null 이면 뷰포트로 떨어져 rootMargin 이 컨테이너 클리핑에 먹힌다(WP-94) → 요소가 생기기 전엔 sentinel 을 끈다.
  // callback ref 는 안정적이어야 한다 — 매 렌더 새 함수면 React 가 null→요소를 다시 붙여 setState 가 반복된다.
  const [container, setContainer] = useState<HTMLDivElement | null>(null)
  const setRefs = useCallback(
    (el: HTMLDivElement | null) => {
      stickRef.current = el
      setContainer(el)
    },
    [stickRef],
  )

  const pageCount = older?.data?.pages.length ?? 0
  const hasOlder = !!older?.hasNextPage
  const sentinelEnabled = isSentinelEnabled({ hasOlder: !!older, hasContainer: !!container, positioned, pageCount, contentReady })

  // ── 앞 페이지가 붙을 때 보던 위치 보존 ──
  // 바닥에서의 거리(scrollHeight - scrollTop)를 기억해 두었다가, 페이지 수가 늘면 같은 거리로 되돌린다.
  // 절대값으로 맞추는 이유: Chromium 스크롤 앵커링이 이미 scrollTop 을 옮겼을 수도, 아닐 수도(맨 위 0 이면 앵커링 안 함) 있다 —
  // 늘어난 높이만큼 `+=` 하면 앵커링이 옮긴 경우 두 번 밀린다. 바닥 기준 절대값은 어느 쪽이든 같은 결과다.
  // overflow-anchor 는 건드리지 않는다 — useStickToBottom 의 하단 고정 판정(WP-234·WP-1200)이 지금의 앵커링 동작을 전제로 한다.
  // 마지막 페이지가 붙는 커밋에 로더 행(고정 높이)이 함께 사라지는 것도 바닥 기준이라 그대로 흡수된다.
  // 바닥에 붙어 있으면 저장값은 clientHeight(= scrollHeight - 최대 scrollTop)라 되돌린 뒤에도 바닥이다.
  const distFromBottom = useRef(0)
  const prevPageCount = useRef(pageCount)
  // 지금 거리를 저장한다. 컬럼이 숨겨진 동안(모바일에서 스레드를 열어 display:none → clientHeight 0)은 기하가 0 으로 무너져 있어
  // 저장하지 않는다 — 덮어쓰면 다시 보일 때 읽던 위치를 잃는다.
  const saveDistance = useCallback(() => {
    const el = stickRef.current
    if (el && el.clientHeight > 0) distFromBottom.current = el.scrollHeight - el.scrollTop
  }, [stickRef])
  // 순서 중요: 되돌리기 이펙트가 저장 이펙트보다 먼저 선언돼야 한다 — 저장이 먼저 돌면 붙은 뒤의 기하로 덮어써 되돌리기가 무효가 된다.
  // ResizeObserver 콜백은 커밋(레이아웃 이펙트) 뒤에 오므로 되돌리기는 붙기 전 값을 쓴다.
  useLayoutEffect(() => {
    const prev = prevPageCount.current
    prevPageCount.current = pageCount
    // 0→1(첫 로드)은 최초 위치 잡기(useStickToBottom) 몫이다 — 대화를 바꿔 다시 마운트됐을 때 낡은 거리를 쓰지 않게 건너뛴다.
    // DOM 은 ref 로 만진다 — state(container)를 고치는 것은 React 규칙 위반이다(react-hooks/immutability).
    const el = stickRef.current
    if (!el || el.clientHeight === 0 || prev < 1 || pageCount <= prev) return
    el.scrollTop = el.scrollHeight - distFromBottom.current
  }, [pageCount, stickRef])
  // 저장 시점 1 — 메시지가 바뀐 커밋(새 메시지·앞 페이지, 되돌린 뒤). 렌더마다 재지 않는다 — 입력·AI 버블 등 부모가 다시 그려질
  // 때마다 scrollHeight 를 읽으면 강제 레이아웃이 생긴다.
  useLayoutEffect(saveDistance, [depKey, pageCount, saveDistance])
  // 저장 시점 2·3 — 사용자 스크롤, 그리고 렌더 없이 바뀌는 높이(화면 밖 이미지·썸네일 로드, 컨테이너 크기 변화).
  // 로더 행이 생기고 사라지면 자식이 바뀌므로 그때 다시 건다.
  useLayoutEffect(() => {
    if (!container) return
    container.addEventListener('scroll', saveDistance, { passive: true })
    let ro: ResizeObserver | undefined
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(saveDistance)
      ro.observe(container)
      for (const child of Array.from(container.children)) ro.observe(child)
    }
    return () => {
      container.removeEventListener('scroll', saveDistance)
      ro?.disconnect()
    }
  }, [container, saveDistance, hasOlder])
  // 나눠 그리는 행 묶음(WP-2550 리뷰 후속)의 위치 지키기 — 묶음 커밋은 이 컴포넌트를 다시 그리지 않으므로 MessageList 가 부른다.
  // 바닥 거리 대신 「묶음 바로 아래 행」의 화면 위치를 기준으로 삼는다 — 같은 커밋에 새 메시지가 바닥에 붙어도 그 높이를 위에 붙은
  // 것으로 잘못 보정하지 않게. 위로 밀린 만큼만 scrollTop 을 더하고, 1px 넘게 밀렸을 때만 쓴다 — Chromium 은 앵커링이 이미
  // 보정해 쓰지 않고, iOS 관성 스크롤도 필요 없는 쓰기로 끊지 않는다. 재 둔 묶음에서만 되돌린다(pending) — 나눠 그리기가 도중에
  // 꺼지거나 행이 줄어 hidden 이 준 커밋은 재 두지 않았으니 건드리지 않는다.
  const pendingAnchor = useRef<{ el: Element; top: number } | null>(null)
  const keeper = useMemo(
    () => ({
      save: (given?: Element | null) => {
        const el = stickRef.current
        // 행은 data-message-id 를 단다(MessageRow) — 이 영역 안 첫 행이 지금 맨 위에 그려진 행, 곧 묶음이 붙을 자리 바로 아래다.
        // 기준 행을 받으면(WP-3282, 행 접고 펼치기) 그것을 잰다.
        const anchor = el && el.clientHeight > 0 ? (given ?? el.querySelector('[data-message-id]')) : null
        pendingAnchor.current = anchor ? { el: anchor, top: anchor.getBoundingClientRect().top } : null
      },
      restore: () => {
        const pending = pendingAnchor.current
        pendingAnchor.current = null
        const el = stickRef.current
        if (!pending || !el || !pending.el.isConnected) return
        const shift = pending.el.getBoundingClientRect().top - pending.top
        if (Math.abs(shift) <= 1) return
        el.scrollTop += shift
        // 이 프로그램 스크롤의 scroll 이벤트가 성장 전 기준으로 「바닥까지 내림」을 오판하지 않게 기준을 맞추고, 앞 페이지 되돌리기용 거리도 새로 잰다.
        stickRef.resync()
        saveDistance()
      },
      resync: () => stickRef.resync(),
      // WP-3214: 내용이 영역을 못 채우는가. 영역을 못 찾거나 높이 0(숨은 컬럼)이면 못 채운 것도 찬 것도 아닌 「잴 수 없음」이라 null —
      // true 면 나눠 그리기가 전부를 한 번에 그려 버리고, false 면 「찼다」로 래치돼 컬럼이 보일 때 동기 드러내기가 꺼진다(리뷰 후속).
      underfilled: (node?: Element | null) => {
        // 영역 ref 가 아직 안 붙었으면(영역과 같은 커밋에 목록이 마운트) 넘겨받은 노드의 조상에서 영역을 찾는다.
        const el = stickRef.current ?? node?.closest('[data-message-scroll-area]') ?? null
        if (!el || el.clientHeight <= 0) return null
        return el.scrollHeight <= el.clientHeight
      },
    }),
    [stickRef, saveDistance],
  )

  return (
    <div ref={setRefs} className="min-h-0 flex-1 overflow-y-auto" data-testid="message-scroll-area" data-message-scroll-area>
      {older && (
        // 이전 메시지 로더 — 공용 무한 스크롤 푸터(WP-182)를 위쪽에 둔다. 앞 페이지가 있는 동안 늘 같은 높이(h-10)로 마운트해
        // 받는 중 문구가 생기고 사라져도 화면이 들썩이지 않는다. 다음 페이지 실패 시 자동 로드는 멈추고 「다시 시도」 버튼이 보인다.
        // root 는 이 스크롤 컨테이너, enabled 는 최초 위치 잡기 뒤에만(위 positioned 참조).
        <LoadMoreFooter
          query={older}
          root={container}
          enabled={sentinelEnabled}
          errorLabel="이전 메시지를 불러오지 못했습니다 — 다시 시도"
          className="flex h-10 items-center justify-center py-0"
          data-testid="message-older-loader"
        />
      )}
      <MessageScrollContext value={keeper}>{children}</MessageScrollContext>
    </div>
  )
}
