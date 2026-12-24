// 폴더 고르기 창의 위치·새 폴더 상태(WP-3357) — 드라이브 창(FolderPickerModal)과 Microsoft 365 창(M365FolderPicker)이 함께 쓴다.
// 조회·API 호출은 갖지 않는다(만들기 요청은 create 로 받는다). 보이는 틀은 FolderPickerView.
import axios from 'axios'
import type { KeyboardEvent } from 'react'
import { useState } from 'react'

import { useSingleLineEnter } from '@/hooks/useSingleLineEnter'

/** 경로의 한 단계 — id 는 드라이브 숫자든 Microsoft 문자열이든 된다. */
export interface FolderPickerStep<Id extends string | number> {
  id: Id
  name: string
}

export function useFolderPickerPath<Id extends string | number>({
  initialTrail,
  initiallySettled = true,
  locked = false,
  create,
  describeError,
  onNavigate,
}: {
  /** 처음 열 경로 — 마운트할 때의 값만 쓴다. */
  initialTrail: FolderPickerStep<Id>[]
  /** 처음 경로가 확정됐는가 — 아직 받는 중이면 false. */
  initiallySettled?: boolean
  /** 호출부가 위치를 바꾸지 못하게 잠근 동안 — 이동·새 폴더를 무시한다. */
  locked?: boolean
  /** parentId(null=루트)에 폴더를 만든다. */
  create: (parentId: Id | null, name: string) => Promise<FolderPickerStep<Id>>
  /** 만들기 실패 문구. */
  describeError: (error: unknown) => string
  /** 위치가 바뀔 때(사용자 이동·새 폴더로 들어감) 알린다. */
  onNavigate?: () => void
}) {
  // 루트부터 지금 폴더까지 들어온 경로(이름 포함) — 경로 표시와 중간 단계로 돌아가기에 쓴다(WP-530).
  const [trail, setTrail] = useState<FolderPickerStep<Id>[]>(initialTrail)
  const current = trail.at(-1)?.id ?? null
  // 지금 위치가 정해졌는가 — 늦은 경로가 도착했거나 사용자가 직접 고르면 참. 한 번 참이면 늦은 경로로 옮기지 않는다.
  const [settled, setSettled] = useState(initiallySettled)
  // 새 폴더 입력 줄 상태(WP-1527) — draft 가 null 이면 닫힘, 아니면 열려 있고 이름·서버 오류를 든다. newBusy 는 요청 중.
  const [draft, setDraft] = useState<{ name: string; error: string | null } | null>(null)
  const [newBusy, setNewBusy] = useState(false)
  // 폴더나 고른 공간이 없어져 위치를 되돌렸다는 안내(WP-2576·3318) — 사용자가 다른 폴더로 이동하면 사라진다.
  const [goneNotice, setGoneNotice] = useState<string | null>(null)
  const { handleEnter, onCompositionEnd } = useSingleLineEnter()

  /** 입력 줄을 닫고 비운다 — Esc·위치가 바뀔 때. */
  const closeNew = () => setDraft(null)

  /**
   * 있던 위치를 더 쓸 수 없어 루트로 되돌린다 — 입력 줄을 닫고 경로를 비운 뒤 notice 가 있으면 알린다. 사용자 이동(go)이 아니라
   * 잠금·처음 경로 확정 여부·onNavigate 는 건드리지 않는다.
   */
  const resetToRoot = (notice?: string) => {
    closeNew()
    setTrail([])
    if (notice) setGoneNotice(notice)
  }

  /**
   * 사용자가 경로를 바꾼다 — 열린 입력 줄은 이전 위치 기준이라 함께 닫는다. 사용자 이동은 모두 이 함수를 지난다(성공 이동은 submitNew 가 직접).
   * 만들기 요청 중에는 무시한다 — 끝났을 때 옛 경로에 새 폴더를 붙이거나 닫힌 입력 줄에 오류가 남는 것을 막는다.
   */
  const go = (next: FolderPickerStep<Id>[]) => {
    if (newBusy || locked) return
    closeNew()
    setGoneNotice(null)
    setSettled(true)
    setTrail(next)
    onNavigate?.()
  }

  /** 지금 위치에 폴더를 만들고 그 안으로 들어간다. 서버 오류(같은 이름 등)는 입력 줄 아래에 보이고 입력은 남긴다. */
  const submitNew = async () => {
    // 요청 중 중복은 요청하지 않는다(newBusy 로 Enter 연타 방지).
    if (newBusy || locked || !draft) return
    const name = draft.name.trim()
    // 빈 이름은 요청하지 않고 DrivePage 새 폴더 대화상자와 같은 문구로 알린다.
    if (!name) {
      setDraft({ ...draft, error: '폴더 이름을 입력해 주세요.' })
      return
    }
    setNewBusy(true)
    try {
      const folder = await create(current, name)
      // newBusy 가 아직 true 라 go 가 막으므로 직접 닫고 이동한다.
      closeNew()
      // 새 폴더로 들어가면 루트 복귀 안내(WP-2576)도 걷는다 — go 를 거치지 않는 이동이라 여기서 끈다.
      setGoneNotice(null)
      setTrail([...trail, { id: folder.id, name: folder.name }])
      onNavigate?.()
    } catch (e) {
      // 쓰는 쪽이 스스로 끊은 요청(신원 바뀜)은 실패로 보이지 않는다.
      setDraft({ name, error: axios.isCancel(e) ? null : describeError(e) })
    } finally {
      setNewBusy(false)
    }
  }

  return {
    trail,
    current,
    settled,
    draft,
    newBusy,
    goneNotice,
    locked,
    setTrail,
    setSettled,
    closeNew,
    resetToRoot,
    go,
    /** 열 때마다 빈 입력·오류 없음으로 시작한다. */
    openNew: () => setDraft({ name: '', error: null }),
    changeNewName: (name: string) => setDraft({ name, error: null }),
    /** Enter 로 만든다 — 한글 조합 Enter·macOS Chrome 꼬리 Enter 는 공용 훅이 걸러 반쪽 이름이 만들어지지 않게 한다. */
    onNewKey: (e: KeyboardEvent<HTMLInputElement>) => handleEnter(e, () => void submitNew()),
    onCompositionEnd,
  }
}

export type FolderPickerPath<Id extends string | number> = ReturnType<typeof useFolderPickerPath<Id>>
