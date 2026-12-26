// 보드 카드 — @dnd-kit sortable.
// 카드 전체에 깔린 stretched 오버레이 Link 로 어디를 눌러도 상세가 열린다(#234).
// 부모 DndContext 의 activationConstraint(distance:5px) 덕에 5px 이상 이동은 드래그, 짧은 클릭은 네비게이션으로 분리.

import { CSS } from '@dnd-kit/utilities';
import { GripVertical, Paperclip } from 'lucide-react';
import { memo, type MouseEvent, useCallback, useContext } from 'react';
import { Link } from 'react-router-dom';

import { useIsMobile } from '@/hooks/useIsMobile';
import { useLongPressCapture } from '@/hooks/useLongPressCapture';
import { DRAGGABLE_ISSUE_ROLE_DESCRIPTION, useSortableItem } from '@/lib/dnd/useSortableItem';
import { formatIssueKey } from '@/lib/issueKey';
import { HIDDEN_PARENT_LABEL, parentIssueKey } from '@/lib/parentRef';

import { ComponentChips } from '../../../components/components/ComponentChip';
import { IssuePriorityBars } from '../../../components/issues/IssuePriorityBars';
import { ParentChip } from '../../../components/issues/ParentChip';
import { IssueTypeBadge } from '../../../components/issueTypes/IssueTypeBadge';
import { LabelChip } from '../../../components/labels/LabelChip';
import { AssigneeAvatar } from '../../../components/users/UserAvatar';
import type { IssueDragData } from '../../../lib/epicDnd';
import { formatListDueDate } from '../../../lib/formatters';
import { closedInfo } from '../../../lib/issueClosedInfo';
import { issueClosedTitleClass } from '../../../lib/issueClosedTitle';
import { isOverdue } from '../../../lib/issueOverdue';
import { cn } from '../../../lib/utils';
import type { IssueResponse } from '../../../types/issue';
import { type OpenRowMenu, openRowMenuAtPointer } from '../hooks/useIssueRowActions';
import { IssueCardMenuContext } from './issueCardMenuContext';
import { IssueClosedDate } from './IssueClosedDate';
import { IssueMobileMeta } from './IssueMobileMeta';
import { RowMenuButton } from './RowMenuButton';

export function IssueCard({
  projectKey,
  issue,
  asOverlay = false,
  to,
  showType = true,
  dragDisabled = false,
  dragScope,
  onLongPress,
}: {
  projectKey: string;
  issue: IssueResponse;
  // DragOverlay 안에서 렌더될 때는 sortable 훅을 쓰지 않고 정적으로 그린다.
  asOverlay?: boolean;
  // 카드 클릭 시 이동 경로 override. 미지정 시 팀 풀페이지 상세 경로(기본).
  // 개인 보드는 `?view=board&task=N`(같은 라우트 검색파라미터) 를 넘겨 drawer 를 연다.
  to?: string;
  // 유형 아이콘 표시(기본 true). 개인 보드는 TASK 고정이라 false 로 숨김.
  showType?: boolean;
  // 비멤버는 드래그 자체를 막는다(상태·에픽 모두 서버 assertMember 대상).
  dragDisabled?: boolean;
  // 한 이슈가 여러 컬럼에 보일 때(담당자 그룹의 다중 담당자) 드래그 id 를 컬럼별로 구분하는 범위 키.
  // dnd-kit 은 id 로 노드를 등록하므로 겹치면 두 사본이 함께 흐려지고 고스트가 다른 사본 위치에서 뜬다.
  // 상태 보드는 SortableContext items(`issue-{id}`)와 맞아야 하므로 지정하지 않는다.
  dragScope?: string;
  // 모바일 길게 누르기(WP-193) — 상태 변경·에픽 지정 액션 시트를 연다. 드래그 대신.
  onLongPress?: (issue: IssueResponse) => void;
}) {
  const isMobile = useIsMobile();
  const mobileBody = isMobile && !asOverlay;
  // ⋯·우클릭 메뉴(WP-273) — 보드가 컨텍스트로 준다. 드래그 고스트(asOverlay)에는 달지 않는다.
  const { openMenu, menuIssueNumber } = useContext(IssueCardMenuContext);
  const onOpenMenu = asOverlay ? undefined : openMenu;
  const menuOpen = menuIssueNumber === issue.number;
  // 데스크톱 우클릭 — 브라우저 메뉴 대신 카드 메뉴. 모바일은 useLongPressCapture 의 onContextMenu(길게 터치)를 쓴다.
  const desktopContextMenu = !isMobile && onOpenMenu
    ? (e: MouseEvent<HTMLDivElement>) => openRowMenuAtPointer(e, issue, onOpenMenu)
    : undefined;
  // 캡처 단계 click 억제 — 전면 오버레이 <Link> 이동까지 막는다. 콜백은 모바일·액션이 있을 때만 온다.
  // 모바일에선 액션이 없어도(비멤버) 길게 눌렀다 뗀 click 은 삼킨다 — 상세로 넘어가지 않게(WP-217).
  const press = useLongPressCapture({
    onLongPress: onLongPress ? () => onLongPress(issue) : undefined,
    suppressLongClick: mobileBody,
  });
  const sortable = useSortableItem({
    id: dragScope ? `issue-${dragScope}-${issue.id}` : `issue-${issue.id}`,
    // issueNumber/status/statusId: 보드 상태 드롭용(카드 위에 놓으면 그 카드의 statusId 컬럼), issue/source/showType: 에픽 드롭·오버레이용(IssueDragData).
    // lane: 그룹 보드 스윔레인(WP-1021) — 범위 키가 곧 레인이라, 같은 레인 칸·카드에 놓았을 때만 상태를 바꾼다(boardLaneDrop).
    data: { issueNumber: issue.number, status: issue.status, statusId: issue.statusId, lane: dragScope, issue, source: 'card', showType } satisfies IssueDragData,
    disabled: asOverlay || dragDisabled,
    // 스윔레인은 레인 높이가 바뀔 때 LaneRemeasure(BoardSwimlanes)가 한꺼번에 다시 잰다 — 카드마다 부르면 요청이 겹쳐 버려진다(WP-3675).
    ...(dragScope && { resizeObserverConfig: { disabled: true } }),
    // dnd-kit 기본 role=button 은 안의 「작업 메뉴」 버튼·「상세 보기」 링크를 button 안 중첩 컨트롤로 만든다(WCAG 4.1.2, WP-1547).
    // group 은 상호작용 자식을 허용한다. role 이 기본값(button)이 아니면 dnd-kit 은 aria-pressed 도 붙이지 않는다.
    // IssueListRow(role=row) 선례와 같은 「드래그 가능한 이슈」 설명을 쓴다. tabIndex 는 키보드 끌기·드롭 뒤 포커스 잇기 때문에 그대로 둔다.
    attributes: { role: 'group', roleDescription: DRAGGABLE_ISSUE_ROLE_DESCRIPTION },
  });
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } =
    sortable;
  // 카드 루트를 드래그 시작 요소(activator node)로 지정한다(WP-1785, IssueListRow 와 같은 패턴).
  // 왜: 지정이 없으면 자손(⋯ 메뉴 단추 등)에서 버블된 Space keydown 도 키보드 센서가 드래그 시작으로 받아
  //     preventDefault 해, 단추의 기본 동작(메뉴 열기)이 막혔다. 지정하면 카드 자체에 초점이 있을 때만 시작한다.
  const rootRef = useCallback(
    (el: HTMLDivElement | null) => {
      setNodeRef(el);
      setActivatorNodeRef(el);
    },
    [setNodeRef, setActivatorNodeRef],
  );

  // 드래그 중 원본은 placeholder 만 남기고 visible 한 카드는 DragOverlay 가 그린다.
  const style = asOverlay
    ? { cursor: 'grabbing' as const }
    : {
        transform: CSS.Transform.toString(transform),
        transition,
        opacity: isDragging ? 0.4 : 1,
      };

  // identifier 는 백엔드가 별도로 내려주지 않으므로 클라이언트에서 합성한다.
  const identifier = `${projectKey}-${issue.number}`;

  // 링크 대상 — override(개인 drawer) 우선, 미지정 시 팀 풀페이지 상세 경로(기본).
  const linkTo = to ?? `/projects/${projectKey}/issues/${issue.number}`;

  return (
    <div
      ref={asOverlay ? undefined : rootRef}
      style={style}
      // 드래그 불가면 dnd-kit 속성(role·aria-roledescription·aria-disabled)도 붙이지 않는다 — 끌 수 없는 카드를
      // 정렬 가능으로 안내하지 않게(카드 이동은 오버레이 Link 가 담당). 데스크톱도 aria-disabled="true" 가 카드와 안의 「상세 보기」
      // 링크까지 「사용 불가」로 읽히게 해 모바일과 같이 뺀다(WP-713).
      // 끌 수 있을 때는 role=group 카드에 「키 제목」 짧은 이름을 준다 — 없으면 카드 안 글자 전부가 이어 붙은 긴 이름으로 읽힌다(WP-1547).
      {...(asOverlay || dragDisabled ? {} : { ...attributes, 'aria-label': `${identifier} ${issue.title}` })}
      {...(asOverlay || dragDisabled ? {} : listeners)}
      {...(asOverlay ? {} : press)}
      {...(desktopContextMenu && { onContextMenu: desktopContextMenu })}
      // 오버레이(드래그 고스트)는 불투명 표면(bg-popover)만 쓴다 — 포인터가 항상 위에 있어 hover:bg-accent/30(반투명)이
      // 배경을 덮고, 다크의 --card 는 3% 알파라 아래 에픽 패널 글자가 비쳐 보였다(11-dark-mode: 떠 있는 레이어는 솔리드).
      // WP-3675: content-visibility:auto — 메뉴 여닫기·카드 놓기 때 문서 전체 스타일 재계산에서 화면 밖 카드의 하위 트리를 뺀다.
      // contain-intrinsic-size 의 auto 는 한 번 그린 카드의 실제 높이를 기억한다. 48px 는 아직 안 그린 카드의 본문(패딩·테두리 제외)
      // 추정 높이(제목 한 줄 + 담당자 있는 메타 한 줄)다. 제목 두 줄·에픽·라벨이 있는 카드는 처음 그릴 때 추정과의 차이만큼 아래가 밀린다.
      // 드래그 고스트는 늘 화면에 있으므로 붙이지 않는다.
      className={`group relative rounded-md border p-3 text-sm transition-colors ${
        asOverlay
          ? 'bg-popover shadow-xl ring-2 ring-primary/40'
          : `[content-visibility:auto] [contain-intrinsic-size:auto_48px] ${menuOpen ? 'bg-accent/30' : 'bg-card'} shadow-sm hover:bg-accent/30${dragDisabled ? '' : ' cursor-grab active:cursor-grabbing'}${isMobile ? ' select-none [-webkit-touch-callout:none]' : ''}`
      }`}
      // 오버레이는 별도 testid — 원본 카드와 testid 가 겹치면 드래그 중 카드 조회가 모호해진다.
      data-testid={asOverlay ? 'issue-card-drag-overlay' : `issue-card-${issue.number}`}
      // 상태를 바꾸면 카드가 다른 컬럼으로 리마운트돼 ⋯ 단추가 끊긴다 — 메뉴 훅이 같은 이슈 키의 새 카드를 다시 찾게 한다(WP-2844). 드래그 고스트는 제외.
      // 여러 프로젝트를 섞어 보이는 보드에서도 키가 겹치지 않게 이슈 자신의 프로젝트 키를 쓴다(목록 행과 같은 규칙).
      data-menu-origin={asOverlay ? undefined : formatIssueKey(issue.projectKey ?? projectKey, issue.number)}
    >
      <IssueCardContent
        projectKey={projectKey}
        issue={issue}
        asOverlay={asOverlay}
        linkTo={linkTo}
        showType={showType}
        mobileBody={mobileBody}
        onOpenMenu={onOpenMenu}
        menuOpen={menuOpen}
        today={new Date().setHours(0, 0, 0, 0)}
      />
    </div>
  );
}

// 카드 안쪽 — 끌기를 시작하거나 놓으면 dnd-kit 컨텍스트가 바뀌어 보드의 모든 카드가 여러 번 다시 그려진다.
// 그때 바뀌는 것은 루트의 위치·투명도뿐이라, 안쪽은 memo 로 떼어 내용이 그대로면 다시 그리지 않는다(WP-3675).
// 드래그 상태(transform·isDragging)를 여기로 넘기지 않는다 — 넘기면 memo 가 듣지 않는다.
const IssueCardContent = memo(function IssueCardContent({
  projectKey,
  issue,
  asOverlay,
  linkTo,
  showType,
  mobileBody,
  onOpenMenu,
  menuOpen,
  today,
}: {
  projectKey: string;
  issue: IssueResponse;
  asOverlay: boolean;
  linkTo: string;
  showType: boolean;
  mobileBody: boolean;
  onOpenMenu?: OpenRowMenu;
  menuOpen: boolean;
  /** 오늘 로컬 자정(ms) — 자정을 넘기면 값이 바뀌어 memo 가 풀리고 「마감 지남」·날짜 표기를 새로 판정한다. */
  today: number;
}) {
  const now = new Date(today);
  const overdue = isOverdue(issue, now);
  const identifier = `${projectKey}-${issue.number}`;
  // SUBTASK 여부 — 카드 헤더에 부모 식별자(└) 표시 분기에 사용.
  const isSubtask = issue.type?.name === 'SUBTASK';
  // 끝난 이슈(DONE·CANCELED + closedAt)는 마감일 자리에 완료일을 보인다(WP-873). null 이면(미종료·구버전 응답) 기존 마감 표기.
  const closed = closedInfo(issue);

  return (
    <>
      {/* 드래그 핸들 — hover 시만 표시. pointer-events-none 으로 클릭/드래그 방해 없음. */}
      {!asOverlay && (
        <div
          className="pointer-events-none absolute left-1 top-1/2 z-10 -translate-y-1/2 opacity-0 transition-opacity group-hover:opacity-40"
          data-testid="issue-card-grip"
          aria-hidden="true"
        >
          <GripVertical className="h-4 w-4 text-muted-foreground" />
        </div>
      )}

      {/* 차단된 이슈에 ⛔ 우상단 마커 — 오버레이 위로(z-10). */}
      {issue.blocked && (
        <span
          className="absolute right-2 top-2 z-10 text-destructive text-sm"
          data-testid={`issue-card-${issue.number}-blocked`}
          aria-label="차단됨"
          title="차단됨"
        >
          ⛔
        </span>
      )}

      {/* 데스크톱 ⋯ — 호버·포커스 때 오른쪽 위에 뜬다. 전면 오버레이 링크(z-0)보다 위(z-20), 차단 ⛔ 도 덮는다. */}
      {onOpenMenu && !mobileBody && (
        <RowMenuButton
          issue={issue}
          onOpenMenu={onOpenMenu}
          open={menuOpen}
          testId={`issue-card-${issue.number}-menu`}
          className="absolute right-1 top-1 z-20 bg-card"
        />
      )}

      {/* 모바일 본문(WP-195) — 드래그 고스트(asOverlay)는 데스크톱 본문 그대로. */}
      {mobileBody && (
        <MobileCardBody
          issue={issue}
          projectKey={projectKey}
          showType={showType}
          onOpenMenu={onOpenMenu}
          menuOpen={menuOpen}
        />
      )}
      {!mobileBody && (
        <>
      {/* 데스크톱 본문(WP-460 시안 C) — 모바일 카드와 같은 구성: 제목은 카드 폭 전체에서 최대 2줄, 키는 아래 메타 줄(nowrap).
          예전엔 키·제목이 한 줄을 나눠 써서 좁은 컬럼에서 키가 「PLAT-/9」 로 꺾이고 제목은 앞 몇 글자만 남았다. */}
      <div className="flex min-w-0 items-start justify-between gap-2">
        <span className="flex min-w-0 items-start gap-1 font-medium">
          {showType && issue.type && (
            <span className="mt-0.5 shrink-0">
              <IssueTypeBadge type={issue.type} size="sm" iconOnly />
            </span>
          )}
          {/* 메뉴가 열리면 카드 배경도 accent 색이므로 종료 제목을 전경색으로 되돌린다. */}
          <span
            className={cn(
              'line-clamp-2 min-w-0 break-words leading-snug',
              issueClosedTitleClass(issue.status),
              menuOpen && 'text-foreground',
            )}
            data-testid={`issue-card-${issue.number}-title`}
          >
            {issue.title}
          </span>
        </span>
        <span className="mt-0.5 shrink-0">
          <IssuePriorityBars priority={issue.priority} />
        </span>
      </div>

      <div className="mt-1.5 flex items-center justify-between gap-2 text-xs text-muted-foreground">
        <span className="flex min-w-0 items-center gap-2">
          <span className="shrink-0 whitespace-nowrap font-mono" data-testid={`issue-card-${issue.number}-key`}>{identifier}</span>
          {/* SUBTASK 면 부모 식별자(└ KEY-N) 를 키 옆에 작게 표시. */}
          {isSubtask && issue.parent && (
            <span
              className="shrink-0 whitespace-nowrap font-mono"
              data-testid={`issue-card-${issue.number}-parent`}
            >
              └ {parentIssueKey(issue.parent, projectKey) ?? HIDDEN_PARENT_LABEL}
            </span>
          )}
          <span
            className="flex items-center -space-x-1"
            data-testid={`issue-card-${issue.number}-assignees`}
          >
            {issue.assignees.length === 0 ? (
              <span className="whitespace-nowrap">미지정</span>
            ) : (
              <>
                {issue.assignees.slice(0, 3).map((u) => (
                  // AGENT(AI) 담당자는 보라색 ring + Bot 마커로 사람과 시각 구분 (#199).
                  <AssigneeAvatar key={u.id} user={u} size="xs" ring />
                ))}
                {issue.assignees.length > 3 && (
                  <span className="text-xs text-muted-foreground ml-1">
                    +{issue.assignees.length - 3}
                  </span>
                )}
              </>
            )}
          </span>
        </span>
        <div className="flex shrink-0 items-center gap-2">
          {issue.attachmentCount > 0 && (
            <span
              className="inline-flex items-center gap-0.5"
              aria-label={`첨부 ${issue.attachmentCount}개`}
              data-testid={`issue-card-${issue.number}-attachment-count`}
            >
              <Paperclip className="h-3 w-3" />
              {issue.attachmentCount}
            </span>
          )}
          {/* 비SUBTASK 인 부모 카드라면 자식 진행률 표시. */}
          {!isSubtask && issue.childCount > 0 && (
            <span
              className="inline-flex items-center gap-0.5"
              data-testid={`issue-card-${issue.number}-child-progress`}
              aria-label={`자식 SUBTASK ${issue.childDoneCount}/${issue.childCount}`}
            >
              └ {issue.childDoneCount}/{issue.childCount}
            </span>
          )}
          {/* 끝난 카드는 마감 대신 완료일(+늦음) — 마감 지남 강조(WP-649)는 미종료 카드에만 해당한다. */}
          {closed && <IssueClosedDate info={closed} testIdPrefix={`issue-card-${issue.number}`} />}
          {/* 마감 지난 미완료 카드는 마감일을 빨간 굵은 글씨로(WP-649). 마감 표기는 목록과 같은 공용 표기
              (formatListDueDate) — 하드코딩 ISO 와 물결표(~)를 없앤다(WP-3134). */}
          {!closed && issue.dueDate && (
            <span
              className={overdue ? 'whitespace-nowrap font-semibold text-destructive' : 'whitespace-nowrap'}
              data-testid={`issue-card-${issue.number}-due`}
            >
              {formatListDueDate(issue.dueDate, now)}
              {overdue && <span className="sr-only"> 마감 지남</span>}
            </span>
          )}
        </div>
      </div>

      {/* 소속 에픽 배지(Jira 카드 관례) — 보드는 에픽 카드를 숨기므로 카드에서 소속을 드러낸다.
          SUBTASK 는 헤더의 └ KEY-N 로 부모를 표시하므로 제외(비SUBTASK 의 부모는 EPIC). */}
      {!isSubtask && issue.parent && (
        <div className="mt-2 flex min-w-0">
          <ParentChip projectKey={projectKey} parent={issue.parent} issueNumber={issue.number} variant="card" />
        </div>
      )}

      {/* 구성요소 칩(WP-933) — 라벨 칩 앞에 작게, 최대 2개 + 「+N」. 붙은 게 없으면(또는 구버전 응답) 줄을 만들지 않는다. */}
      {(issue.components?.length ?? 0) > 0 || issue.labels.length > 0 ? (
        <div className="mt-2 flex min-w-0 flex-wrap items-start gap-1">
          <ComponentChips components={issue.components ?? []} testId={`issue-card-${issue.number}-components`} />
          {issue.labels.slice(0, 3).map((l) => (
            <LabelChip key={l.id} label={l} size="sm" maxNameWidth="8rem" />
          ))}
          {issue.labels.length > 3 && (
            <span className="shrink-0 whitespace-nowrap text-xs text-muted-foreground">
              +{issue.labels.length - 3}
            </span>
          )}
        </div>
      ) : null}
        </>
      )}

      {/* 카드 전체 클릭 영역 — 마지막 자식 + absolute inset-0 로 카드 위를 덮는다.
          DragOverlay 고스트(asOverlay)에는 깔지 않음. pointerdown 은 루트로 버블 → dnd 가 드래그 판정. */}
      {!asOverlay && (
        <Link
          to={linkTo}
          aria-label={`${identifier} ${issue.title} 상세 보기`}
          data-testid={`issue-card-${issue.number}-link`}
          // 상세를 닫고 돌아왔을 때 초점을 받는 대표 링크(WP-3283) — 카드 안 부모 칩 링크와 가른다.
          data-row-title=""
          // 카드의 content-visibility 가 상자 밖 그림을 자르므로 초점 윤곽은 안쪽에 그린다(WP-3675).
          // rounded-[inherit] — 윤곽 모서리가 카드의 둥근 모서리에 잘리지 않게.
          className="absolute inset-0 rounded-[inherit] focus-visible:-outline-offset-2"
        />
      )}
    </>
  );
});

// 모바일 카드 본문(WP-195) — 시안 B: 제목은 자기 줄에서 최대 2줄, 키·에픽·꼬리·담당자는 목록 행과 같은 메타 한 줄.
// 좁은 폭에서 「WP-/1047」 처럼 ID 가 꺾이던 문제를 메타 줄(nowrap)로 옮겨 없앤다. 차단 ⛔ 자리는 pr-5 로 비운다.
function MobileCardBody({
  issue,
  projectKey,
  showType,
  onOpenMenu,
  menuOpen,
}: {
  issue: IssueResponse;
  projectKey: string;
  showType: boolean;
  /** 「⋯」 → 액션 시트(WP-273 시안 M1). 전면 링크 위로 올려(z-10) 탭이 상세 이동으로 새지 않게 한다. */
  onOpenMenu?: OpenRowMenu;
  /** 모바일 액션 시트가 열린 카드도 목록 행과 같은 종료 제목 대비를 유지한다. */
  menuOpen: boolean;
}) {
  return (
    <>
      <div className={`flex min-w-0 items-start gap-1.5${issue.blocked ? ' pr-5' : ''}`}>
        {showType && issue.type && (
          <span className="mt-0.5 shrink-0">
            <IssueTypeBadge type={issue.type} size="sm" iconOnly />
          </span>
        )}
        <span
          className={cn(
            'line-clamp-2 min-w-0 flex-1 break-words font-medium leading-snug',
            issueClosedTitleClass(issue.status),
            menuOpen && 'text-foreground',
          )}
          data-testid={`issue-card-${issue.number}-title`}
        >
          {issue.title}
        </span>
        {onOpenMenu && (
          <RowMenuButton issue={issue} onOpenMenu={onOpenMenu} alwaysVisible testId={`issue-card-${issue.number}-menu`} className="relative z-10" />
        )}
      </div>
      <IssueMobileMeta issue={issue} projectKey={projectKey} testIdPrefix={`issue-card-${issue.number}`} className="mt-1.5" />
    </>
  );
}
