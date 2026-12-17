// 채널 생성 모달 — 이름 입력 + 공개/비공개 토글. 성공 시 새 채널로 라우팅.
import { useId, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'

import { ChannelNameInput } from '@/components/chat/ChannelNameInput'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { FormError } from '@/components/ui/form-field'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { useCreateChannel } from '@/hooks/queries/useChannelMutations'
import { useFieldHint } from '@/hooks/useFieldHint'
import { useSingleLineEnter } from '@/hooks/useSingleLineEnter'
import { extractApiError } from '@/lib/api-error'
import { normalizeSingleLine } from '@/lib/visibleText'
import type { ChannelVisibility } from '@/types/messaging'

import { isChannelNameTooLong } from './channelNameLimit'
import { ChannelNameLimitHint } from './ChannelNameLimitHint'

export function CreateChannelModal({
  open,
  onOpenChange,
}: {
  open: boolean
  onOpenChange: (v: boolean) => void
}) {
  const [name, setName] = useState('')
  const [isPrivate, setIsPrivate] = useState(false)
  // 이름 중복(409) 인라인 에러 — 컨테이너류 이름 하드 차단 정책(#688/#696/#803).
  const [nameError, setNameError] = useState<string | null>(null)
  const create = useCreateChannel()
  const navigate = useNavigate()
  // 이름 칸 Enter 로 만들기(WP-1614) — 한글 조합 Enter·macOS Chrome 확정 직후 꼬리 Enter 는 만들기로 보지 않는다(WP-331 공용 훅).
  const enterKey = useSingleLineEnter()
  // 요청이 나가 있는 동안 true — create.isPending 은 다시 그려진 뒤에야 바뀌어, 같은 틱에 들어온 Enter 두 번을 막지 못한다.
  const inFlightRef = useRef(false)
  // 「만들기」 단추 활성과 Enter 제출이 같은 조건을 쓰도록 한 곳에서 정한다.
  // 80자 초과는 maxLength 로 자르지 않고 안내를 보이며 저장만 막는다(WP-2582) — 붙여넣은 값이 조용히 잘리지 않게.
  const tooLong = isChannelNameTooLong(name)
  const limitHint = useFieldHint(tooLong)
  // 서버가 저장할 값(한 줄 정규화) 기준으로 빈 이름을 가른다 — 제로폭 문자만 든 이름이 활성으로 보이지 않게(WP-2582 후속).
  const normalizedName = normalizeSingleLine(name)
  const nameMissing = normalizedName === ''
  const canSubmit = !nameMissing && !tooLong && !create.isPending
  // 이름이 비어 「만들기」가 비활성인 사유를 보이는 문구로 알린다(WP-2772, WCAG 3.3.1·4.1.2).
  // 오류가 아니라 안내라 오류색·aria-invalid 는 쓰지 않는다(CycleFormDialog WP-2598 과 같은 패턴).
  const nameRequiredId = useId()

  const submit = async () => {
    const trimmed = normalizedName
    if (!trimmed || tooLong || inFlightRef.current) return
    inFlightRef.current = true
    setNameError(null)
    const visibility: ChannelVisibility = isPrivate ? 'PRIVATE' : 'PUBLIC'
    try {
      const channel = await create.mutateAsync({ name: trimmed, visibility })
      onOpenChange(false)
      setName('')
      setIsPrivate(false)
      navigate(`/chat/channels/${channel.id}`)
    } catch (err) {
      setNameError(extractApiError(err, '채널 생성에 실패했습니다.'))
    } finally {
      inFlightRef.current = false
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(v) => {
        // 닫으면 입력을 비운다 — 다시 열었을 때 남은 이름이 Enter 한 번에 만들어지지 않게(대화상자 공통 규칙 #178).
        if (!v) {
          setNameError(null)
          setName('')
          setIsPrivate(false)
        }
        onOpenChange(v)
      }}
    >
      <DialogContent data-testid="create-channel-modal">
        <DialogHeader>
          <DialogTitle>채널 만들기</DialogTitle>
          <DialogDescription className="sr-only">채널 만들기</DialogDescription>
        </DialogHeader>
        <div className="space-y-4 py-2">
          {/* 빈 FieldError(sr-only)가 마지막 자식이 되어 space-y 여백이 붙지 않게 flex gap 으로 둔다(WP-1934). */}
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="create-channel-name">이름</Label>
            <ChannelNameInput
              id="create-channel-name"
              value={name}
              onValueChange={(v) => {
                setName(v)
                setNameError(null)
              }}
              onCompositionEnd={enterKey.onCompositionEnd}
              onKeyDown={(e) => enterKey.handleEnter(e, () => void submit())}
              placeholder="예: 마케팅"
              // 서버 오류와 길이 초과 중 하나라도 있으면 오류 칸으로 표시한다.
              aria-invalid={!!nameError || tooLong}
              // 필수 입력임을 보조기기에 알린다(WP-2772).
              aria-required={true}
              // 활성인 안내만 잇는다 — 길이 안내·서버 오류 둘 다 있으면 함께(없는 id 를 가리키지 않게).
              aria-describedby={
                [nameMissing ? nameRequiredId : null, tooLong ? limitHint.id : null, nameError ? 'create-channel-name-error' : null].filter(Boolean).join(' ') ||
                undefined
              }
            />
            <ChannelNameLimitHint name={name} id={limitHint.id} testIdPrefix="create-channel-name" />
            {/* 빈 이름일 때만 그린다 — 빈 요소가 flex gap 여백을 만들지 않게 조건부 렌더(WP-2772). */}
            {nameMissing && (
              <p id={nameRequiredId} data-testid="create-channel-name-required" className="text-sm text-muted-foreground">
                이름을 입력하세요.
              </p>
            )}
            <FormError id="create-channel-name-error" data-testid="create-channel-name-error">{nameError}</FormError>
          </div>
          <div className="flex items-center justify-between">
            <Label htmlFor="create-channel-visibility-private">비공개 채널</Label>
            <Switch
              id="create-channel-visibility-private"
              data-testid="create-channel-visibility-private"
              checked={isPrivate}
              onCheckedChange={setIsPrivate}
            />
          </div>
          <p className="text-xs text-muted-foreground">
            비공개 채널은 탐색에 노출되지 않고 초대로만 참여할 수 있습니다.
          </p>
        </div>
        <DialogFooter>
          <Button
            data-testid="create-channel-submit"
            disabled={!canSubmit}
            // 비활성 사유(이름 필수)를 단추에서도 읽히게 잇는다(WP-2772).
            aria-describedby={nameMissing ? nameRequiredId : undefined}
            onClick={() => void submit()}
          >
            {create.isPending ? '생성 중…' : '만들기'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
