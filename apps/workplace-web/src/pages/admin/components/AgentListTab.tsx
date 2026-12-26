// 에이전트 화면 「목록」 탭(WP-1281) — 표에서 행을 누르면 상세 페이지(/settings/agents/:id)로 간다(예전 오른쪽 시트는 없앴다).
// 폭별 배치(WP-2762): 모든 행은 이름/이메일 두 줄 고정, 모바일은 오른쪽에 상태·유형·실행 방식 두 줄, 데스크톱은 열 정리.
// 화면에는 목록과 지금 해야 할 일(공통 비서 지정 배너 — 0건 추가 안내는 표 빈 행, WP-2476)만 두고, 왜·주의는 매뉴얼 17장 도움말 절(agents.list 층, WP-1507)로 옮겼다.

import { CSS } from '@dnd-kit/utilities';
import { ArrowDown, ArrowUp, Bot, GripVertical, MoreHorizontal, Plus } from 'lucide-react';
import { type ReactNode, useCallback, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/overlay/dropdown-menu';
import {
  buildGroupedRows,
  groupPositionText,
  headerIdOfGroup,
  headerIdsOf,
  headerPositionText,
  isSkippedHeaderId,
  moveByInGroups,
  movedHeaderId,
  moveInGroupedRows,
  visibleGroupRows,
} from '@/components/sortable/groupedRows';
import { SortableTable } from '@/components/sortable/SortableTable';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { TableEmptyRow } from '@/components/ui/table-empty';
import { useToggleSet } from '@/hooks/useToggleSet';
import { preventHeldEnter } from '@/lib/busyControl';
import { useSortableItem } from '@/lib/dnd/useSortableItem';
import { formatDateOnly } from '@/lib/formatters';
import { ROW_ENTRY_LINK_CLASS } from '@/lib/rowEntryLink';
import { cn } from '@/lib/utils';

import { AvatarPicture } from '../../../components/users/AvatarPicture';
import { useAgentAccounts } from '../../../hooks/queries/useAgentAccounts';
import {
  useAgentGroups,
  useCreateAgentGroup,
  useDeleteAgentGroup,
  useRefetchGroupsIfUnknown,
  useRenameAgentGroup,
  useReorderAgentGroups,
  useSetAgentGroup,
} from '../../../hooks/queries/useAgentGroups';
import { useAgentRuntimeSummaries } from '../../../hooks/queries/useAgentRuntime';
import { useAgents, useReorderAgents } from '../../../hooks/queries/useAgents';
import { useWorkspaceAssistant } from '../../../hooks/queries/useAssistant';
import { type AssistantDesignationBanner, assistantDesignationBanner } from '../../../lib/agentAssistantBanner';
import type { AgentGroup, AgentResponse } from '../../../types/agent';
import type { AgentAccountResponse } from '../../../types/agentAccount';
import { AgentGroupCreateRow, AgentGroupEmptyRow, AgentGroupHeaderRow } from './agent-list/AgentGroupHeaderRow';
import { AgentGroupMenu } from './agent-list/AgentGroupMenu';
import { findGroupAddOpener } from './agent-list/findGroupAddOpener';
import { useAgentGroupDelete } from './agent-list/useAgentGroupDelete';
import { useMenuPickFocus } from './agent-list/useMenuPickFocus';
import { useNewGroupRow } from './agent-list/useNewGroupRow';
import { AgentAccountCell, AgentMobileRuntime, AgentRunLocationCell, AgentRunModeCell, AgentRunStateCell, AgentTypeBadge } from './AgentRuntimeCell';
import { NewAgentDialog } from './NewAgentDialog';

interface Props {
  /** 머리 「+ 새 에이전트」로 여는 창 — 단추는 페이지 머리(AgentManagementPage)에 있다. */
  createOpen: boolean;
  onCreateOpenChange: (open: boolean) => void;
  /** 개인 비서 표시 여부 — 스위치는 페이지 탭 줄에 있다(WP-2955). */
  includePersonal: boolean;
  /** 머리 「+ 그룹」을 누른 횟수 — 값이 바뀔 때마다 새 그룹 줄을 연다(이미 열려 있으면 그대로). 계정 탭과 같은 뜻. */
  newGroupRequest: number;
}

/** 공통 비서 지정 배너 문구 — 종류별(WP-2480). enableFirst 는 사용 중지·외부 실행 에이전트만 있어 서버가 지정을 거절하므로 먼저 바꿀 것(사용 켜기, 외부 실행이면 내부로)을 조건을 두어 한 줄로 안내한다. */
const DESIGNATION_BANNER_TEXT: Record<AssistantDesignationBanner, string> = {
  designate: '공통 비서 미지정',
  enableFirst: '공통 비서 미지정 — 사용으로 켜거나, 외부 실행이면 내부로 바꿔야 지정할 수 있음',
};

const NO_GROUPS: AgentGroup[] = [];

/** 표 열 수(손잡이·에이전트·실행 방식·계정·상태·실행 환경·생성일·⋯ 메뉴) — 로딩·오류·빈 행의 colSpan. 폭에 따라 숨는 열이 있어도 가장 넓을 때 기준. */
const COLUMN_COUNT = 8;

/** 에이전트 칸 둘째 줄 — 아이디(멘션 handle)와 이메일. 이메일이 없거나 아이디와 같으면 하나만. */
function agentContact(a: AgentResponse): string {
  return a.email && a.email !== a.username ? `${a.username} · ${a.email}` : a.username;
}

export function AgentListTab({ createOpen, onCreateOpenChange, includePersonal, newGroupRequest }: Props) {
  const navigate = useNavigate();
  // 개인 비서(자동 생성 AGENT) 포함 여부 — 기본 숨김, 켜면 개인 비서까지 보인다. 주인이 관리하므로 관리자 목록에서는 숨기는 것이 기본이다(WP-1361).
  // 토글로 새 목록을 받는 동안 이전 목록을 둔다 — 표와 공통 비서 배너가 사라졌다 다시 생기지 않게(WP-2480).
  const agents = useAgents(includePersonal, { keepPrevious: true });
  // Works 가 실행하는 AI 의 실행 요약(WP-1255) — 목록 「상태」·「실행 환경」 열(WP-1513)의 상태 알약·처리 중 이슈·실행 위치.
  const summaries = useAgentRuntimeSummaries();
  // 행마다 찾지 않게 한 번 표로 — 표·모바일 두 배치가 같은 렌더에서 함께 부른다.
  const summaryById = useMemo(() => new Map(summaries.data?.map((s) => [s.agentUserId, s])), [summaries.data]);
  const summaryOf = (id: number) => summaryById.get(id) ?? null;
  // AI 계정 목록(WP-1451) — 목록 「계정」 열(WP-1513). 서버를 바꾸지 않고 계정마다 실린 「쓰는 AI」(agents[])를 뒤집어 AI id → 계정 표를 만든다.
  // 계정 목록을 못 읽으면(오류·권한) data 가 없어 모든 칸이 「—」 — 에이전트 목록 자체는 그대로 보인다.
  const accounts = useAgentAccounts();
  const accountByAgentId = useMemo(() => {
    const map = new Map<number, AgentAccountResponse>();
    for (const account of accounts.data ?? []) for (const bound of account.agents) map.set(bound.userId, account);
    return map;
  }, [accounts.data]);
  // 순서·그룹(WP-2915·2916) — 개인 비서는 순서·그룹 대상이 아니다(항상 맨 아래 이름순, 손잡이·⋯ 없음).
  const saveOrder = useReorderAgents().mutate;
  const groupsData = useAgentGroups().data;
  // 그룹을 아직 못 받았을 때도 같은 빈 배열을 써서 아래 메모가 매 렌더 다시 계산되지 않게 한다.
  const groups = groupsData ?? NO_GROUPS;
  const createGroup = useCreateAgentGroup();
  const renameGroup = useRenameAgentGroup();
  const reorderGroups = useReorderAgentGroups().mutate;
  const deleteGroup = useDeleteAgentGroup();
  // 그룹 삭제와 지운 뒤 초점(WP-3674) — 남은 그룹이 없으면 머리 「+ 그룹」.
  const groupDelete = useAgentGroupDelete(deleteGroup.mutateAsync, 'agent');
  const setGroup = useSetAgentGroup();
  // 끄는 동안만 「그룹 없음」 놓을 자리를 보인다 — 비었어도 끌어 넣을 곳이 있게.
  const [dragging, setDragging] = useState(false);
  // 「+ 그룹」·「+ 새 그룹…」 이름 입력 상태·강조(계정 탭과 공용).
  const { newGroup, openTick, highlightId, open: openNewGroup, close: closeNewGroup, markCreated, withCreateRow } = useNewGroupRow({ request: newGroupRequest, groups });
  const agentById = useMemo(() => new Map((agents.data ?? []).map((x) => [x.id, x])), [agents.data]);
  const regularAgents = useMemo(() => (agents.data ?? []).filter((a) => a.type !== 'PERSONAL'), [agents.data]);
  // 목록의 에이전트가 캐시에 없는 그룹(다른 관리자가 만든 것)을 가리키면 그룹 목록을 다시 받는다(상세와 같은 공용 훅).
  const regularGroupIds = useMemo(() => regularAgents.map((a) => a.groupId), [regularAgents]);
  useRefetchGroupsIfUnknown(regularGroupIds, groupsData);
  const personalAgents = useMemo(
    () => (agents.data ?? []).filter((a) => a.type === 'PERSONAL').sort((x, y) => x.name.localeCompare(y.name, 'ko')),
    [agents.data],
  );
  // 화면 줄 — 그룹이 없으면 평평한 목록, 있으면 머리줄이 낀 목록(개인 비서는 따로 아래).
  const rows = useMemo(
    () =>
      buildGroupedRows(
        regularAgents.map((a) => ({ id: a.id, groupId: a.groupId ?? null })),
        groups,
        { dragging, personal: personalAgents },
      ),
    [regularAgents, groups, dragging, personalAgents],
  );
  // 개인 비서 구역을 뺀 줄 — 끌기·이동 계산과 놓을 자리(SortableContext)의 대상이다.
  const sortableRows = useMemo(() => {
    const at = rows.findIndex((r) => r.id === 'group:personal');
    if (at >= 0) return rows.slice(0, at);
    // 개인 비서 머리줄이 없는(그룹 없는) 평평한 목록에서는 개인 비서 줄만 걸러 낸다.
    const personalIds = new Set(personalAgents.map((a) => a.id));
    return rows.filter((r) => !(r.kind === 'item' && personalIds.has(r.itemId)));
  }, [rows, personalAgents]);
  // 접힌 그룹 머리줄 id(`group:3`·`group:none`·`group:personal`) — 처음엔 모두 펼침. 이슈 목록 그룹 접기와 같은 꼴이다(WP-2961).
  // 지금 있는 머리줄 id 만 유효 — 지워진 그룹의 id 가 접힘 모음에 남지 않게 훅이 알아서 덜어 낸다. expandGroup 은 접힌 그룹으로 옮긴 뒤 펴 주는 데 쓴다(WP-2961 리뷰 후속).
  const headerIds = useMemo(() => headerIdsOf(rows), [rows]);
  const [collapsed, toggleCollapse, expandGroup] = useToggleSet<string>(headerIds);
  // 실제로 그리는 줄 — 접힌 그룹의 에이전트·빈 줄을 뺀다. 이동·저장·낭독 계산은 접힘과 무관하게 전체 rows/sortableRows 로 한다.
  const shownRows = useMemo(() => visibleGroupRows(rows, collapsed), [rows, collapsed]);
  // 놓을 자리(SortableContext) id 는 보이는 줄만 — DOM 에 없는 줄을 넣으면 dnd-kit 이 못 찾는 항목을 계산한다(순서 저장은 전체 sortableRows 기준).
  const rowIds = useMemo(() => visibleGroupRows(sortableRows, collapsed).map((r) => r.id), [sortableRows, collapsed]);
  // 그룹이 없으면 소속은 보내지 않는다(옛 동작) — 있으면 순서와 소속을 함께 저장한다.
  // 옮긴 항목(movedId)이 접힌 그룹으로 들어갔으면 그 그룹을 편다 — 안 그러면 줄이 사라지며 키보드 포커스를 잃는다(WP-2961 리뷰 후속).
  // 펴기는 저장(낙관적 갱신)보다 먼저 동기로 일어나, 줄이 한 번도 사라지지 않은 채 새 자리로 옮겨진다.
  const save = useCallback(
    (next: { agentIds: number[]; groupIds: (number | null)[] } | null, movedId: number) => {
      if (!next) return;
      const target = movedHeaderId(next, movedId);
      if (target) expandGroup(target);
      saveOrder(groups.length > 0 ? next : { agentIds: next.agentIds });
    },
    [groups.length, saveOrder, expandGroup],
  );
  // ⋯ 메뉴 위로(-1)/아래로(+1) 이동 — 구역 끝이면 이웃 그룹으로 넘어간다.
  const onMoveBy = useCallback((id: number, delta: -1 | 1) => save(moveByInGroups(sortableRows, id, delta), id), [sortableRows, save]);
  // 끌어 놓기 — 키보드로 접힌 그룹 머리줄(정지 지점)에 놓으면 그 그룹 맨 끝으로 들어가고 그룹이 펴진다(WP-2961).
  // 마우스 끌기는 접힘을 넘기지 않는다 — 끄는 중 미리보기(arrayMove)와 놓인 자리가 같아야 해서다.
  const onDragMove = useCallback(
    (activeId: string, overId: string, viaKeyboard: boolean) =>
      save(moveInGroupedRows(sortableRows, activeId, overId, viaKeyboard ? collapsed : undefined), Number(activeId)),
    [sortableRows, save, collapsed],
  );
  // 그룹 머리줄 메뉴 위로·아래로 — 그룹 순서만 바꾼다.
  const onMoveGroup = useCallback(
    (id: number, delta: -1 | 1) => {
      const ids = groups.map((g) => g.id);
      const at = ids.indexOf(id);
      const to = at + delta;
      if (at < 0 || to < 0 || to >= ids.length) return;
      [ids[at], ids[to]] = [ids[to], ids[at]];
      reorderGroups(ids);
    },
    [groups, reorderGroups],
  );
  // 스크린리더 낭독용 — 줄 id → 이름·자리(머리줄이 있으면 「개발 그룹 2번째 자리」).
  const announcements = useMemo(
    () => ({
      nameOf: (id: string) => {
        const r = rows.find((x) => x.id === id);
        if (r?.kind === 'header') return r.name;
        if (r?.kind === 'empty') return '비어 있는 그룹';
        return agentById.get(Number(id))?.name ?? '에이전트';
      },
      positionTextOf: (id: string) => {
        const r = rows.find((x) => x.id === id);
        // 접힌 그룹의 머리줄은 그 그룹 맨 끝에 넣는 자리다(WP-2961).
        if (r?.kind === 'header') return headerPositionText(r.name, collapsed.has(r.id));
        if (r?.kind === 'empty') return '비어 있는 그룹 자리';
        return groupPositionText(rows, id);
      },
      instructions: 'Space 키로 에이전트를 집고, 위아래 방향키로 자리를 고른 뒤 Space 키로 놓으세요. Esc 키를 누르면 취소됩니다.',
    }),
    [rows, agentById, collapsed],
  );
  // 공통 비서 상태 — 표 배지 + 공통 비서 지정 배너.
  const ws = useWorkspaceAssistant();
  const isEmpty = !agents.isLoading && !agents.isError && (agents.data ?? []).length === 0;
  // WP-2476: 0건일 때만 숨은 개인 비서가 실제로 있는지 따로 조회한다 — 있을 때만 「개인 비서 표시」 힌트를 보이고,
  // 조회 실패·0건이면 힌트 없이 빈 행 문구만 보인다. 1건 이상이면 조회하지 않아 요청이 늘지 않는다.
  // 개인 비서만 센다 — 두 조회 사이에 다른 관리자가 일반 에이전트를 만들면 그 행이 섞여 들어와 힌트가 거짓이 된다.
  // 스위치를 켜면 표 목록과 같은 키(list(true))라 0건일 때 이 값도 비어 힌트가 저절로 사라진다 — 조건은 enabled 한 곳에만 둔다.
  const hiddenPersonal = useAgents(true, { enabled: isEmpty && !includePersonal });
  const hasHiddenPersonal = (hiddenPersonal.data ?? []).some((a) => a.type === 'PERSONAL');
  // 공통 비서 지정 배너 종류(WP-2480) — 표가 행을 보이는 동안(토글 중 이전 목록 포함)만 그 목록으로 판정한다.
  // 조회가 실패하면 표가 오류 행만 보이므로 배너도 숨긴다(표와 배너가 다른 말을 하지 않게).
  // WP-2476: 0건일 때 추가 안내는 표 빈 행 한 곳에만 둔다 — 빈 목록이면 판정 함수가 배너를 숨긴다(배너·빈 행·힌트 3중 노출 방지).
  const designationBanner = assistantDesignationBanner({
    agents: agents.isError ? undefined : agents.data,
    assistantLoaded: ws.data != null,
    assistantAgentUserId: ws.data?.agentUserId,
  });

  // 줄의 가운데 칸들(에이전트·실행 방식·계정·상태·실행 환경·생성일) — 일반·개인 비서 줄이 같이 쓴다.
  const renderCells = (a: AgentResponse) => (
    <>
      <TableCell className="w-full max-w-0">
        {/* 모든 폭에서 이름/이메일 두 줄 고정(WP-2762) — 긴 글은 말줄임, title 로 전체. max-w-0 은 칸이 내용 폭으로 늘어 표가 넘치는 것을 막는다. */}
        <div className="flex items-center gap-2.5">
          {/* 아바타 — 올린 이미지(WP-1222) 또는 이름 첫 글자. AGENT 정체성 색(ai-accent)·둥근 네모, 32px. */}
          <span
            className="relative flex size-8 shrink-0 items-center justify-center rounded-md bg-ai-accent-subtle text-sm font-semibold text-ai-accent"
            aria-hidden
            data-testid={`agent-avatar-${a.id}`}
          >
            <AvatarPicture userId={a.id} name={a.name} px={32} className="rounded-md">
              {a.name.slice(0, 1)}
            </AvatarPicture>
          </span>
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-1.5">
              {/* 행 onClick 과 겹쳐 두 번 이동하지 않게 전파를 막는다. 링크 글자 = 이름 그대로(낭독기 「이름, 링크」).
                  말줄임(truncate)은 링크 자신에 둔다 — 부모에 두면 포커스 링이 잘린다(WP-2529). */}
              <Link
                to={`/settings/agents/${a.id}`}
                onClick={(e) => e.stopPropagation()}
                title={a.name}
                className={`min-w-0 truncate font-medium ${ROW_ENTRY_LINK_CLASS}`}
              >
                {a.name}
              </Link>
              {/* 사용 중지된 AI(삭제 때 기록이 남아 정지된 경우 포함, WP-705) — 상세의 「사용」으로 다시 쓸 수 있다. */}
              {!a.isActive && (
                <Badge variant="secondary" className="shrink-0" data-testid={`agent-inactive-${a.id}`}>
                  사용 중지
                </Badge>
              )}
              {/* 데스크톱 — 이름 옆 공통·개인 배지(일반은 표시 안 함). 모바일은 오른쪽 둘째 줄에 있다. */}
              {(a.type === 'WORKSPACE' || a.type === 'PERSONAL') && (
                <span className="hidden shrink-0 md:inline-flex" data-testid={`agent-type-${a.id}`}>
                  <AgentTypeBadge agent={a} />
                </span>
              )}
            </div>
            {/* 아이디 · 이메일 — 한 줄 말줄임 */}
            <div className="truncate text-xs text-muted-foreground" title={agentContact(a)} data-testid={`agent-contact-${a.id}`}>
              {agentContact(a)}
            </div>
          </div>
          <AgentMobileRuntime agent={a} summary={summaryOf(a.id)} />
        </div>
      </TableCell>
      <TableCell className="hidden md:table-cell" data-testid={`agent-runtime-cell-${a.id}`}>
        <AgentRunModeCell agent={a} summary={summaryOf(a.id)} />
      </TableCell>
      <TableCell className="hidden xl:table-cell" data-testid={`agent-account-cell-${a.id}`}>
        <AgentAccountCell agentId={a.id} account={accountByAgentId.get(a.id) ?? null} />
      </TableCell>
      <TableCell className="hidden md:table-cell" data-testid={`agent-runtime-state-cell-${a.id}`}>
        <AgentRunStateCell agent={a} summary={summaryOf(a.id)} />
      </TableCell>
      <TableCell className="hidden xl:table-cell" data-testid={`agent-runtime-location-cell-${a.id}`}>
        <AgentRunLocationCell agent={a} summary={summaryOf(a.id)} />
      </TableCell>
      <TableCell className="hidden text-xs text-muted-foreground 2xl:table-cell">
        {formatDateOnly(a.createdAt)}
      </TableCell>
    </>
  );

  // 새 그룹 줄 — 「+ 그룹」·행 ⋯ › 「새 그룹…」이 연다. 행 메뉴로 열었으면 Esc 로 그 행의 ⋯ 단추에 포커스를 돌려주고, 머리 단추로 열었으면 열기 전 포커스로 돌아간다.
  const agentIdOfNewGroup = newGroup?.ownerId;
  const createRow = newGroup ? (
    <AgentGroupCreateRow
      key="group-create-row"
      focusKey={openTick}
      onCancel={closeNewGroup}
      returnFocusTo={
        agentIdOfNewGroup != null
          ? () => document.querySelector<HTMLElement>(`[data-testid="agent-menu-${agentIdOfNewGroup}"]`)
          : () => findGroupAddOpener('agent')
      }
      onSubmit={async (name) => {
        const created = await createGroup.mutateAsync({ name, agentId: newGroup.ownerId });
        markCreated(created.id);
      }}
    />
  ) : null;
  return (
    // 탭 본문 전체가 「목록」 도움말 절로 이어진다(WP-1507) — 더 좁은 칸(개인 비서 표시)은 안쪽에서 덮는다.
    <div className="space-y-6" data-help="agents.list">
      {/* 지금 해야 할 일 배너 — 공통 비서가 없으면 지정 안내, 사용 중지·외부 실행 에이전트만 있으면 먼저 바꾸라는 안내(WP-2480).
          개인 비서만 있으면 지정할 길이 없어 숨긴다. 이유(공통 비서가 없으면…)는 매뉴얼 도움말로 옮겼다. */}
      {designationBanner ? (
        <div
          data-testid="workspace-assistant-empty"
          data-kind={designationBanner}
          className="rounded-md border border-warning/40 bg-warning/10 px-4 py-3 text-sm text-warning-foreground"
        >
          {DESIGNATION_BANNER_TEXT[designationBanner]}
        </div>
      ) : null}

      <div className="rounded-md border">
        <SortableTable
          rowIds={rowIds}
          onMove={onDragMove}
          announcements={announcements}
          // 머리줄은 건너뛰되 접힌 그룹의 머리줄은 정지 지점으로 남긴다 — 거기 놓으면 그 그룹 맨 끝으로 들어간다(WP-2961).
          keyboardSkipId={(id) => isSkippedHeaderId(id, collapsed)}
          onDragStart={() => setDragging(true)}
          onDragEnd={() => setDragging(false)}
        >
        {/* 아주 넓은 화면(xl)만 칸 너비를 고정 비율로(table-fixed) — 긴 이름·사유가 옆 칸을 밀지 않게(계정 탭과 같은 처리).
            퍼센트 칸 합은 100% 미만으로 둬 고정 칸(손잡이·메뉴)이 남은 폭을 쓰게 한다 — 칸을 더하거나 폭을 바꾸면 합을 다시 본다. */}
        <Table aria-label="에이전트 목록" className="break-keep xl:table-fixed">
          <TableHeader>
            <TableRow>
              {/* 손잡이 칸 — 좁은 폭(md 미만)은 끌기가 스크롤과 겹쳐 숨기고 ⋯ 메뉴가 대신한다. */}
              <TableHead className="hidden w-8 md:table-cell">
                <span className="sr-only">순서</span>
              </TableHead>
              <TableHead className="xl:w-[30%]">에이전트</TableHead>
              {/* 폭별 열(WP-2762) — 768~1279px 은 에이전트·실행 방식·상태, 1280px~ 에 계정·실행 환경, 1536px~ 에 생성일.
                  모바일(768 미만)은 에이전트 칸 안 오른쪽에 상태·유형·실행 방식을 두 줄로 모은다. 「아이디」 열은 에이전트 칸 둘째 줄로 합쳤다. */}
              <TableHead className="hidden md:table-cell xl:w-[15%] 2xl:w-[13%]">실행 방식</TableHead>
              {/* 묶인 AI 계정 이름(WP-1513) — 어느 계정으로 도는지 상세에 들어가지 않고 본다. */}
              <TableHead className="hidden xl:table-cell xl:w-[15%] 2xl:w-[13%]">계정</TableHead>
              <TableHead className="hidden md:table-cell xl:w-[15%] 2xl:w-[13%]">상태</TableHead>
              <TableHead className="hidden xl:table-cell xl:w-[15%] 2xl:w-[13%]">실행 환경</TableHead>
              <TableHead className="hidden 2xl:table-cell 2xl:w-[10%]">생성일</TableHead>
              <TableHead className="w-14">
                <span className="sr-only">메뉴</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {agents.isLoading ? (
              <TableRow>
                <TableCell colSpan={COLUMN_COUNT} className="py-8 text-center text-muted-foreground">
                  로딩 중…
                </TableCell>
              </TableRow>
            ) : agents.isError ? (
              <TableRow>
                <TableCell colSpan={COLUMN_COUNT} className="py-8 text-center text-destructive">
                  목록을 불러오지 못했습니다
                </TableCell>
              </TableRow>
            ) : isEmpty && groups.length === 0 ? (
              // 에이전트·그룹이 모두 없을 때만 「에이전트 없음」 — 그룹만 있으면 머리줄·「비어 있음」을 그려 방금 만든 그룹이 보이게 한다(계정 탭과 같다).
              <>
              {createRow}
              <TableEmptyRow
                colSpan={COLUMN_COUNT}
                icon={Bot}
                message="에이전트 없음"
                description={
                  hasHiddenPersonal ? (
                    <span data-testid="agent-personal-hint">
                      개인 비서는 「개인 비서 표시」를 켜면 보입니다.
                    </span>
                  ) : (
                    'AI 에이전트를 만들어 이슈나 채팅에 배정해 보세요.'
                  )
                }
                emptyAction={
                  <Button size="sm" onClick={() => onCreateOpenChange(true)}>
                    <Plus className="mr-1.5 size-4" aria-hidden="true" />
                    새 에이전트
                  </Button>
                }
              />
              </>
            ) : (
              withCreateRow([...shownRows.map((row) => {
                if (row.kind === 'header') {
                  const idx = groups.findIndex((g) => g.id === row.groupId);
                  return (
                    <AgentGroupHeaderRow
                      key={row.id}
                      rowId={row.id}
                      groupId={row.groupId}
                      name={row.name}
                      count={row.count}
                      fixed={row.fixed}
                      droppable={row.id !== 'group:personal'}
                      collapsed={collapsed.has(row.id)}
                      onToggleCollapse={toggleCollapse}
                      isFirst={idx === 0}
                      isLast={idx === groups.length - 1}
                      highlighted={row.groupId != null && row.groupId === highlightId}
                      onMove={onMoveGroup}
                      onRename={(id, name) => renameGroup.mutateAsync({ id, name })}
                      onDelete={groupDelete.onDelete}
                      onDeleteCloseAutoFocus={groupDelete.onCloseAutoFocus}
                    />
                  );
                }
                if (row.kind === 'empty') return <AgentGroupEmptyRow key={row.id} rowId={row.id} groupId={row.groupId} />;
                const a = agentById.get(row.itemId);
                if (!a) return null;
                return (
                  <AgentRow
                    key={a.id}
                    agent={a}
                    // 개인 비서는 순서 대상이 아니다 — 맨 아래 이름순, 손잡이·⋯ 없음(빈 칸).
                    movable={a.type !== 'PERSONAL'}
                    canUp={a.type !== 'PERSONAL' && moveByInGroups(sortableRows, a.id, -1) !== null}
                    canDown={a.type !== 'PERSONAL' && moveByInGroups(sortableRows, a.id, 1) !== null}
                    groups={groups}
                    onMoveBy={onMoveBy}
                    onSetGroup={(groupId) => {
                      // 접힌 그룹으로 옮기면 그 그룹을 펴 줄이 사라지지 않게 한다(WP-2961).
                      expandGroup(headerIdOfGroup(groupId));
                      setGroup.mutate({ userId: a.id, groupId });
                    }}
                    onNewGroup={() => openNewGroup(a.id)}
                    // WP-2529: 행은 포커스 대상(tabindex·aria-label)이 아니다 — 마우스는 행 클릭,
                    // 키보드·스크린 리더는 이름 링크가 진입점(RoleListPage 와 같은 방식)
                    onOpen={() => navigate(`/settings/agents/${a.id}`)}
                  >
                    {renderCells(a)}
                  </AgentRow>
                );
              }),
              // 그룹은 있고 보이는 에이전트가 없을 때 — 「에이전트 없음」 행이 없으니 숨은 개인 비서 안내를 표 끝에 둔다.
              ...(isEmpty && hasHiddenPersonal
                ? [
                    <TableRow key="personal-hint-row" className="hover:bg-transparent">
                      <TableCell colSpan={COLUMN_COUNT} className="whitespace-normal py-3 text-center text-muted-foreground">
                        <span data-testid="agent-personal-hint" className="text-xs">
                          개인 비서는 「개인 비서 표시」를 켜면 보입니다.
                        </span>
                      </TableCell>
                    </TableRow>,
                  ]
                : [])], shownRows, createRow)
            )}
          </TableBody>
        </Table>
        </SortableTable>
      </div>

      <NewAgentDialog open={createOpen} onOpenChange={onCreateOpenChange} />
    </div>
  );
}

/** 줄 공통 속성 — 줄 클릭 열기·순서 이동 처리. */
interface AgentRowProps {
  agent: AgentResponse;
  /** 순서 대상 여부(개인 비서는 false). */
  movable: boolean;
  /** 위로 갈 자리가 있는가 — 없으면 「위로 이동」을 막는다. */
  canUp: boolean;
  /** 아래로 갈 자리가 있는가 — 없으면 「아래로 이동」을 막는다. */
  canDown: boolean;
  groups: AgentGroup[];
  onMoveBy: (id: number, delta: -1 | 1) => void;
  /** 그룹 옮기기 — null 이면 그룹 없음. */
  onSetGroup: (groupId: number | null) => void;
  /** 「+ 새 그룹…」 */
  onNewGroup: () => void;
  onOpen: () => void;
  children: ReactNode;
}

/** 줄 — 순서 대상이면 끌 수 있는 줄, 아니면 손잡이·⋯ 자리가 빈 줄. 훅이 조건부로 불리지 않게 둘을 나눈다. */
function AgentRow(props: AgentRowProps) {
  return props.movable ? <SortableAgentRow {...props} /> : <PlainAgentRow {...props} />;
}

/** 개인 비서 줄 — 손잡이·⋯ 칸은 비워 두고 줄 클릭은 상세로 간다. */
function PlainAgentRow({ agent: a, onOpen, children }: AgentRowProps) {
  return (
    <TableRow className="cursor-pointer" data-testid={`agent-row-${a.id}`} onClick={onOpen}>
      <TableCell className="hidden w-8 px-1 md:table-cell" />
      {children}
      <TableCell className="w-14" />
    </TableRow>
  );
}

/**
 * 끌 수 있는 줄 — 손잡이(md 이상)에서만 끌기가 시작되고, 줄 끝 ⋯ 메뉴(위로/아래로 이동·그룹 옮기기)는 좁은 폭·키보드 대체다.
 * 손잡이·⋯ 칸·메뉴 항목의 누름은 줄 클릭(상세 이동)으로 번지지 않게 전파를 막는다(메뉴는 포털이라 React 이벤트가 줄까지 올라온다).
 */
function SortableAgentRow({ agent: a, canUp, canDown, groups, onMoveBy, onSetGroup, onNewGroup, onOpen, children }: AgentRowProps) {
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } = useSortableItem({ id: String(a.id) });
  const newGroupFocus = useMenuPickFocus(onNewGroup);
  return (
    <TableRow
      ref={setNodeRef}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      className={cn('cursor-pointer', isDragging && 'relative z-10 bg-card shadow-md')}
      data-testid={`agent-row-${a.id}`}
      onClick={onOpen}
    >
      <TableCell className="hidden w-8 px-1 md:table-cell" onClick={(e) => e.stopPropagation()}>
        <button
          type="button"
          ref={setActivatorNodeRef}
          data-testid={`agent-drag-${a.id}`}
          aria-label={`순서 바꾸기: ${a.name}`}
          className="flex h-7 w-5 shrink-0 cursor-grab touch-none items-center justify-center rounded text-muted-foreground hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none active:cursor-grabbing"
          {...attributes}
          {...listeners}
        >
          <GripVertical className="h-4 w-4" />
        </button>
      </TableCell>
      {children}
      <TableCell className="w-14" onClick={(e) => e.stopPropagation()}>
        <DropdownMenu onOpenChange={newGroupFocus.onOpenChange}>
          {/* 새 그룹 이름을 끝낸 Enter 를 길게 누르고 있으면 반복 입력이 ⋯ 로 넘어와 메뉴를 연다 — 반복은 무시한다. */}
          <DropdownMenuTrigger asChild onKeyDown={preventHeldEnter}>
            <Button variant="ghost" size="icon" aria-label={`${a.name} 메뉴`} data-testid={`agent-menu-${a.id}`}>
              <MoreHorizontal className="size-4" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" onClick={(e) => e.stopPropagation()} onCloseAutoFocus={newGroupFocus.onCloseAutoFocus}>
            <DropdownMenuItem disabled={!canUp} onSelect={() => onMoveBy(a.id, -1)} data-testid={`agent-move-up-${a.id}`}>
              <ArrowUp />
              위로 이동
            </DropdownMenuItem>
            <DropdownMenuItem disabled={!canDown} onSelect={() => onMoveBy(a.id, 1)} data-testid={`agent-move-down-${a.id}`}>
              <ArrowDown />
              아래로 이동
            </DropdownMenuItem>
            {/* 메뉴의 현재 소속은 줄이 놓인 구역(모르는 그룹이면 「그룹 없음」 구역)이 아니라 저장된 소속이다 — 캐시에 없는 그룹 소속이어도
                「그룹 없음」을 골라 뺄 수 있게(WP-2916 리뷰 후속). */}
            <AgentGroupMenu itemId={a.id} currentGroupId={a.groupId ?? null} groups={groups} onSelect={onSetGroup} onNewGroup={newGroupFocus.onPick} />
          </DropdownMenuContent>
        </DropdownMenu>
      </TableCell>
    </TableRow>
  );
}
