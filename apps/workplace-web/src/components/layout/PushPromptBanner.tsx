// src/components/layout/PushPromptBanner.tsx
// 인박스 상단 "알림 켜기" 배너 — 서버 푸시 가능 + 닫은 적 없음일 때 노출. 자동 권한 요청은 하지 않는다.
// - 권한 미결정 + 미구독: 「알림 켜기」 유도
// - 권한 거부(denied): 차단 안내 + 「알림 설정」 링크(WP-1933). 클릭으로 거부당해도 조용히 사라지지 않고 안내로 바뀐다.
// - 켜기 실패: 권한은 허용됐는데 구독이 실패해도(granted) 요청 중·실패 뒤에는 배너를 남겨 다시 누를 수 있게 한다(WP-3279).
//   알림 창을 닫거나 새로고침해도 남게 시도 표시를 컴포넌트 밖(localStorage)에 두고, 구독에 성공(useEnablePush)하거나 알림을 끄거나(useDisablePush, WP-3309) 배너를 닫으면 지운다.
// 거부 안내는 role=status 로 공지하고, 키보드로 눌러 거부되면 사라진 단추 대신 「알림 설정」 링크로 초점을 잇는다(WP-3266).
// 키보드로 켜기에 성공하거나 X 로 닫아 배너가 사라지면 선택된 인박스 탭으로 초점을 잇는다(WP-3279).
// 닫음(X)은 구독 성공·사용자가 X 를 누른 경우에만 저장한다 — 거부·실패에 영구 닫음을 남기면 다시 켤 길이 막힌다.
import { useIsMutating } from '@tanstack/react-query'
import { BellRing, X } from 'lucide-react'
import { useEffect, useId, useRef } from 'react'
import { Link } from 'react-router-dom'

import { selectedInboxTab } from '@/components/layout/inboxFocus'
import { PUSH_ENABLE_ATTEMPT_KEY, pushKeys, useDevicePush, useEnablePush, usePushConfig } from '@/hooks/queries/usePush'
import { usePersistentToggle } from '@/hooks/usePersistentToggle'
import { useRestoreFocusAfterAction } from '@/hooks/useRestoreFocusAfterAction'
import { requestPushPermission } from '@/lib/push/subscription'
import { getPushSupport, PUSH_DENIED_GUIDE } from '@/lib/push/support'

// 닫음 여부는 기기별로 영속('1' = 닫음). 저장 불가(시크릿 모드)면 이번 세션만 숨긴다 — usePersistentToggle 이 처리.
const DISMISS_KEY = 'pushPromptDismissed'
// 「알림 켜기」·「알림 설정」 공통 모양 — 보이는 크기는 작게 두고 보이지 않는 ::after 로 터치 영역을 44px 이상으로 넓힌다(WP-922).
const ACTION_CLASS = "relative font-medium text-primary hover:underline after:absolute after:-inset-x-2 after:-inset-y-3.5 after:content-['']"

// hidden: 보관함 보기처럼 잠시 감출 때 쓴다 — 언마운트하면 요청의 성공 콜백(닫음 저장)과 초점 복원을 잃는다(WP-3279).
export function PushPromptBanner({ onNavigate, hidden = false }: { onNavigate?: () => void; hidden?: boolean }) {
  const config = usePushConfig()
  const device = useDevicePush()
  const enablePush = useEnablePush()
  const [dismissed, , setDismissed] = usePersistentToggle(DISMISS_KEY, false)
  // 이 배너에서 켜기를 시도했는지 — 누를 때 적어 둔다(언마운트되면 실패 콜백이 오지 않는다). 그때만 granted 상태에서도 남긴다(처음부터 granted 면 띄우지 않는다).
  const [attempted, , setAttempted] = usePersistentToggle(PUSH_ENABLE_ATTEMPT_KEY, false)

  const messageId = useId()
  const settingsLinkRef = useRef<HTMLAnchorElement>(null)

  const key = config.data?.vapidPublicKey
  const ready = !dismissed && !!config.data?.enabled && !!key
  // 지원 상태는 렌더마다 다시 읽는다 — 「알림 켜기」가 거부로 끝나면 뮤테이션 상태 변화(pending → error)로 다시 그려지며 안내형으로 바뀐다.
  const support = ready ? getPushSupport() : null
  const denied = support === 'denied'
  // WP-3279: 배너를 닫았다 다시 열어도 앞선 요청이 도는 동안은 잠근다 — isPending 은 언마운트된 옛 관찰자의 것이라 보이지 않는다.
  const pending = useIsMutating({ mutationKey: pushKeys.enable }) > 0
  // 거부 안내는 구독과 무관하게 보이고, 그 밖에는 미구독일 때만 「알림 켜기」를 보인다.
  const visible =
    denied || ((support === 'default' || (support === 'granted' && attempted)) && device.data?.subscribed === false)

  // WP-3266·WP-3279: 켜기 단추가 사라지면 초점을 잇는다 — 거부면 「알림 설정」 링크, 성공(배너가 사라짐)이면 인박스 탭.
  // 끝의 기준을 isPending 이 아니라 거부·표시 여부로 두는 까닭 — 거부가 즉시 끝나면 진행 중 상태가 한 번도 그려지지 않는다.
  const focus = useRestoreFocusAfterAction({
    active: visible && !denied,
    getTarget: () => settingsLinkRef.current ?? selectedInboxTab(),
  })
  // WP-3279: X 로 닫을 때의 복원. 켜기용과 합치지 않는 까닭 — 거부 안내 상태에서는 켜기용 active 가 이미 false 라 닫아도 돌지 않는다.
  const closeFocus = useRestoreFocusAfterAction({ active: visible, getTarget: selectedInboxTab })

  // 감춘 동안 성공하면 켜기용 표지가 보관함 탭으로 초점을 옮긴다 — 감추는 순간 거둔다.
  const clearFocus = focus.clear
  useEffect(() => {
    if (hidden) clearFocus()
  }, [hidden, clearFocus])

  if (hidden || !ready || !visible) return null

  const dismiss = () => {
    setAttempted(false)
    setDismissed(true)
  }
  const onEnable = () => {
    // requestPushPermission() 은 사용자 동작(클릭) 안에서 동기로 불러야 권한 창이 뜬다.
    setAttempted(true)
    enablePush.mutate(
      { vapidPublicKey: key, permission: requestPushPermission() },
      {
        onSuccess: dismiss,
        // 거부가 아닌 실패(창만 닫음 등) — 나중에 다른 경로로 거부돼도 초점을 빼앗지 않게 표지를 거둔다.
        onError: () => {
          if (getPushSupport() !== 'denied') focus.clear()
        },
      },
    )
  }

  return (
    <div className="flex items-center gap-2 border-b bg-muted/50 px-3 py-2 text-xs" data-testid="push-prompt-banner">
      <BellRing className="h-4 w-4 shrink-0 text-primary" />
      {/* 두 상태가 같은 DOM 노드를 쓴다 — 늘 있는 상태 영역의 글자가 바뀌어야 거부 안내가 공지된다(WP-3266). */}
      <span id={messageId} role="status" className="flex-1" data-testid={denied ? 'push-prompt-denied' : undefined}>
        {denied ? PUSH_DENIED_GUIDE : '앱을 닫아도 알림을 받아 보세요'}
      </span>
      {/* 배너 높이는 그대로 — 넓힌 터치 영역(ACTION_CLASS 의 ::after)은 absolute 라 레이아웃을 밀지 않는다(10-accessibility §I). */}
      {denied ? (
        <Link
          ref={settingsLinkRef}
          to="/settings/notifications"
          onClick={onNavigate}
          className={ACTION_CLASS}
          aria-describedby={messageId}
          data-testid="push-prompt-settings-link"
        >
          알림 설정
        </Link>
      ) : (
        <button
          type="button"
          className={`${ACTION_CLASS} aria-disabled:cursor-default aria-disabled:text-muted-foreground aria-disabled:hover:no-underline`}
          // WP-3266: 네이티브 disabled 는 초점을 body 로 떨어뜨린다 — aria-disabled 로 잠그고, 요청 중에는 누름 처리를 아예 달지 않는다
          // (요청 중 마우스로 다시 눌러도 키보드로 눌렀다는 표지가 지워지지 않는다).
          aria-disabled={pending || undefined}
          {...(pending ? {} : focus.triggerProps(onEnable))}
          data-testid="push-prompt-enable"
        >
          알림 켜기
        </button>
      )}
      <button
        type="button"
        aria-label="배너 닫기"
        // 켜기 요청 중에 닫으면 켜기용 표지를 거둔다 — 마우스로 닫았는데 앞선 키보드 누름 때문에 초점이 옮겨지지 않게(WP-3279).
        {...closeFocus.triggerProps(() => {
          focus.clear()
          dismiss()
        })}
        className="relative -mr-1 flex h-7 w-7 shrink-0 items-center justify-center rounded after:absolute after:-inset-2 after:content-['']"
        data-testid="push-prompt-dismiss"
      >
        <X className="h-3.5 w-3.5 text-muted-foreground" />
      </button>
    </div>
  )
}
