import { Ellipsis, Pencil, Workflow } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'

import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger,
} from '@/components/overlay/dropdown-menu'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { isImeComposing } from '@/lib/imeKey'

/** 워크플로우 이름 최대 글자 수 — 서버 검증(100자)과 같다 */
const NAME_MAX = 100

/**
 * 워크플로우(개요) 서랍 머리(WP-2180) — `[아이콘][이름][✎ 이름 바꾸기] … [⋯ 워크플로우 메뉴]`. 닫기 ✕ 는 DrawerShell 이 단다.
 * 노드 머리와 달리 이름은 서버(PATCH)에 바로 저장되고 중복 이름 등으로 실패할 수 있어, 편집 중에는 「저장」·「취소」 를 두고
 * 실패하면 오류를 입력 아래에 보이며 편집 상태를 유지한다. 칸 밖으로 나가기(blur)는 저장하지 않는다.
 * 삭제는 메뉴에서 `onDelete` 만 부른다 — 확인 창은 부모가 연다. 읽기 전용이면 ✎·⋯ 는 꺼진 채 보인다.
 */
export function WorkflowDrawerHeader({ name, readOnly, narrow = false, onRename, onDelete }: {
  name: string
  readOnly: boolean
  /** 좁은 폭(아래 시트)이면 ✎·⋯ 를 40px 터치 대상으로 키운다 */
  narrow?: boolean
  /** 고친 이름(앞뒤 공백 뺀)을 저장한다 — reject 하면 메시지를 입력 아래에 보인다 */
  onRename: (name: string) => Promise<void>
  onDelete: () => void
}) {
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState(name)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const pencilRef = useRef<HTMLButtonElement | null>(null)
  // 편집을 마친 뒤(성공·취소) ✎ 가 다시 그려진 다음 초점을 돌려주기 위한 표시
  const restoreFocus = useRef(false)
  const iconSize = narrow ? 'icon-lg' : 'icon-sm'

  useEffect(() => {
    if (!editing && restoreFocus.current) {
      restoreFocus.current = false
      pencilRef.current?.focus()
    }
  }, [editing])

  const next = draft.trim()
  // 비었거나 바뀌지 않았으면 저장할 것이 없다
  const canSave = !saving && next !== '' && next !== name

  const start = () => {
    setDraft(name)
    setError(null)
    setEditing(true)
  }
  const cancel = () => {
    if (saving) return
    restoreFocus.current = true
    setEditing(false)
  }
  const save = async () => {
    if (!canSave) return
    setSaving(true)
    setError(null)
    try {
      await onRename(next)
      restoreFocus.current = true
      setEditing(false)
    } catch (e) {
      setError(e instanceof Error && e.message ? e.message : '이름을 바꾸지 못했습니다.')
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="flex min-w-0 flex-1 items-start gap-1">
      <Workflow className="mt-2 size-4 shrink-0 text-muted-foreground" aria-hidden />
      {editing ? (
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <div className="flex min-w-0 items-center gap-1">
            <Input
              aria-label="워크플로우 이름"
              autoFocus
              maxLength={NAME_MAX}
              disabled={saving}
              aria-invalid={error ? true : undefined}
              className="h-8 min-w-0 flex-1 pointer-coarse:h-10"
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              onKeyDown={(event) => {
                // 한글 조합 중 Enter 는 글자 확정이라 저장하지 않는다
                if (isImeComposing(event.nativeEvent)) return
                if (event.key === 'Enter') {
                  event.preventDefault()
                  void save()
                } else if (event.key === 'Escape') {
                  // 기본 동작은 막지 않는다 — 서랍(DrawerShell)이 입력 칸의 Esc 로 보고 닫지 않는다
                  cancel()
                }
              }}
            />
            <Button type="button" size="sm" className="pointer-coarse:h-10" disabled={!canSave} onClick={() => void save()}>저장</Button>
            <Button type="button" size="sm" variant="ghost" className="pointer-coarse:h-10" disabled={saving} onClick={cancel}>취소</Button>
          </div>
          {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
        </div>
      ) : (
        <>
          <h3 className="ml-1 min-w-0 self-center truncate text-sm font-semibold">{name}</h3>
          <Button ref={pencilRef} type="button" variant="ghost" size={iconSize} className="shrink-0 text-muted-foreground" aria-label="이름 바꾸기" disabled={readOnly} onClick={start}>
            <Pencil className="size-3.5" />
          </Button>
        </>
      )}
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button type="button" variant="ghost" size={iconSize} className="ml-auto shrink-0" aria-label="워크플로우 메뉴" disabled={readOnly}>
            <Ellipsis />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem variant="destructive" onSelect={onDelete}>워크플로우 삭제</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  )
}
