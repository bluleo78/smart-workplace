import { CSS } from '@dnd-kit/utilities'
import { ChevronDown, ChevronRight, CornerDownRight, FileCode, Link2, Link2Off, MoreHorizontal, Plus, Star, Trash2 } from 'lucide-react'
import { memo, useCallback, useLayoutEffect, useRef } from 'react'

import { AiSignalBadge } from '@/components/ai/AiSignalBadge'
import { TouchRowActionsMenu } from '@/components/mobile/TouchRowActionsMenu'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/overlay/dropdown-menu'
import { RenderProbe } from '@/components/RenderProbe'
import { useIsWikiPageStarred, useToggleWikiStar } from '@/hooks/queries/useWikiStars'
import { useIsCoarsePointer } from '@/hooks/useIsCoarsePointer'
import { DRAGGABLE_PAGE_ROLE_DESCRIPTION, useSortableItem } from '@/lib/dnd/useSortableItem'
import { RENDER_PROBE_ENABLED } from '@/lib/renderProbe'
import { revealInScrollY } from '@/lib/revealInScrollY'
import { SELECTED_ROW_CLASS } from '@/lib/selectionStyles'
import { cn } from '@/lib/utils'
import { wikiTreeIndentPx } from '@/lib/wikiTree'

import { WikiHtmlBadge } from './html-document/WikiHtmlBadge'
import type { TreeShareMark } from './wikiShare'

/** 행 props — 껍데기와 본문이 같이 쓴다. */
type WikiTreeRowProps = {
  id: number
  title: string
  // #736: 이 페이지에 AI 생성 이력이 있는지 — true 면 제목 옆에 AiSignalBadge 노출.
  aiAttributed: boolean
  /** 「HTML 문서」 페이지인지(WP-1307) — 제목 앞에 코드 문서 아이콘, 뒤에 작은 「HTML」 표시. */
  htmlDocument?: boolean
  /** 링크 공유 표시(WP-579) — own 은 이 페이지 공유(진한 아이콘), inherited 는 상위 페이지 공유에 포함(흐린 아이콘). */
  shareMark?: TreeShareMark
  depth: number
  /** 끄는 중 놓일 부모의 제목 — 들여쓰기 상한에 닿아 어느 부모 아래인지 보이지 않을 때만 받는다(WP-3534 리뷰 후속). */
  dropParentTitle?: string
  hasChildren: boolean
  collapsed: boolean
  selected: boolean
  onToggle: (id: number) => void
  onOpen: (id: number) => void
  onAddChild: (id: number) => void
  onRequestDelete: (id: number) => void
  /** 「이동…」 — 위치 고르기 대화상자를 연다(WP-839). 끌기 없이 키보드·터치로 다른 페이지 하위에 넣는 길. */
  onRequestMove: (id: number) => void
  /** 「HTML 파일로 하위 노트」(WP-1241) — HTML 파일을 골라 이 페이지 하위 새 노트로 만든다. 생략하면 항목을 감춘다. */
  onImportHtmlChild?: (id: number) => void
  /** 이 공간에 쓸 수 있는지(WP-602) — 거짓(VIEWER)이면 하위 페이지·삭제 버튼을 감추고 끌어 옮기기를 끈다(눌러도 403). */
  canEdit: boolean
}

/**
 * 노트 트리 행 — 접기 토글(자식 있을 때) + 제목(클릭=이동) + 호버 시 ＋(하위 생성)·⋯(이동…·삭제).
 * DnD 는 useSortable. PointerSensor distance:5 가 클릭과 드래그를 분리하므로 행 컨테이너에
 * listeners 를 두고, 내부 버튼은 stopPropagation 으로 이동/드래그와 분리한다.
 * 터치 기기(pointer: coarse)는 hover 가 없어 ＋·⋯ 클러스터에 닿을 수 없으므로 44px ⋯ 하나로 모은다(WP-237) —
 * 폭 <1024(휴대폰)는 액션 시트, ≥1024(태블릿)는 드롭다운. 마우스 데스크톱은 기존 hover 클러스터 그대로.
 * WP-2882: 이 컴포넌트는 껍데기(useSortable·루트 div·키 처리)만 맡고, 그 안은 memo 된 WikiTreeRowBody 가 그린다.
 */
export function WikiTreeRow({ dropParentTitle, ...props }: WikiTreeRowProps) {
  // 껍데기가 쓰는 값만 꺼낸다 — 나머지는 본문에 그대로 넘긴다(WP-2882). dropParentTitle 은 껍데기만 그려 본문이 다시 그려지지 않는다.
  const { id, title, depth, canEdit, onOpen } = props
  // role: 'listitem' — dnd-kit 기본값(role="button")을 쓰면 행 안에 실제 button 3개(열기/자식추가/메뉴)가
  // 중첩되어 무효한 interactive-in-interactive 구조가 되고, accname 계산 시 세 버튼 이름이 하나로
  // 뒤섞여 낭독된다(#801). listitem 도 상호작용 역할이 아니고 콘텐츠 기반 이름 계산을 하지 않아 자손 버튼과 충돌하지 않으며,
  // tabIndex/키보드 리스너는 그대로 유지해 키보드 드래그(Space+화살표)는 그대로 동작한다.
  // group 이 아닌 listitem 인 까닭: 단계를 알리는 aria-level 을 받는 역할이어야 한다(WP-2601, 부모 list 는 WikiSidebar).
  // active: DndContext 에 진행 중인 드래그(어느 행이든) — useSortable 이 이미 구독하는 값이라 따로 useDndContext 를 부르지 않는다.
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging, active } = useSortableItem({
    id,
    // 순서뿐 아니라 하위로 넣기·옮기기도 되므로 「드래그 가능한 페이지」로 읽힌다(WP-1549).
    attributes: { role: 'listitem', roleDescription: DRAGGABLE_PAGE_ROLE_DESCRIPTION },
    disabled: !canEdit,
  })
  // 행 루트를 드래그 노드이자 활성화 노드로 지정 — 지정하지 않으면 KeyboardSensor 가 안쪽 단추(펼치기·제목·＋·⋯)에서
  // 올라온 키 입력까지 받아 드래그를 시작한다(IssueListRow 선례, #881).
  const rootRef = useCallback(
    (el: HTMLDivElement | null) => {
      setNodeRef(el)
      setActivatorNodeRef(el)
    },
    [setNodeRef, setActivatorNodeRef],
  )
  // 행 자신에 초점이 있을 때 Enter → 페이지 열기(클릭과 같은 onOpen). dnd-kit 의 onKeyDown 을 덮지 않고 먼저 호출한 뒤 합성한다.
  // 안쪽 단추의 Enter(target≠행)·수식키 조합·키 반복·드래그 중(Enter 는 놓기 — 다른 행을 끄는 중 포함)에는 열지 않는다(WP-1779).
  const handleRowKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    listeners?.onKeyDown?.(e)
    if (
      e.target === e.currentTarget &&
      // e.code 로 판정 — dnd-kit keyboardCodes(놓기 Enter)가 e.code 로 맞추므로 같은 기준이다(NumpadEnter 는 둘 다 무시).
      e.code === 'Enter' &&
      !e.repeat &&
      !e.ctrlKey && !e.metaKey && !e.shiftKey && !e.altKey &&
      !e.defaultPrevented &&
      active == null
    ) {
      e.preventDefault()
      onOpen(id)
    }
  }
  const style = { transform: CSS.Translate.toString(transform), transition }
  return (
    <div
      ref={rootRef}
      style={style}
      // 편집 권한이 없으면(드래그 불가) dnd-kit 속성·리스너를 펼치지 않는다 — disabled 면 aria-disabled="true" 가 붙어 행과 그 안의
      // 열기·접기 버튼까지 스크린리더에 「사용 불가」로 읽혔다(WP-713). 행 역할(listitem)만 남긴다.
      {...(canEdit ? { ...attributes, ...listeners, onKeyDown: handleRowKeyDown } : { role: 'listitem' })}
      // 화면 들여쓰기 단계(1부터) — 스크린리더가 「수준 N」으로 읽어 트리 깊이를 알린다(WP-2601).
      aria-level={depth + 1}
      aria-label={title || '제목 없음'}
      data-testid={`wiki-tree-row-${id}`}
      // 끄는 동안의 흐림은 본문(첫 자식)에만 준다 — 행 전체에 주면 놓일 부모 안내까지 흐려진다. z-10 은 자리를 비키는 이웃 행이 안내를 덮지 않게 한다.
      className={cn('group relative flex items-center', isDragging && 'z-10 *:first:opacity-50')}
    >
      {/* 본문은 memo — 접기·펼치기로 dnd-kit 문맥이 바뀌어 이 껍데기가 다시 그려져도 props 가 같으면 건너뛴다(WP-2882). style·listeners 는 본문에 넘기지 않는다. */}
      <WikiTreeRowBody {...props} />
      {/* 놓일 부모 안내(WP-3534 리뷰 후속) — 들여쓰기 상한에 닿으면 단계가 보이지 않아 제목으로 알린다. 눈으로 보는 보조라 숨긴다 — 스크린리더에는 dnd-kit 안내(live region)가 자리를 옮길 때 부모를 읽어 준다. */}
      {dropParentTitle != null && (
        <div
          // 행은 포인터를 따라 좌우로도 움직인다 — 그만큼 되돌려 안내가 사이드바 밖으로 잘려 나가지 않게 한다.
          style={{ transform: `translateX(${-(transform?.x ?? 0)}px)` }}
          aria-hidden="true"
          data-testid="wiki-tree-drop-parent"
          className="pointer-events-none absolute top-full left-2 flex max-w-[calc(100%-0.5rem)] rounded-md border bg-popover px-2 py-1 text-xs whitespace-nowrap text-popover-foreground shadow-md"
        >
          <span className="truncate">「{dropParentTitle}</span>
          <span className="shrink-0">」 하위로</span>
        </div>
      )}
    </div>
  )
}

/**
 * 행 본문(WP-2882) — 토글·제목·배지·＋·⋯ 메뉴. 껍데기(WikiTreeRow)가 dnd-kit 문맥(useSortable) 변화로 매 클릭 다시 그려져도
 * props(원시값·안정 콜백)가 같으면 memo 로 건너뛰어, 300행 트리에서 접기·펼치기 때 바뀐 행만 본문을 다시 그린다.
 * 껍데기 값(style·listeners·transform)은 일부러 받지 않는다 — 매 렌더 새 객체라 memo 가 무력해진다.
 */
const WikiTreeRowBody = memo(function WikiTreeRowBody({
  id,
  title,
  aiAttributed,
  htmlDocument = false,
  shareMark,
  depth,
  hasChildren,
  collapsed,
  selected,
  onToggle,
  onOpen,
  onAddChild,
  onRequestDelete,
  onRequestMove,
  onImportHtmlChild,
  canEdit,
}: WikiTreeRowProps) {
  const label = title || '제목 없음'
  // WP-1462 선택된(mount 되거나 막 선택된) 행을 트리 스크롤 영역 안으로 드러낸다 — 새로 연 페이지 행이 목록 밖에 남지 않게.
  // selected 에만 걸어 목록 재조회·끌기·접기에는 다시 굴리지 않는다.
  const innerRef = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const row = innerRef.current
    const scroller = selected ? row?.closest<HTMLElement>('[data-tree-scroller]') : null
    if (!row || !scroller) return
    // 드러냈으면 true — 숨어 있어 잴 크기가 없으면 아무것도 하지 않는다.
    const reveal = () => {
      if (row.getClientRects().length === 0) return false
      revealInScrollY(scroller, row)
      return true
    }
    if (reveal()) return
    // 노트 메뉴가 숨은(display:none) 동안 선택되면 잴 크기가 없다 — 메뉴가 열려 크기가 생길 때 한 번만 드러낸다(WP-3398).
    // 메뉴 상태 문맥을 구독하지 않아 여닫을 때 행이 다시 그려지지 않고, 숨긴 동안 선택이 그대로면 스크롤 위치도 그대로다
    // (다른 페이지에 갔다 돌아온 것은 보이는 메뉴에서처럼 새 선택으로 보고 드러낸다).
    const observer = new ResizeObserver(() => {
      if (reveal()) observer.disconnect()
    })
    observer.observe(row)
    return () => observer.disconnect()
  }, [selected])
  const coarse = useIsCoarsePointer()
  // 삭제는 메뉴/시트가 닫힌 뒤 다이얼로그를 연다 — 닫히는 오버레이의 포커스 복귀·pointer-events 정리와 겹치지 않게.
  const requestDelete = () => setTimeout(() => onRequestDelete(id), 0)
  const requestMove = () => setTimeout(() => onRequestMove(id), 0)
  // 즐겨찾기(WP-1765) — 메뉴 항목 문구가 지금 상태를 따른다(「즐겨찾기」/「즐겨찾기 빼기」).
  const starred = useIsWikiPageStarred(id)
  const { toggle: toggleStar } = useToggleWikiStar()
  const starLabel = starred ? '즐겨찾기 빼기' : '즐겨찾기'
  return (
    <div ref={innerRef} className="flex w-full items-center" style={{ paddingLeft: wikiTreeIndentPx(depth) }}>
      {/* 본문이 다시 그려질 때만 알린다(memo 로 건너뛰면 알리지 않는다) — 다시 그리기 범위 테스트가 센다, 테스트 빌드에만 있다(WP-2882). */}
      {RENDER_PROBE_ENABLED && <RenderProbe id={`wiki-tree-row-body-${id}`} />}
      {hasChildren ? (
        <button
          type="button"
          // 행마다 반복되는 버튼들 — 이름에 페이지 제목을 넣어 어느 페이지의 버튼인지 알 수 있게 한다(WP-923).
          aria-label={`${label} ${collapsed ? '펼치기' : '접기'}`}
          aria-expanded={!collapsed}
          onClick={(e) => {
            e.stopPropagation()
            onToggle(id)
          }}
          // 클릭·터치 타깃 최소 32px(size-8) 확보를 위해 펼치기/접기 단추와 빈 자리(placeholder)를 맞춘다(WP-3096).
          className="flex size-8 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-accent"
        >
          {collapsed ? <ChevronRight className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
        </button>
      ) : (
        <span className="size-8 shrink-0" />
      )}
      <button
        type="button"
        onClick={() => onOpen(id)}
        // 「더 보기」 뒤 포커스를 새로 보인 첫 자식으로 옮길 때 찾는 표식(WP-2526 리뷰 후속).
        data-testid={`wiki-tree-open-${id}`}
        data-open-page={id}
        aria-current={selected ? 'page' : undefined}
        className={cn(
          // 행 최소 높이를 32px 이상(min-h-8 py-1.5)으로 맞춰 세로 클릭 타깃을 확보한다(WP-3096).
          // overflow-hidden: 제목 최소 폭 때문에 넘친 표시가 옆 ⋯ 단추를 덮지 않고 단추 안에서 잘리게 한다(WP-3534).
          // @container: 아래 문서 아이콘이 이 단추의 폭으로 숨을지 정한다.
          '@container flex min-h-8 min-w-0 flex-1 items-center gap-1 overflow-hidden rounded px-2 py-1.5 text-left text-sm hover:bg-accent',
          selected && SELECTED_ROW_CLASS,
        )}
      >
        {/* 공유 표시까지 있는 좁은 행(아이콘 18 + 제목 40 + 공유 18 = 76px 미만)에서는 장식인 문서 아이콘이 자리를 내준다(WP-3534 리뷰 후속). */}
        {htmlDocument && (
          <FileCode
            className={cn('size-3.5 shrink-0 text-muted-foreground', shareMark && '@max-[4.75rem]:hidden')}
            aria-hidden="true"
          />
        )}
        {/* WP-1440 — 깊은 단계에서 잘린 제목을 마우스로 확인. 버튼 이름과 같은 문자열이라 접근 이름은 바뀌지 않는다. */}
        {/* WP-3534 — 뒤에 붙는 표시(HTML·AI·공유)가 자리를 다 가져가 제목이 사라지지 않게, 최소 40px(더 짧은 제목은 글자 폭)을 지킨다. */}
        {/* 기준 폭 w-10 에서 글자 폭(max-w-max)까지만 늘린다 — min-w-10 은 짧은 제목의 칸까지 늘려 표시와 벌어진다. */}
        {/* overflow-clip 이라야 자동 최소 폭이 min(글자 폭, 40px)이 된다 — hidden(truncate)이면 0 이 되어 제목이 다시 사라진다. */}
        <span className="w-10 max-w-max grow overflow-clip text-ellipsis whitespace-nowrap" title={label}>
          {label}
        </span>
        {/* 공유 표시는 HTML·AI 표시보다 앞 — 넘친 표시는 뒤에서부터 잘리는데, 링크로 공유 중인지는 늘 보여야 한다(WP-3534 리뷰 후속). */}
        {shareMark && <ShareMarkIcon id={id} mark={shareMark} />}
        {htmlDocument && <WikiHtmlBadge testId={`wiki-tree-html-badge-${id}`} />}
        {aiAttributed && (
          <AiSignalBadge
            variant="info"
            reason="AI가 생성한 콘텐츠를 포함합니다"
            data-testid={`wiki-tree-ai-badge-${id}`}
            className="shrink-0"
          >
            AI
          </AiSignalBadge>
        )}
      </button>
      {!canEdit ? null : coarse ? (
        // 터치: 제목 옆 제자리(absolute 아님)에 ⋯ 하나 — 제목을 덮지 않는다(WP-237).
        // 행의 DnD 리스너로 이벤트가 새지 않게 isolateEvents 로 버블링을 끊는다.
        <TouchRowActionsMenu
          title={label}
          ariaLabel={`${label} 페이지 메뉴`}
          testId={`wiki-tree-more-${id}`}
          sheetTestId="wiki-tree-action-sheet"
          isolateEvents
          actions={[
            { key: 'wiki-add-child', label: '하위 페이지 추가', icon: <Plus />, onSelect: () => onAddChild(id) },
            ...(onImportHtmlChild
              ? [{ key: 'wiki-import-html-child', label: 'HTML 파일로 하위 노트', icon: <FileCode />, onSelect: () => onImportHtmlChild(id) }]
              : []),
            { key: 'wiki-move', label: '이동…', icon: <CornerDownRight />, onSelect: requestMove },
            { key: 'wiki-star', label: starLabel, icon: <Star />, onSelect: () => toggleStar(id, !starred) },
            { key: 'wiki-delete', label: '삭제', icon: <Trash2 />, destructive: true, onSelect: requestDelete },
          ]}
        />
      ) : (
        <div className="absolute right-1 flex items-center gap-0.5 opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100">
          <button
            type="button"
            aria-label={`${label} 하위 페이지 추가`}
            onClick={(e) => {
              e.stopPropagation()
              onAddChild(id)
            }}
            // 호버 액션 단추도 32px(size-8)·rounded-md 로 통일한다(WP-3096).
            className="flex size-8 items-center justify-center rounded-md bg-background text-muted-foreground hover:bg-accent hover:text-foreground"
          >
            <Plus className="h-3.5 w-3.5" />
          </button>
          <DropdownMenu>
            <DropdownMenuTrigger
              aria-label={`${label} 페이지 메뉴`}
              // 삭제 확인창을 취소하면 사이드바가 이 단추로 포커스를 돌려준다(WP-3156).
              data-row-menu={id}
              onClick={(e) => e.stopPropagation()}
              className="flex size-8 items-center justify-center rounded-md bg-background text-muted-foreground hover:bg-accent hover:text-foreground"
            >
              <MoreHorizontal className="h-3.5 w-3.5" />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" onClick={(e) => e.stopPropagation()}>
              <DropdownMenuItem onSelect={requestMove}>
                <CornerDownRight />
                이동…
              </DropdownMenuItem>
              {onImportHtmlChild && (
                <DropdownMenuItem data-testid={`wiki-tree-import-html-${id}`} onSelect={() => onImportHtmlChild(id)}>
                  <FileCode />
                  HTML 파일로 하위 노트
                </DropdownMenuItem>
              )}
              {/* 「즐겨찾기」는 기존 항목 순서를 건드리지 않고 「이동…」·HTML 항목 뒤, 삭제 구분선 앞에 둔다(WP-1765). */}
              <DropdownMenuItem data-testid={`wiki-tree-star-${id}`} onSelect={() => toggleStar(id, !starred)}>
                <Star />
                {starLabel}
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem variant="destructive" onSelect={requestDelete}>
                <Trash2 />
                삭제
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      )}
    </div>
  )
})

/** 트리 공유 표시의 읽는 이름·툴팁 — 표시 종류마다 하나. */
const SHARE_MARK_LABEL: Record<TreeShareMark, string> = {
  own: '링크로 공유 중',
  inherited: '상위 페이지 공유에 포함됨',
  expired: '링크 공유 만료됨',
}

/** 트리 행 공유 표시 아이콘 — 자기 공유는 진하게, 상위 공유 포함은 흐리게, 만료된 자기 공유는 링크가 열리지 않으므로 끊긴 링크를 흐리게(WP-1086). */
function ShareMarkIcon({ id, mark }: { id: number; mark: TreeShareMark }) {
  const Icon = mark === 'expired' ? Link2Off : Link2
  return (
    <Icon
      role="img"
      aria-label={SHARE_MARK_LABEL[mark]}
      data-testid={`wiki-tree-shared-${id}`}
      data-mark={mark}
      className={cn('size-3.5 shrink-0', mark === 'own' ? 'text-primary' : 'text-muted-foreground/60')}
    >
      <title>{SHARE_MARK_LABEL[mark]}</title>
    </Icon>
  )
}
