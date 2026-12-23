// 메일 끌어 옮기기(WP-2542) 드래그 앤 드롭 컨텍스트 — 드라이브 DriveDndProvider(WP-364)를 본뜬다.
// - DndContext·DragOverlay(제목 칩)·훅은 여기서, 순수 규칙은 lib/mailDnd.ts.
// - 사이드바(MailSidebar)와 목록(MailInboxPage)은 서로 다른 컴포넌트라 둘을 모두 감싸는 MailModuleLayout 이 이 provider 를 둔다.
//   목록 쪽 데이터(지금 보기·메일함 목록·선택·놓기 처리)는 페이지가 useMailDragSource 로 등록하고, provider 는 그 등록값으로 동작한다.
// - 포인터 끌기만 둔다(KeyboardSensor 없음) — 키보드·낭독기 사용자의 같은 일은 체크박스 + 선택 막대 「옮기기」가 맡는다.
import { DndContext, type DragEndEvent, DragOverlay, type DragStartEvent, PointerSensor, type PointerSensorOptions, pointerWithin, useDraggable, useDroppable, useSensor, useSensors } from '@dnd-kit/core'
import { Mail } from 'lucide-react'
import { createContext, type MutableRefObject, type PointerEvent as ReactPointerEvent, type ReactNode, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'

import { DROP_TARGET_CLASS } from '@/lib/dndDropClass'
import { chipBesidePointer } from '@/lib/dndRowChip'
import {
  isMailDragged,
  isMailDropData,
  MAIL_DROP_EXPAND_DELAY_MS,
  type MailActiveDrag,
  mailDndAnnouncements,
  mailDragId,
  type MailDragItem,
  mailDragLabel,
  type MailDropData,
  mailDropId,
  type MailDropState,
  mailDropState,
} from '@/lib/mailDnd'
import { bulkOverLimit } from '@/lib/mailSelection'
import type { MailView } from '@/lib/mailView'
import { cn } from '@/lib/utils'
import type { MailMoveTarget, MailServerFolder } from '@/types/mailFolder'

// 렌더마다 새 배열·옵션 객체를 만들지 않도록 모듈 상수로 둔다(useSensor 메모가 옵션 참조로 갈린다).
const CHIP_MODIFIERS = [chipBesidePointer]
// PointerSensor distance:5 — 짧은 클릭·Ctrl/Shift 클릭·체크박스·별·hover 단추는 지금처럼 동작하게 둔다.
const POINTER_OPTIONS = { activationConstraint: { distance: 5 } }

// 행 안에서 끌기를 시작하지 않는 요소 — 체크박스·별표·hover 단추·링크·입력·메뉴 항목은 자기 동작이 먼저다.
// 단 첫 줄 전체(보낸 사람·제목)가 키보드용 「열기」 버튼(data-row-open)이라, 이 버튼은 빼야 행의 주된 면에서 끌 수 있다(짧은 클릭은 그대로 열기).
const NO_DRAG_SELECTOR = 'button:not([data-row-open]), a, input, textarea, select, [role=checkbox], [role=menuitem], [role=button]'

/**
 * 메일 목록 전용 포인터 센서 — 마우스·펜만 끌기를 시작한다.
 * - 터치(태블릿 coarse 포인터 포함)는 시작하지 않아 목록 스크롤·탭이 지금처럼 동작한다.
 * - 체크박스·별표·행 안 버튼/링크/입력에서 누른 포인터는 끌기를 시작하지 않는다(그 자리에서 끌어도 행이 끌리지 않음).
 * 나머지(기본 버튼·primary 판정, distance 5)는 PointerSensor 와 같다.
 */
class MailPointerSensor extends PointerSensor {
  static activators = [
    {
      eventName: 'onPointerDown' as const,
      handler: ({ nativeEvent: event }: ReactPointerEvent, { onActivation }: PointerSensorOptions) => {
        if (event.pointerType === 'touch') return false
        if (!event.isPrimary || event.button !== 0) return false
        if (event.target instanceof Element && event.target.closest(NO_DRAG_SELECTOR)) return false
        onActivation?.({ event })
        return true
      },
    },
  ]
}

/** 페이지가 provider 에 등록하는 끌기 원천 — 지금 보기·메일함 목록(드롭 판정)과 묶음 계산·놓기 처리 함수. */
export type MailDragSource = {
  view: Pick<MailView, 'kind' | 'folderId'>
  folders: readonly MailServerFolder[] | undefined
  /** 잡은 메일 → 실제로 옮길 묶음(선택 포함, 잡은 메일이 맨 앞). 끌기 시작 때 한 번 계산해 끄는 동안 고정한다. */
  resolveItems: (lead: MailDragItem) => MailDragItem[]
  /** 허용 대상에 놓았을 때 — 페이지가 옮기기 예약(startMove)을 한다. */
  onDrop: (ids: number[], target: MailMoveTarget) => void
}

// 렌더에 쓰는 등록값(state) — 보기·메일함 목록만. 함수는 ref 로 따로 둔다(렌더 중 ref 를 읽지 않기 위해).
type Registered = { view: Pick<MailView, 'kind' | 'folderId'>; folders: readonly MailServerFolder[] | undefined }
type SourceFns = Pick<MailDragSource, 'resolveItems' | 'onDrop'>

type MailDndState = {
  /** 등록된 끌기 원천(렌더용) — null 이면 끌기 꺼짐. */
  registered: Registered | null
  /** 진행 중인 끌기 묶음(없으면 null). */
  active: MailActiveDrag | null
  /** 방금 끝난 끌기에서 실제 이동이 시작된 내 메일함 id(허용된 놓기가 아니거나 다음 끌기가 시작되면 null) — 사이드바가 그 조상을 펼친 채 두는 데 쓴다. */
  droppedFolderId: number | null
  setRegistered: (r: Registered | null) => void
  fnsRef: MutableRefObject<SourceFns | null>
}

const MailDndCtx = createContext<MailDndState>({
  registered: null,
  active: null,
  droppedFolderId: null,
  setRegistered: () => {},
  fnsRef: { current: null },
})

export function MailDndProvider({ children }: { children: ReactNode }) {
  const [active, setActive] = useState<MailActiveDrag | null>(null)
  const [registered, setRegistered] = useState<Registered | null>(null)
  const [droppedFolderId, setDroppedFolderId] = useState<number | null>(null)
  const fnsRef = useRef<SourceFns | null>(null)
  const sensors = useSensors(useSensor(MailPointerSensor, POINTER_OPTIONS))
  // 스크린리더 안내는 한국어(dnd-kit 기본은 영어 + 원시 id). 포커스 복원은 끈다 — 옮긴 행은 곧 목록에서 빠진다.
  // 시작 안내가 시작 틱에 만들어지므로 묶음은 ref 로 두고 안내를 읽을 때 꺼낸다(state 는 다음 렌더에야 반영된다).
  const bundleRef = useRef<MailActiveDrag | null>(null)
  // 놓은 곳이 허용 대상인지 안내 시점에 판정하려면 최신 보기·메일함 목록이 필요하다 — 렌더 중 읽지 않도록 ref 로 둔다.
  const registeredRef = useRef<Registered | null>(null)
  useEffect(() => {
    registeredRef.current = registered
  }, [registered])
  const accessibility = useMemo(
    () => ({
      // 묶음·등록값은 안내가 불리는 순간(이벤트 시점)에만 읽는다. 렌더 중에는 읽지 않는다.
      announcements: mailDndAnnouncements(
        // eslint-disable-next-line react-hooks/refs -- 이벤트 시점에만 읽는 getter
        () => bundleRef.current,
        // eslint-disable-next-line react-hooks/refs -- 이벤트 시점에만 읽는 getter
        (overData) => {
          const reg = registeredRef.current
          // 묶음이 100통 상한을 넘으면 놓기 처리(MailInboxPage onDrop)가 아무것도 옮기지 않으므로 낭독도 「옮기지 않았습니다」다.
          const size = bundleRef.current?.length ?? 0
          return (
            reg != null && !bulkOverLimit(size) && isMailDropData(overData) && mailDropState(true, overData.target, reg.view, reg.folders) === 'allowed'
          )
        },
      ),
      restoreFocus: false,
    }),
    [],
  )

  // 묶음 비우기 — dnd-kit 은 props 의 onDragEnd/onDragCancel 을 먼저 부르고 같은 틱에 안내(monitor)를 읽는다.
  // 여기서 바로 비우면 안내가 묶음을 못 읽으므로 마이크로태스크로 미뤄 안내가 읽은 뒤에 비운다(다음 끌기 안내가 지난 묶음을 읽지 않게).
  function clearBundleAfterAnnounce() {
    queueMicrotask(() => {
      bundleRef.current = null
    })
  }

  // 잡은 메일 → 끌 묶음. 등록된 함수가 없으면(끌기 꺼짐) 아무것도 시작하지 않는다.
  function handleDragStart(e: DragStartEvent) {
    const lead = e.active.data.current as MailDragItem | undefined
    const fns = fnsRef.current
    bundleRef.current = null
    setDroppedFolderId(null)
    if (lead && fns) {
      const items = fns.resolveItems(lead)
      bundleRef.current = items
      setActive(items)
    }
  }

  // 놓기 — 허용 대상(옮기기 메뉴 판정 + 휴지통)일 때만 페이지의 onDrop 을 부른다.
  // 막힌 대상도 droppable 이 켜져 있어 over 가 될 수 있으므로 여기서 규칙을 다시 확인해 거른다.
  function handleDragEnd(e: DragEndEvent) {
    clearBundleAfterAnnounce()
    const drag = active
    setActive(null)
    const dst = e.over?.data.current
    const fns = fnsRef.current
    if (!drag || !fns || !registered || !isMailDropData(dst)) return
    if (mailDropState(true, dst.target, registered.view, registered.folders) !== 'allowed') return
    fns.onDrop(drag.map((i) => i.id), dst.target)
    // 상한 초과는 onDrop 이 거절하므로 임시 펼침을 유지할 이유가 없다 — 실제 이동이 시작된 놓기만 대상 메일함을 알린다.
    if (dst.target.kind === 'FOLDER' && !bulkOverLimit(drag.length)) setDroppedFolderId(dst.target.folderId ?? null)
  }

  const value = useMemo(() => ({ registered, active, droppedFolderId, setRegistered, fnsRef }), [registered, active, droppedFolderId])

  return (
    <MailDndCtx.Provider value={value}>
      <DndContext
        sensors={sensors}
        // 포인터가 들어 있는 대상만 over — 사이드바 작은 대상이 칩과 겹쳐도 포인터 기준으로 판정한다(드라이브와 같음).
        collisionDetection={pointerWithin}
        accessibility={accessibility}
        onDragStart={handleDragStart}
        onDragEnd={handleDragEnd}
        onDragCancel={() => {
          clearBundleAfterAnnounce()
          setActive(null)
        }}
      >
        {children}
        {/* 칩은 포인터 오른쪽 아래 — 사이드바 작은 대상 위에서도 강조가 가려지지 않게(드라이브와 같은 위치). */}
        <DragOverlay dropAnimation={null} modifiers={CHIP_MODIFIERS}>
          {active ? <MailDragChip active={active} /> : null}
        </DragOverlay>
      </DndContext>
    </MailDndCtx.Provider>
  )
}

// 드래그 고스트 — 메일 아이콘·잡은 메일 제목, 여러 통이면 「외 N개」. 배경은 bg-popover(솔리드) — 다크의 --card 는 3% 알파라 아래 글자가 비친다.
function MailDragChip({ active }: { active: MailActiveDrag }) {
  // 라벨은 「제목」 외 N개 한 덩어리지만, 칩은 제목 줄임(truncate)과 「외 N개」 고정을 나눠 그린다.
  const label = mailDragLabel(active.slice(0, 1))
  const rest = active.length - 1
  return (
    <div
      className="flex max-w-80 cursor-grabbing items-center gap-1.5 rounded-md border bg-popover px-3 py-1.5 text-sm shadow-xl ring-2 ring-primary/40"
      data-testid="mail-drag-overlay"
    >
      <Mail className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
      <span className="min-w-0 truncate">{label}</span>
      {rest > 0 && <span className="shrink-0 text-xs text-muted-foreground">외 {rest}개</span>}
    </div>
  )
}

/**
 * 페이지가 끌기 원천을 등록한다 — null 이면 끌기 끔(터치 셸·별표 보기 등).
 * 보기·메일함 목록은 state 로(렌더용), 함수는 effect 에서 ref 로 갱신한다 — 렌더 중 ref 를 읽거나 쓰지 않는다(React Compiler 규칙).
 */
// eslint-disable-next-line react-refresh/only-export-components -- 훅은 이 provider 와 한 쌍이라 같은 파일에 둔다(MailComposeContext 와 같은 방식)
export function useMailDragSource(source: MailDragSource | null): void {
  const { setRegistered, fnsRef } = useContext(MailDndCtx)
  const enabled = source != null
  const kind = source?.view.kind
  const folderId = source?.view.folderId ?? null
  const folders = source?.folders
  const resolveItems = source?.resolveItems
  const onDrop = source?.onDrop
  // 보기·메일함 목록이 바뀌면 등록값을 갈아 끼운다. 페이지를 떠나면 비운다.
  useEffect(() => {
    if (!enabled || kind === undefined) return
    setRegistered({ view: { kind, folderId }, folders })
    return () => setRegistered(null)
  }, [enabled, kind, folderId, folders, setRegistered])
  // 함수는 매 렌더 최신으로 — 끌기 시작·놓기 때 provider 가 읽는다.
  useEffect(() => {
    fnsRef.current = resolveItems && onDrop ? { resolveItems, onDrop } : null
    return () => {
      fnsRef.current = null
    }
  }, [resolveItems, onDrop, fnsRef])
}

/** 목록 행 드래그 소스 — 끌기가 꺼져 있으면 dragListeners 가 undefined 라 행에 아무것도 붙이지 않는다. */
// eslint-disable-next-line react-refresh/only-export-components -- 훅은 이 provider 와 한 쌍이라 같은 파일에 둔다(MailComposeContext 와 같은 방식)
export function useMailRowDrag(item: MailDragItem) {
  const { registered, active } = useContext(MailDndCtx)
  const enabled = registered != null
  const { setNodeRef, listeners } = useDraggable({ id: mailDragId(item.id), data: item, disabled: !enabled })
  const dragged = isMailDragged(active, item.id)
  const setRef = useCallback((el: HTMLElement | null) => setNodeRef(el), [setNodeRef])
  return {
    setNodeRef: setRef,
    // dnd-kit attributes(role=button·tabIndex=0)는 펼치지 않는다 — 행은 버튼이 아니다(WP-1550). 포인터 리스너만 붙인다.
    dragListeners: enabled ? listeners : undefined,
    dragged,
    // 끄는 동안 행이 포인터를 받지 않게 해 hover 단추가 어지럽히지 않게 하고, 끄는 묶음 전체는 흐리게.
    dragClass: cn(active != null && 'pointer-events-none', dragged && 'opacity-40'),
  }
}

/** 방금 끝난 끌기에서 이동이 시작된 내 메일함 id — 사이드바가 임시 펼침을 거기까지 유지하는 데 쓴다. */
// eslint-disable-next-line react-refresh/only-export-components -- 훅은 이 provider 와 한 쌍이라 같은 파일에 둔다(MailComposeContext 와 같은 방식)
export function useMailDroppedFolderId(): number | null {
  return useContext(MailDndCtx).droppedFolderId
}

/** 지금 끄는 중인가 — 사이드바가 놓을 수 없는 항목을 흐리게 하는 데 쓴다. */
// eslint-disable-next-line react-refresh/only-export-components -- 훅은 이 provider 와 한 쌍이라 같은 파일에 둔다(MailComposeContext 와 같은 방식)
export function useMailDragActive(): boolean {
  return useContext(MailDndCtx).active != null
}

/** 끄는 묶음에서 잡은 메일 id(끄는 중이 아니면 null) — 목록 창 렌더링이 끄는 행을 빼지 않게 고정하는 데 쓴다(WP-3280). */
// eslint-disable-next-line react-refresh/only-export-components -- 훅은 이 provider 와 한 쌍이라 같은 파일에 둔다(MailComposeContext 와 같은 방식)
export function useMailActiveDragLead(): number | null {
  return useContext(MailDndCtx).active?.[0]?.id ?? null
}

/**
 * 사이드바 드롭 대상 — 받은편지함·보관·휴지통·내 메일함 한 줄이 이 훅으로 놓을 곳이 된다.
 * 막힌 대상(지금 메일함·묶음 메일함)도 droppable 은 켜 둔다 — 접힌 묶음 위에서도 hover 펼침이 되게 isOver 를 받아야 해서다.
 * 표시는 허용일 때만 over(진한 테두리), 막힌 곳은 포인터가 올라도 흐림 그대로. 놓을 때는 provider 의 handleDragEnd 가 규칙을 다시 확인한다.
 */
// eslint-disable-next-line react-refresh/only-export-components -- 훅은 이 provider 와 한 쌍이라 같은 파일에 둔다(MailComposeContext 와 같은 방식)
export function useMailDropTarget(target: MailMoveTarget, name: string) {
  const { registered, active } = useContext(MailDndCtx)
  const dragging = active != null
  const data: MailDropData = { target, name }
  const { setNodeRef, isOver } = useDroppable({ id: mailDropId(target), data, disabled: !dragging })
  const base: MailDropState = registered ? mailDropState(dragging, target, registered.view, registered.folders) : 'idle'
  const dropState: MailDropState | 'over' = base === 'allowed' && isOver ? 'over' : base
  const dropClass =
    dropState === 'over' ? DROP_TARGET_CLASS.over
    : dropState === 'allowed' ? DROP_TARGET_CLASS.allowed
    : dropState === 'blocked' ? DROP_TARGET_CLASS.dimmed
    : ''
  const setRef = useCallback((el: HTMLElement | null) => setNodeRef(el), [setNodeRef])
  return {
    setNodeRef: setRef,
    dropState,
    dropClass,
    dropAttrs: {
      'data-drop-id': mailDropId(target),
      'data-drop-state': dropState === 'idle' ? undefined : dropState,
    } as { 'data-drop-id': string; 'data-drop-state'?: 'allowed' | 'over' | 'blocked' },
    // 막힌 대상 포함 포인터가 위에 있는가 — hover 펼침용.
    hovering: dragging && isOver,
  }
}

/**
 * hover 펼침 타이머 — active 가 참이 된 뒤 delayMs 가 지나면 onExpand 를 한 번 부른다.
 * 거짓이 되거나(떠남·끌기 끝) 언마운트되면 타이머를 지운다. onExpand 는 ref 로 최신값을 잡아 렌더마다 타이머가 리셋되지 않게 한다.
 */
// eslint-disable-next-line react-refresh/only-export-components -- 훅은 이 provider 와 한 쌍이라 같은 파일에 둔다(MailComposeContext 와 같은 방식)
export function useHoverExpand(active: boolean, onExpand: () => void, delayMs: number = MAIL_DROP_EXPAND_DELAY_MS): void {
  const expandRef = useRef(onExpand)
  useEffect(() => {
    expandRef.current = onExpand
  }, [onExpand])
  useEffect(() => {
    if (!active) return
    const timer = setTimeout(() => expandRef.current(), delayMs)
    return () => clearTimeout(timer)
  }, [active, delayMs])
}
