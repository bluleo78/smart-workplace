import { Ellipsis, Pencil } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'

import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger,
} from '@/components/overlay/dropdown-menu'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { useSingleLineEnter } from '@/hooks/useSingleLineEnter'
import { preventHeldEnter } from '@/lib/busyControl'
import { cn } from '@/lib/utils'

import { DOCKED_TOUCH } from './dockedSheet'
import { WORKFLOW_NAME_MAX } from './nodeFields'
import { NodeKindIcon } from './NodePanel'

/** ⋯ 메뉴 항목 하나 — destructive 면 빨간 글자(노드 삭제 등) */
export interface NodeMenuItem {
  label: string
  onSelect: () => void
  destructive?: boolean
}

/**
 * 노드 서랍 머리(WP-2179) — `[종류 아이콘][이름][✎ 이름 고치기] … [⋯ 노드 메뉴]`. 닫기 ✕ 는 DrawerShell 이 단다.
 * 이름은 ✎ 를 눌러 그 자리에서 고친다 — Enter·칸 밖으로 나가기(blur)는 저장, Esc 는 취소. 빈 글·같은 이름은 YAML 을 건드리지 않는다
 * (초안이 괜히 바뀐 것으로 잡히지 않게). 메뉴가 빈 배열이면 ⋯ 를 그리지 않는다.
 * 포커스 — Enter 로 끝내면 ✎ 로 돌려주고, Esc 취소는 서랍(DrawerShell)이 맡으며, 칸 밖으로 나가 저장하면 옮겨 간 곳에 그대로 둔다(WP-3569).
 * 읽기 전용이면 ✎·⋯ 는 사라지지 않고 꺼진 채 보인다(도구 줄과 같은 규칙).
 */
export function NodeDrawerHeader({ type, name, readOnly, onRename, menu, narrow = false }: {
  type: string
  /** 보일 이름 — 이름이 없으면 부모가 키를 준다 */
  name: string
  readOnly: boolean
  /** 고친 이름(앞뒤 공백 뺀, 비어 있지 않음)을 올린다 */
  onRename: (name: string) => void
  menu: NodeMenuItem[]
  /** 좁은 폭(아래 시트)이면 ✎·⋯ 를 40px 터치 대상으로 키운다 */
  narrow?: boolean
}) {
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState(name)
  // Esc 로 취소하면 입력이 사라지며 blur 가 뒤따른다 — 그 blur 가 저장하지 않게 표시해 둔다
  const cancelled = useRef(false)
  const inputRef = useRef<HTMLInputElement | null>(null)
  const pencilRef = useRef<HTMLButtonElement | null>(null)
  // Enter 로 편집을 마친 뒤 ✎ 가 다시 그려진 다음 초점을 돌려주기 위한 표시.
  // 공용 useRestoreFocusOnExit 는 쓰지 않는다 — 여기는 blur 도 저장이라, 다른 칸을 누르는 순간(초점이 옮겨 가기 전 body)에 ✎ 로 빼앗는다
  const restoreFocus = useRef(false)
  // 좁은 폭(아래 시트)에서는 Radix 가 문서 캡처 단계에서 Esc 를 먼저 받아 포커스를 시트로 옮긴다(DrawerShell keepEditing) —
  // 그 blur 가 입력 칸의 onKeyDown 보다 먼저 와 저장해 버리지 않게, 더 앞선 window 캡처 단계에서 취소를 표시해 둔다
  useEffect(() => {
    if (!editing) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.isComposing && event.target === inputRef.current) cancelled.current = true
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [editing])
  useEffect(() => {
    if (!editing && restoreFocus.current) {
      restoreFocus.current = false
      pencilRef.current?.focus()
    }
  }, [editing])
  // Enter 저장 — 한글 조합 확정 Enter 와 macOS Chrome 이 뒤이어 보내는 꼬리 Enter, 누르고 있는 Enter 의 반복은 거른다
  const enterKey = useSingleLineEnter()
  const iconSize = narrow ? 'icon-lg' : 'icon-sm'
  // 고치는 사이 읽기 전용이 되면(저장 시작·충돌 등) 입력을 거둔다 — 렌더 중 상태 조정(effect 없이 한 번에)
  if (readOnly && editing) setEditing(false)

  const start = () => {
    cancelled.current = false
    setDraft(name)
    setEditing(true)
  }
  // 저장 — 빈 글·바뀌지 않은 이름은 올리지 않는다
  // 읽기 전용이면 이름을 올리지 않는다 — 입력이 사라지며 뒤따르는 blur 도 여기서 막힌다
  const commit = () => {
    if (cancelled.current || readOnly) return
    setEditing(false)
    const next = draft.trim()
    if (next && next !== name) onRename(next)
  }
  const cancel = () => {
    cancelled.current = true
    setEditing(false)
  }

  return (
    <div className="flex min-w-0 flex-1 items-center gap-1">
      <NodeKindIcon type={type} />
      {editing ? (
        <Input
          ref={inputRef}
          aria-label="노드 이름"
          autoFocus
          maxLength={WORKFLOW_NAME_MAX}
          className="h-8 min-w-0 flex-1 pointer-coarse:h-10"
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          onBlur={commit}
          onCompositionEnd={enterKey.onCompositionEnd}
          onKeyDown={(event) => {
            enterKey.handleEnter(event, () => {
              // 입력 칸이 사라지며 포커스를 잃지 않게 ✎ 로 돌려준다 — blur 저장은 표시하지 않는다
              restoreFocus.current = true
              commit()
            })
            // 한글 조합 중 Esc 는 조합 취소라 편집을 닫지 않는다
            if (event.key === 'Escape' && !event.nativeEvent.isComposing) {
              // 이름 고치기만 취소한다. 기본 동작은 막지 않는다 — 서랍(DrawerShell keepEditing)이 입력 칸의 Esc 로 보고
              // 포커스를 서랍으로 옮겨(칸이 사라져 body 로 가지 않게) 서랍은 닫지 않는다
              cancel()
            }
          }}
        />
      ) : (
        <>
          <h3 className="ml-1 min-w-0 truncate text-sm font-semibold" title={name}>{name}</h3>
          <Button
            ref={pencilRef}
            type="button"
            variant="ghost"
            size={iconSize}
            className={cn('shrink-0 text-muted-foreground', DOCKED_TOUCH)}
            aria-label="이름 고치기"
            disabled={readOnly}
            onClick={start}
            // Enter 를 길게 눌러 저장하면 포커스를 받은 이 단추에 자동 반복 Enter 가 이어져 편집이 다시 열린다 — 반복은 누름으로 치지 않는다
            onKeyDown={preventHeldEnter}
          >
            <Pencil className="size-3.5" />
          </Button>
        </>
      )}
      {menu.length > 0 && (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button type="button" variant="ghost" size={iconSize} className={cn('ml-auto shrink-0', DOCKED_TOUCH)} aria-label="노드 메뉴" disabled={readOnly}>
              <Ellipsis />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            {menu.map((item) => (
              <DropdownMenuItem key={item.label} variant={item.destructive ? 'destructive' : 'default'} onSelect={item.onSelect}>
                {item.label}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </div>
  )
}
