// 노트 팀 스페이스 이름 바꾸기 창(WP-2271) — 채널 이름 변경 창(RenameChannelModal)을 본떴다.
// 지금 이름이 채워진 채 전체 선택으로 열리고, 저장 전 클라이언트에서 빈 이름·길이·같은 이름을 걸러 쓸데없는 요청을 막는다.
import { type RefObject, useRef, useState } from 'react'
import { toast } from 'sonner'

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
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { useRenameSpace } from '@/hooks/queries/useWikiMutations'
import { useSingleLineEnter } from '@/hooks/useSingleLineEnter'
import { extractApiError, isConflictError } from '@/lib/api-error'
import { normalizeSingleLine } from '@/lib/visibleText'

/** 서버 컬럼 길이와 같은 이름 상한 — 넘으면 요청 없이 창 안에 알린다. */
const MAX_SPACE_NAME_LENGTH = 255

// WP-2271 리뷰 후속: 입력 상태는 창 내용 안쪽 폼(RenameSpaceForm)에 두고, 열 때마다 바뀌는 key 로 폼을 새로 마운트해 지금 이름으로 시작한다.
// (예전에는 열림 effect 에서 값을 되돌려, 두 번째 열 때 select() 뒤에 값이 바뀌어 선택이 풀렸다.) 닫힘 애니메이션 중에 다시 열어도 key 가 바뀌어 새 폼이다.
// 저장 요청(mutation)과 진행 중 표시는 늘 마운트된 이 창에 둔다 — 요청 중에 닫았다 다시 열어도 저장 단추가 막혀 두 번째 요청이 나가지 않는다.
export function WikiRenameSpaceDialog({
  open,
  onOpenChange,
  spaceId,
  currentName,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  spaceId: number
  currentName: string
}) {
  const inputRef = useRef<HTMLInputElement>(null)
  const rename = useRenameSpace()
  // 요청 진행 중 표시 — isPending 은 다음 렌더에야 바뀌므로 같은 틱의 두 번째 제출(연타·Enter 뒤 클릭)을 ref 로 즉시 막는다.
  const inFlight = useRef(false)
  // 저장 요청 — 진행 중이면 false 를 돌려 두 번째 요청을 막는다. ref 는 이 창 안에서만 고친다(폼은 함수만 받는다).
  const save = async (name: string): Promise<boolean> => {
    if (inFlight.current) return false
    inFlight.current = true
    try {
      await rename.mutateAsync({ spaceId, name })
      return true
    } finally {
      inFlight.current = false
    }
  }
  // 열 때마다 하나씩 올리는 폼 key — 렌더 중 이전 open 과 비교해 닫힘 → 열림일 때만 올린다.
  const [session, setSession] = useState(0)
  const [prevOpen, setPrevOpen] = useState(open)
  if (open !== prevOpen) {
    setPrevOpen(open)
    if (open) setSession((n) => n + 1)
  }
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        data-testid="wiki-rename-space-dialog"
        // 열리면 입력칸에 초점을 주고 이름 전체를 선택한다 — 바로 타이핑해 새 이름으로 덮어쓸 수 있게.
        // effect 대신 여기서 하는 까닭: Radix 의 자동 초점이 effect 뒤에 돌아 선택을 덮어쓴다.
        onOpenAutoFocus={(e) => {
          e.preventDefault()
          inputRef.current?.focus()
          inputRef.current?.select()
        }}
      >
        <RenameSpaceForm
          key={session}
          onOpenChange={onOpenChange}
          currentName={currentName}
          inputRef={inputRef}
          save={save}
          saving={rename.isPending}
        />
      </DialogContent>
    </Dialog>
  )
}

function RenameSpaceForm({
  onOpenChange,
  currentName,
  inputRef,
  save,
  saving,
}: {
  onOpenChange: (open: boolean) => void
  currentName: string
  inputRef: RefObject<HTMLInputElement | null>
  /** 창이 가진 저장 함수 — 요청 중이면 false(무시됨), 성공하면 true, 실패하면 throw. */
  save: (name: string) => Promise<boolean>
  /** 요청 진행 중 — 저장 단추를 막고 문구를 바꾼다. */
  saving: boolean
}) {
  // 마운트 때의 이름으로만 시작한다 — 창이 열린 동안 다른 소유자가 이름을 바꿔도 쓰던 입력은 지우지 않는다.
  const [name, setName] = useState(currentName)
  // 입력칸 아래 오류 문구 — 빈 이름·길이 초과·중복(409)·그 밖 서버 오류를 모두 여기 보이고 창과 입력은 그대로 둔다.
  const [error, setError] = useState<string | null>(null)
  // 한 줄 입력칸 Enter 공용 처리 — 한글 조합을 확정하는 Enter 는 저장으로 보지 않는다.
  const enterKey = useSingleLineEnter()

  // 저장 — 빈 이름 → 길이 → 같은 이름 순으로 거르고, 남은 경우에만 PATCH 한다.
  const submit = async () => {
    // 서버 SingleLineTitles.normalize 와 같은 정규화(NFC·줄바꿈·보이지 않는 글자 다듬기) — 빈 이름·길이·같은 이름을 서버와 같은 값으로 판정한다.
    const next = normalizeSingleLine(name)
    if (!next) {
      setError('스페이스 이름을 입력해 주세요')
      return
    }
    if (next.length > MAX_SPACE_NAME_LENGTH) {
      setError('스페이스 이름은 255자 이하로 입력해 주세요')
      return
    }
    // 바뀐 것이 없으면 요청 없이 닫는다 — 서버도 멱등이지만 왕복을 아낀다.
    if (next === normalizeSingleLine(currentName)) {
      onOpenChange(false)
      return
    }
    setError(null)
    try {
      // 다른 요청이 진행 중이면(같은 틱 연타·닫았다 다시 연 창) 무시한다.
      if (!(await save(next))) return
      onOpenChange(false)
      toast.success('스페이스 이름을 바꿨습니다')
    } catch (err) {
      // 409 는 이름 중복뿐이다 — 서버 문구는 만들기와 공용이라 이 창에 맞는 문구로 바꿔 보인다.
      setError(
        isConflictError(err)
          ? '이미 같은 이름의 스페이스가 있습니다'
          : extractApiError(err, '스페이스 이름을 바꾸지 못했습니다'),
      )
    }
  }

  return (
    <>
      <DialogHeader>
        <DialogTitle>스페이스 이름 바꾸기</DialogTitle>
        <DialogDescription>페이지·멤버·공유 링크는 그대로 유지됩니다</DialogDescription>
      </DialogHeader>
      <div className="space-y-1.5">
        <Label htmlFor="wiki-rename-space-name">스페이스 이름</Label>
        {/* maxLength 를 두지 않는다 — 붙여넣은 긴 이름이 모르게 잘리지 않고, 저장 때 길이 문구로 알린다. */}
        <Input
          ref={inputRef}
          id="wiki-rename-space-name"
          data-testid="wiki-rename-space-name"
          value={name}
          onChange={(e) => {
            setName(e.target.value)
            setError(null)
          }}
          onCompositionEnd={enterKey.onCompositionEnd}
          onKeyDown={(e) => enterKey.handleEnter(e, () => void submit())}
          aria-invalid={!!error}
          // 오류 문구가 있을 때만 잇는다 — 없는 id 를 가리키지 않게.
          aria-describedby={error ? 'wiki-rename-space-error' : undefined}
        />
        <FormError id="wiki-rename-space-error" data-testid="wiki-rename-space-error">
          {error}
        </FormError>
      </div>
      <DialogFooter>
        <Button variant="outline" data-testid="wiki-rename-space-cancel" onClick={() => onOpenChange(false)}>
          취소
        </Button>
        {/* 빈 이름·같은 이름이어도 누를 수 있다 — 눌렀을 때 문구를 보이거나 닫는 것이 저장 규칙이다. 처리 중에만 막는다. */}
        <Button data-testid="wiki-rename-space-submit" disabled={saving} onClick={() => void submit()}>
          {saving ? '저장 중…' : '저장'}
        </Button>
      </DialogFooter>
    </>
  )
}
