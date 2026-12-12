import { Bell } from 'lucide-react'
import { useCallback, useRef, useState } from 'react'

import { useInboxPanel } from '@/components/layout/InboxContext'
import { Skeleton } from '@/components/ui/skeleton'
import { useMarkAllNotificationsRead } from '@/hooks/queries/useMarkAllNotificationsRead'
import { useMarkNotificationsRead } from '@/hooks/queries/useMarkNotificationRead'
import { flattenNotificationPages, useNotifications } from '@/hooks/queries/useNotifications'
import { useListFocusRescue } from '@/hooks/useListFocusRescue'
import { HIT_AREA_Y_COARSE } from '@/lib/hitArea'
import { groupNotifications } from '@/lib/notifGrouping'
import { showsLoadError } from '@/lib/queryFailure'
import type { NotificationResponse } from '@/types/notification'

import { WidgetError } from '../WidgetError'
import { NotificationGroupRow } from './NotificationGroupRow'
import { WidgetEmptyState } from './WidgetEmptyState'

/** 포커스 복구 훅의 행 표식 선택자(NotificationGroupRow 의 li) — WP-2781. */
const DASH_NOTIF_ROW_SELECTOR = '[data-dash-notif-row]'

/** 복구 대상 — 행의 열기 링크(행 자체는 탭 순서에 없고 키보드 진입점은 제목 링크다). 표식으로 집어 행에 링크가 늘어도 같은 곳으로 간다. */
function rowLink(row: HTMLElement): HTMLElement | null {
  return row.querySelector<HTMLElement>('[data-dash-notif-open]')
}

/**
 * 알림 위젯 — "캐치업" 모델.
 * 알림 = 변화 스트림(델타). 객체별로 묶고 '내 차례(행동 필요)/업데이트(참고)'로 분류,
 * 미읽음 그룹만 보여주고 홈에서 바로 확인(acknowledge)한다. (할 일 큐는 '내 작업' 위젯 담당)
 */
export default function NotificationsBody({
  count = 5,
  previewData,
}: {
  count?: number
  previewData?: NotificationResponse[]
}) {
  // 대시보드 위젯은 항상 표시되므로 enabled=true 로 최근 알림을 가져온다.
  // 프리뷰 모드(previewData 지정)에서는 훅을 비활성화(enabled=false)해 실제 API 호출을 막는다.
  const list = useNotifications(!previewData)
  const markRead = useMarkNotificationsRead()
  const markAll = useMarkAllNotificationsRead()
  const { openInbox } = useInboxPanel()
  // 위젯은 요약이므로 첫 페이지(최근 20건)만 사용 — 무한스크롤은 InboxPanel 담당(#610).
  const rawItems = previewData ?? flattenNotificationPages(list.data?.pages)

  const grouped = groupNotifications(rawItems ?? [])
  // 캐치업: 미읽음 그룹만 노출(읽은 이력은 인박스 패널 담당).
  const mine = grouped.mine.filter((g) => g.unreadIds.length > 0)
  // 업데이트(FYI)는 표시 개수로 제한하되, 카운트/초과 안내는 '전체' 기준으로 정직하게.
  const updatesAll = grouped.updates.filter((g) => g.unreadIds.length > 0)
  const updates = updatesAll.slice(0, count)
  const updatesHidden = updatesAll.length - updates.length
  const hasUnread = mine.length > 0 || updatesAll.length > 0

  // 읽음 처리로 행이 빠져도 포커스를 같은 자리로 잇는다 — 인박스(WP-1845)와 같은 공용 훅(WP-2781).
  // 훅은 모든 early return 앞에서 부른다. 래퍼 div 는 빈 상태로 바뀌어도 남아 있어, 남은 행이 없을 때 「알림 설정」 링크(fallback)까지 갈 수 있다.
  const wrapper = useRef<HTMLDivElement | null>(null)
  const emptyCtaLink = useCallback(
    () => wrapper.current?.querySelector<HTMLElement>('[data-testid="dash-notif-empty"] a') ?? null,
    [],
  )
  // 이 위젯의 읽음 처리(행 ✓·「모두 읽음」)로 행이 빠질 때만 복구한다. 다른 기기·인박스에서 읽어 재조회로 행이 빠질 때는
  // 사용자가 빈 곳을 눌러 포커스를 놓은 뒤일 수 있어, 그때 위젯으로 포커스를 끌어오지 않는다(코드 리뷰 지적, WP-2781).
  // 읽음 처리를 누르면 켜고, 복구로든 사용자 이동으로든 위젯 안에 포커스가 들어오면 끈다. 꺼져 있는 동안은 복구 훅에 고정 키를 넘겨 효과가 돌지 않게 한다.
  const [awaitingRescue, setAwaitingRescue] = useState(false)
  const rescueKey = awaitingRescue ? [...mine, ...updates].map((g) => g.key).join('|') : ''
  const setRescueList = useListFocusRescue(rescueKey, emptyCtaLink, DASH_NOTIF_ROW_SELECTOR, rowLink)
  const wrapperRef = useCallback(
    (el: HTMLDivElement | null) => {
      wrapper.current = el
      setRescueList(el)
    },
    [setRescueList],
  )

  // 실패 안내는 로딩보다 먼저 본다 — 다시 부르는 동안에도 안내를 그대로 둬야 다시 시도의 초점이 남는다(WP-881).
  if (!previewData && showsLoadError(list))
    return <WidgetError onRetry={() => list.refetch()} retrying={list.isFetching} testId="dash-notif-error" />
  // I3(a11y): 로딩 영역에 aria-busy + 라벨.
  if (!previewData && list.isLoading)
    return (
      <div aria-busy="true" aria-label="불러오는 중">
        <Skeleton className="h-20 w-full" />
      </div>
    )

  // 그룹의 미읽음 id 들을 한 번에 read 처리 — 훅이 모두 끝난 뒤 한 번만 무효화해 재조회한다(WP-2619 리뷰 후속: id 마다 부르면 N번 조회).
  const ack = (ids: number[]) => {
    setAwaitingRescue(true)
    markRead.mutate(ids)
  }

  // 정직한 빈 상태: 미읽음이 전혀 없을 때만 축하형. 다음 행동은 알림 설정(WP-1853).
  // 다 읽음 = 긍정 빈 상태라 아이콘을 primary 로 둔다(06 §B 예외).
  if (!hasUnread)
    return (
      <div ref={wrapperRef} onFocus={() => setAwaitingRescue(false)}>
        <WidgetEmptyState
          icon={Bell}
          tone="positive"
          title="다 따라잡았어요 🎉"
          description="새로운 알림이 생기면 여기에 모여요"
          cta={{ label: '알림 설정', to: '/settings/notifications' }}
          testId="dash-notif-empty"
        />
      </div>
    )

  return (
    <div ref={wrapperRef} onFocus={() => setAwaitingRescue(false)}>
      <div data-testid="dash-notif">
        {/* 상단 우측: 전체 읽음 처리 — InboxPanel과 동일 카피("모두 읽음")로 통일 (#665) */}
        <div className="mb-2 flex justify-end">
          <button
            type="button"
            data-testid="dash-notif-ack-all"
            onClick={() => {
              setAwaitingRescue(true)
              markAll.mutate()
            }}
            disabled={!hasUnread || markAll.isPending}
            // 글자 높이(20px)만큼만 눌려 터치에서는 위아래로 넓힌다(WP-734).
            className={`text-sm text-muted-foreground hover:text-foreground disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50 ${HIT_AREA_Y_COARSE}`}
          >
            모두 읽음
          </button>
        </div>

        {/* 🔴 내 차례 — 행동 필요(ASSIGNED). 비었으면 섹션 자체를 생략(반쪽 빈 상태 방지). */}
        {mine.length > 0 && (
          <div data-testid="dash-notif-mine">
            <div className="mb-1 text-sm font-medium text-muted-foreground">
              내 차례 <span className="text-ai-accent">{mine.length}</span>
            </div>
            <ul className="space-y-0.5">
              {mine.map((g) => (
                <NotificationGroupRow key={g.key} group={g} onAck={ack} />
              ))}
            </ul>
          </div>
        )}

        {/* ⚪ 업데이트 — 참고(FYI). 다른 위젯과 동일하게 그냥 펼친 리스트(접힘 UI 없음). */}
        {updatesAll.length > 0 && (
          <div className={mine.length > 0 ? 'mt-3' : undefined}>
            <div
              className="mb-1 text-sm font-medium text-muted-foreground"
              data-testid="dash-notif-updates-header"
            >
              업데이트 <span className="text-ai-accent">{updatesAll.length}</span>
            </div>
            <ul className="space-y-0.5" data-testid="dash-notif-updates">
              {updates.map((g) => (
                <NotificationGroupRow key={g.key} group={g} onAck={ack} />
              ))}
              {/* 표시 개수 초과분 — 숨은 더미를 정직하게 알리고, 클릭 시 인박스 패널을 열어 전체를 보여준다 (#680) */}
              {updatesHidden > 0 && (
                <li>
                  <button
                    type="button"
                    onClick={() => openInbox()}
                    className="px-1 pt-1 text-xs text-muted-foreground hover:text-foreground hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
                    data-testid="dash-notif-overflow"
                  >
                    +{updatesHidden}건 더 — 알림에서 모두 보기
                  </button>
                </li>
              )}
            </ul>
          </div>
        )}
      </div>
    </div>
  )
}
