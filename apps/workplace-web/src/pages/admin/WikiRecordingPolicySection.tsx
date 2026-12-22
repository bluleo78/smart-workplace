// WP-3232 설정 › 앱 설정 › 노트 — 「회의 녹음」 구역. 사용 여부와 소리 보관 기간을 정한다.
// 보관 기간을 줄이면 지금 소리가 지워질 녹음 수를 먼저 보여 주고 확인받는다(되돌릴 수 없어서).
import { useState } from 'react'

import { wikiRecordingApi } from '@/api/wikiRecording'
import { BusySwitch } from '@/components/BusySwitch'
import { SettingsSection, SettingsToggleRow } from '@/components/layout/SettingsSection'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/overlay/select'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { useRecordingPolicy, useSaveRecordingPolicy } from '@/hooks/queries/useRecordingPolicy'
import { handleApiError } from '@/lib/api-error'
import type { RetentionDays } from '@/types/wikiRecording'

/** 보관 기간 선택지 — Select 값은 문자열이라 계속 보관(null)은 'none' 으로 옮긴다. */
const RETENTION_OPTIONS: { value: string; days: RetentionDays; label: string }[] = [
  { value: '30', days: 30, label: '30일' },
  { value: '90', days: 90, label: '90일' },
  { value: '365', days: 365, label: '1년' },
  { value: 'none', days: null, label: '계속 보관' },
]

/** 선택지 값 → 일수. */
const toDays = (value: string): RetentionDays => RETENTION_OPTIONS.find((o) => o.value === value)?.days ?? null
/** 일수 → 선택지 값. */
const toValue = (days: RetentionDays) => (days === null ? 'none' : String(days))

/** 보관 기간이 짧아지는가 — 계속 보관에서 숫자로, 또는 더 작은 숫자로. */
function isShortened(from: RetentionDays, to: RetentionDays): boolean {
  if (to === null) return false
  return from === null || to < from
}

export function WikiRecordingPolicySection() {
  const policy = useRecordingPolicy()
  const save = useSaveRecordingPolicy()
  // 확인을 기다리는 줄이는 값과 그때 지워질 녹음 수.
  const [pending, setPending] = useState<{ days: RetentionDays; count: number } | null>(null)
  const [checking, setChecking] = useState(false)

  const data = policy.data
  // 엔진이 붙어 있지 않으면 켤 수 없다 — 소리를 보낼 곳이 없다.
  const noEngine = !!data && data.engineName === null
  const doSave = (body: { enabled: boolean; retentionDays: RetentionDays }) =>
    save.mutate(body, { onError: (e) => handleApiError(e, '회의 녹음 설정을 바꾸지 못했습니다') })

  const onToggle = (enabled: boolean) => {
    if (data) doSave({ enabled, retentionDays: data.retentionDays })
  }

  // 보관 기간 고르기 — 줄어들 때만 지워질 개수를 물어 0 보다 크면 확인받고, 아니면 바로 저장한다.
  const onRetention = async (value: string) => {
    if (!data) return
    const days = toDays(value)
    if (days === data.retentionDays) return
    if (!isShortened(data.retentionDays, days)) {
      doSave({ enabled: data.enabled, retentionDays: days })
      return
    }
    setChecking(true)
    try {
      const { expiringNow } = (await wikiRecordingApi.previewPolicy(days)).data
      if (expiringNow > 0) setPending({ days, count: expiringNow })
      else doSave({ enabled: data.enabled, retentionDays: days })
    } catch (e) {
      handleApiError(e, '지워질 녹음 수를 확인하지 못했습니다')
    } finally {
      setChecking(false)
    }
  }

  return (
    <SettingsSection
      title="회의 녹음"
      description="노트에 올린 회의 녹음을 글로 옮깁니다. 소리는 보관 기간이 지나면 지워지고, 전문·화자 이름은 남습니다."
      data-testid="wiki-recording-policy"
    >
      <SettingsToggleRow
        label={<span id="wiki-recording-enabled-label">회의 녹음 사용</span>}
        description={
          !data
            ? undefined
            : noEngine
              ? '음성 변환 서버 설정 필요'
              : `소리를 보내는 곳 · ${data.engineHost ?? data.engineName}`
        }
        control={
          <BusySwitch
            aria-labelledby="wiki-recording-enabled-label"
            data-testid="wiki-recording-switch"
            checked={data?.enabled ?? false}
            // 불러오기 전에는 잠근다. 엔진이 없으면 켤 수 없지만, 이미 켜져 있다면 끌 수는 있다.
            disabled={!data || (noEngine && !data.enabled)}
            busy={save.isPending}
            onCheckedChange={onToggle}
          />
        }
      />
      <div className="mt-4 flex items-center justify-between gap-4">
        <span id="wiki-recording-retention-label" className="text-sm font-medium">
          소리 보관 기간
        </span>
        <Select value={data ? toValue(data.retentionDays) : undefined} onValueChange={(v) => void onRetention(v)} disabled={!data || save.isPending || checking}>
          <SelectTrigger size="sm" aria-labelledby="wiki-recording-retention-label" data-testid="wiki-recording-retention" className="w-36">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {RETENTION_OPTIONS.map((o) => (
              <SelectItem key={o.value} value={o.value}>
                {o.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      {policy.isError && (
        <p className="mt-3 text-sm text-destructive" data-testid="wiki-recording-policy-error">
          회의 녹음 설정을 불러오지 못했습니다. 새로고침해 주세요.
        </p>
      )}
      <AlertDialog open={pending !== null} onOpenChange={(open) => !open && setPending(null)}>
        <AlertDialogContent data-testid="wiki-recording-retention-dialog">
          <AlertDialogHeader>
            <AlertDialogTitle>녹음 {pending?.count}개의 소리가 지워집니다</AlertDialogTitle>
            <AlertDialogDescription>보관 기간을 줄이면 기간이 지난 녹음의 소리가 바로 지워지고 되돌릴 수 없습니다. 전문과 화자 이름은 남습니다.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>취소</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              onClick={() => {
                if (data && pending) doSave({ enabled: data.enabled, retentionDays: pending.days })
                setPending(null)
              }}
            >
              줄이기
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </SettingsSection>
  )
}
