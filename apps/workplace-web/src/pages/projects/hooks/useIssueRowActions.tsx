// 이슈 1건 액션 — 목록·보드가 하나씩 소유하고, 행·카드는 open/openMenu(issue) 만 호출한다(행 memo 유지).
// - 데스크톱(WP-273 시안 A): 행 끝 「⋯」·우클릭 → IssueRowMenu 드롭다운. 다중 선택된 행에서 열면 선택 전체에 적용.
// - 모바일(WP-273 시안 M1): 「⋯」·길게 누르기 → 액션 시트(줄마다 현재 값) → 상태·담당자·우선순위·에픽·AI 선택 시트.
// 시트는 한 번에 하나만 연다. 변경은 낙관적 mutation(상태·에픽은 드래그와 같은 경로)을 재사용한다.
import { useQueryClient } from '@tanstack/react-query';
import { Bot, Check, CheckSquare, CircleDot, Layers, Link2, MessageSquareShare, SignalHigh, Trash2, UserRound } from 'lucide-react';
import { type MouseEvent, type ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';

import { EpicColorDot } from '@/components/issues/EpicColorDot';
import { IssuePriorityBars } from '@/components/issues/IssuePriorityBars';
import { MobileActionSheet, type MobileSheetAction } from '@/components/mobile/MobileActionSheet';
import { MobilePickerSheet } from '@/components/mobile/MobilePickerSheet';
import { useMenuFocusReturn } from '@/components/overlay/useMenuFocusReturn';
import { DeleteConfirmDialog } from '@/components/ui/delete-confirm-dialog';
import { StatusBadge } from '@/components/ui/status-badge';
import { CandidateAvatar, UserAvatar } from '@/components/users/UserAvatar';
import { useAuth } from '@/hooks/useAuth';
import { useIsMobile } from '@/hooks/useIsMobile';
import { useLastPresent, useValueWhileOpen } from '@/hooks/useLastPresent';
import { appUrl, issuePath } from '@/lib/appUrl';
import { copyText } from '@/lib/copyText';
import { epicTypeSummary } from '@/lib/epicColor';
import { formatIssueKey } from '@/lib/issueKey';
import { isSameParent, parentTitleLabel } from '@/lib/parentRef';
import { openSendToChat } from '@/lib/sendToChat';

import { findIssueInSearchCache } from '../../../hooks/queries/issueSearchCache';
import { useBulkAssign, useBulkDeleteIssues, useBulkUpdatePriority, useBulkUpdateStatus } from '../../../hooks/queries/useBulkIssueActions';
import { useRemoveIssue, useSetIssueAssignees, useUpdateIssuePriority } from '../../../hooks/queries/useIssueRowMutations';
import { useMoveIssueEpic } from '../../../hooks/queries/useMoveIssueEpic';
import { useProjectEpics } from '../../../hooks/queries/useProjectEpics';
import { useProjectMembers } from '../../../hooks/queries/useProjectMembers';
import { useUpdateIssueStatus } from '../../../hooks/queries/useUpdateIssueStatus';
import { assigneeCandidates } from '../../../lib/assigneeCandidates';
import { failedOf } from '../../../lib/bulkResult';
import type { ClosedHidingNotice } from '../../../lib/closedHiding';
import { epicDragBlockReason } from '../../../lib/epicDnd';
import { diffIds, isEmptyDiff } from '../../../lib/idDiff';
import { bulkDeleteDescription, countCascadedChildren } from '../../../lib/issueBulkDelete';
import { issueDeleteChildrenWarning, issueDeleteEntityName } from '../../../lib/issueDeleteText';
import { ISSUE_PRIORITY_LABEL, ISSUE_PRIORITY_OPTIONS } from '../../../lib/issueGrouping';
import { rowMenuItems, toggleAssigneeIds, toSummary } from '../../../lib/issueRowMenu';
import { isProjectOwner } from '../../../lib/projectPermissions';
import { findStatus } from '../../../lib/projectStatuses';
import { isInactiveUser } from '../../../lib/userStatus';
import type { IssuePriority, IssueResponse } from '../../../types/issue';
import type { MemberResponse } from '../../../types/project';
import type { ProjectStatus } from '../../../types/projectStatus';
import type { UserSummary } from '../../../types/user';
import { IssueRowMenu, type RowMenuTarget } from '../components/IssueRowMenu';
import { epicFromSheetValue, epicSheetValue, NO_EPIC_SHEET_OPTION } from '../components/mobile/epicSheetValue';
import { sectionedMemberOptions } from '../components/mobile/issuePropOptions';
import { statusPickerOptions } from './statusFacets';
import { useDeletedRowFocus } from './useDeletedRowFocus';


type MobileSheet = 'actions' | 'status' | 'epic' | 'priority' | 'assignee' | 'ai';
// 데스크톱 메뉴와 모바일 시트는 동시에 열리지 않으므로 한 상태로 둔다. assigneeIds 는 메뉴가 열린 동안의 담당자(토글 반영).
type Open =
  | { kind: 'menu'; target: RowMenuTarget; assigneeIds: number[] }
  | { kind: 'sheet'; issue: IssueResponse; sheet: MobileSheet; assigneeIds: number[] }
  | null;

/** 메뉴를 연 위치 — 우클릭 지점(start) 또는 ⋯ 버튼 아래 모서리(end). 모바일은 무시. */
/** origin: 메뉴를 연 요소(행·카드 또는 ⋯ 버튼) — 닫을 때 초점 복귀 범위(WP-1778). */
export type RowMenuAnchor = { x: number; y: number; align: 'start' | 'end'; origin?: HTMLElement };
export type OpenRowMenu = (issue: IssueResponse, anchor?: RowMenuAnchor) => void;

/**
 * 데스크톱 행·카드 우클릭 → 메뉴(WP-273). 마우스 우클릭은 커서 위치, 키보드(Shift+F10·메뉴 키)로 연 것은
 * 좌표가 요소 밖(브라우저마다 0,0 또는 임의 위치)이므로 요소 왼쪽 아래에 연다 — 마우스 우클릭은 항상 요소 안에서 일어난다.
 */
export function openRowMenuAtPointer(e: MouseEvent<HTMLElement>, issue: IssueResponse, openMenu: OpenRowMenu) {
  e.preventDefault();
  const r = e.currentTarget.getBoundingClientRect();
  const inside = e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom;
  const origin = e.currentTarget;
  openMenu(issue, inside ? { x: e.clientX, y: e.clientY, align: 'start', origin } : { x: r.left + 16, y: r.bottom, align: 'start', origin });
}

export function useIssueRowActions({
  projectKey, canEdit, statuses, onSelect, isSelected, selected, onBulkSettled, linkFor, closedHiding, listRoot = null,
}: {
  projectKey: string;
  /** 프로젝트 멤버 여부 — 아니면 변경 항목을 노출하지 않는다(서버 assertMember). */
  canEdit: boolean;
  /** 고를 수 있는 프로젝트 상태(표시 순서, WP-808) — 목록은 전체, 보드는 컬럼에 있는 상태만(개인 보드는 취소 컬럼이 숨으면 취소도 빠진다). */
  statuses: ProjectStatus[];
  /** 목록 다중 선택 진입(모바일) — 있으면 「선택」 행을 시트에 둔다. */
  onSelect?: (issue: IssueResponse) => void;
  /** 이미 선택된 행인지 — 「선택」 행이 토글이라 선택된 행에서는 「선택 해제」로 보여 준다. */
  isSelected?: (issue: IssueResponse) => boolean;
  /** 데스크톱 다중 선택 집합 — 선택된 행에서 메뉴를 열면 선택 전체에 적용한다(아닌 행은 그 행만). */
  selected?: ReadonlySet<number>;
  /** 다중 선택 일괄 작업 뒤 실패한 이슈 number — 그것만 선택에 남긴다(일괄 바와 같은 동작, WP-851). */
  onBulkSettled?: (failed: number[]) => void;
  /** 링크 복사·새 탭 경로 — 미지정 시 팀 풀페이지 상세. 개인 보드는 drawer 경로를 넘긴다. */
  linkFor?: (issue: IssueResponse) => string;
  /** 종료 이슈를 숨기는 화면 — 종료로 바꾼 이슈가 숨겨지면 토스트로 알린다(WP-606). */
  closedHiding?: ClosedHidingNotice;
  /** 행·카드를 담은 목록 영역(결과가 비면 빈 상태 칸) — 삭제·상태 변경 뒤 초점을 이웃 행으로 옮길 때 찾는 범위(WP-3378). */
  listRoot?: HTMLElement | null;
}): {
  /** 모바일 길게 누르기 — 모바일에서만 값이 있다(데스크톱 행은 길게 누르기 대신 우클릭·⋯). */
  open: ((issue: IssueResponse) => void) | undefined;
  /** ⋯ 버튼·우클릭 — 데스크톱은 드롭다운, 모바일은 액션 시트. 안정 참조. */
  openMenu: OpenRowMenu;
  /** 데스크톱 메뉴 또는 모바일 작업 시트가 열린 이슈 번호 — 해당 행·카드를 강조하고 ⋯ 를 계속 보이게 한다. */
  menuIssueNumber: number | null;
  sheets: ReactNode;
} {
  const [state, setState] = useState<Open>(null);
  // 삭제 확인 — 메뉴·시트가 닫힌 뒤에도 남아야 해서 따로 둔다.
  const [pendingDelete, setPendingDelete] = useState<{ numbers: number[]; issue: IssueResponse } | null>(null);
  // 데스크톱 메뉴에서 「삭제」를 고른 때의 메뉴를 연 요소 — 창이 닫힌 뒤에도 초점 복귀에 써야 해서 pendingDelete 와 따로 둔다(WP-3302).
  // 메뉴 항목은 확인 창이 열리며 사라져 대화상자의 기본 복원이 초점을 body 로 떨어뜨린다. 모바일 시트에서 연 창은 비워 기본 복원을 쓴다.
  const [deleteOrigin, setDeleteOrigin] = useState<HTMLElement | null>(null);
  const deleteFocusReturn = useMenuFocusReturn(pendingDelete != null, deleteOrigin);
  // 창·메뉴가 닫힌 뒤 행이 빠지며(삭제, 완료로 바꾼 이슈 숨김, 바꾼 이슈가 필터에서 벗어남) 초점이 다시 사라지는 것은 따로 이어 준다(WP-3378).
  const watchDeletedRow = useDeletedRowFocus(listRoot);
  const isMobile = useIsMobile();
  const { user } = useAuth();
  const members = useProjectMembers(projectKey).data ?? [];
  // 「AI에게 맡기기」 후보 — 새로 맡길 AI 고르기라 keep 없이 assigneeCandidates 로 거른다(WP-2639: 서버가 400 으로 거절하는 허용 밖 AI·정지된 AI 제외).
  const agents = assigneeCandidates(members.filter((m) => m.kind === 'AGENT'));
  const viewerIsOwner = isProjectOwner(members, user?.id);

  const updateStatus = useUpdateIssueStatus(projectKey, closedHiding);
  const updatePriority = useUpdateIssuePriority(projectKey);
  const setAssignees = useSetIssueAssignees(projectKey);
  const moveEpic = useMoveIssueEpic(projectKey);
  const removeIssue = useRemoveIssue(projectKey);
  const bulkStatus = useBulkUpdateStatus(projectKey, closedHiding);
  const bulkPriority = useBulkUpdatePriority(projectKey);
  const bulkAssign = useBulkAssign(projectKey);
  const bulkDelete = useBulkDeleteIssues(projectKey);
  const qc = useQueryClient();
  // 에픽 목록은 에픽 항목을 쓸 때만 필요 — 메뉴·시트가 열렸을 때만 조회(훅 순서 고정). 프로젝트 화면이 미리 데워 두어 보통 캐시 적중.
  const { epics, epicType, loading: epicsLoading } = useProjectEpics(projectKey, canEdit && state != null);
  // openMenu 는 최신 선택 집합을 읽어야 하지만, deps 에 넣으면 선택이 바뀔 때마다 모든 행 memo 가 깨진다(#716) — ref 로 읽는다.
  const selectedRef = useRef(selected);
  useEffect(() => {
    selectedRef.current = selected;
  });
  const openMenu = useCallback<OpenRowMenu>(
    (issue, anchor) => {
      const assigneeIds = issue.assignees.map((a) => a.id);
      if (isMobile || !anchor) {
        setState({ kind: 'sheet', issue, sheet: 'actions', assigneeIds });
        return;
      }
      // 선택된 행(2개 이상 선택)에서 열면 선택 전체, 선택 밖 행이면 그 행만(Notion·Linear 관례).
      const sel = selectedRef.current;
      const numbers = sel && sel.size > 1 && sel.has(issue.number) ? [...sel] : [issue.number];
      setState({ kind: 'menu', target: { issue, at: { x: anchor.x, y: anchor.y }, align: anchor.align, origin: anchor.origin, numbers }, assigneeIds });
    },
    [isMobile],
  );
  // 길게 누르기는 모바일에서만 — 좌표 없이 열면 액션 시트다. 행·카드는 핸들러 유무로 길게 누르기 연결 여부를 정한다.
  const open = isMobile ? openMenu : undefined;
  const close = () => setState(null);

  const issue = state?.kind === 'menu' ? state.target.issue : state?.issue;
  const numbers = state?.kind === 'menu' ? state.target.numbers : issue ? [issue.number] : [];
  const bulk = numbers.length > 1;
  // 메뉴가 열린 동안의 실제 담당자 — 열 때의 스냅샷(issue.assignees)이 아니라 토글이 반영된 assigneeIds 기준.
  // 위임 여부 판정·AI 위임 요청이 같은 메뉴에서 바꾼 담당자를 되돌리지 않게 한다.
  const known = new Map<number, UserSummary>((issue?.assignees ?? []).map((a) => [a.id, a]));
  members.forEach((x) => known.set(x.userId, toSummary(x)));
  const liveAssignees = (state?.assigneeIds ?? []).map((id) => known.get(id)).filter((u): u is UserSummary => u != null);
  const items = rowMenuItems({
    issue: { assignees: liveAssignees, reporterId: issue?.reporterId ?? -1 },
    canEdit,
    viewerId: user?.id ?? null,
    viewerIsOwner,
    canAssignEpic: !!epicType && !!issue && epicDragBlockReason(issue) == null,
    agents,
    count: numbers.length,
  });
  const assigneeIds = state?.assigneeIds ?? [];
  // 담당자 시트 후보 — 정지된 비담당자는 빼고 정지된 담당자는 해제할 수 있게 남긴다(데스크톱 행 메뉴와 같음, WP-1100). 검색 칸 기준도 이 수로.
  const assigneeOptions = assigneeCandidates(members, assigneeIds);

  // ── 액션 ──────────────────────────────────────────────
  // 다중 선택 일괄 작업 뒤 실패한 이슈만 선택에 남긴다(WP-851) — 결과는 보낸 numbers 와 같은 순서.
  const afterBulk = (sent: number[]) => ({
    onSuccess: (results: PromiseSettledResult<unknown>[]) => onBulkSettled?.(failedOf(sent, results)),
  });
  // 이 행들이 목록에서 빠지면 이웃 행으로 초점을 옮긴다(WP-3378) — 지금의 행 순서를 적어야 해서 요청보다 먼저 부른다. opened 는 메뉴를 연 이슈.
  const watchRows = (origin: HTMLElement | null | undefined, opened: IssueResponse, targets: number[]) => {
    if (origin) watchDeletedRow(origin, targets.map((n) => formatIssueKey(opened.projectKey ?? projectKey, n)));
  };
  // 데스크톱 메뉴의 변경(상태·우선순위·담당자·에픽, WP-3467) — 바꾼 행이 필터에서 벗어나 빠질 수 있어 요청·낙관적 패치 전에 이웃을 적는다
  // (패치가 행을 다른 묶음으로 옮긴 뒤면 이웃이 달라진다). 빠질지는 가리지 않는다 — 행이 남으면 훅이 이웃으로 옮기지 않고, 묶음을 옮겨 새로 그려진 때만 그 행으로 초점을 되돌린다. 모바일 시트는 연 요소가 없다.
  // 삭제와 달리 함께 고른 행은 후보에서 빼지 않는다([]) — 변경 뒤에도 남는 행은 그대로 이웃 자리다.
  const watchMenuRow = () => {
    if (issue && state?.kind === 'menu') watchRows(state.target.origin, issue, []);
  };
  // 고른 상태의 id·이름·범주를 함께 넘긴다 — 서버엔 statusId 만 가고, 낙관적 패치는 이름까지 바로 바꾼다(WP-808).
  const changeStatus = (s: ProjectStatus) => {
    if (!issue || (!bulk && s.id === issue.statusId)) return;
    watchMenuRow();
    if (bulk) bulkStatus.mutate({ numbers, status: s.category, statusId: s.id }, afterBulk(numbers));
    else updateStatus.mutate({ number: issue.number, to: s });
  };
  const changePriority = (p: IssuePriority) => {
    if (!issue || (!bulk && p === issue.priority)) return;
    watchMenuRow();
    if (bulk) bulkPriority.mutate({ numbers, priority: p }, afterBulk(numbers));
    else updatePriority.mutate({ number: issue.number, priority: p });
  };
  // 메뉴 담당자 집합을 바꾸고 요청한다. 함수형 갱신 — 모바일 시트가 먼저 닫혔으면(null) 다시 열지 않는다.
  // 실패하면 같은 이슈의 메뉴가 아직 열려 있을 때만 ✓ 를 이전 집합으로 되돌린다(캐시는 mutation 이 복원).
  const replaceAssignees = (nextIds: number[], successMessage?: string) => {
    if (!issue || !state) return;
    const prevIds = state.assigneeIds;
    const number = issue.number;
    // 바뀐 게 없으면(이미 담당인 AI 에게 맡기기 등) 요청도 성공 토스트도 없다.
    const diff = diffIds(prevIds, nextIds);
    if (isEmptyDiff(diff)) return;
    const { add, remove } = diff;
    const sameIssue = (s: Open) => s != null && (s.kind === 'menu' ? s.target.issue.number : s.issue.number) === number;
    watchMenuRow();
    setState((s) => (sameIssue(s) ? { ...s!, assigneeIds: nextIds } : s));
    const addUsers = add.map((id) => known.get(id)).filter((u): u is UserSummary => u != null);
    // 서버엔 메뉴를 연 시점(prevIds) 대비 바꾼 것만 보낸다(WP-2642) — 그사이 다른 세션이 넣은 담당을 지우지 않는다.
    setAssignees.mutate(
      { number, addUsers, add, remove, successMessage },
      { onError: () => setState((s) => (sameIssue(s) ? { ...s!, assigneeIds: prevIds } : s)) },
    );
  };
  // 담당자 토글 — 화면은 전체 집합을 낙관적으로 갱신하고, 서버엔 바꾼 한 명만 보낸다. 멤버 목록에 없는 기존 담당자도 유지.
  const toggleAssignee = (m: MemberResponse) => {
    if (state) replaceAssignees(toggleAssigneeIds(state.assigneeIds, m.userId));
  };
  const assignBulk = (userIds: number[]) => {
    watchMenuRow();
    bulkAssign.mutate({ numbers, userIds }, afterBulk(numbers));
  };
  // AI 위임 = AGENT 담당자 추가(기존 담당자 유지) — 위임 배지·AI 처리 흐름은 담당자 기준으로 동작한다.
  const delegate = (a: MemberResponse) => {
    if (state) replaceAssignees([...state.assigneeIds.filter((id) => id !== a.userId), a.userId], `${a.name}에게 맡겼습니다`);
  };
  const changeEpic = (target: IssueResponse | null) => {
    if (!issue) return;
    // 유형 색은 에픽 색으로(WP-1017) — 낙관적 반영 동안의 부모 칩도 서버 응답과 같은 색이 되게.
    const to = target && target.type ? { number: target.number, title: target.title, type: epicTypeSummary(target)! } : null;
    // 프로젝트까지 비교 — 다른 프로젝트 에픽(CLA-5) 부모에서 이 프로젝트 에픽 #5 로 옮기는 것도 변경이다(WP-1039).
    if (!isSameParent(issue.parent, to, issue.projectKey)) {
      watchMenuRow();
      moveEpic.mutate({ issue, to });
    }
  };
  // 링크는 공용 빌더(appUrl, WP-1234) — linkFor 가 절대 주소를 주면 그대로 쓴다.
  const linkOf = (i: IssueResponse) => appUrl(linkFor?.(i) ?? issuePath(projectKey, i.number));
  const copy = async (text: string, what: string) => {
    if (await copyText(text)) toast.success(`${what}를 복사했습니다`);
    else toast.error(`${what}를 복사하지 못했습니다`);
  };
  const copyLink = () => issue && void copy(linkOf(issue), '링크');
  const copyKey = () => issue && void copy(`${projectKey}-${issue.number}`, '키');
  // 채팅·이슈로 보내기(WP-1236) — 상세 ⋯ 와 같은 대화상자. 메뉴·시트가 닫힌 다음 틱에 열린다(openSendToChat 이 미룬다).
  // 데스크톱 메뉴에서 연 때만 메뉴를 연 행을 함께 넘겨, 창을 닫으면 그리로 초점을 돌린다(WP-3378). 모바일 시트는 기본 복원을 쓴다.
  const sendToChat = () =>
    issue &&
    openSendToChat(
      { kind: 'issue', url: linkOf(issue), title: issue.title, key: `${projectKey}-${issue.number}` },
      state?.kind === 'menu' ? state.target.origin : undefined,
    );
  const openTab = () => issue && window.open(linkOf(issue), '_blank', 'noopener');
  const askDelete = () => {
    if (!issue) return;
    setDeleteOrigin(state?.kind === 'menu' ? (state.target.origin ?? null) : null);
    setPendingDelete({ numbers, issue });
  };
  const confirmDelete = () => {
    if (!pendingDelete) return;
    const { numbers: targets, issue: opened } = pendingDelete;
    // 데스크톱 메뉴에서 연 삭제만 연 요소가 있다.
    watchRows(deleteOrigin, opened, targets);
    if (targets.length > 1) bulkDelete.mutate(targets, afterBulk(targets));
    else removeIssue.mutate(targets[0]);
    setPendingDelete(null);
  };

  // 확인 창 글은 마지막 대상으로 그린다 — 닫히는 애니메이션 동안 제목·설명이 바뀌지 않게(WP-3487). 열림·확인은 pendingDelete 를 본다.
  const shownDelete = useLastPresent(pendingDelete);
  // WP-482: 함께 지워질 하위 수 — 선택된 행은 화면에 있으니 검색 캐시에서 찾는다.
  // 지우면 캐시에서 행이 빠져 수가 달라지므로 닫힌 뒤에는 마지막으로 보인 수를 굳힌다(WP-3487).
  const cascadedCount = useValueWhileOpen(
    pendingDelete && pendingDelete.numbers.length > 1
      ? countCascadedChildren(pendingDelete.numbers.map((n) => findIssueInSearchCache(qc, projectKey, n)))
      : 0,
    pendingDelete != null,
  );
  // 다중 선택·하위 태스크가 있을 때만 기본 문구(「"제목" 이슈를 정말 삭제…」) 대신 경고를 덧붙인다.
  const deleteCount = shownDelete?.numbers.length ?? 0;
  const deleteChildren = shownDelete?.issue.childCount ?? 0;
  const deleteDialog = (
    <DeleteConfirmDialog
      open={pendingDelete != null}
      onOpenChange={(o) => !o && setPendingDelete(null)}
      entityName={issueDeleteEntityName(deleteCount > 1 ? null : shownDelete?.issue.type?.name)}
      itemName={shownDelete?.issue.title ?? ''}
      onConfirm={confirmDelete}
      onCloseAutoFocus={deleteOrigin ? deleteFocusReturn.onCloseAutoFocus : undefined}
      description={
        deleteCount > 1
          ? bulkDeleteDescription(deleteCount, cascadedCount)
          // 에픽이면 하위 이슈가 남고 에픽 연결만 풀린다고 알린다(WP-469·WP-1038). 하위가 없으면 기본 문구.
          : (issueDeleteChildrenWarning(shownDelete?.issue.type?.name, deleteChildren, shownDelete?.issue.title) ?? undefined)
      }
    />
  );

  // ── 데스크톱 ──────────────────────────────────────────
  if (!isMobile) {
    const sheets = (
      <>
        <IssueRowMenu
          target={state?.kind === 'menu' ? state.target : null}
          onClose={close}
          items={items}
          statuses={statuses}
          members={members}
          agents={agents}
          epics={epics}
          epicsLoading={epicsLoading}
          assigneeIds={assigneeIds}
          onStatus={changeStatus}
          onPriority={changePriority}
          onToggleAssignee={toggleAssignee}
          onBulkAssign={assignBulk}
          onEpic={changeEpic}
          onDelegate={delegate}
          onCopyLink={copyLink}
          onCopyKey={copyKey}
          onSendToChat={sendToChat}
          onOpenTab={openTab}
          onDelete={askDelete}
        />
        {deleteDialog}
      </>
    );
    return { open, openMenu, menuIssueNumber: state?.kind === 'menu' ? state.target.issue.number : null, sheets };
  }

  // ── 모바일 ────────────────────────────────────────────
  const sheet = state?.kind === 'sheet' ? state.sheet : null;
  const toSheet = (s: MobileSheet) => state?.kind === 'sheet' && setState({ ...state, sheet: s });
  const assigneeNames = issue
    ? members.filter((m) => assigneeIds.includes(m.userId)).map((m) => m.name).join(', ') || '미지정'
    : '';
  const actions: MobileSheetAction[] = !issue
    ? []
    : ([
        // 상태 목록 로딩 중이면 빈 시트 대신 항목을 숨긴다.
        items.status && statuses.length > 0 && { key: 'status', label: '상태', icon: <CircleDot />, hint: issue.statusName, onSelect: () => toSheet('status') },
        items.assignee && { key: 'assignee', label: '담당자', icon: <UserRound />, hint: assigneeNames, onSelect: () => toSheet('assignee') },
        items.priority && { key: 'priority', label: '우선순위', icon: <SignalHigh />, hint: ISSUE_PRIORITY_LABEL[issue.priority], onSelect: () => toSheet('priority') },
        items.epic && { key: 'epic', label: '에픽', icon: <Layers />, hint: issue.parent ? parentTitleLabel(issue.parent) : '없음', onSelect: () => toSheet('epic') },
        // AI 멤버가 하나면 바로 맡기고, 여럿이면 고르는 시트로.
        items.ai && { key: 'ai', label: 'AI에게 맡기기', icon: <Bot />, ai: true, onSelect: () => (agents.length === 1 ? delegate(agents[0]) : toSheet('ai')) },
        { key: 'copy-link', label: '링크 복사', icon: <Link2 />, onSelect: copyLink },
        { key: 'send-to-chat', label: '채팅·이슈로 보내기', icon: <MessageSquareShare />, onSelect: sendToChat },
        onSelect && { key: 'select', label: isSelected?.(issue) ? '선택 해제' : '선택', icon: <CheckSquare />, onSelect: () => onSelect(issue) },
        items.delete && { key: 'delete', label: '삭제', icon: <Trash2 />, destructive: true, onSelect: askDelete },
      ] as (MobileSheetAction | false | undefined)[]).filter((a): a is MobileSheetAction => !!a);

  const sheets = (
    <>
      <MobileActionSheet open={sheet === 'actions'} onClose={close} title={issue?.title ?? ''} actions={actions} />
      <MobilePickerSheet
        testId="issue-status-picker"
        open={sheet === 'status'}
        onClose={close}
        title="상태 변경"
        value={issue ? String(issue.statusId) : null}
        options={statusPickerOptions(statuses)}
        onSelect={(v) => {
          const s = findStatus(statuses, v);
          if (s) changeStatus(s);
        }}
      />
      <MobilePickerSheet
        testId="issue-priority-picker"
        open={sheet === 'priority'}
        onClose={close}
        title="우선순위"
        value={issue?.priority ?? null}
        options={ISSUE_PRIORITY_OPTIONS.map((o) => ({ ...o, icon: <IssuePriorityBars priority={o.value} /> }))}
        onSelect={(v) => changePriority(v as IssuePriority)}
      />
      {/* 담당자 — 한 명을 누르면 넣거나 빼는 토글(다중 담당자). 지금 담당자는 ✓ 힌트로 표시.
          데스크톱 행 메뉴(IssueRowMenu)와 같은 후보·표기(WP-1100): 정지된 구성원은 빼되 지금 담당 중이면 해제할 수 있게 남기고, 회색 아바타로 그린다. */}
      <MobilePickerSheet
        testId="issue-assignee-picker"
        open={sheet === 'assignee'}
        onClose={close}
        title="담당자"
        searchable={assigneeOptions.length > 8}
        value={null}
        // 사람 → AI · 그룹 → AI · 그룹 없음 구역 순으로 편다(WP-2918) — 구역 안 AI 행엔 배지가 없고, 검색 중엔 시트가 머리를 걷고 searchHint 로 AI 배지+그룹 꼬리표를 보인다.
        options={sectionedMemberOptions(assigneeOptions, (m) => ({
          label: m.name,
          icon: <CandidateAvatar user={toSummary(m)} />,
          trailing:
            isInactiveUser(m) || assigneeIds.includes(m.userId) ? (
              <>
                {/* 비활성은 색만이 아니라 글자로도(WCAG 1.4.1, WP-1160). */}
                {isInactiveUser(m) && (
                  <StatusBadge type="inactive" data-testid={`issue-assignee-picker-${m.userId}-inactive`}>
                    비활성
                  </StatusBadge>
                )}
                {assigneeIds.includes(m.userId) && <Check className="size-4 text-primary" aria-label="담당 중" />}
              </>
            ) : undefined,
        }))}
        onSelect={(v) => {
          const m = members.find((x) => String(x.userId) === v);
          if (m) toggleAssignee(m);
        }}
      />
      <MobilePickerSheet
        testId="issue-epic-picker"
        open={sheet === 'epic'}
        onClose={close}
        title="에픽 지정"
        searchable={epics.length > 8}
        // 부모가 다른 프로젝트·가려진 에픽이면 목록(이 프로젝트 에픽)의 어느 줄도 체크하지 않는다(WP-1039).
        value={issue ? epicSheetValue(issue.parent, issue.projectKey) : null}
        options={[
          NO_EPIC_SHEET_OPTION,
          ...epics.map((e) => ({ value: String(e.number), label: e.title, icon: <EpicColorDot epic={e} />, hint: `${e.childDoneCount}/${e.childCount}` })),
        ]}
        onSelect={(v) => {
          const n = epicFromSheetValue(v);
          changeEpic(n == null ? null : (epics.find((e) => e.number === n) ?? null));
        }}
      />
      <MobilePickerSheet
        testId="issue-ai-picker"
        open={sheet === 'ai'}
        onClose={close}
        title="AI에게 맡기기"
        value={null}
        options={agents.map((a) => ({ value: String(a.userId), label: a.name, icon: <UserAvatar user={toSummary(a)} size="xs" agent /> }))}
        onSelect={(v) => {
          const a = agents.find((x) => String(x.userId) === v);
          if (a) delegate(a);
        }}
      />
      {deleteDialog}
    </>
  );
  // 모바일 카드도 액션 시트가 열린 동안 종료 제목을 전경색으로 복원하도록 대상을 컨텍스트에 알린다.
  return {
    open,
    openMenu,
    menuIssueNumber: state?.kind === 'sheet' ? state.issue.number : null,
    sheets,
  };
}
