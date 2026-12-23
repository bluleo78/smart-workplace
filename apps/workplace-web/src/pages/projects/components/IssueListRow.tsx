// 이슈 목록 테이블 행 — 평면/그룹 목록(IssueListView)과 사이클 구간 목록(IssueCycleGroupedList, #878)이 공유한다.
// 행 전체 클릭으로 상세 이동(#234), 체크박스로 다중 선택(#606).

import { useDraggable } from '@dnd-kit/core';
import { createContext, memo, type MouseEvent, type PointerEvent, useCallback, useContext } from 'react';
import { Link, useNavigate } from 'react-router-dom';

import { useIssueIntentPrefetch } from '@/hooks/queries/useIssueIntentPrefetch';
import { useIsMobile } from '@/hooks/useIsMobile';
import { useLongPressCapture } from '@/hooks/useLongPressCapture';
import { formatIssueKey } from '@/lib/issueKey';

import { IssueLabelMeta } from '../../../components/issue/IssueLabelMeta';
import { ChildProgress } from '../../../components/issues/ChildProgress';
import { IssueStatusIcon } from '../../../components/issues/IssueStatusIcon';
import { ParentChip } from '../../../components/issues/ParentChip';
import { IssueTypeBadge } from '../../../components/issueTypes/IssueTypeBadge';
import type { CycleSectionRef, IssueDragData } from '../../../lib/epicDnd';
import { CLOSED_TITLE_HOVER_DECORATION, issueClosedTitleClass } from '../../../lib/issueClosedTitle';
import { isDirectEpicParent } from '../../../lib/issueGrouping';
import { MULTI_SELECTED_ROW_CLASS } from '../../../lib/selectionStyles';
import { cn } from '../../../lib/utils';
import type { IssueResponse } from '../../../types/issue';
import { type OpenRowMenu, openRowMenuAtPointer } from '../hooks/useIssueRowActions';
import { type ColumnDefs, type IssueListColumnDef } from './issueListColumnDefs';
import { entryPosition } from './issueListWindow';
import { IssueRowMobileCell } from './IssueRowMobileCell';
import { RowMenuButton } from './RowMenuButton';

// 모바일 목록 컬럼 수 — 모바일 행은 한 칸 블록(IssueRowMobileCell)이라 선택 열과 무관하게 고정이다.
// 데스크톱 열 수는 보이는 선택 열에서 계산한다(issueListColumnCount, WP-270).
export const ISSUE_LIST_COLUMN_COUNT_MOBILE = 6;

// 행 단위 선택 여부 — 제목 링크만 구독한다. 셀 묶음(IssueRowCells)이 selected 를 props 로 받으면 전체선택 때 모든 행의 셀이 다시 그려진다(WP-2072).
const RowSelectedContext = createContext(false);

// 행 누름(pointerdown) 핸들러 모양 — dnd-kit 리스너·길게 누르기(useLongPressCapture)·미리 받기를 한 핸들러로 잇기 위한 타입(WP-2816).
type PointerDownHandler = ((e: PointerEvent<HTMLTableRowElement>) => void) | undefined;

// 리스트 행 — 평탄/그룹 렌더가 공유 (DRY). 행 전체 클릭 → 상세(#234).
// #606: 체크박스 컬럼 추가 — 클릭 시 stopPropagation 으로 행 네비게이션과 분리.
// React.memo — 콜백을 useCallback으로 안정화한 것과 짝을 이뤄, 선택 상태가 바뀐 행만 리렌더(#716).
export const IssueRow = memo(function IssueRow({
  issue: it,
  projectKey,
  selected,
  onToggleSelect,
  canDrag = false,
  dragScope,
  cycleSection,
  onLongPress,
  onOpenMenu,
  menuOpen = false,
  selectionMode = false,
  hideEpic = false,
  columns,
  selectable = true,
  entryIndex,
  treeChild = false,
}: {
  issue: IssueResponse;
  projectKey: string;
  selected: boolean;
  onToggleSelect: (number: number) => void;
  /** 프로젝트 멤버만 행을 에픽 패널로 끌 수 있다(비멤버·미지정이면 평범한 행). */
  canDrag?: boolean;
  /** 드래그 id 구분자 — 같은 이슈가 여러 곳(사이클 구간 M:N)에 동시에 렌더될 때 id 가 겹치지 않게 한다. */
  dragScope?: string;
  /** 사이클 그룹 목록의 행이면 속한 구간 — 다른 사이클 구간으로 끌어 사이클을 옮길 때 출발지(#881). */
  cycleSection?: CycleSectionRef;
  /** 모바일 길게 누르기(우클릭 포함) — 액션 시트를 연다. 없으면 길게 누르기 비활성. */
  onLongPress?: (issue: IssueResponse) => void;
  /** 「⋯」·우클릭 메뉴(WP-273) — 목록이 소유한 메뉴를 연다. 없으면 ⋯ 를 그리지 않는다. */
  onOpenMenu?: OpenRowMenu;
  /** 이 행의 데스크톱 메뉴가 열려 있음 — 행 강조 + ⋯ 를 계속 보인다. */
  menuOpen?: boolean;
  /** 선택 모드(1건 이상 선택됨) — 모바일에서 탭이 이동 대신 선택 토글이 된다. */
  selectionMode?: boolean;
  /** 특정 에픽 필터·에픽 그룹 안 — 에픽 표시(모바일 ◆ 메타·데스크톱 칩) 생략. */
  hideEpic?: boolean;
  /**
   * 데스크톱 선택 열 정의(WP-270) — 목록이 useColumnDefs 로 한 번 만들고 ID 왼쪽 / 제목 뒤로 미리 나눠 넘긴다
   * (메모된 값이라 memo 행이 매번 다시 그려지지 않고, 행마다 열을 다시 거르지 않는다).
   */
  columns: ColumnDefs;
  /** 일괄 선택 체크박스를 둘지 — 「모든 이슈」(여러 프로젝트, WP-2316)는 끈다(일괄 작업이 프로젝트 단위라). 칸은 비워 열 정렬을 지킨다. */
  selectable?: boolean;
  /** 창 렌더링 중 이 행의 항목 배열 인덱스(0부터) — data-index·aria-rowindex 를 단다(entryPosition, WP-2241·WP-3302). 창을 쓰지 않으면 없다. */
  entryIndex?: number;
  /** 트리 하위 행(WP-2652) — 상위 아래 들여써 묶인 하위 태스크. └ 안내선을 그리고 상위가 바로 위에 있으니 부모 칩은 숨긴다. */
  treeChild?: boolean;
}) {
  const navigate = useNavigate();
  // 링크·키 글자는 이슈의 프로젝트 키를 쓴다(WP-2316) — 프로젝트 화면에서는 projectKey 와 같은 값이라 달라지지 않고, 여러 프로젝트 목록에서는 각 행이 자기 프로젝트로 간다.
  const rowProjectKey = it.projectKey ?? projectKey;
  const to = `/projects/${rowProjectKey}/issues/${it.number}`;
  // 행에 그릴 소속 칩 — 에픽 그룹·에픽 필터 안에선 에픽이 중복이라 숨긴다(상위 이슈는 그대로).
  // 트리 하위 행은 상위가 바로 위 행이라 부모 칩이 중복이어서 숨긴다(WP-2652).
  const shownParent = it.parent && !treeChild && !(hideEpic && isDirectEpicParent(it)) ? it.parent : null;
  const isMobile = useIsMobile();
  // 모바일: 체크박스 대신 길게 누르기 → 액션 시트, 선택 모드에선 탭=선택 토글(이동 없음).
  // onLongPress 는 모바일에서만 호출처(useIssueRowActions)가 넘기고, selectionMode 도 모바일에서만 켜진다.
  // 액션이 없어도(비멤버) 모바일에선 길게 눌렀다 뗀 click 을 삼킨다 — 상세로 넘어가지 않게(WP-217).
  const press = useLongPressCapture({
    onLongPress: onLongPress ? () => onLongPress(it) : undefined,
    onTap: selectionMode ? () => onToggleSelect(it.number) : undefined,
    suppressLongClick: isMobile,
  });

  // 행 전체가 드래그 소스 — 에픽 패널로 끌어 놓아 에픽을 바꾼다. 활성화 노드=행 자신(지정하지 않으면
  // KeyboardSensor 가 제목 링크 등 자손의 키 입력까지 받아 드래그를 시작한다, #881).
  // dnd-kit 은 id 로 노드를 등록하므로 한 이슈가 여러 구간에 보이면 dragScope 로 id 를 구분해야 엉뚱한 행이 잡히지 않는다.
  const { setNodeRef, setActivatorNodeRef, attributes, listeners, isDragging } = useDraggable({
    id: dragScope ? `issue-row-${dragScope}-${it.id}` : `issue-row-${it.id}`,
    data: { issue: it, source: 'row', cycleSection } satisfies IssueDragData,
    // 모바일은 드래그 대신 길게 누르기 액션을 쓴다.
    disabled: !canDrag || isMobile,
    // dnd-kit 기본 role=button 은 표 의미를 깨뜨린다 — 행 역할 유지.
    attributes: { role: 'row' },
  });
  const ref = useCallback(
    (el: HTMLTableRowElement | null) => {
      setNodeRef(el);
      setActivatorNodeRef(el);
    },
    [setNodeRef, setActivatorNodeRef],
  );
  // 비활성이면 dnd-kit 의 role·tabIndex·리스너를 붙이지 않는다(평범한 행).
  const dragProps = canDrag && !isMobile
    ? { ...attributes, ...listeners, 'aria-roledescription': '드래그 가능한 이슈' }
    : {};
  // 데스크톱 우클릭 — 브라우저 메뉴 대신 행 메뉴. 모바일은 useLongPressCapture 의 onContextMenu(길게 터치)를 그대로 쓴다.
  const desktopContextMenu = !isMobile && onOpenMenu
    ? (e: MouseEvent<HTMLTableRowElement>) => openRowMenuAtPointer(e, it, onOpenMenu)
    : undefined;

  // 행에 손이 닿는 시점(호버로 잠깐 머묾·포커스·누름)에 이슈 상세·워크플로우를 먼저 받는다(WP-2816) — 클릭 뒤 직렬로 받던 구간을 줄인다.
  // 호버는 지연 뒤에만 받아 긴 목록을 쓸어 지날 때 행마다 요청이 나가지 않는다. 이미 받았거나 진행 중이면 건너뛰므로 세 이벤트가 겹쳐도 요청은 한 번이다.
  const intent = useIssueIntentPrefetch({ projectKey: rowProjectKey, number: it.number, issueId: it.id });
  // 누름 핸들러 — 드래그(dnd-kit)·길게 누르기(press)가 이미 쓰는 onPointerDown 은 예전처럼 하나만 이긴다(press 우선).
  // 기존 핸들러를 먼저 부르고 미리 받기는 그 뒤에 한다 — 드래그·길게 누르기가 미리 받기에 기대지 않게(미리 받기가 던져도 그 둘은 이미 시작됐다).
  const basePointerDown = (press as { onPointerDown?: PointerDownHandler }).onPointerDown ?? (dragProps as { onPointerDown?: PointerDownHandler }).onPointerDown;
  // 선택 모드의 탭은 선택을 토글할 뿐 이슈를 열지 않으므로 미리 받지 않는다.
  const onPointerDown = (e: PointerEvent<HTMLTableRowElement>) => {
    basePointerDown?.(e);
    if (!selectionMode) intent.onPointerDown(e);
  };
  // 벗어남 핸들러 — 길게 누르기(press)가 이미 onPointerLeave 로 타이머를 취소한다. 그것을 덮어쓰지 않고 먼저 부른 뒤 호버 대기를 취소한다.
  const basePointerLeave = (press as { onPointerLeave?: (e: PointerEvent<HTMLTableRowElement>) => void }).onPointerLeave;
  const onPointerLeave = (e: PointerEvent<HTMLTableRowElement>) => {
    basePointerLeave?.(e);
    intent.onPointerLeave();
  };

  return (
    <tr
      ref={ref}
      {...dragProps}
      {...press}
      {...(desktopContextMenu && { onContextMenu: desktopContextMenu })}
      onPointerEnter={intent.onPointerEnter}
      onPointerLeave={onPointerLeave}
      onFocus={intent.onFocus}
      onPointerDown={onPointerDown}
      onClick={() => navigate(to)}
      // 메뉴를 연 행이 리마운트돼도 메뉴 훅이 같은 이슈 키의 새 행으로 초점을 돌려주게 한다(WP-2844).
      data-menu-origin={formatIssueKey(rowProjectKey, it.number)}
      className={cn(
        'group row-divider hover:bg-accent cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring',
        menuOpen && 'bg-accent',
        isDragging && 'opacity-40',
        isMobile && 'select-none [-webkit-touch-callout:none]',
        // 체크로 고른 행 — 모바일 선택 모드와 데스크톱 체크박스 선택이 같은 다중 선택 배경을 쓴다(WP-919). menuOpen 의 bg-accent 보다 뒤에 둬 이긴다.
        selected && MULTI_SELECTED_ROW_CLASS,
      )}
      aria-selected={isMobile && selectionMode ? selected : undefined}
      {...entryPosition(entryIndex)}
      data-testid={`issue-row-${it.number}`}
      data-tree-child={treeChild ? 'true' : undefined}
    >
      {isMobile ? (
        <IssueRowMobileCell
          issue={it}
          projectKey={rowProjectKey}
          to={to}
          selected={selected}
          menuOpen={menuOpen}
          hideEpic={hideEpic}
          treeChild={treeChild}
          colSpan={ISSUE_LIST_COLUMN_COUNT_MOBILE}
          onOpenMenu={selectionMode ? undefined : onOpenMenu}
        />
      ) : (
        <>
          <td className="py-2" onClick={(e) => e.stopPropagation()}>
            {selectable && (
              <input
                type="checkbox"
                checked={selected}
                onChange={() => onToggleSelect(it.number)}
                // 체크박스에서 시작한 포인터가 행 드래그로 이어지지 않게 한다.
                onPointerDown={(e) => e.stopPropagation()}
                aria-label={`${it.title} 선택`}
                data-testid={`select-issue-${it.number}`}
                className="h-4 w-4"
              />
            )}
          </td>
          <RowSelectedContext value={selected}>
            <IssueRowCells
              issue={it}
              to={to}
              projectKey={rowProjectKey}
              columns={columns}
              menuOpen={menuOpen}
              onOpenMenu={onOpenMenu}
              shownParent={shownParent}
              treeChild={treeChild}
            />
          </RowSelectedContext>
        </>
      )}
    </tr>
  );
});

// 선택이 바뀌어도 셀 묶음이 다시 그려지지 않게 selected 를 받지 않는다 — 300건 전체선택 INP(WP-2072).
// 체크박스 td 다음 칸들(상태·열·ID·제목·⋯)을 그린다.
const IssueRowCells = memo(function IssueRowCells({
  issue: it,
  to,
  projectKey,
  columns,
  menuOpen,
  onOpenMenu,
  shownParent,
  treeChild,
}: {
  issue: IssueResponse;
  to: string;
  projectKey: string;
  columns: ColumnDefs;
  menuOpen: boolean;
  onOpenMenu?: OpenRowMenu;
  shownParent: IssueResponse['parent'] | null;
  treeChild: boolean;
}) {
  // 키 칸 글자와 말줄임 툴팁(title)이 같은 값을 쓰게 한 번만 만든다(WP-2776).
  const issueKey = `${projectKey}-${it.number}`;
  return (
    <>
      <td className="py-2">
        <IssueStatusIcon status={it.status} name={it.statusName} color={it.statusColor} />
      </td>
      {/* ID 왼쪽 선택 열(우선순위) — 열 정의(issueListColumnDefs)가 정한다. */}
      {columns.left.map((c) => renderCell(c, it, projectKey))}
      {/* 칸 폭(7rem)은 table-fixed 가 지킨다 — 긴 키(10자)·큰 번호면 키 글자를 말줄임해 제목 칸을 덮지 않는다(WP-1143). */}
      <td className="font-mono text-muted-foreground text-xs">
        <span className="flex min-w-0 items-center gap-1.5">
          {/* 트리 하위 행 안내선(WP-2652) — shrink-0 로 두고 키 글자(truncate)가 먼저 줄어 7rem 칸을 넘치지 않게 한다. */}
          {treeChild && (
            <span aria-hidden="true" className="ml-1 shrink-0 text-muted-foreground" data-testid={`issue-row-${it.number}-tree-guide`}>
              └
            </span>
          )}
          {it.type && <IssueTypeBadge type={it.type} size="sm" iconOnly />}
          <span className="min-w-0 truncate" title={issueKey} data-testid={`issue-row-${it.number}-key`}>{issueKey}</span>
        </span>
      </td>
      {/* pr-2 — 말줄임된 제목이 다음 칸(담당자 아바타 등)에 붙지 않게 간격을 둔다.
          칸 폭은 표(table-fixed)가 남은 폭으로 정한다 — 폭을 주지 않은 제목 칸이 나머지를 가져간다(WP-1143, 이전엔 자동 레이아웃용 w-full max-w-0). */}
      <td className="pr-2" data-testid={`issue-row-${it.number}-title-cell`}>
        {/* @container — 레이블 노출을 뷰포트가 아니라 제목 칸 폭으로 정한다(에픽 패널을 열고 닫으면 같은 창에서도 칸 폭이 바뀐다, WP-505). */}
        <div className="@container">
          <div className="flex min-w-0 items-center gap-1.5 font-medium">
            <IssueRowTitleLink issue={it} to={to} menuOpen={menuOpen} />
            {/* 오른쪽 메타 묶음 — 레이블(최대 2 + N)·소속 칩을 제목과 한 줄에 둔다(WP-505, 아래 줄에 두면 행이 2줄).
                레이블은 제목 칸 ≥40rem 일 때만 보이고, 그때 묶음은 줄지 않고 제목만 말줄임한다(함께 줄면 「A…」).
                40rem = 6rem 레이블 둘 + N · 12rem 소속 칩 · 8rem 제목 하한 · 하위 배지가 넘치지 않는 폭. */}
            {(shownParent || it.labels.length > 0) && (
              <div
                className={cn(
                  'flex min-w-0 shrink items-center gap-1.5 @min-[40rem]:shrink-0',
                  // 소속 칩이 없으면 레이블이 보일 때만 오른쪽으로 민다 — 숨겨진 레이블의 빈 묶음이 하위 진행률 배지를 끝으로 밀지 않게.
                  shownParent ? 'ml-auto' : '@min-[40rem]:ml-auto',
                  // 좁은 제목 칸의 소속 칩(WP-943) — 줄어든 칩은 몇 글자 조각으로만 보여 정보 없이 제목 폭만 먹었다.
                  // 20rem 미만: 칩은 유형 아이콘만(부모 제목은 툴팁·sr-only), 묶음은 줄지 않는다(줄면 칩이 따라 줄어 아이콘마저 잘린다).
                  // 14rem 미만: 묶음째 숨긴다(레이블은 이미 숨음) — 제목 하한 8rem + 아이콘 + 하위 배지(└ 12/34)가 칸을 넘친다.
                  //   같은 14rem 을 제목 하한 해제(IssueRowTitleLink 의 Link)·스크린리더용 소속 글자(아래 span)도 쓴다 — 함께 바꾼다.
                  shownParent && '@max-[20rem]:shrink-0 @max-[14rem]:hidden',
                )}
              >
                <IssueLabelMeta labels={it.labels} testId={`issue-row-${it.number}-labels`} />
                {shownParent && (
                  <ParentChip
                    projectKey={projectKey}
                    parent={shownParent}
                    issueNumber={it.number}
                    titleClassName="@max-[20rem]:sr-only"
                  />
                )}
              </div>
            )}
            {/* 칩을 숨긴 폭에서도 스크린리더에는 소속을 알린다. */}
            {shownParent && (
              <span className="sr-only @min-[14rem]:hidden">
                소속 {projectKey}-{shownParent.number} {shownParent.title}
              </span>
            )}
            {/* 하위를 가진 이슈엔 진행률(└ done/total)을 표시한다. 하위 태스크는 기본으로 행에 보이고(WP-2346),
                「하위 태스크 표시」를 끈 목록에서는 이 배지가 하위 존재를 알린다. 에픽은 자식이 행으로 노출되므로 롤업 진행률로 읽힌다.
                childCount 는 유형과 무관하게 활성 자식 전체를 세므로(보드 카드와 동일 기준) 둘 다 표시된다. */}
            <ChildProgress
              done={it.childDoneCount}
              total={it.childCount}
              testId={`issue-row-${it.number}-child-progress`}
            />
          </div>
        </div>
      </td>
      {/* 제목 뒤 선택 열(담당자·마감·완료일 등) — 열 정의(issueListColumnDefs)가 정한다. 칸 폭은 헤더가 정한다. */}
      {columns.right.map((c) => renderCell(c, it, projectKey))}
      {/* ⋯ 메뉴(WP-273 시안 A) — 호버·포커스 때만 보인다. 행 클릭(이동)·드래그로 새지 않게 버튼이 이벤트를 막는다. */}
      <td className="w-8 pr-1">
        {onOpenMenu && <RowMenuButton issue={it} onOpenMenu={onOpenMenu} open={menuOpen} testId={`issue-row-${it.number}-menu`} />}
      </td>
    </>
  );
});

// 선택 강조가 필요한 제목만 context 로 구독한다(WP-2072).
function IssueRowTitleLink({ issue: it, to, menuOpen }: { issue: IssueResponse; to: string; menuOpen: boolean }) {
  const selected = useContext(RowSelectedContext);
  // 제목 = 실제 링크(키보드 포커스·스크린리더 접근점). 행 onClick 은 마우스 편의용.
  // stopPropagation 으로 링크 클릭이 행 onClick 까지 버블해 history 가 이중 push 되는 것을 막는다.
  return (
    <Link
      to={to}
      // 상세를 닫고 돌아온 목록이 이 링크를 찾아 초점을 준다(WP-3253).
      data-row-title=""
      onClick={(e) => e.stopPropagation()}
      // WP-2775 — truncate 로 잘린 제목의 뒷부분을 호버(title)로 읽게 한다. 접근 이름은 링크 텍스트라 스크린리더 중복 낭독은 없다.
      title={it.title}
      // min-w-[8rem] — 칩·레이블이 제목을 밀어내지 않게(WP-194). 칩을 숨기는 14rem 미만 칸에선 하한을 풀어 하위 배지가 칸 밖으로 넘치지 않게 한다(WP-943).
      className={cn(
        'min-w-[8rem] truncate rounded hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring @max-[14rem]:min-w-0',
        issueClosedTitleClass(it.status),
        // 메뉴 배경(accent)·다중 선택 배경(primary/10) 위에서는 종료 제목도 전경색으로 읽히게 한다.
        (menuOpen || selected) && 'text-foreground',
        // 제목 링크에 밑줄이 생겨도 취소 삭선이 덮이지 않도록 두 장식을 함께 적용한다.
        CLOSED_TITLE_HOVER_DECORATION,
      )}
    >
      {it.title}
    </Link>
  );
}

/** 선택 열 셀 하나 — 클래스·툴팁·testid 는 열 정의에서, 내용은 정의의 셀 렌더러에서 온다. */
function renderCell(def: IssueListColumnDef, issue: IssueResponse, projectKey: string) {
  return (
    <td
      key={def.key}
      // 칸 폭은 머리 행이 정한다(table-fixed, WP-1143) — 셀에는 값에 따른 톤만.
      className={def.cellClass?.(issue)}
      title={def.cellTitle?.(issue)}
      data-testid={def.testId?.(issue.number)}
    >
      {def.cell(issue, { projectKey })}
    </td>
  );
}
