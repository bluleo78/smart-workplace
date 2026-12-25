import { Bell } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'

import { HOME_FOCUS_RING } from '@/components/home/focusRing'
import { useInboxActions } from '@/components/layout/InboxContext'
import { Skeleton } from '@/components/ui/skeleton'
import { useMarkAllNotificationsRead } from '@/hooks/queries/useMarkAllNotificationsRead'
import { useMarkNotificationsRead } from '@/hooks/queries/useMarkNotificationRead'
import { flattenNotificationPages, useNotifications } from '@/hooks/queries/useNotifications'
import { useListFocusRescue } from '@/hooks/useListFocusRescue'
import { HIT_AREA_Y_COARSE } from '@/lib/hitArea'
import { groupNotifications } from '@/lib/notifGrouping'
import type { NotificationResponse } from '@/types/notification'

import { useWidgetLoadError } from '../useWidgetLoadError'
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
  // 첫 조회 실패·연결 끊김(WP-3604) — 미리보기는 조회를 쓰지 않는다.
  const loadError = useWidgetLoadError(previewData ? [] : [list])
  const markRead = useMarkNotificationsRead()
  const markAll = useMarkAllNotificationsRead()
  const { openInbox } = useInboxActions()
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
  // 이 위젯의 읽음 처리(행 ✓·「모두 읽음」)로 행이 빠질 때만 복구한다(WP-2781). 다른 기기·인박스에서 읽어 재조회로 행이 빠질 때는
  // 사용자가 빈 곳을 눌러 포커스를 놓은 뒤일 수 있어, 그때 위젯으로 포커스를 끌어오지 않는다.
  // 읽음 처리를 누르면 켜고, 복구로든 사용자 이동으로든 위젯 안에 포커스가 들어오면 끈다. 꺼져 있는 동안은 복구 훅에 고정 키를 넘겨 효과가 돌지 않게 한다.
  // 켜진 채 남지 않게 단계로 둔다 — pending(요청 중) → settled(요청 끝, 반영·재조회 정리 기다림) → idle.
  // 읽음 성공은 목록을 다시 받지 않고 캐시에서 그 행만 고쳐(WP-2802) 행이 빠지는 시점이 요청이 끝난 직후다. isFetching 은 실패 경로·다른 재조회가 떠 있을 때만 참이다.
  // 실패했거나 행이 빠지지 않았거나 복구할 곳을 못 찾아도 조회가 잠잠해지면 아래 효과가 끈다 — 나중의 다른 재조회가 위젯 밖 포커스를 끌어오지 않게.
  const [rescuePhase, setRescuePhase] = useState<'idle' | 'pending' | 'settled'>('idle')
  const awaitingRescue = rescuePhase !== 'idle'
  const rescueKey = awaitingRescue ? [...mine, ...updates].map((g) => g.key).join('|') : ''
  const setRescueList = useListFocusRescue(rescueKey, emptyCtaLink, DASH_NOTIF_ROW_SELECTOR, rowLink)
  const wrapperRef = useCallback(
    (el: HTMLDivElement | null) => {
      wrapper.current = el
      setRescueList(el)
    },
    [setRescueList],
  )
  // 요청이 끝나고 진행 중인 조회도 없으면 끈다(성공 경로는 캐시가 이미 고쳐져 있어 바로 꺼질 수 있다). 복구 훅의 효과보다 뒤에 선언해, 행이 빠진 그 렌더에서 복구가 먼저 돌고 난 뒤 끈다.
  useEffect(() => {
    // 렌더 중 값으로 끄면(파생) 행이 빠진 그 렌더에서 키가 비어 복구가 돌지 못한다 — 복구 효과 뒤에 끄려고 효과로 둔다.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (rescuePhase === 'settled' && !list.isFetching) setRescuePhase('idle')
  }, [rescuePhase, list.isFetching])
  // 이 위젯이 보낸 읽음 요청 중 아직 안 끝난 수. 마지막 요청이 끝나야(성공·실패) settled 로 넘긴다 — 앞 요청이 늦게 끝나 행이 빠질 때도 복구한다.
  // mutate 의 호출별 onSettled 는 마지막 호출만 불려(TanStack Query) 겹친 요청을 셀 수 없어, 호출마다 끝나는 mutateAsync 의 약속으로 센다(코드 리뷰, WP-2781 리뷰 후속).
  const inFlightAcks = useRef(0)
  const trackAck = (request: Promise<unknown>) => {
    inFlightAcks.current += 1
    setRescuePhase('pending')
    // 실패 안내는 읽음 훅이 맡는다 — 여기서는 끝난 것만 센다.
    void request.catch(() => {}).finally(() => {
      inFlightAcks.current -= 1
      // 이미 복구돼 꺼졌으면(위젯 안으로 포커스가 들어옴) 다시 켜지 않는다.
      if (inFlightAcks.current === 0) setRescuePhase((p) => (p === 'idle' ? 'idle' : 'settled'))
    })
  }
  // 위젯 안으로 포커스가 들어오면(복구로든 사용자 이동으로든) 끈다. 단 남은 요청이 있으면 그 요청으로 행이 빠질 때도 복구해야 해 켜 둔다.
  const onWidgetFocus = () => {
    if (inFlightAcks.current === 0) setRescuePhase('idle')
  }

  // 실패 안내는 로딩보다 먼저 본다 — 다시 부르는 동안에도 안내를 그대로 둬야 다시 시도의 초점이 남는다(WP-881).
  if (loadError) return <WidgetError {...loadError} testId="dash-notif-error" />
  // I3(a11y): 로딩 영역에 aria-busy + 라벨.
  if (!previewData && list.isLoading)
    return (
      <div aria-busy="true" aria-label="불러오는 중">
        <Skeleton className="h-20 w-full" />
      </div>
    )

  // 그룹의 미읽음 id 들을 한 번에 read 처리 — 훅이 모두 끝난 뒤 한 번만 반영한다(WP-2619 리뷰 후속: id 마다 부르면 N번 조회).
  // 모두 성공이면 목록 캐시의 그 행들만 읽음으로 고치고 안 읽은 수만 다시 받는다(WP-2802). 일부 실패면 무효화로 서버 값에 맞춘다.
  const ack = (ids: number[]) => {
    trackAck(markRead.mutateAsync(ids))
  }

  // 정직한 빈 상태: 미읽음이 전혀 없을 때만 축하형. 다음 행동은 알림 설정(WP-1853).
  // 다 읽음 = 긍정 빈 상태라 아이콘을 primary 로 둔다(06 §B 예외).
  if (!hasUnread)
    return (
      <div ref={wrapperRef} onFocus={onWidgetFocus}>
        <WidgetEmptyState
          icon={Bell}
          tone="positive"
          title="새 알림이 없습니다"
          description="새 알림이 오면 여기에 표시됩니다"
          cta={{ label: '알림 설정', to: '/settings/notifications' }}
          testId="dash-notif-empty"
        />
      </div>
    )

  return (
    <div ref={wrapperRef} onFocus={onWidgetFocus}>
      <div data-testid="dash-notif">
        {/* 상단 우측: 전체 읽음 처리 — InboxPanel과 동일 카피("모두 읽음")로 통일 (#665) */}
        <div className="mb-2 flex justify-end">
          <button
            type="button"
            data-testid="dash-notif-ack-all"
            onClick={(e) => {
              // 클릭이 포커스를 주지 않는 브라우저(Safari·macOS Firefox)에서도 복구 훅이 누른 단추를 기억하게 먼저 포커스한다(WP-2781 리뷰 후속).
              e.currentTarget.focus()
              trackAck(markAll.mutateAsync(undefined))
            }}
            disabled={!hasUnread || markAll.isPending}
            // 글자 높이(20px)만큼만 눌려 터치에서는 위아래로 넓힌다(WP-734).
            className={`text-sm text-muted-foreground hover:text-foreground disabled:cursor-not-allowed disabled:opacity-50 ${HOME_FOCUS_RING} ${HIT_AREA_Y_COARSE}`}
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
                    onClick={(e) => openInbox(e.currentTarget)}
                    className={`px-1 pt-1 text-xs text-muted-foreground hover:text-foreground hover:underline ${HOME_FOCUS_RING}`}
                    data-testid="dash-notif-overflow"
                  >
                    {updatesHidden}건 더 보기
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
