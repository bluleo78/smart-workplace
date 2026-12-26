// 에이전트 화면 「계정」 탭(WP-1451·1465) — 워크스페이스의 AI 계정 목록. 칸: 계정 · 유형 · 5시간 · 주간 · 쓰는 AI(+마지막 사용) · 상태(+실패 이유) · 사용량 확인 · 메뉴.
// 넓은 화면은 칸 너비를 고정 비율로 둔 표, 좁은 화면(md 미만)은 계정 칸 하나에 나머지 값을 쌓아 줄마다 카드처럼 보인다(실행 환경 탭과 같은 방식).
// 목록은 60초마다 다시 받고(useAgentAccounts), 「N분 전」·「N시간 M분 뒤 초기화」는 1분마다 도는 화면 시계(useMinuteNow)로 계산한다. 표시 규칙은 lib/agentAccountUsage.
// 추가 창은 머리 「+ 계정 추가」(createOpen)가, 수정 창·삭제 확인은 줄 끝 ⋯ 메뉴가 연다(좁은 폭도 같은 메뉴 칸). 쓰는 AI 가 있는 계정 삭제는 서버가 409 로 막는다.
// 다시 그리기 비용(WP-1693) — 300줄이면 60초 다시 받기·1분 시계마다 표 전체를 다시 그려 메인 스레드가 200ms 넘게 멈췄다. 줄은 메모해
// 바뀐 계정(구조 공유로 그대로면 같은 참조)·시계가 바뀐 때만 다시 그리고, 시계와 무관한 무거운 조각(⋯ 메뉴·쓰는 AI 칩·상태 배지)도 메모해
// 시계가 돌 때는 시각 글자만 새로 그린다.
// 순서(WP-2822) — 표 왼쪽 ⋮⋮ 손잡이(md 이상)를 끌거나 키보드(Space → ↑/↓ → Space)로, 또는 ⋯ 메뉴 「위로/아래로 이동」(좁은 폭·터치 대체)으로 바꾼다.
// 바꾼 순서는 워크스페이스 전체(모든 관리자)에 같고 계정 고르기에도 그대로 나온다. 낙관적 갱신·실패 롤백·토스트는 useReorderAgentAccounts 가 맡는다.
// 그룹(WP-2905) — 에이전트 목록의 그룹(WP-2916)과 같은 꼴. 그룹이 없으면 지금과 같은 평평한 목록이고, 하나라도 있으면 그룹 순서대로 머리줄(「이름 · 개수」+ ⋯)이 끼며
// 「그룹 없음」이 맨 아래(비면 숨김, 끄는 중에는 놓을 자리로 보임)에 온다. 머리 「+ 그룹」(AgentManagementPage)은 newGroupRequest 로 새 그룹 이름 입력을 연다.
// 소속은 줄 위치(위쪽 가장 가까운 머리줄)로 정해져 끌어 놓기·⋯ 메뉴 이동이 순서와 소속을 함께 저장한다(components/sortable/groupedRows). 줄 id 는 문자열(계정 id·group:<id>·empty:<id>).

import {
  type Announcements,
  closestCenter,
  DndContext,
  type DragEndEvent,
  type KeyboardCoordinateGetter,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
} from '@dnd-kit/core';
import { SortableContext, verticalListSortingStrategy } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { useQueryClient } from '@tanstack/react-query';
import { ArrowDown, ArrowUp, GripVertical, KeyRound, MoreHorizontal, Plus } from 'lucide-react';
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { toast } from 'sonner';

import { LoadErrorState } from '@/components/LoadErrorState';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/overlay/dropdown-menu';
import {
  buildGroupedRows,
  type GroupedOrder,
  groupPositionText,
  type GroupRow,
  headerIdOfGroup,
  headerIdsOf,
  headerPositionText,
  isSkippedHeaderId,
  moveByInGroups,
  movedHeaderId,
  moveInGroupedRows,
  visibleGroupRows,
} from '@/components/sortable/groupedRows';
import { createSkippingKeyboardCoordinates, isKeyboardDrag } from '@/components/sortable/keyboardCoordinates';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { DeleteConfirmDialog } from '@/components/ui/delete-confirm-dialog';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { TableEmptyRow } from '@/components/ui/table-empty';
import { TableSkeletonRows } from '@/components/ui/table-skeleton';
import {
  agentAccountGroupKeys,
  useAgentAccountGroups,
  useCreateAgentAccountGroup,
  useDeleteAgentAccountGroup,
  useRenameAgentAccountGroup,
  useReorderAgentAccountGroups,
  useSetAgentAccountGroup,
} from '@/hooks/queries/useAgentAccountGroups';
import { useAgentAccounts, useDeleteAgentAccount, useReorderAgentAccounts } from '@/hooks/queries/useAgentAccounts';
import { useLatestLayout } from '@/hooks/useLatest';
import { useMinuteNow } from '@/hooks/useMinuteNow';
import { useToggleSet } from '@/hooks/useToggleSet';
import { accountLabel } from '@/lib/agentAccount';
import { checkedText, lastUsedText } from '@/lib/agentAccountUsage';
import { extractApiErrorCode, handleApiError, isConflictError } from '@/lib/api-error';
import { preventHeldEnter } from '@/lib/busyControl';
import { useSortableItem } from '@/lib/dnd/useSortableItem';
import { EMPTY_GLYPH } from '@/lib/formatters';
import { failedWithoutData } from '@/lib/queryFailure';
import { cn } from '@/lib/utils';
import type { AgentAccountBoundAgent, AgentAccountGroup, AgentAccountResponse } from '@/types/agentAccount';

import { AgentGroupCreateRow, AgentGroupEmptyRow, AgentGroupHeaderRow } from './agent-list/AgentGroupHeaderRow';
import { AgentGroupMenu } from './agent-list/AgentGroupMenu';
import { findGroupAddOpener } from './agent-list/findGroupAddOpener';
import { useAgentGroupDelete } from './agent-list/useAgentGroupDelete';
import { useMenuPickFocus } from './agent-list/useMenuPickFocus';
import { useNewGroupRow } from './agent-list/useNewGroupRow';
import { AgentAccountDialog } from './AgentAccountDialog';
import { AccountStatusCell, AccountUsagePair, AccountUsageTableCells } from './AgentAccountUsageParts';

/** 쓰는 AI 칸에 이름을 보일 최대 수 — 넘으면 「외 N명」(실행 환경 탭과 같다). 좁은 폭에서 줄이 넘치지 않게. */
const MAX_AGENT_CHIPS = 3;

/** 표 열 수 — 로딩·빈·오류 행의 colSpan(손잡이·계정·유형·5시간·주간·쓰는 AI·상태·사용량 확인·⋯ 메뉴). */
const COLUMNS = 9;

/** 손잡이 스크린리더 사용법(dnd-kit 기본 영어 문구 대체) — 프로젝트 「상태」 순서 바꾸기와 같은 말투. */
const SCREEN_READER_INSTRUCTIONS = {
  draggable: 'Space 키로 계정을 집고, 위아래 방향키로 자리를 고른 뒤 Space 키로 놓으세요. Esc 키를 누르면 취소됩니다.',
};

/** 쓰는 AI 가 있는 계정 삭제 거절(409) 코드 — 서버 AgentAccountInUseException.CODE. */
const IN_USE_CODE = 'AGENT_ACCOUNT_IN_USE';

/** 쓰는 AI 가 있어 삭제가 막혔을 때 안내. */
const IN_USE_MESSAGE = '쓰는 AI에서 먼저 다른 계정으로 바꿔 주세요';

/** 그룹을 아직 못 받았을 때도 같은 빈 배열을 써서 아래 메모가 매 렌더 다시 계산되지 않게 한다. */
const NO_GROUPS: AgentAccountGroup[] = [];

/** 줄 data-testid·그룹 부품 접두어 — 에이전트 목록의 그룹 부품(agent-…)과 겹치지 않게. */
const TEST_ID_PREFIX = 'agent-account';

/**
 * 머리줄·「비어 있음」 줄의 가운데 빈 칸 — 계정 줄의 가운데 칸(유형·5시간·주간·쓰는 AI·상태·사용량 확인)과 같은 숨김 클래스여야 ⋯ 가 같은 세로선에 선다.
 * 한도 없는 계정의 5시간·주간 합친 칸(colSpan 2)도 같은 두 칸을 차지하므로 칸 수는 같다.
 */
const SPACER_CLASSES = [
  'hidden xl:table-cell',
  'hidden md:table-cell',
  'hidden md:table-cell',
  'hidden md:table-cell',
  'hidden md:table-cell',
  'hidden md:table-cell',
] as const;

/** 머리줄·빈 줄 이름 칸 — 계정 표의 이름 칸처럼 내용 폭(최대 14rem)이다(에이전트 표의 남는 폭 칸 대신). 긴 그룹 이름은 말줄임. */
const NAME_CELL_CLASS = 'max-w-56 min-w-0';


interface Props {
  /** 머리 「+ 계정 추가」로 여는 창 — 단추는 페이지 머리(AgentManagementPage)에 있다. */
  createOpen: boolean;
  onCreateOpenChange: (open: boolean) => void;
  /** 머리 「+ 그룹」을 누른 횟수 — 값이 바뀔 때마다 새 그룹 이름 입력을 연다(단추는 페이지 머리에 있다). 탭에 들어온 때의 값은 무시한다. */
  newGroupRequest?: number;
}

export function AgentAccountsTab({ createOpen, onCreateOpenChange, newGroupRequest = 0 }: Props) {
  const accounts = useAgentAccounts();
  const remove = useDeleteAgentAccount();
  // 고칠 계정 — null 이면 닫힘. 추가는 머리 단추(createOpen)가 연다.
  const [editing, setEditing] = useState<AgentAccountResponse | null>(null);
  // 삭제를 확인할 계정 — null 이면 확인 창 닫힘.
  const [deleting, setDeleting] = useState<AgentAccountResponse | null>(null);
  // 줄의 시계 — 1분마다 바뀌는 「지금」(useMinuteNow 가 setInterval 로 갱신·정리). 받은 시각(dataUpdatedAt)을 쓰면 다시 받기가 멈추거나
  // 실패할 때(창이 뒤에 있음·오류) 남은 시간이 굳는다. 초기화 문구·「사용량 확인」·「마지막 사용」 상대 시각이 같은 now 를 써 한 줄이 한 시계로 움직인다.
  const { now } = useMinuteNow('minute');
  const list = useMemo(() => accounts.data ?? [], [accounts.data]);
  const saveOrder = useReorderAgentAccounts().mutate;

  // 그룹(WP-2905) — 그룹 목록·만들기·이름 바꾸기·순서·삭제·계정의 그룹 바꾸기. 이름 중복(409)은 훅이 토스트 대신 던져 이름 입력 아래 문구가 된다.
  const groupsQuery = useAgentAccountGroups();
  const groupsData = groupsQuery.data;
  const groups = groupsData ?? NO_GROUPS;
  const createGroup = useCreateAgentAccountGroup();
  const renameGroup = useRenameAgentAccountGroup();
  const reorderGroups = useReorderAgentAccountGroups().mutate;
  const deleteGroup = useDeleteAgentAccountGroup();
  // 그룹 삭제와 지운 뒤 초점(WP-3674) — 남은 그룹이 없으면 머리 「+ 그룹」.
  const groupDelete = useAgentGroupDelete(deleteGroup.mutateAsync, TEST_ID_PREFIX);
  const setGroup = useSetAgentAccountGroup().mutate;
  // 끄는 동안만 「그룹 없음」 놓을 자리를 보인다 — 비었어도 끌어 넣을 곳이 있게.
  const [dragging, setDragging] = useState(false);
  // 「+ 그룹」·「+ 새 그룹…」 이름 입력 상태·강조(목록 탭과 공용).
  const { newGroup, openTick, highlightId, open: onNewGroup, close: closeNewGroup, markCreated, withCreateRow } = useNewGroupRow({ request: newGroupRequest, groups });
  const accountById = useMemo(() => new Map(list.map((a) => [a.id, a])), [list]);
  // 목록의 계정이 캐시에 없는 그룹(다른 관리자가 만든 것)을 가리키면 그룹 목록을 다시 받는다 — 같은 id 묶음은 한 번만(받아도 없으면 반복하지 않게).
  const qc = useQueryClient();
  const staleGroupKey = useRef('');
  useEffect(() => {
    if (!groupsData) return;
    const known = new Set(groupsData.map((g) => g.id));
    const missing = [...new Set(list.map((a) => a.groupId).filter((id): id is number => id != null && !known.has(id)))].sort();
    const key = missing.join(',');
    if (key === staleGroupKey.current) return;
    staleGroupKey.current = key;
    if (missing.length > 0) void qc.invalidateQueries({ queryKey: agentAccountGroupKeys.all });
  }, [groupsData, list, qc]);

  // 화면 줄 — 그룹이 없으면 평평한 목록, 있으면 머리줄이 낀 목록. 모르는 그룹 소속은 「그룹 없음」에 둔다(저장에는 원래 소속을 그대로 보낸다).
  const rows = useMemo(
    () =>
      buildGroupedRows(
        list.map((a) => ({ id: a.id, groupId: a.groupId ?? null })),
        groups,
        { dragging },
      ),
    [list, groups, dragging],
  );
  // 맨 처음·맨 끝 계정 — 그 둘만 위로/아래로 갈 자리가 없을 수 있다(나머지는 늘 갈 수 있다). 줄마다 계산하지 않고 두 번만 묻는다.
  const { upBlockedId, downBlockedId } = useMemo(() => {
    const items = rows.filter((r): r is Extract<GroupRow, { kind: 'item' }> => r.kind === 'item');
    const first = items[0];
    const last = items[items.length - 1];
    return {
      upBlockedId: first && moveByInGroups(rows, first.itemId, -1) === null ? first.itemId : null,
      downBlockedId: last && moveByInGroups(rows, last.itemId, 1) === null ? last.itemId : null,
    };
  }, [rows]);

  // 최신 줄·목록 — 줄마다 새 함수를 내리지 않으려고(WP-1693 메모) 이동 처리기·낭독은 ref 로 최신 값을 읽는다.
  const rowsRef = useLatestLayout(rows);
  const listRef = useLatestLayout(list);
  const groupCountRef = useLatestLayout(groups.length);
  // 접힌 그룹 머리줄 id(`group:3`·`group:none`) — 처음엔 모두 펼침. 이슈 목록 그룹 접기와 같은 꼴이다(WP-2961).
  // 지금 있는 머리줄 id 만 유효 — 지워진 그룹의 id 가 접힘 모음에 남지 않게 훅이 알아서 덜어 낸다. expandGroup 은 접힌 그룹으로 옮긴 뒤 펴 주는 데 쓴다(WP-2961 리뷰 후속).
  const headerIds = useMemo(() => headerIdsOf(rows), [rows]);
  const [collapsed, toggleCollapse, expandGroup] = useToggleSet<string>(headerIds);
  const collapsedRef = useLatestLayout(collapsed);
  // 실제로 그리는 줄 — 접힌 그룹의 계정·빈 줄을 뺀다. 이동·저장·낭독·위/아래 가능 판정은 접힘과 무관하게 전체 rows 로 한다.
  const shownRows = useMemo(() => visibleGroupRows(rows, collapsed), [rows, collapsed]);
  // 끌기 항목 id — 순서·구성이 같으면 같은 배열을 유지한다. 60초 다시 받기가 한 계정의 사용량만 바꿔도 새 배열을 넘기면
  // SortableContext 값이 바뀌어 메모한 모든 줄(useSortable)이 다시 그려진다(WP-1693 회귀). 머리줄·빈 줄 id 도 같은 열쇠에 든다.
  // 놓을 자리 id 는 보이는 줄만 — DOM 에 없는 줄은 dnd-kit 이 못 찾는다(WP-2961).
  const rowIdKey = shownRows.map((r) => r.id).join(',');
  const rowIds = useMemo(() => (rowIdKey ? rowIdKey.split(',') : []), [rowIdKey]);

  // 순서·소속 저장 — 그룹이 없으면 소속은 보내지 않는다(옛 동작), 있으면 순서와 소속을 함께 보낸다. 범위 밖·같은 자리(null)는 무시.
  // 옮긴 계정(movedId)이 접힌 그룹으로 들어갔으면 그 그룹을 편다 — 안 그러면 줄이 사라지며 키보드 포커스를 잃는다(WP-2961 리뷰 후속).
  // 펴기는 저장(낙관적 갱신)보다 먼저 동기로 일어나, 줄이 한 번도 사라지지 않은 채 새 자리로 옮겨진다.
  const save = useCallback(
    (next: GroupedOrder | null, movedId: number) => {
      if (!next) return;
      const target = movedHeaderId(next, movedId);
      if (target) expandGroup(target);
      saveOrder(groupCountRef.current > 0 ? { accountIds: next.agentIds, groupIds: next.groupIds } : { accountIds: next.agentIds });
    },
    [saveOrder, groupCountRef, expandGroup],
  );

  // ⋯ 메뉴 위로(-1)/아래로(+1) 이동 — 끌기의 키보드·터치 대체. 구역 끝이면 이웃 그룹으로 넘어간다. 맨 위·맨 아래 밖이면 무시(메뉴가 이미 비활성).
  const onMove = useCallback((id: number, dir: -1 | 1) => save(moveByInGroups(rowsRef.current, id, dir), id), [save, rowsRef]);

  // 머리줄을 건너뛰는 키보드 좌표 계산기 — 접힌 그룹의 머리줄은 정지 지점으로 남긴다(거기 놓으면 그 그룹 맨 끝으로, WP-2961).
  // 접힘은 ref 로 최신을 읽어 계산기를 한 번만 만든다(센서 설정이 매 렌더 새로 만들어지지 않게).
  const coordinateGetter = useCallback<KeyboardCoordinateGetter>(
    (event, args) => createSkippingKeyboardCoordinates((id) => isSkippedHeaderId(id, collapsedRef.current))(event, args),
    [collapsedRef],
  );
  // 끌기 — 손잡이에서만 시작(distance 8 로 클릭과 구분), 키보드는 Space 집기 → 방향키(머리줄은 건너뜀) → Space 놓기.
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 8 } }),
    useSensor(KeyboardSensor, { coordinateGetter }),
  );
  const handleDragStart = useCallback(() => setDragging(true), []);
  const handleDragCancel = useCallback(() => setDragging(false), []);
  // 놓기 — 놓을 자리가 없거나 자기 자리면 무시한다. 줄은 놓는 순간의 화면 줄(끄는 중 보인 「그룹 없음」 자리 포함)로 계산한다.
  const handleDragEnd = useCallback(
    ({ active, over, activatorEvent }: DragEndEvent) => {
      setDragging(false);
      if (!over || over.id === active.id) return;
      // 접힌 그룹 맨 끝 규칙은 키보드 놓기에만 — 마우스는 끄는 중 미리보기(arrayMove) 자리에 놓는다(WP-2961).
      const collapsedTargets = isKeyboardDrag(activatorEvent) ? collapsedRef.current : undefined;
      save(moveInGroupedRows(rowsRef.current, String(active.id), String(over.id), collapsedTargets), Number(active.id));
    },
    [save, rowsRef, collapsedRef],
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
  // 줄 메뉴 「그룹 옮기기」 처리기 — 참조를 고정해 메모한 줄이 깨지지 않게 한다(WP-1693).
  // 접힌 그룹으로 옮기면 그 그룹을 펴 줄이 사라지지 않게 한다(WP-2961).
  const onSetGroup = useCallback(
    (accountId: number, groupId: number | null) => {
      expandGroup(headerIdOfGroup(groupId));
      setGroup({ accountId, groupId });
    },
    [setGroup, expandGroup],
  );

  // 스크린리더 안내 — 집기·자리 위·놓기·취소를 계정 이름(라벨)과 자리(머리줄이 있으면 「개발 그룹 2번째 자리」)로 알린다.
  const accessibility = useMemo(() => {
    // 안내 문구는 끌기 중에 만들어진다 — ref 로 그때의 최신 줄을 읽어, 목록이 바뀔 때마다 DndContext 설정을 새로 만들지 않는다.
    const rowOf = (id: string | number) => rowsRef.current.find((r) => r.id === String(id));
    const nameOf = (id: string | number) => {
      const r = rowOf(id);
      if (r?.kind === 'header') return r.name;
      if (r?.kind === 'empty') return '비어 있는 그룹';
      return listRef.current.find((a) => String(a.id) === String(id))?.label ?? '계정';
    };
    const placeOf = (id: string | number) => {
      const r = rowOf(id);
      // 접힌 그룹의 머리줄은 그 그룹 맨 끝에 넣는 자리다(WP-2961).
      if (r?.kind === 'header') return headerPositionText(r.name, collapsedRef.current.has(r.id));
      if (r?.kind === 'empty') return '비어 있는 그룹 자리';
      return groupPositionText(rowsRef.current, String(id));
    };
    const announcements: Announcements = {
      onDragStart: ({ active }) => `${nameOf(active.id)} 계정을 집었습니다. 지금 ${placeOf(active.id)}입니다.`,
      onDragOver: ({ active, over }) => {
        if (over?.id === active.id) return undefined;
        return over
          ? `${nameOf(active.id)} 계정이 ${placeOf(over.id)} 위에 있습니다.`
          : `${nameOf(active.id)} 계정이 놓을 자리 밖에 있습니다.`;
      },
      onDragEnd: ({ active, over }) =>
        over && over.id !== active.id
          ? `${nameOf(active.id)} 계정을 놓았습니다.`
          : `${nameOf(active.id)} 계정을 놓았습니다. 순서는 그대로입니다.`,
      onDragCancel: ({ active }) => `${nameOf(active.id)} 계정 이동을 취소했습니다.`,
    };
    return { announcements, screenReaderInstructions: SCREEN_READER_INSTRUCTIONS };
  }, [rowsRef, listRef, collapsedRef]);

  // 삭제 — 성공하면 확인 창을 닫고 알린다. 쓰는 AI 가 있으면(409 AGENT_ACCOUNT_IN_USE) 옮길 곳을 안내, 그 밖은 서버 문구.
  const confirmDelete = (a: AgentAccountResponse) =>
    remove.mutate(a.id, {
      onSuccess: () => {
        setDeleting(null);
        toast.success('계정을 삭제했습니다.');
      },
      onError: (e) => {
        setDeleting(null);
        if (isConflictError(e) && extractApiErrorCode(e) === IN_USE_CODE) toast.error(IN_USE_MESSAGE);
        else handleApiError(e, '계정을 삭제하지 못했습니다');
      },
    });

  // 새 그룹 줄 — 「+ 그룹」·행 ⋯ › 「새 그룹…」이 연다. 행 메뉴로 열었으면 Esc 로 그 행의 ⋯ 단추에 포커스를 돌려주고, 머리 단추로 열었으면 열기 전 포커스로 돌아간다.
  const accountIdOfNewGroup = newGroup?.ownerId;
  const createRow = newGroup ? (
    <AgentGroupCreateRow
      key="group-create-row"
      focusKey={openTick}
      testIdPrefix={TEST_ID_PREFIX}
      nameCellClass={NAME_CELL_CLASS}
      spacerClasses={SPACER_CLASSES}
      onCancel={closeNewGroup}
      returnFocusTo={
        accountIdOfNewGroup != null
          ? () => document.querySelector<HTMLElement>(`[data-testid="agent-account-menu-${accountIdOfNewGroup}"]`)
          : () => findGroupAddOpener(TEST_ID_PREFIX)
      }
      onSubmit={async (name) => {
        const created = await createGroup.mutateAsync({ name, accountId: newGroup.ownerId });
        markCreated(created.id);
      }}
    />
  ) : null;
  return (
    // 탭 본문 전체가 「계정」 도움말 절로 이어진다(WP-1507). 줄 메뉴·대화상자는 각자 더 좁은 절을 단다.
    <div className="space-y-6" data-help="agents.accounts">
      <div className="rounded-md border">
        {/* 아주 넓은 화면(xl)만 칸 너비를 고정 비율로(table-fixed) — 긴 이름·이유가 옆 칸을 밀지 않게.
            그보다 좁은 표(md~lg, 본문 폭 700px 안팎)에서 고정 비율이면 유형 배지가 옆 칸을 덮어, 유형 칸을 숨기고(배지는 이름 옆) 자동 배치로 둔다.
            break-keep — 한글 낱말 가운데서 줄이 끊기지 않게(「초기 / 화」). */}
        <DndContext
          sensors={sensors}
          collisionDetection={closestCenter}
          onDragStart={handleDragStart}
          onDragEnd={handleDragEnd}
          onDragCancel={handleDragCancel}
          accessibility={accessibility}
        >
        <Table aria-label="AI 계정 목록" className="break-keep xl:table-fixed">
          <TableHeader>
            <TableRow>
              {/* 손잡이 칸 — 좁은 폭(md 미만)은 끌기가 스크롤과 겹쳐 숨기고 ⋯ 메뉴의 위로/아래로 이동이 대신한다. 32px 고정(비율 칸에서 제외). */}
              <TableHead className="hidden w-8 md:table-cell">
                <span className="sr-only">순서</span>
              </TableHead>
              <TableHead className="xl:w-[15%]">계정</TableHead>
              {/* 좁은 화면은 아래 열을 숨기고 계정 칸 아래로 모은다. */}
              {/* 유형 14% — 가장 긴 배지(「ChatGPT 로그인」 약 106px)가 xl 시작 폭(1280, 표 약 970px)에서도 칸 안(여백 빼고)에 들게. */}
              <TableHead className="hidden xl:table-cell xl:w-[13%]">유형</TableHead>
              {/* 5시간 13% — 지난 창 문구 「초기화됨 · 확인 대기」(약 100px)가 1280 에서도 말줄임 없이 들게(12% 는 98.5px 로 잘렸다, WP-2954). 쓰는 AI 에서 1% 를 옮겼다. */}
              <TableHead className="hidden md:table-cell xl:w-[13%]">5시간</TableHead>
              <TableHead className="hidden md:table-cell xl:w-[14%]">주간</TableHead>
              <TableHead className="hidden md:table-cell xl:w-[16%]">쓰는 AI</TableHead>
              <TableHead className="hidden md:table-cell xl:w-[13%]">상태</TableHead>
              <TableHead className="hidden md:table-cell xl:w-[8%]">사용량 확인</TableHead>
              {/* 메뉴 칸은 비율(3%) 대신 고정 폭 — 좁은 표에서 3% 는 ⋯ 단추(36px)보다 좁아진다. */}
              <TableHead className="w-14">
                <span className="sr-only">메뉴</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {/* 첫 조회 실패는 다시 시도하는 동안에도 안내를 둔다(failedWithoutData) — 받은 줄이 있으면 다시 받기가 실패해도 줄을 그대로 둔다. */}
            {failedWithoutData(accounts) ? (
              <TableRow>
                <TableCell colSpan={COLUMNS}>
                  <LoadErrorState title="계정 목록을 불러오지 못했습니다" queries={[accounts]} testId="agent-account-error" />
                </TableCell>
              </TableRow>
            ) : accounts.isLoading ? (
              <TableSkeletonRows columns={COLUMNS} rows={3} />
            ) : list.length === 0 && failedWithoutData(groupsQuery) ? (
              // 계정 0개에 그룹 조회까지 실패하면 「계정 없음」으로 덮지 않고 오류와 다시 시도를 보인다 — 그룹이 있어도 끝내 안 보이지 않게(WP-2905 리뷰 후속).
              // 로딩 판정보다 먼저 본다 — 다시 시도하는 동안(pending)에도 안내를 두어 스켈레톤으로 번쩍이지 않게(WP-881).
              <TableRow>
                <TableCell colSpan={COLUMNS}>
                  <LoadErrorState title="계정 그룹을 불러오지 못했습니다" queries={[groupsQuery]} testId="agent-account-group-error" />
                </TableCell>
              </TableRow>
            ) : list.length === 0 && groupsQuery.isLoading ? (
              // 계정이 0개면 그룹이 있는지 알아야 「계정 없음」과 그룹 머리줄을 가른다 — 그룹 조회가 끝나기 전엔 스켈레톤.
              <TableSkeletonRows columns={COLUMNS} rows={3} />
            ) : list.length === 0 && groups.length === 0 ? (
              // 계정·그룹이 모두 없을 때만 「계정 없음」 — 계정이 0개여도 그룹이 있으면 머리줄·「비어 있음」을 그려 이름 바꾸기·삭제에 닿게 한다(WP-2905 리뷰).
              <>
                {createRow}
                <TableEmptyRow
                  colSpan={COLUMNS}
                  icon={KeyRound}
                  message="계정 없음"
                  description="AI 에이전트가 사용할 API·구독 계정을 등록하세요."
                  emptyAction={
                    <Button size="sm" onClick={() => onCreateOpenChange(true)}>
                      <Plus className="mr-1.5 size-4" aria-hidden="true" />
                      계정 추가
                    </Button>
                  }
                />
              </>
            ) : (
              // 처리기는 setState·useCallback 로 고정한 것을 넘긴다(참조 고정) — 줄마다 새 함수를 만들면 메모한 줄이 늘 다시 그려진다(WP-1693).
              // 줄에는 갈 수 있는지(불리언)와 소속(숫자·null)만 내린다.
              <SortableContext items={rowIds} strategy={verticalListSortingStrategy}>
                {withCreateRow(shownRows.map((row) => {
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
                        droppable
                        collapsed={collapsed.has(row.id)}
                        onToggleCollapse={toggleCollapse}
                        isFirst={idx === 0}
                        isLast={idx === groups.length - 1}
                        highlighted={row.groupId != null && row.groupId === highlightId}
                        noun="계정"
                        testIdPrefix={TEST_ID_PREFIX}
                        spacerClasses={SPACER_CLASSES}
                        nameCellClassName={NAME_CELL_CLASS}
                        onMove={onMoveGroup}
                        onRename={(id, name) => renameGroup.mutateAsync({ id, name })}
                        onDelete={groupDelete.onDelete}
                        onDeleteCloseAutoFocus={groupDelete.onCloseAutoFocus}
                      />
                    );
                  }
                  if (row.kind === 'empty') {
                    return (
                      <AgentGroupEmptyRow
                        key={row.id}
                        rowId={row.id}
                        groupId={row.groupId}
                        testIdPrefix={TEST_ID_PREFIX}
                        spacerClasses={SPACER_CLASSES}
                        nameCellClassName={NAME_CELL_CLASS}
                      />
                    );
                  }
                  const a = accountById.get(row.itemId);
                  if (!a) return null;
                  return (
                    <AccountRow
                      key={a.id}
                      account={a}
                      now={now}
                      canUp={a.id !== upBlockedId}
                      canDown={a.id !== downBlockedId}
                      // 메뉴의 현재 소속은 줄이 놓인 구역이 아니라 저장된 소속 — 캐시에 없는 그룹 소속이어도 「그룹 없음」으로 뺄 수 있게(WP-2916 리뷰 후속과 같은 규칙).
                      groupId={a.groupId ?? null}
                      groups={groups}
                      onEdit={setEditing}
                      onDelete={setDeleting}
                      onMove={onMove}
                      onSetGroup={onSetGroup}
                      onNewGroup={onNewGroup}
                    />
                  );
                }), shownRows, createRow)}
              </SortableContext>
            )}
          </TableBody>
        </Table>
        </DndContext>
      </div>

      {(createOpen || editing != null) && (
        <AgentAccountDialog
          account={editing}
          onClose={() => {
            setEditing(null);
            onCreateOpenChange(false);
          }}
        />
      )}

      <DeleteConfirmDialog
        open={deleting != null}
        onOpenChange={(o) => !o && setDeleting(null)}
        entityName="계정"
        itemName={deleting?.label ?? ''}
        description={`「${deleting?.label ?? ''}」 계정을 삭제합니다. 되돌릴 수 없습니다.`}
        impact={deleting && deleting.agents.length > 0 ? `이 계정을 쓰는 AI가 ${deleting.agents.length}명 있습니다 — ${IN_USE_MESSAGE}.` : null}
        contentTestId="agent-account-delete-dialog"
        confirmTestId="agent-account-delete-confirm"
        onConfirm={() => deleting && confirmDelete(deleting)}
        data-help="agents.accounts.menu"
      />
    </div>
  );
}

/** 줄 메뉴 처리기 — 고를 계정을 받는다. 화면의 setState 를 그대로 받아 참조가 고정된다(메모가 깨지지 않게). */
type AccountAction = (account: AgentAccountResponse) => void;

/** 줄 메뉴 이동 처리기 — 계정 id 와 방향(-1 위, +1 아래). 화면에서 useCallback 으로 고정해 메모가 깨지지 않게 한다. */
type AccountMove = (id: number, dir: -1 | 1) => void;

/** 줄 메뉴 그룹 옮기기 처리기 — 계정 id 와 옮길 그룹(null=그룹 없음). 화면에서 useCallback 으로 고정한다. */
type AccountSetGroup = (accountId: number, groupId: number | null) => void;

/** 줄 메뉴 「+ 새 그룹…」 처리기 — 계정 id. 화면에서 useCallback 으로 고정한다. */
type AccountNewGroup = (accountId: number) => void;

/** 줄·줄 메뉴가 같이 받는 그룹·이동 속성 — 순서 메뉴(위/아래 가능 여부)와 그룹 옮기기 메뉴 몫. */
interface AccountOrderProps {
  /** 위로 갈 자리가 있는가 — 없으면 메뉴 「위로 이동」을 막는다. */
  canUp: boolean;
  /** 아래로 갈 자리가 있는가 — 없으면 메뉴 「아래로 이동」을 막는다. */
  canDown: boolean;
  /** 저장된 그룹 소속 — 그룹 없음이면 null. 목록에 없는 그룹 id 여도 그대로 넘겨 「그룹 옮기기」에서 「그룹 없음」을 고를 수 있게 한다. */
  groupId: number | null;
  groups: AgentAccountGroup[];
  onMove: AccountMove;
  onSetGroup: AccountSetGroup;
  onNewGroup: AccountNewGroup;
}

/** 상태 칸 — 시계와 무관하고 줄마다 두 벌(넓은 칸·좁은 카드) 그려져, 시계가 돌 때 다시 그리지 않게 메모한다(WP-1693). */
const MemoStatusCell = memo(AccountStatusCell);

/**
 * 계정 한 줄 — 넓은 화면은 칸마다, 좁은 화면은 계정 칸 안에 같은 값을 쌓는다. 끝 칸의 ⋯ 메뉴(수정·삭제)는 두 폭 모두 보인다.
 * 메모한다(WP-1693) — 계정(참조)·시계·처리기가 그대로면 다시 받기에도 그리지 않는다. 시계가 돌면 줄은 다시 그리지만
 * 메뉴·칩·상태 배지는 메모한 조각이라 시각 글자(초기화·사용량 확인·마지막 사용)만 새로 그린다.
 */
const AccountRow = memo(function AccountRow({
  account: a,
  now,
  onEdit,
  onDelete,
  ...order
}: {
  account: AgentAccountResponse;
  now: Date;
  onEdit: AccountAction;
  onDelete: AccountAction;
} & AccountOrderProps) {
  // 손잡이에서만 끌기가 시작된다(⋯ 메뉴·링크와 제스처 분리). 줄 id 는 문자열 — 그룹 머리줄·빈 줄 id 와 같은 목록에 든다.
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } = useSortableItem({ id: String(a.id) });
  // 사용량 확인 — 한도 없는 줄(조회하지 않음)·조회 전이면 null. 넓은 표는 「—」, 좁은 카드는 줄을 생략한다.
  const checked = checkedText(a, now);
  // 쓰는 AI 칸 아래 마지막 사용 — 카드와 넓은 표가 같은 값을 쓴다.
  const lastUsed = lastUsedText(a.usage, now);
  const typeBadge = <Badge variant="secondary">{accountLabel(a.provider)}</Badge>;

  // 상태 칸 — 넓은 표의 칸과 좁은 폭 카드가 같은 것을 쓴다(실패 이유 한 줄까지).
  const status = <MemoStatusCell account={a} />;

  return (
    <TableRow
      ref={setNodeRef}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      data-testid={`agent-account-row-${a.id}`}
      className={cn('align-top', isDragging && 'relative z-10 bg-card shadow-md')}
    >
      {/* 손잡이 칸 — md 이상만. 이름에 계정 라벨을 넣어 스크린리더가 어느 계정인지 안다. */}
      <TableCell className="hidden w-8 px-1 md:table-cell">
        <button
          type="button"
          ref={setActivatorNodeRef}
          data-testid={`agent-account-drag-${a.id}`}
          aria-label={`순서 바꾸기: ${a.label}`}
          className="flex h-7 w-5 shrink-0 cursor-grab touch-none items-center justify-center rounded text-muted-foreground hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none active:cursor-grabbing"
          {...attributes}
          {...listeners}
        >
          <GripVertical className="h-4 w-4" />
        </button>
      </TableCell>
      {/* 계정 칸은 라벨만 — 로그인 계정의 이메일은 수정 창에서 본다(WP-1465). */}
      <TableCell className="min-w-0 whitespace-normal">
        <div className="flex flex-wrap items-center gap-2">
          {/* 한글은 낱말 단위로 줄을 바꾸고(표의 break-keep), 띄어쓰기 없는 긴 이름(이메일 등)만 아무 데서나 끊는다. */}
          <span className="font-medium [overflow-wrap:anywhere]">{a.label}</span>
          {/* xl 미만 전용 — 유형 칸이 숨으니 종류 배지를 이름 옆에. */}
          <span className="xl:hidden" data-testid={`agent-account-type-badge-${a.id}`}>
            {typeBadge}
          </span>
        </div>
        {/* 좁은 화면 전용 — 숨긴 열의 값을 카드처럼 쌓는다. */}
        <div className="mt-2 space-y-2 md:hidden" data-testid={`agent-account-meta-${a.id}`}>
          {status}
          <AccountUsagePair account={a} now={now} />
          <AgentsSummary agents={a.agents} lastUsed={lastUsed} emptyText="쓰는 AI 없음" />
          {checked && <p className="text-xs text-muted-foreground">사용량 확인 {checked}</p>}
        </div>
      </TableCell>
      <TableCell className="hidden xl:table-cell" data-testid={`agent-account-type-${a.id}`}>
        {typeBadge}
      </TableCell>
      {/* 한도 없는 종류는 5시간·주간 두 칸을 합쳐 「한도 없음」을 한 번만 — 같은 말을 두 칸에 되풀이하지 않는다. */}
      <AccountUsageTableCells account={a} now={now} testIdOf={(part) => `agent-account-${part}-${a.id}`} />
      <TableCell className="hidden whitespace-normal md:table-cell" data-testid={`agent-account-agents-${a.id}`}>
        <AgentsSummary agents={a.agents} lastUsed={lastUsed} emptyText="없음" />
      </TableCell>
      <TableCell className="hidden whitespace-normal md:table-cell" data-testid={`agent-account-status-${a.id}`}>
        {status}
      </TableCell>
      <TableCell className="hidden text-xs whitespace-normal text-muted-foreground md:table-cell" data-testid={`agent-account-checked-${a.id}`}>
        {checked ?? EMPTY_GLYPH}
      </TableCell>
      <TableCell>
        <AccountMenu account={a} onEdit={onEdit} onDelete={onDelete} {...order} />
      </TableCell>
    </TableRow>
  );
});

/** 줄 끝 ⋯ 메뉴(수정·위로/아래로 이동·그룹 옮기기·삭제) — 시계와 무관해 메모한다(WP-1693). 줄마다 Radix 메뉴가 있어 300줄을 함께 다시 그리면 비싸다. */
const AccountMenu = memo(function AccountMenu({
  account: a,
  canUp,
  canDown,
  groupId,
  groups,
  onEdit,
  onDelete,
  onMove,
  onSetGroup,
  onNewGroup,
}: {
  account: AgentAccountResponse;
  onEdit: AccountAction;
  onDelete: AccountAction;
} & AccountOrderProps) {
  const newGroupFocus = useMenuPickFocus(() => onNewGroup(a.id));
  return (
    <DropdownMenu onOpenChange={newGroupFocus.onOpenChange}>
      {/* 새 그룹 이름을 끝낸 Enter 를 길게 누르고 있으면 반복 입력이 ⋯ 로 넘어와 메뉴를 연다 — 반복은 무시한다. */}
      <DropdownMenuTrigger asChild onKeyDown={preventHeldEnter}>
        <Button
          variant="ghost"
          size="icon"
          aria-label={`${a.label} 메뉴`}
          data-testid={`agent-account-menu-${a.id}`}
          data-help="agents.accounts.menu"
        >
          <MoreHorizontal className="size-4" />
        </Button>
      </DropdownMenuTrigger>
      {/* 메뉴는 포털로 그려져 줄 밖에 있다 — 열린 메뉴 항목을 만질 때도 같은 절이 보이게 메뉴에도 단다(WP-1507). */}
      <DropdownMenuContent align="end" data-help="agents.accounts.menu" onCloseAutoFocus={newGroupFocus.onCloseAutoFocus}>
        <DropdownMenuItem onSelect={() => onEdit(a)} data-testid={`agent-account-edit-${a.id}`}>
          수정
        </DropdownMenuItem>
        {/* 끌기의 키보드·좁은 폭(손잡이 숨김) 대체 — 맨 위·맨 아래에서는 막고, 그룹 구역 끝이면 이웃 그룹으로 넘어간다. */}
        <DropdownMenuItem disabled={!canUp} onSelect={() => onMove(a.id, -1)} data-testid={`agent-account-move-up-${a.id}`}>
          <ArrowUp />
          위로 이동
        </DropdownMenuItem>
        <DropdownMenuItem disabled={!canDown} onSelect={() => onMove(a.id, 1)} data-testid={`agent-account-move-down-${a.id}`}>
          <ArrowDown />
          아래로 이동
        </DropdownMenuItem>
        {/* 그룹 옮기기 — 그룹이 없어도 「+ 새 그룹…」으로 첫 그룹을 만들 수 있게 늘 둔다. */}
        <AgentGroupMenu
          itemId={a.id}
          testIdPrefix={TEST_ID_PREFIX}
          currentGroupId={groupId}
          groups={groups}
          onSelect={(gid) => onSetGroup(a.id, gid)}
          onNewGroup={newGroupFocus.onPick}
        />
        <DropdownMenuSeparator />
        <DropdownMenuItem variant="destructive" onSelect={() => onDelete(a)} data-testid={`agent-account-delete-${a.id}`}>
          삭제
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
});

/**
 * 쓰는 AI 칸 — 이름 칩(없으면 emptyText), 그 아래 「마지막 사용 N분 전」(기록이 없으면 줄 생략). 모든 종류에 같은 모양.
 * 쓰는 AI 가 없으면 마지막 사용 줄도 뺀다 — 「없음」 아래 사용 시각이 있으면 아직 누가 쓰는 것처럼 읽힌다.
 * 넓은 표는 칸 머리말이 있어 「없음」, 좁은 카드는 머리말이 없어 「쓰는 AI 없음」을 넘긴다.
 */
function AgentsSummary({
  agents,
  lastUsed,
  emptyText,
}: {
  agents: AgentAccountBoundAgent[];
  lastUsed: string | null;
  emptyText: string;
}) {
  return (
    <div className="space-y-1">
      {agents.length > 0 ? (
        <>
          <AgentChips agents={agents} />
          {lastUsed && <p className="text-xs text-muted-foreground">{lastUsed}</p>}
        </>
      ) : (
        <p className="text-xs text-muted-foreground">{emptyText}</p>
      )}
    </div>
  );
}

/**
 * 쓰는 AI — 이름 칩(상세로 가는 링크). 셋이 넘으면 「외 N명」. 칩은 줄을 넘기고 긴 이름은 자른다.
 * 메모한다(WP-1693) — 시계와 무관하고(agents 는 구조 공유로 그대로면 같은 참조) 줄마다 두 벌(넓은 칸·좁은 카드) 그려진다.
 */
const AgentChips = memo(function AgentChips({ agents }: { agents: AgentAccountBoundAgent[] }) {
  const shown = agents.slice(0, MAX_AGENT_CHIPS);
  const rest = agents.length - shown.length;
  return (
    <div className="flex flex-wrap items-center gap-1">
      {shown.map((ag) => (
        <Link
          key={ag.userId}
          to={`/settings/agents/${ag.userId}`}
          title={ag.name}
          className="max-w-32 truncate rounded-md border px-1.5 py-0.5 text-xs hover:bg-accent"
        >
          {ag.name}
        </Link>
      ))}
      {rest > 0 && <span className="text-xs text-muted-foreground">외 {rest}명</span>}
    </div>
  );
});
