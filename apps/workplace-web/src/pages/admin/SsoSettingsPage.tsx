// WP-48 설정 › 워크스페이스 관리 › SSO — "SSO 로그인 사용" 토글과 관리자 동의 링크.
import { useId, useState } from 'react'
import { toast } from 'sonner'

import { BusySwitch } from '@/components/BusySwitch'
import { SettingsPage } from '@/components/layout/SettingsPage'
import { SettingsSection, SettingsToggleRow } from '@/components/layout/SettingsSection'
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { useSetSsoEnabled, useSsoSettings } from '@/hooks/queries/useSsoSettings'
import { extractApiError } from '@/lib/api-error'
import { copyToClipboard } from '@/lib/copyToClipboard'

export default function SsoSettingsPage() {
  const { data } = useSsoSettings()
  // WP-3045: 켤 수 없는 이유 글을 스위치 설명(aria-describedby)으로 잇는 id — 스크린리더가 스위치에 초점이 갈 때 이유를 함께 읽게 한다.
  const hintId = useId()
  // 운영자 설정이 없어(available=false) 이유 글을 보이는 때.
  const needsOperator = !!data && !data.available
  // 켤 수 없어 잠근 때 — 운영자 설정이 없고 꺼져 있다. 설정이 사라졌어도 켜져 있으면 끌 수 있어 잠그지 않는다.
  const locked = needsOperator && !data?.enabled
  const setEnabled = useSetSsoEnabled()
  // 끄기 확인 다이얼로그 — SSO 전용 구성원이 있을 때만.
  const [confirmOff, setConfirmOff] = useState(false)

  // 즉시 적용 토글 — 성공 토스트는 띄우지 않는다. 스위치 상태 자체가 피드백이고, 우상단 토스트가 오른쪽 끝 토글을 가린다.
  const apply = (enabled: boolean) =>
    setEnabled.mutate(enabled, {
      onError: (e) => toast.error(extractApiError(e, 'SSO 설정 변경에 실패했습니다.')),
    })

  const onToggle = (next: boolean) => {
    if (!next && (data?.passwordlessMemberCount ?? 0) > 0) {
      setConfirmOff(true)
      return
    }
    apply(next)
  }

  // 공용 복사(WP-836) — Clipboard API 가 없는 http 배포에서도 execCommand 로 한 번 더 시도하고, 그래도 안 되면 직접 복사하라고 알린다.
  // 예전엔 navigator.clipboard 만 불러 비보안 컨텍스트에서 아무 안내 없이 끝났다.
  const copyConsent = () => {
    if (!data?.adminConsentUrl) return
    void copyToClipboard(data.adminConsentUrl, {
      success: '링크를 복사했습니다.',
      failure: '복사에 실패했습니다. 링크를 직접 선택해 복사하세요.',
    })
  }

  return (
    <SettingsPage
      title="SSO"
      width="form"
      // 설명은 매뉴얼 17장 도움말(sso 절)이 맡는다(WP-1508).
      help={{ id: 'sso', name: 'SSO' }}
      // WP-414: AI 화면 맥락 — 사용 여부만(관리자 동의 링크 등 다른 값은 싣지 않는다). 로드 전엔 보내지 않는다.
      aiContext={data ? { facts: [['SSO 로그인', data.enabled ? '켜짐' : '꺼짐']] } : null}
    >
      <SettingsSection
        data-help="sso.login"
        title="SSO 로그인"
        description='켜면 구성원이 Microsoft 계정으로 로그인할 수 있고, 비밀번호 없는 "SSO 전용" 구성원을 등록할 수 있습니다.'
      >
        {/* 행 라벨은 섹션 제목과 겹치지 않게 "…사용" 으로 두고, 스위치 접근 이름(aria-labelledby)으로도 쓴다. */}
        <SettingsToggleRow
          label={<span id="sso-toggle-label">SSO 로그인 사용</span>}
          control={
            // 운영자 env 가 사라져(available=false) 켤 수는 없어도, 이미 켜져 있으면 끌 수는 있어야 한다.
            <BusySwitch
              aria-labelledby="sso-toggle-label"
              // 잠긴 때만 이유 글을 설명으로 잇는다.
              aria-describedby={locked ? hintId : undefined}
              checked={data?.enabled ?? false}
              // 불러오기 전은 정말 쓸 수 없는 때라 disabled 를 그대로 쓴다(BusySwitch 약속).
              disabled={!data}
              // disabled 면 Tab 초점을 못 받아 설명이 읽히지 않는다 — locked 로 aria-disabled 만 알리고 초점은 남긴다(WP-3045).
              locked={locked}
              busy={setEnabled.isPending}
              onCheckedChange={onToggle}
            />
          }
        />
        {needsOperator && (
          <p id={hintId} className="text-sm text-muted-foreground">SSO 를 사용하려면 운영자 설정이 필요합니다.</p>
        )}
      </SettingsSection>

      {data?.adminConsentUrl && (
        <SettingsSection
          data-help="sso.consent"
          title="관리자 동의 링크"
          description='회사 Entra(Microsoft 365) 관리자에게 전달해 한 번 승인받으세요. 승인 전에는 구성원이 "관리자 승인 필요" 오류로 로그인하지 못할 수 있습니다.'
        >
          <div className="flex gap-2">
            <Input readOnly value={data.adminConsentUrl} className="text-xs" aria-label="관리자 동의 링크" />
            <Button type="button" variant="outline" onClick={copyConsent}>복사</Button>
          </div>
        </SettingsSection>
      )}

      <AlertDialog open={confirmOff} onOpenChange={setConfirmOff}>
        <AlertDialogContent data-help="sso.login.off">
          <AlertDialogHeader>
            <AlertDialogTitle>SSO 로그인을 끌까요?</AlertDialogTitle>
            <AlertDialogDescription>
              비밀번호가 없는 SSO 전용 구성원 {data?.passwordlessMemberCount}명이 로그인할 수 없게 됩니다. 계속하시겠습니까?
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>취소</AlertDialogCancel>
            <AlertDialogAction onClick={() => apply(false)}>끄기</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </SettingsPage>
  )
}
