// 메일 목록 필터 줄(WP-1355)의 슬롯 내용 — MailInboxPage 의 FilterLine 호출을 짧게 두려고 뗐다.
// 사람이 정한 배치: [▽ 제목·보낸사람] [↻ 3분 전 동기화됨] ···· [안 읽은 메일만] [모두 읽음]
//  - 동기화 버튼·상태는 왼쪽 chips 슬롯(키워드 뒤) — MailSyncControls
//  - 안 읽은 메일만·모두 읽음은 오른쪽 end 슬롯 — MailListActions
// 두 컴포넌트는 렌더만 한다. 상태·동작(동기화 요청·URL 갱신·모두 읽음 확인)은 페이지가 넘긴다.
import { CheckCheck, RefreshCw } from 'lucide-react'

import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip'
import { BUSY_ICON_CLASS, preventHeldEnter } from '@/lib/busyControl'
import { formatDateTime, formatRelativeTime } from '@/lib/formatters'
import { HIT_AREA_TOOLBAR_TOUCH } from '@/lib/hitArea'
import { TOGGLE_ON_CLASS } from '@/lib/selectionStyles'
import { cn } from '@/lib/utils'

/** 지금 새로고침 버튼 + 마지막 동기화 시각(또는 본문 보충 진행률). 받은편지함 계정 동기화 화면에서만 쓴다. */
export function MailSyncControls({
  onSync,
  busy,
  lastSyncedAt,
  progress,
}: {
  onSync: () => void
  /** 동기화 요청 중이거나 서버가 이미 동기화 중 — 아이콘이 돌고 눌러도 onSync 를 부르지 않는다(단추는 끄지 않는다) */
  busy: boolean
  /** 마지막 성공 동기화 시각(ISO). 없으면 「동기화 안 됨」 */
  lastSyncedAt: string | null | undefined
  /** 본문 보충 진행률 — 있으면 동기화 시각 대신 보인다 */
  progress: { done: number; total: number } | null
}) {
  // 아이콘 단추의 이름 한 곳에서 — aria-label 과 툴팁이 같은 문자열을 써야 어긋날 수 없다(CopyLinkButton 과 같은 방식).
  const label = '지금 새로고침'
  // 진행률 문구 — 화면 글자와 툴팁(말줄임 때 전체 보기)이 같은 값을 쓴다.
  const progressLabel = progress ? `본문 ${progress.done}/${progress.total}` : null
  // 단추에는 aria-describedby 를 복사해 넣지 않는다(WP-1864 리뷰 후속 ③) — 복사 대상(툴팁 문구)이 aria-label 과
  // 같아 화면 낭독기가 같은 말을 두 번 읽고, 읽는 시점이 useEffect 라 한 렌더 늦었다. 설명은 Radix 가 트리거(바깥 span)에
  // 걸어 두고, 단추의 접근 이름은 aria-label 로 충분하다.
  return (
    <>
      {/* 아이콘만 있는 단추라 눌러야 무엇인지 알 수 있었다(WP-1864) — hover·focus 툴팁으로 이름을 보인다.
          트리거를 버튼이 아닌 바깥 span 에 둔다 — 단추에 두면 Radix 가 단추에 aria-describedby 를 걸어
          이름과 같은 말을 두 번 읽는다(WP-1864). 단추의 호버·초점·이탈은 span 까지 올라가 잡힌다. */}
      <TooltipProvider delayDuration={300}>
        <Tooltip>
          <TooltipTrigger asChild>
            <span className="inline-flex shrink-0">
              <button
                type="button"
                data-testid="mail-sync"
                aria-label={label}
                // WP-3561 동기화 중에도 끄지 않는다 — disabled 가 되면 키보드 초점이 본문으로 떨어진다. 알리기만 하고 누르기는 무시한다.
                aria-disabled={busy || undefined}
                aria-busy={busy || undefined}
                onClick={() => {
                  if (!busy) onSync()
                }}
                onKeyDown={preventHeldEnter}
                // WP-3102 36px(size-9) — 옆 필터 입력(h-9)·토글·모두 읽음과 한 높이. 예전 28px + 좁은 칸 @max-2xl:40px 는 줄마다 높이가 달랐다.
                // 모바일·터치 포인터(태블릿 가로 등 lg 이상 포함)는 HIT_AREA_TOOLBAR_TOUCH 로 사방 5px 넓혀 터치 44px 를 지킨다.
                className={cn(
                  'flex size-9 shrink-0 items-center justify-center rounded-md text-muted-foreground outline-none hover:bg-accent/50 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring',
                  HIT_AREA_TOOLBAR_TOUCH,
                  busy && `cursor-progress ${BUSY_ICON_CLASS}`,
                )}
              >
                <RefreshCw className={cn('h-4 w-4', busy && 'animate-spin')} />
              </button>
            </span>
          </TooltipTrigger>
          <TooltipContent side="bottom">{label}</TooltipContent>
        </Tooltip>
      </TooltipProvider>
      {/* 마지막 성공 동기화 시각 — null이면 회색 점+"동기화 안 됨", 있으면 녹색 점+상대시각 표시(절대 시각은 title).
          이 글자는 한 줄 유지 — 필터 줄이 좁을 때(모바일·데스크톱 좁은 메일 열) 줄바꿈은 FilterLine 이 맡고,
          @max-2xl:max-w-28 상한과 말줄임이 목록 칸 안에 글자를 둔다.
          진행률이 보이는 동안은 숨긴다(진행률이 더 새 정보, 좁은 목록 열에서 넘침 방지). */}
      <span
        data-testid="mail-synced-at"
        title={lastSyncedAt ? formatDateTime(lastSyncedAt) : undefined}
        className={cn(
          'flex min-w-0 items-center gap-1.5 whitespace-nowrap text-xs text-muted-foreground @max-2xl:max-w-28',
          progress && 'hidden',
        )}
      >
        {lastSyncedAt ? (
          <>
            <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-green-500" aria-hidden />
            <span className="truncate">{`${formatRelativeTime(lastSyncedAt)} 동기화됨`}</span>
          </>
        ) : (
          <>
            <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-muted-foreground/40" aria-hidden />
            <span className="truncate">동기화 안 됨</span>
          </>
        )}
      </span>
      {/* 본문 보충 진행률 — 두 줄로 꺾여 필터 줄 높이가 바뀌지 않게 한 줄 고정. 좁은 목록 칸(320px)에서 칸 밖으로 넘치지 않게 min-w-0 + 말줄임. */}
      {progressLabel && (
        <span data-testid="mail-sync-progress" title={progressLabel} className="min-w-0 truncate whitespace-nowrap text-xs text-muted-foreground">
          {progressLabel}
        </span>
      )}
    </>
  )
}

/** 안 읽은 메일만 토글 + 모두 읽음. 어느 쪽도 보일 게 없으면 호출부가 이 컴포넌트를 넘기지 않는다(FilterLine 슬롯 계약). */
export function MailListActions({
  showUnreadToggle,
  unreadOnly,
  onToggleUnread,
  showMarkAll,
  markAllDisabled,
  onMarkAll,
}: {
  showUnreadToggle: boolean
  unreadOnly: boolean
  onToggleUnread: () => void
  showMarkAll: boolean
  markAllDisabled: boolean
  onMarkAll: () => void
}) {
  return (
    <>
      {showUnreadToggle && (
        <button
          type="button"
          data-testid="mail-unread-toggle"
          aria-pressed={unreadOnly}
          onClick={onToggleUnread}
          className={cn(
            // WP-3102 데스크톱도 h-9(36px) — 필터 입력·새로고침과 한 높이(예전 py-1 은 26px). 모바일은 after 히트 영역 확장으로 터치 44px. 포커스 링은 디자인 시스템 규칙.
            'relative inline-flex h-9 shrink-0 items-center gap-1.5 rounded-full border px-3 text-xs outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring',
            "max-lg:px-4 max-lg:text-sm max-lg:after:absolute max-lg:after:-inset-y-1 max-lg:after:inset-x-0 max-lg:after:content-['']",
            // 터치 포인터는 lg 이상(태블릿 가로)도 위아래로 넓혀 44px — 새로고침·모두 읽음(HIT_AREA_TOOLBAR_TOUCH)과 맞춘다(WP-3102 리뷰 지적).
            // ::after inset 은 테두리 안쪽(34px) 기준이라 5px 넓혀야 44px 다.
            "pointer-coarse:after:absolute pointer-coarse:after:-inset-y-[5px] pointer-coarse:after:inset-x-0 pointer-coarse:after:content-['']",
            unreadOnly ? cn(TOGGLE_ON_CLASS, 'font-semibold') : 'text-foreground hover:bg-accent/50',
          )}
        >
          {/* 켜짐을 색에만 의존하지 않도록 점 표시(목업). */}
          {unreadOnly && <span aria-hidden className="h-1.5 w-1.5 rounded-full bg-primary" />}
          안 읽은 메일만
        </button>
      )}
      {showMarkAll && (
        <button
          type="button"
          data-testid="mail-mark-all-read"
          disabled={markAllDisabled}
          onClick={onMarkAll}
          aria-label="모두 읽음"
          className={cn(
            // 모바일은 아이콘만 둔 원형 버튼(시각 36px + after 사방 5px 확장 = 터치 44px) — 360px 에서도 필터 줄이 넘치지 않게.
            // WP-3102 데스크톱 h-9(36px)로 토글·새로고침과 한 높이. 터치 확장은 새로고침과 같은 상수(터치 포인터면 lg 이상도).
            'inline-flex h-9 shrink-0 items-center gap-1.5 rounded-full border px-3 text-xs text-foreground outline-none transition-colors hover:bg-accent/50 focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50',
            'max-lg:w-9 max-lg:justify-center max-lg:px-0',
            HIT_AREA_TOOLBAR_TOUCH,
          )}
        >
          <CheckCheck aria-hidden className="h-3.5 w-3.5 max-lg:h-4 max-lg:w-4" />
          <span className="max-lg:sr-only">모두 읽음</span>
        </button>
      )}
    </>
  )
}
