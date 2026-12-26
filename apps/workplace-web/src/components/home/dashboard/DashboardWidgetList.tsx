// 홈 대시보드 위젯 목록(WP-161 에서 Dashboard.tsx 로부터 분리) — 데스크톱 열 배치(WP-3327, 폭에 따라 1~3열 WP-3647) / 모바일 세로 목록 × 보기 / 편집.
// 편집 모드의 dnd 골격(센서·충돌 판정·SortableContext)과 카드 DOM ref(포커스 복원·추가 위젯 스크롤)를 이 컴포넌트가 단독 소유한다.
import {
  type Announcements,
  DndContext,
  type DragEndEvent,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
} from '@dnd-kit/core'
import {
  SortableContext,
  sortableKeyboardCoordinates,
  type SortingStrategy,
  verticalListSortingStrategy,
} from '@dnd-kit/sortable'
import { Fragment, type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react'

import { useInboxActions } from '@/components/layout/InboxContext'
import { useToggleWidgetCollapsed } from '@/hooks/queries/useDashboard'
import { OutPortal, usePortalNodes } from '@/lib/portalSlot'

import { MobileWidgetCard } from '../widgets/mobile/MobileWidgetCard'
import type { WidgetHeadingLevel } from '../widgets/WidgetFrame'
import { columnKeyboardCoordinates } from './columnKeyboard'
import { GRID_COLUMNS_CLASS, layoutBlocks, type LayoutItem } from './columnLayout'
import { dashboardCollisionDetection, desktopCollisionDetection } from './dashboardCollision'
import { DashboardEmptyState } from './DashboardEmptyState'
import { EditableWidgetCard } from './EditableWidgetCard'
import { MobileEditableWidgetCard } from './MobileEditableWidgetCard'
import { entryDeepLink, entryTitle, frameIsCardHeading, type ResolvedEntry, showsBody, visibleEntries } from './resolvedEntry'
import type { DashboardEditDraft } from './useDashboardEditDraft'
import { useHomeColumnCount } from './useHomeColumnCount'
import { WidgetBodyHost } from './WidgetBodyHost'
import { WidgetCard } from './WidgetCard'

// 드래그 핸들의 스크린리더 사용법 안내(aria-describedby) — dnd-kit 기본값은 영어라 한국어로 바꾼다(WP-641).
const SCREEN_READER_INSTRUCTIONS = {
  draggable: 'Space 키로 위젯을 집고, 방향키로 옮길 자리를 고른 뒤 Space 키로 놓으세요. Esc 키를 누르면 취소됩니다.',
}

// 데스크톱 편집의 정렬 전략(WP-3327) — 다른 카드를 미리 밀지 않는다. 높이가 다른 열 배치라 격자 전략으로 밀면
// 실제로 놓일 자리와 다른 곳을 보여 준다. 놓을 자리는 카드의 드롭 대상 표시로 알린다.
const NO_SHIFT: SortingStrategy = () => null

// 데스크톱 편집의 끌기 자동 스크롤 — 세로만. 오른쪽 열로 끌면 끄는 카드가 화면 밖으로 삐져나와, 가로까지 스크롤하면
// 가만있어야 할 카드들이 통째로 밀린다(홈에는 가로로 더 볼 내용이 없다).
const VERTICAL_AUTO_SCROLL = { threshold: { x: 0, y: 0.2 } }

interface Props {
  /** 모바일(lg 미만) 세로 목록이면 true, 아니면 데스크톱 열 배치. */
  isMobile: boolean
  /** 보기 모드에 그릴 저장된 엔트리(숨김 포함 — 여기서 걸러 낸다). */
  savedEntries: ResolvedEntry[]
  /** 편집 초안 상태·액션(useDashboardEditDraft). */
  edit: DashboardEditDraft
}


/** 위젯 목록 — 기기·모드별 카드 골격. data-testid="dashboard" 컨테이너의 DOM 은 분리 전과 같다. */
export function DashboardWidgetList({ isMobile, savedEntries, edit }: Props) {
  const { editing, draftEntries, recentlyAddedId, moveFocus } = edit
  const toggleCollapse = useToggleWidgetCollapsed()
  // 알림처럼 경로 없는 위젯의 모바일 머리 동작(인박스 열기 → 모바일 셸에선 /notifications, #274).
  const { openInbox } = useInboxActions()
  // 데스크톱 열 수(WP-3647) — 격자 폭을 따라간다. 위젯을 끄는 동안(키보드로 집은 채 옆 패널을 여는 등)에는 놓을 때까지 그대로 둔다.
  // 끝·취소 알림만 믿지 않는다: 끄던 위젯을 지우거나, 편집을 끝내거나, 창이 모바일 폭이 되면 알림이 오지 않는다 —
  // 끄던 카드가 데스크톱 편집 화면에 더는 없으면 렌더 중에 비운다(되돌리기로 같은 카드가 돌아와도 되살아나지 않게 값 자체를 지운다).
  const [dragId, setDragId] = useState<string | null>(null)
  if (dragId != null && !(editing && !isMobile && draftEntries.some((e) => e.cfg.id === dragId))) setDragId(null)
  // 떠 있는 위젯 설정 창의 수 — 열 수가 바뀌면 카드가 새로 만들어져 창이 닫히고 적던 값이 사라지므로 닫을 때까지 붙잡는다.
  // 참·거짓이 아니라 수로 센다: 한 창이 닫히며 다른 창이 열리면 「나감」이 「들어옴」보다 늦게 온다.
  const [settingsCount, setSettingsCount] = useState(0)
  const onSettingsPresenceChange = useCallback((present: boolean) => setSettingsCount((n) => n + (present ? 1 : -1)), [])
  const { columnCount, gridRef } = useHomeColumnCount(dragId != null || settingsCount > 0)

  // 카드/이동버튼 DOM 참조 맵(id 키). 콜백 ref 로 등록.
  const cardRefs = useRef(new Map<string, HTMLDivElement>())
  const upRefs = useRef(new Map<string, HTMLButtonElement>())
  const downRefs = useRef(new Map<string, HTMLButtonElement>())

  // I2: 경계 이동 후 포커스 복원 — 이동 버튼이 비활성(양 끝)이 되면 카드 자체로 포커스를 옮긴다.
  useEffect(() => {
    if (!moveFocus) return
    const { id, dir } = moveFocus
    const btn = (dir < 0 ? upRefs : downRefs).current.get(id)
    if (btn && !btn.disabled) {
      btn.focus()
    } else {
      cardRefs.current.get(id)?.focus()
    }
  }, [moveFocus])

  // 삭제 뒤 포커스 잇기(WP-842) — 지운 카드는 통째로 빠져 「삭제」 버튼에 있던 포커스가 body 로 사라졌다. 같은 자리에 온 위젯
  // (마지막이었으면 바로 앞 위젯)의 「삭제」 버튼으로, 남은 위젯이 없으면 빈 상태의 행동 버튼(위젯 추가)으로 옮겨
  // 키보드·스크린리더 사용자가 이어서 조작하게 한다.
  const removedAt = useRef<number | null>(null)
  useEffect(() => {
    const index = removedAt.current
    if (index == null) return
    removedAt.current = null
    const next = draftEntries[Math.min(index, draftEntries.length - 1)]
    const card = next ? cardRefs.current.get(next.cfg.id) : undefined
    const target = card
      ? (card.querySelector<HTMLElement>('[data-testid="widget-remove"]') ?? card)
      : document.querySelector<HTMLElement>('[data-testid="dashboard-empty-action"]')
    target?.focus()
  }, [draftEntries])
  function removeWidget(id: string) {
    removedAt.current = draftEntries.findIndex((e) => e.cfg.id === id)
    edit.removeWidget(id)
  }

  // 위젯 추가 직후 해당 카드로 스크롤 이동(강조 해제 타이머는 useDashboardEditDraft 가 관리).
  useEffect(() => {
    if (!recentlyAddedId) return
    cardRefs.current.get(recentlyAddedId)?.scrollIntoView({ behavior: 'smooth', block: 'center' })
  }, [recentlyAddedId])

  // 모바일 ⌃/⌄ — 편집 모드 밖에서 즉시 저장(낙관적, 실패 롤백·토스트는 훅이 담당).
  function toggleCollapsed(entry: ResolvedEntry) {
    // 편집 진입 전환 중에는 접지 않는다 — 까닭은 useDashboardEditDraft 의 collapseLocked(WP-2929 리뷰 후속).
    if (edit.collapseLocked) return
    const collapsed = entry.cfg.collapsed !== true
    toggleCollapse.mutate({ id: entry.cfg.id, collapsed })
    edit.announce(`${entryTitle(entry)} 위젯을 ${collapsed ? '접었습니다' : '펼쳤습니다'}`)
  }

  // 드래그앤드랍 센서 — PointerSensor distance:8 로 일반 클릭(버튼)과 드래그 제스처를 분리.
  // KeyboardSensor — 핸들이 dnd-kit ARIA(role=button·aria-roledescription「순서를 바꿀 수 있는 항목」, WP-1549)로 키보드 조작을 알리므로
  // 실제로 Space 집기 → 방향키 → Space 놓기가 되게 한다(WP-641). 리스너는 핸들에만 있어 카드 안 다른 버튼의 키 입력은 받지 않는다.
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 8 } }),
    // 모바일은 세로 한 줄, 데스크톱은 높이가 제각각인 열 배치라 방향키가 갈 곳을 따로 정한다.
    useSensor(KeyboardSensor, {
      coordinateGetter: isMobile ? sortableKeyboardCoordinates : columnKeyboardCoordinates,
    }),
  )
  // 드래그 종료 — active 위젯을 over 위젯 자리로 재배치(같은 자리면 훅이 무시).
  function handleDragEnd({ active, over }: DragEndEvent) {
    setDragId(null)
    if (!over) return
    edit.reorderWidget(String(active.id), String(over.id))
  }
  const sortableIds = draftEntries.map((e) => e.cfg.id)
  // 스크린리더 안내 — dnd-kit 기본 문구는 영어에 원시 id(my_tasks)를 읽는다. 위젯 이름과 몇 번째 자리인지로 읽는다(WP-641).
  const accessibility = useMemo(() => {
    const titleOf = (id: string | number) => {
      const entry = draftEntries.find((e) => e.cfg.id === id)
      return entry ? entryTitle(entry) : '위젯'
    }
    const positionOf = (id: string | number) => draftEntries.findIndex((e) => e.cfg.id === id) + 1
    const announcements: Announcements = {
      onDragStart: ({ active }) => `${titleOf(active.id)} 위젯을 집었습니다. 지금 ${positionOf(active.id)}번째 자리입니다.`,
      // 집은 직후 over 가 자기 자신으로 잡혀 onDragOver 가 바로 불린다 — 자기 자리면 읽지 않아 「집었습니다」를 덮지 않는다.
      onDragOver: ({ active, over }) => {
        if (over?.id === active.id) return undefined
        return over
          ? `${titleOf(active.id)} 위젯이 ${positionOf(over.id)}번째 자리 위에 있습니다.`
          : `${titleOf(active.id)} 위젯이 놓을 자리 밖에 있습니다.`
      },
      onDragEnd: ({ active, over }) =>
        over && over.id !== active.id
          ? `${titleOf(active.id)} 위젯을 ${positionOf(over.id)}번째 자리에 놓았습니다.`
          : `${titleOf(active.id)} 위젯을 놓았습니다. 순서는 그대로입니다.`,
      onDragCancel: ({ active }) => `${titleOf(active.id)} 위젯 이동을 취소했습니다.`,
    }
    return { announcements, screenReaderInstructions: SCREEN_READER_INSTRUCTIONS }
  }, [draftEntries])
  const visibleSaved = visibleEntries(savedEntries)

  // 위젯 본문 호스트(WP-2077) — 현재 모드에서 보이는 엔트리의 본문을 카드 밖에서 한 번만 그리고, 카드(보기·편집·모바일·데스크톱)는
  // OutPortal 로 그 DOM 을 붙인다. 모드를 바꿔 카드 요소 타입이 달라져도 본문은 다시 만들어지지 않는다(fetch·상태 유지).
  // 보기에서 숨긴 위젯은 본문을 그리지 않는다(편집에서만 생김).
  // 카드가 본문을 실제로 보여 주는 엔트리만 그린다(모바일 타일·접힘 위젯은 제외, showsBody) — 안 보이는 본문의 청크·조회를 막는다.
  const hostEntries = (editing ? draftEntries : visibleSaved).filter((e) => showsBody(e, isMobile))
  // id 목록은 내용이 같으면 같은 배열을 넘긴다 — 매 렌더 새 배열이면 usePortalNodes 의 정리 effect 가 렌더마다 돈다.
  const hostIdKey = hostEntries.map((e) => e.cfg.id).join('\n')
  const hostIds = useMemo(() => (hostIdKey ? hostIdKey.split('\n') : []), [hostIdKey])
  const nodeFor = usePortalNodes(hostIds)
  // 카탈로그 위젯 제목의 헤딩 레벨 — 데스크톱 보기에서 테두리 없는(chromeless) 카탈로그 위젯은 자체 제목이 카드 제목(h2)을 대신한다(WP-1888).
  // 그 밖(편집·모바일·테두리 있는 카드)은 카드 제목 아래 3.
  const headingLevelFor = (entry: ResolvedEntry): WidgetHeadingLevel =>
    !editing && !isMobile && frameIsCardHeading(entry) ? 2 : 3
  // 카드에 줄 본문 — 본문이 안 보이는 엔트리(모바일 타일·접힘)는 OutPortal 노드를 만들지 않는다(nodeFor 는 hostEntries 의 id 에만).
  const bodyFor = (entry: ResolvedEntry) =>
    showsBody(entry, isMobile) ? <OutPortal node={nodeFor(entry.cfg.id)} /> : null
  // 호스트는 모든 반환 분기에서 마지막 형제(Fragment 의 둘째) 자리에 둔다 — 분기가 바뀌어도 호스트가 다시 만들어지지 않게(위치 고정).
  // 카드 뒤에 두는 까닭: layout effect 는 트리 순서대로 돌아, 첫 mount 때 카드의 OutPortal 이 노드를 문서에 먼저 붙인 뒤
  // 본문의 layout effect 가 돈다(앞에 두면 본문이 문서 밖에서 재기·포커스를 하게 된다).
  const host = (
    <WidgetBodyHost
      entries={hostEntries}
      nodeFor={nodeFor}
      headingLevelFor={headingLevelFor}
      desktopHome={!isMobile}
    />
  )

  // 빈 상태(WP-520) — 보기 모드에서 모두 숨김이거나, 편집 초안에서 모두 지웠으면 빈 캔버스 대신 안내와 다음 행동을 준다.
  if (editing ? draftEntries.length === 0 : visibleSaved.length === 0) {
    return (
      <>
        <div data-testid="dashboard">
          <DashboardEmptyState
            isMobile={isMobile}
            mode={editing ? 'edit' : 'view'}
            onAction={editing ? () => edit.setAddModalOpen(true) : edit.enterEdit}
          />
        </div>
        {host}
      </>
    )
  }

  if (isMobile) {
    // 모바일(WP-142): 세로 한 줄 목록(카드 간격 12px). 본문형은 접기 가능, 타일형은 한 줄 링크.
    // 편집 모드는 같은 카드 모양에 ⌃ 자리만 편집 컨트롤로 교체한다.
    return (
      <>
        <div className="flex flex-col gap-3" data-testid="dashboard">
          {editing ? (
            <DndContext
              sensors={sensors}
              collisionDetection={dashboardCollisionDetection}
              onDragEnd={handleDragEnd}
              accessibility={accessibility}
            >
              <SortableContext items={sortableIds} strategy={verticalListSortingStrategy}>
                {draftEntries.map((entry) => (
                  <MobileEditableWidgetCard
                    key={entry.cfg.id}
                    entry={entry}
                    body={bodyFor(entry)}
                    onToggleHidden={() => edit.toggleHidden(entry.cfg.id)}
                    onCount={(n) => edit.setCount(entry.cfg.id, n)}
                    onApplyCatalogConfig={(patch) => edit.applyCatalogConfig(entry.cfg.id, patch)}
                    onRemove={() => removeWidget(entry.cfg.id)}
                    highlighted={entry.cfg.id === recentlyAddedId}
                    cardRef={(el) => {
                      if (el) cardRefs.current.set(entry.cfg.id, el)
                      else cardRefs.current.delete(entry.cfg.id)
                    }}
                  />
                ))}
              </SortableContext>
            </DndContext>
          ) : (
            visibleSaved.map((entry) => (
              <MobileWidgetCard
                key={entry.cfg.id}
                cfg={entry.cfg}
                title={entryTitle(entry)}
                icon={entry.def.icon}
                mobile={entry.def.mobile}
                body={bodyFor(entry)}
                headerBadge={entry.kind === 'system' && entry.def.HeaderBadge ? <entry.def.HeaderBadge /> : undefined}
                headerLink={entryDeepLink(entry)}
                onHeaderClick={entry.cfg.type === 'notifications' ? () => openInbox() : undefined}
                onToggleCollapsed={() => toggleCollapsed(entry)}
              />
            ))
          )}
        </div>
        {host}
      </>
    )
  }

  // 데스크톱 카드 — 전체 폭 블록과 열 안이 같은 함수를 쓴다.
  const renderCard = ({ entry, index }: LayoutItem) =>
    editing ? (
      <EditableWidgetCard
        key={entry.cfg.id}
        entry={entry}
        body={bodyFor(entry)}
        index={index}
        total={draftEntries.length}
        onMove={(dir) => edit.moveWidget(entry.cfg.id, dir)}
        onToggleHidden={() => edit.toggleHidden(entry.cfg.id)}
        onToggleChromeless={() => edit.toggleChromeless(entry.cfg.id)}
        onCount={(n) => edit.setCount(entry.cfg.id, n)}
        onApplyCatalogConfig={(patch) => edit.applyCatalogConfig(entry.cfg.id, patch)}
        onRemove={() => removeWidget(entry.cfg.id)}
        onSettingsPresenceChange={onSettingsPresenceChange}
        highlighted={entry.cfg.id === recentlyAddedId}
        cardRef={(el) => {
          if (el) cardRefs.current.set(entry.cfg.id, el)
          else cardRefs.current.delete(entry.cfg.id)
        }}
        upRef={(el) => {
          if (el) upRefs.current.set(entry.cfg.id, el)
          else upRefs.current.delete(entry.cfg.id)
        }}
        downRef={(el) => {
          if (el) downRefs.current.set(entry.cfg.id, el)
          else downRefs.current.delete(entry.cfg.id)
        }}
      />
    ) : (
      <WidgetCard key={entry.cfg.id} entry={entry} body={bodyFor(entry)} />
    )

  // 보기는 숨긴 위젯을 뺀 뒤 나눠 숨긴 위젯이 열 자리를 차지하지 않는다. 편집은 흐리게 남기므로 초안 전체를 나눈다.
  // 블록 key 는 순번(카드 key 는 cfg.id) — 빈 열도 그려 열 폭이 유지되게 한다.
  const blocks: ReactNode = layoutBlocks(editing ? draftEntries : visibleSaved, columnCount).map((block, blockIndex) =>
    block.kind === 'wide' ? (
      <Fragment key={`wide-${blockIndex}`}>{renderCard(block.item)}</Fragment>
    ) : (
      <div key={`columns-${blockIndex}`} className={`grid ${GRID_COLUMNS_CLASS[columnCount]} items-start gap-4`}>
        {block.columns.map((column, columnIndex) => (
          <div key={columnIndex} className="flex min-w-0 flex-col gap-4" data-testid="dashboard-column">
            {column.map(renderCard)}
          </div>
        ))}
      </div>
    ),
  )

  return (
    <>
      <div ref={gridRef} className="flex flex-col gap-4" data-testid="dashboard">
        {editing ? (
          <DndContext
            sensors={sensors}
            collisionDetection={desktopCollisionDetection}
            autoScroll={VERTICAL_AUTO_SCROLL}
            onDragStart={({ active }) => setDragId(String(active.id))}
            onDragCancel={() => setDragId(null)}
            onDragEnd={handleDragEnd}
            accessibility={accessibility}
          >
            <SortableContext items={sortableIds} strategy={NO_SHIFT}>
              {blocks}
            </SortableContext>
          </DndContext>
        ) : (
          blocks
        )}
      </div>
      {host}
    </>
  )
}
