// 설정 › 화면 「본문 글자 크기」 카드(WP-2269) — 메일·대화·노트·이슈 본문 글자 크기를 네 단계로 고른다.
// 고르는 즉시 저장(낙관적 갱신, 실패하면 이전 값으로 돌아오고 오류 토스트). 적용은 BodyFontSizeApplier 가 캐시 값을 CSS 변수로 옮긴다.
// 모양은 MailComposeModeCard 와 같은 라디오 카드 패턴. 미리 보기 문단은 body-text 클래스라 고른 크기가 바로 보인다.
import { useId } from 'react'

import { SettingsSection } from '@/components/layout/SettingsSection'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group'
import { Skeleton } from '@/components/ui/skeleton'
import { useDisplayPreferences, useUpdateDisplayPreferences } from '@/hooks/queries/useDisplayPreferences'
import { BODY_FONT_SIZES } from '@/lib/bodyFontSize'
import type { BodyFontSize } from '@/types/displayPreferences'

const isBodyFontSize = (v: string): v is BodyFontSize => BODY_FONT_SIZES.some((s) => s.value === v)

/** 「본문 글자 크기」 카드 — 불러오는 동안 스켈레톤, 실패하면 다시 시도. */
export function BodyFontSizeCard() {
  const prefs = useDisplayPreferences()
  const update = useUpdateDisplayPreferences()
  const baseId = useId()

  // 상태별 본문 — 불러오는 중 → 실패 → 선택지 순으로 이른 return.
  const renderBody = () => {
    if (prefs.isPending) return <Skeleton className="h-16 w-full max-w-3xl" data-testid="body-font-size-loading" />
    // 다시 받기만 실패했고 캐시 값이 있으면 그 값으로 그린다 — 저장 실패 뒤 되돌린 값이 에러 화면에 가려지지 않게.
    if (prefs.isError && prefs.data === undefined) {
      return (
        <div className="flex items-center gap-3">
          <p className="text-sm text-destructive">글자 크기를 불러오지 못했습니다</p>
          <Button variant="outline" size="sm" onClick={() => void prefs.refetch()}>
            다시 시도
          </Button>
        </div>
      )
    }
    return (
      <div className="space-y-4">
        <RadioGroup
          aria-label="본문 글자 크기"
          value={prefs.data.bodyFontSize}
          onValueChange={(v) => {
            // 지금 값과 같으면 저장하지 않는다 — 고르는 즉시 저장이라 같은 값 PUT 을 보내지 않게.
            if (isBodyFontSize(v) && v !== prefs.data.bodyFontSize) update.mutate({ bodyFontSize: v })
          }}
          className="grid max-w-3xl grid-cols-2 gap-2 sm:grid-cols-4"
        >
          {BODY_FONT_SIZES.map((s) => {
            const itemId = `${baseId}-${s.value}`
            return (
              <Label
                key={s.value}
                htmlFor={itemId}
                className="flex cursor-pointer items-start gap-2 rounded-md border p-3 text-sm font-normal has-[[data-state=checked]]:border-primary"
              >
                <RadioGroupItem
                  id={itemId}
                  value={s.value}
                  aria-labelledby={`${itemId}-title`}
                  aria-describedby={`${itemId}-desc`}
                  data-testid={`body-font-size-${s.value.toLowerCase()}`}
                  className="mt-0.5"
                />
                <span className="space-y-0.5">
                  <span id={`${itemId}-title`} className="block font-medium">
                    {s.label}
                  </span>
                  <span id={`${itemId}-desc`} className="block text-muted-foreground">
                    {s.px}px
                  </span>
                </span>
              </Label>
            )
          })}
        </RadioGroup>
        {/* 미리 보기 — 본문 글자와 같은 body-text 라 고른 크기가 그대로 보인다. */}
        <p className="body-text max-w-3xl rounded-md border bg-muted/30 p-3" data-testid="body-font-preview">
          이 글자 크기로 메일·대화·노트·이슈 본문이 보입니다. 가나다라마바사 ABC abc 0123
        </p>
      </div>
    )
  }

  return (
    // 도움말 문맥: data-help 로 매뉴얼 절과 짝을 짓는다.
    <SettingsSection
      data-help="display-body-font-size"
      title="본문 글자 크기"
      description="메일·대화·노트·이슈 본문 글자만 바뀝니다. 메뉴와 패널은 그대로입니다."
      data-testid="body-font-size-card"
    >
      {renderBody()}
    </SettingsSection>
  )
}
