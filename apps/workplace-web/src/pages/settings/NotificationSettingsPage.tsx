// src/pages/settings/NotificationSettingsPage.tsx
// 설정 > 개인 > 알림 — 이 기기 푸시 on/off 와 앱별 「사람이 / AI가」 알림 설정(WP-913). iOS 미설치·권한 거부·서버 비활성 상태를 안내한다.
import { useState } from 'react'

import { BusySwitch } from '@/components/BusySwitch'
import { SettingsPage } from '@/components/layout/SettingsPage'
import { SettingsSection, SettingsToggleRow } from '@/components/layout/SettingsSection'
import { MailNotifySection } from '@/components/settings/MailNotifySection'
import { NotificationSettingsMatrix } from '@/components/settings/NotificationSettingsMatrix'
import { Skeleton } from '@/components/ui/skeleton'
import { useMailAccounts } from '@/hooks/queries/useMailAccounts'
import { useNotificationSettings, useUpdateNotificationSettings } from '@/hooks/queries/useNotificationSettings'
import { useDevicePush, useDisablePush, useEnablePush, usePushConfig } from '@/hooks/queries/usePush'
import { useIsMobile } from '@/hooks/useIsMobile'
import { APP_LABEL, knownApps } from '@/lib/notificationSettingsMeta'
import { requestPushPermission } from '@/lib/push/subscription'
import { getPushSupport, PUSH_DENIED_GUIDE, type PushSupport } from '@/lib/push/support'
import { MAIL_NOTIFY_MODE_LABEL, type MailAccountResponse } from '@/types/mailAccount'
import type { NotificationAppSetting } from '@/types/notificationSettings'

export default function NotificationSettingsPage() {
  const config = usePushConfig()
  const enabled = config.data?.enabled === true
  // 메일 절이 서버 푸시가 켜졌을 때만 보이므로 화면 참고용 조회도 그때만 한다(같은 쿼리라 절과 캐시를 공유).
  const mailAccounts = useMailAccounts({ enabled })
  // WP-913: 알림 종류 설정은 푸시가 아니라 알림 자체(목록·실시간·푸시)에 적용되므로 푸시 config 와 무관하게 늘 불러온다.
  const settings = useNotificationSettings()
  // 저장 뮤테이션 하나를 모든 스위치가 공유하고, 진행 중엔 매트릭스 전체를 busy 로 잠근다 — 응답 전에 다른 칸을 또 누르면
  // 부분 업데이트가 겹쳐 먼저 보낸 요청의 결과가 나중 응답에 덮어써질 수 있다(WP-847).
  const updateSettings = useUpdateNotificationSettings()
  const device = useDevicePush()
  const isMobile = useIsMobile()
  // 즉시 적용 토글이라 스위치 상태가 피드백 — 성공 토스트는 끈다(오른쪽 끝 토글을 가림).
  const enablePush = useEnablePush({ successToast: false })
  const disablePush = useDisablePush()
  // 권한 요청 결과로 바뀌므로 상태로 들고 클릭 후 다시 읽는다.
  const [support, setSupport] = useState<PushSupport>(() => getPushSupport())

  const subscribed = device.data?.subscribed === true
  const busy = enablePush.isPending || disablePush.isPending
  // 이번 요청이 거부(denied)로 끝났는지 — 창을 닫기만 한 경우(default)는 PERMISSION_DISMISSED 라 여기에 걸리지 않는다(WP-2614).
  const deniedNow = enablePush.error instanceof Error && enablePush.error.message === 'PERMISSION_DENIED'
  // 거부 안내를 보일지 — 이미 거부된 상태이거나 방금 요청이 거부로 끝난 경우.
  const showDenied = support === 'denied' || deniedNow
  // 스위치 설명으로 읽힐 보이는 안내 id 들 — 렌더되는 문단만 공백으로 잇고, 하나도 없으면 속성을 생략한다(빈 문자열 금지).
  const describedBy =
    [
      support === 'ios-needs-install' && 'push-ios-install-guide',
      showDenied && 'push-denied-guide',
      support === 'unsupported' && 'push-unsupported',
    ]
      .filter(Boolean)
      .join(' ') || undefined

  // 토글 클릭 — 권한 요청을 이 핸들러에서 동기 호출(사용자 제스처 유지)하고 Promise 를 넘긴다.
  const onToggleDevice = (next: boolean) => {
    if (next) {
      const key = config.data?.vapidPublicKey
      if (!key) return
      const permission = requestPushPermission()
      enablePush.mutate({ vapidPublicKey: key, permission }, { onSettled: () => setSupport(getPushSupport()) })
    } else {
      disablePush.mutate()
    }
  }

  return (
    <SettingsPage
      title="알림"
      width="form"
      // 설명은 매뉴얼 12장 도움말(notifications 절)이 맡는다(WP-1508).
      help={{ id: 'notifications', name: '알림' }}
      // WP-414: AI 화면 맥락 — 서버 푸시 사용 여부·이 기기 푸시 켜짐(로드된 값만). 구독 키 등은 싣지 않는다.
      aiContext={{
        facts: [
          ['푸시 알림(서버)', config.isSuccess ? (enabled ? '사용 가능' : '꺼져 있음') : null],
          ['이 기기 푸시', enabled && device.isSuccess ? (subscribed ? '켜짐' : '꺼짐') : null],
          // WP-1740: 메일 알림 범위 — 계정별 현재 값(로드된 값만).
          ['메일 알림 범위', mailAccounts.data ? mailModes(mailAccounts.data) : null],
          // WP-913: 앱 전체 스위치를 꺼 둔 앱(로드된 값만).
          ['꺼 둔 앱', settings.data ? offApps(settings.data.apps) : null],
        ],
      }}
      data-testid="notification-settings-page"
    >
      {config.isSuccess && !enabled && (
        <SettingsSection
          // 푸시를 쓸 수 없는 서버의 안내도 「이 기기」 절이 설명한다(그 절 첫 문단이 조건 문장).
          data-help="notifications.device"
          data-testid="push-disabled-notice"
          title="푸시 알림을 사용할 수 없습니다"
          description="이 서버에서는 푸시 알림이 꺼져 있습니다. 아래 설정은 앱 안 알림 목록에 적용됩니다."
        />
      )}

      {enabled && (
        <SettingsSection data-help="notifications.device" title="이 기기" description="앱을 닫아도 이 기기로 알림을 받습니다.">
          {/* 켜기 실패 공지용 sr-only 알림 영역 — 거부로 끝난 때(deniedNow)만 채우고, 시도마다 바뀌는 submittedAt 을 key 로 단
              span 을 새로 넣어 매번 알린다. space-y 가 마지막 자식에 여백을 빼므로 보이는 마지막 요소가 되지 않게 맨 앞에 둔다(WP-2608). */}
          <p className="sr-only" role="alert" data-testid="push-denied-live">
            {deniedNow && <span key={enablePush.submittedAt}>{PUSH_DENIED_GUIDE}</span>}
          </p>
          <SettingsToggleRow
            label="이 기기에서 푸시 받기"
            control={
              <BusySwitch
                data-testid="push-device-toggle"
                checked={subscribed}
                // 설치 전·미지원은 disabled 대신 locked — 초점을 남겨야 아래 안내(aria-describedby)가 초점 때 읽힌다(WP-2608 리뷰 후속).
                locked={support === 'ios-needs-install' || support === 'unsupported'}
                busy={busy}
                onCheckedChange={onToggleDevice}
                aria-label="이 기기에서 푸시 받기"
                // 보이는 안내를 스위치 설명으로 연결해 스크린리더가 초점 때 함께 읽게 한다(WP-2608).
                aria-describedby={describedBy}
              />
            }
          />
          {support === 'ios-needs-install' && (
            <p className="rounded-md bg-muted p-3 text-sm" id="push-ios-install-guide" data-testid="push-ios-install-guide">
              iPhone·iPad 에서는 홈 화면에 추가한 앱에서만 알림을 받을 수 있습니다. Safari 의 공유 버튼 → “홈 화면에 추가”를 누른
              뒤, 홈 화면의 Gen:iA 앱에서 다시 켜 주세요.
            </p>
          )}
          {showDenied && (
            <p className="rounded-md bg-muted p-3 text-sm" id="push-denied-guide" data-testid="push-denied-guide">
              {PUSH_DENIED_GUIDE}
            </p>
          )}
          {support === 'unsupported' && (
            <p className="text-sm text-muted-foreground" id="push-unsupported" data-testid="push-unsupported">
              이 브라우저는 푸시 알림을 지원하지 않습니다.
            </p>
          )}
        </SettingsSection>
      )}

      {enabled && (
        <MailNotifySection
          // 기기 구독 조회가 끝나기 전에는 모르므로 undefined — 이미 켠 사용자에게 켜기 안내가 잠깐 보이지 않게 한다.
          subscribed={device.isSuccess ? subscribed : undefined}
          onEnableDevice={() => onToggleDevice(true)}
          enableDisabled={busy || support === 'ios-needs-install' || support === 'unsupported'}
        />
      )}

      <SettingsSection
        data-help="notifications.types"
        title="알림 종류"
        description="끄면 알림 목록·실시간 표시·푸시 모두 오지 않습니다. 모든 기기에 똑같이 적용됩니다."
      >
        {settings.isPending ? (
          <Skeleton className="h-64 w-full" />
        ) : settings.isError ? (
          <p className="text-sm text-destructive">알림 설정을 불러오지 못했습니다.</p>
        ) : (
          <NotificationSettingsMatrix
            settings={settings.data}
            saving={updateSettings.isPending}
            // 모바일(1024px 미만)은 카드를 접고 펼치는 좁은 배치.
            compact={isMobile}
            // 바뀐 앱 스위치·칸 하나만 보낸다 — 서버가 전체를 돌려줘 캐시를 바꾼다.
            onAppChange={(app, v) => updateSettings.mutate({ apps: { [app]: v } })}
            onCellChange={(item, actor, v) => updateSettings.mutate({ cells: [{ item, actor, enabled: v }] })}
          />
        )}
      </SettingsSection>
    </SettingsPage>
  )
}

/** AI 화면 맥락용 — 메일 계정별 알림 범위(「주소: 라벨」을 쉼표로 이음). 계정이 없으면 null. */
function mailModes(accounts: MailAccountResponse[]): string | null {
  if (accounts.length === 0) return null
  return accounts.map((a) => `${a.emailAddress}: ${MAIL_NOTIFY_MODE_LABEL[a.notifyMode]}`).join(', ')
}

/** AI 화면 맥락용 — 앱 전체 스위치를 꺼 둔 앱 이름 목록(없으면 「없음」). 화면에 없는 모르는 앱은 맥락에서도 뺀다(knownApps). */
function offApps(apps: NotificationAppSetting[]): string {
  const off = knownApps(apps)
    .filter((a) => !a.enabled)
    .map((a) => APP_LABEL[a.app])
  return off.length > 0 ? off.join(', ') : '없음'
}
