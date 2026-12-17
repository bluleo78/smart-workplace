import { CircleCheck, MessagesSquare, Pin, X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'

import { AiLabel } from '@/components/ai/AiLabel'
import { Button } from '@/components/ui/button'
import { catchupBasisLabel } from '@/lib/catchupBasis'
import type { ChannelCatchupResponse } from '@/types/messaging'

// 내차례 표시 상한 — 1:1 DM 등에서 폭주 방지. 초과분은 "+N건 더"로 고지.
const YOUR_TURN_MAX = 3

// 넘칠 때 스크롤 영역 아래쪽을 마스크로 흐리게 해 「더 있음」을 알린다 — 카드 배경(반투명 토큰)과 색이 어긋나는 덧씌운 띠 대신 내용 자체를 흐린다.
// 끝까지 내렸을 때 마지막 줄이 흐려지지 않게 안쪽 아래 여백(pb-8)을 늘 함께 둔다.
const FADE_BOTTOM = '[mask-image:linear-gradient(to_bottom,black_calc(100%_-_1.5rem),transparent)]'

interface Props {
  data?: ChannelCatchupResponse
  isLoading: boolean
  isError: boolean
  // 원문과 최신 행이 아직 그려지는 동안 스크롤 동작을 막는다.
  actionsDisabled?: boolean
  onConfirm: () => void
  onClose: () => void
  onJumpToMessage: (messageId: number) => void
}

// 채널 캐치업 카드 — 미읽음 구분선 위치에 인라인. 요약(✅/💬)은 AI, "📌 내 차례"는 멘션 규칙(백엔드 계산).
export function ChannelCatchupCard({
  data,
  isLoading,
  isError,
  actionsDisabled = false,
  onConfirm,
  onClose,
  onJumpToMessage,
}: Props) {
  // 로딩·오류가 아닐 때의 요약 — 타입도 여기서 좁혀 아래에서 data?. 를 쓰지 않는다.
  const summary = isLoading || isError ? undefined : data
  // 결정·오간 이야기가 하나라도 있어야 긴 요약이다 — 이때만 본문 높이를 고정한다(로딩 틀과 같은 높이). 로딩 중에도 같은 틀을 예약한다.
  const hasGroups = !!summary && (summary.decisions.length > 0 || summary.discussion.length > 0)
  const fixedBody = isLoading || hasGroups
  const scrollRef = useRef<HTMLDivElement>(null)
  const overflowing = useOverflowing(scrollRef, hasGroups)

  return (
    // 캐치업 카드 — AI 생성 요약임을 ai-accent 테두리/배경으로 표시. indigo 하드코딩 제거.
    <div
      data-testid="catchup-card"
      className="mx-4 my-2 overflow-hidden rounded-xl border border-ai-accent/20 bg-ai-accent-subtle/30"
    >
      {/* 헤더: AiLabel(✨+텍스트) + 안읽은 카운트 + 닫기 버튼 */}
      <div className="flex min-h-11 items-center justify-between border-b border-ai-accent/20 px-3.5 py-2.5">
        <div className="flex items-center gap-1.5">
          <AiLabel>놓친 대화 요약</AiLabel>
          {data && (
            <span className="text-[11px] text-muted-foreground">· 안 읽은 {data.unreadCount}건</span>
          )}
        </div>
        <button
          type="button"
          aria-label="닫기"
          onClick={onClose}
          className="text-muted-foreground/60 hover:text-muted-foreground"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      {/* 본문 높이 규칙(WP-2616) — 요약이 도착하며 카드가 커지거나 줄면 아래 메시지 행이 통째로 밀려(CLS) 읽던 위치를 잃는다.
          그래서 「로딩 → 내용 있는 요약」 구간만 같은 높이(h-64)로 고정한다. 「내 차례」는 스크롤 영역 밖 위에 고정해 가려지지 않게 하고,
          결정·오간 이야기만 안쪽에서 스크롤한다. 오류·내용 없는 요약은 고정하지 않고 작게 보인다. */}
      <div className={fixedBody ? 'flex h-64 flex-col' : undefined} data-testid="catchup-body">
        {isLoading && (
          <div className="space-y-2 p-4" data-testid="catchup-skeleton">
            <div className="h-3 w-1/3 animate-pulse rounded bg-muted" />
            <div className="h-3 w-2/3 animate-pulse rounded bg-muted" />
            <div className="h-3 w-1/2 animate-pulse rounded bg-muted" />
          </div>
        )}

        {isError && (
          <div className="p-4 text-[13px] text-muted-foreground" data-testid="catchup-error">
            요약을 불러오지 못했습니다. 잠시 후 다시 시도해 주세요.
          </div>
        )}

        {summary && (
          <>
            {/* 내 차례가 길어도 본문의 45% 까지만 차지해 요약 스크롤 영역이 사라지지 않게 한다. */}
            {summary.yourTurn.length > 0 && (
              <section className="mx-3.5 mt-3.5 max-h-[45%] shrink-0 overflow-y-auto overscroll-contain rounded-lg border border-amber-200 bg-amber-50 px-3 py-2.5" data-testid="catchup-yourturn">
                {/* 📌 → lucide Pin(ai-accent) */}
                <div className="mb-1.5 flex items-center gap-1 text-[11px] font-bold text-amber-700">
                  <Pin className="h-3.5 w-3.5 text-ai-accent" />
                  내 차례
                </div>
                <ul className="flex flex-col gap-1.5">
                  {summary.yourTurn.slice(0, YOUR_TURN_MAX).map((m) => (
                    <li key={m.messageId} className="text-[13px] leading-relaxed text-foreground">
                      <b>{m.authorName}</b>님이 회신을 기다립니다 — “{m.snippet}”
                      <button
                        type="button"
                        disabled={actionsDisabled}
                        onClick={() => onJumpToMessage(m.messageId)}
                        className="ml-1 text-[11px] text-ai-accent enabled:hover:underline disabled:opacity-50"
                      >
                        · 원문 보기
                      </button>
                    </li>
                  ))}
                </ul>
                {summary.yourTurn.length > YOUR_TURN_MAX && (
                  <div className="mt-1 text-[11px] text-amber-700/80" data-testid="catchup-yourturn-more">
                    +{summary.yourTurn.length - YOUR_TURN_MAX}건 더
                  </div>
                )}
              </section>
            )}

            {hasGroups && (
              <div className="relative min-h-0 flex-1">
                {/* 넘칠 때만 키보드로 스크롤할 수 있게 탭 정지·region 을 둔다. overscroll-contain 으로 끝에 닿아도 메시지 목록 스크롤을 가로채지 않는다. */}
                <div
                  ref={scrollRef}
                  data-testid="catchup-scroll"
                  className={`h-full overflow-y-auto overscroll-contain ${overflowing ? FADE_BOTTOM : ''}`}
                  data-overflowing={overflowing ? 'true' : undefined}
                  {...(overflowing ? { role: 'region', 'aria-label': '놓친 대화 요약 내용', tabIndex: 0 } : {})}
                >
                  {/* 아래 여백(pb-8)은 늘 둔다 — 넘칠 때만 두면 여백이 넘침 판정(scrollHeight)에 되먹임돼 판정이 뒤집힌 채 굳을 수 있다. */}
                  <div className="flex flex-col gap-3 p-3.5 pb-8">
                    {summary.decisions.length > 0 && (
                      <section>
                        {/* ✅ → lucide CircleCheck(ai-accent) */}
                        <div className="mb-1.5 flex items-center gap-1 text-[11px] font-bold text-foreground">
                          <CircleCheck className="h-3.5 w-3.5 text-ai-accent" />
                          결정된 것
                        </div>
                        <GroupList groups={summary.decisions} className="text-foreground" actionsDisabled={actionsDisabled} onJumpToMessage={onJumpToMessage} />
                      </section>
                    )}
                    {summary.discussion.length > 0 && (
                      <section>
                        {/* 💬 → lucide MessagesSquare(ai-accent) */}
                        <div className="mb-1.5 flex items-center gap-1 text-[11px] font-bold text-muted-foreground">
                          <MessagesSquare className="h-3.5 w-3.5 text-ai-accent" />
                          오간 이야기
                        </div>
                        <GroupList groups={summary.discussion} className="text-muted-foreground" actionsDisabled={actionsDisabled} onJumpToMessage={onJumpToMessage} />
                      </section>
                    )}
                  </div>
                </div>
              </div>
            )}

            {!hasGroups && summary.yourTurn.length === 0 && (
              <p className="p-3.5 text-[13px] text-muted-foreground">새로 중요한 내용은 없었습니다.</p>
            )}
          </>
        )}
      </div>

      {/* 푸터: AI 요약 근거 표기 + 확인 버튼. 로딩 중에는 틀(높이)만 예약해 요약이 와도 카드가 커지지 않게 하고(WP-2616), 오류면 숨긴다.
          좁은 화면에서도 한 줄을 지킨다(줄이 바뀌면 푸터가 커져 아래 메시지가 밀린다) — 근거 라벨만 줄이고 버튼은 줄이지 않는다. */}
      {!isError && (
        <div
          className="flex min-h-[3.25rem] flex-nowrap items-center justify-between gap-2 border-t border-ai-accent/20 bg-background/60 px-3.5 py-2"
          data-testid="catchup-footer"
        >
          {summary && (
            <>
              <span className="min-w-0 flex-1 truncate text-[11px] text-muted-foreground">AI 요약 · {catchupBasisLabel(summary)}</span>
              <Button size="sm" className="shrink-0" disabled={actionsDisabled} onClick={onConfirm} data-testid="catchup-confirm">
                확인했어요 → 최신으로 ↓
              </Button>
            </>
          )}
        </div>
      )}
    </div>
  )
}

// 요약 항목 목록 — 결정/오간 이야기 공용. 원문 건수 버튼으로 해당 메시지로 이동한다.
function GroupList({
  groups,
  className,
  actionsDisabled,
  onJumpToMessage,
}: {
  groups: ChannelCatchupResponse['decisions']
  className: string
  actionsDisabled: boolean
  onJumpToMessage: (messageId: number) => void
}) {
  return (
    <ul className="flex flex-col gap-1.5">
      {groups.map((g, i) => (
        <li key={i} className={`text-[13px] leading-relaxed ${className}`}>
          {g.text}
          {g.sourceMessageIds.length > 0 && (
            <button
              type="button"
              disabled={actionsDisabled}
              onClick={() => onJumpToMessage(g.sourceMessageIds[0])}
              className="ml-1 text-[11px] text-ai-accent enabled:hover:underline disabled:opacity-50"
            >
              · 원문 {g.sourceMessageIds.length}건
            </button>
          )}
        </li>
      ))}
    </ul>
  )
}

// 스크롤 영역이 실제로 넘치는지 본다 — 넘칠 때만 탭 정지·넘침 표시를 둔다. 크기·내용이 바뀌면(ResizeObserver) 다시 잰다.
function useOverflowing(ref: React.RefObject<HTMLDivElement | null>, active: boolean) {
  const [overflowing, setOverflowing] = useState(false)
  useEffect(() => {
    const el = ref.current
    if (!active || !el || typeof ResizeObserver === 'undefined') {
      setOverflowing(false)
      return
    }
    const measure = () => setOverflowing(el.scrollHeight > el.clientHeight + 1)
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    if (el.firstElementChild) ro.observe(el.firstElementChild)
    return () => ro.disconnect()
  }, [ref, active])
  return overflowing
}
