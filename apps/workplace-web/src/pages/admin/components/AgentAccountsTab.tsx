// 에이전트 화면 「계정」 탭(WP-1451·1465) — 워크스페이스의 AI 계정 목록. 칸: 계정 · 유형 · 5시간 · 주간 · 쓰는 AI(+마지막 사용) · 상태(+실패 이유) · 사용량 확인 · 메뉴.
// 넓은 화면은 칸 너비를 고정 비율로 둔 표, 좁은 화면(md 미만)은 계정 칸 하나에 나머지 값을 쌓아 줄마다 카드처럼 보인다(실행 환경 탭과 같은 방식).
// 목록은 60초마다 다시 받고(useAgentAccounts), 「N분 전」·「N시간 M분 뒤 초기화」는 1분마다 도는 화면 시계(useMinuteNow)로 계산한다. 표시 규칙은 lib/agentAccountUsage.
// 추가 창은 머리 「+ 계정 추가」(createOpen)가, 수정 창·삭제 확인은 줄 끝 ⋯ 메뉴가 연다(좁은 폭도 같은 메뉴 칸). 쓰는 AI 가 있는 계정 삭제는 서버가 409 로 막는다.
// 다시 그리기 비용(WP-1693) — 300줄이면 60초 다시 받기·1분 시계마다 표 전체를 다시 그려 메인 스레드가 200ms 넘게 멈췄다. 줄은 메모해
// 바뀐 계정(구조 공유로 그대로면 같은 참조)·시계가 바뀐 때만 다시 그리고, 시계와 무관한 무거운 조각(⋯ 메뉴·쓰는 AI 칩·상태 배지)도 메모해
// 시계가 돌 때는 시각 글자만 새로 그린다.
// 순서(WP-2822) — 표 왼쪽 ⋮⋮ 손잡이(md 이상)를 끌거나 키보드(Space → ↑/↓ → Space)로, 또는 ⋯ 메뉴 「위로/아래로 이동」(좁은 폭·터치 대체)으로 바꾼다.
// 바꾼 순서는 워크스페이스 전체(모든 관리자)에 같고 계정 고르기에도 그대로 나온다. 낙관적 갱신·실패 롤백·토스트는 useReorderAgentAccounts 가 맡는다.

import {
  type Announcements,
  closestCenter,
  DndContext,
  type DragEndEvent,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
} from '@dnd-kit/core';
import { arrayMove, SortableContext, sortableKeyboardCoordinates, verticalListSortingStrategy } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { ArrowDown, ArrowUp, GripVertical, MoreHorizontal } from 'lucide-react';
import { memo, useCallback, useMemo, useState } from 'react';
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
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { DeleteConfirmDialog } from '@/components/ui/delete-confirm-dialog';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { TableEmptyRow } from '@/components/ui/table-empty';
import { TableSkeletonRows } from '@/components/ui/table-skeleton';
import { useAgentAccounts, useDeleteAgentAccount, useReorderAgentAccounts } from '@/hooks/queries/useAgentAccounts';
import { useLatest } from '@/hooks/useLatest';
import { useMinuteNow } from '@/hooks/useMinuteNow';
import { accountLabel } from '@/lib/agentAccount';
import { checkedText, lastUsedText } from '@/lib/agentAccountUsage';
import { extractApiErrorCode, handleApiError, isConflictError } from '@/lib/api-error';
import { useSortableItem } from '@/lib/dnd/useSortableItem';
import { EMPTY_GLYPH } from '@/lib/formatters';
import { failedWithoutData } from '@/lib/queryFailure';
import { cn } from '@/lib/utils';
import type { AgentAccountBoundAgent, AgentAccountResponse } from '@/types/agentAccount';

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
const IN_USE_MESSAGE = '쓰는 AI 에서 먼저 다른 계정으로 바꿔 주세요';

interface Props {
  /** 머리 「+ 계정 추가」로 여는 창 — 단추는 페이지 머리(AgentManagementPage)에 있다. */
  createOpen: boolean;
  onCreateOpenChange: (open: boolean) => void;
}

export function AgentAccountsTab({ createOpen, onCreateOpenChange }: Props) {
  const accounts = useAgentAccounts();
  const remove = useDeleteAgentAccount();
  // 고칠 계정 — null 이면 닫힘. 추가는 머리 단추(createOpen)가 연다.
  const [editing, setEditing] = useState<AgentAccountResponse | null>(null);
  // 삭제를 확인할 계정 — null 이면 확인 창 닫힘.
  const [deleting, setDeleting] = useState<AgentAccountResponse | null>(null);
  // 줄의 시계 — 1분마다 바뀌는 「지금」(useMinuteNow 가 setInterval 로 갱신·정리). 받은 시각(dataUpdatedAt)을 쓰면 다시 받기가 멈추거나
  // 실패할 때(창이 뒤에 있음·오류) 남은 시간이 굳는다. 초기화 문구·「사용량 확인」·「마지막 사용」 상대 시각이 같은 now 를 써 한 줄이 한 시계로 움직인다.
  const { now } = useMinuteNow('minute');
  const rows = useMemo(() => accounts.data ?? [], [accounts.data]);
  const saveOrder = useReorderAgentAccounts().mutate;

  // 최신 줄 목록 — 줄마다 새 함수를 내리지 않으려고(WP-1693 메모) 이동 처리기는 ref 로 최신 줄을 읽는다.
  const rowsRef = useLatest(rows);
  // 끌기 항목 id — 순서·구성이 같으면 같은 배열을 유지한다. 60초 다시 받기가 한 계정의 사용량만 바꿔도 새 배열을 넘기면
  // SortableContext 값이 바뀌어 메모한 모든 줄(useSortable)이 다시 그려진다(WP-1693 회귀).
  const rowIdKey = rows.map((a) => a.id).join(',');
  const rowIds = useMemo(() => (rowIdKey ? rowIdKey.split(',').map(Number) : []), [rowIdKey]);

  // id 를 to 자리로 옮겨 저장한다 — 메뉴 이동·끌어 놓기가 함께 쓴다. 범위 밖·같은 자리는 무시(보낼 순서가 그대로다).
  const moveTo = useCallback(
    (id: number, to: (ids: number[], from: number) => number) => {
      const ids = rowsRef.current.map((a) => a.id);
      const from = ids.indexOf(id);
      const target = from < 0 ? -1 : to(ids, from);
      if (target < 0 || target >= ids.length || target === from) return;
      saveOrder(arrayMove(ids, from, target));
    },
    [rowsRef, saveOrder],
  );

  // ⋯ 메뉴 위로(-1)/아래로(+1) 이동 — 끌기의 키보드·터치 대체. 맨 위·맨 아래 밖이면 무시(메뉴가 이미 비활성).
  const onMove = useCallback((id: number, dir: -1 | 1) => moveTo(id, (_ids, from) => from + dir), [moveTo]);

  // 끌기 — 손잡이에서만 시작(distance 8 로 클릭과 구분), 키보드는 Space 집기 → 방향키 → Space 놓기.
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 8 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );
  // 놓기 — 놓을 자리가 없거나 자기 자리면 무시한다.
  const handleDragEnd = useCallback(
    ({ active, over }: DragEndEvent) => {
      if (!over) return;
      moveTo(Number(active.id), (ids) => ids.indexOf(Number(over.id)));
    },
    [moveTo],
  );
  // 스크린리더 안내 — 집기·자리 위·놓기·취소를 계정 이름(라벨)과 자리 번호로 알린다.
  const accessibility = useMemo(() => {
    // 안내 문구는 끌기 중에 만들어진다 — ref 로 그때의 최신 줄을 읽어, 목록이 바뀔 때마다 DndContext 설정을 새로 만들지 않는다.
    const nameOf = (id: string | number) => rowsRef.current.find((a) => a.id === id)?.label ?? '계정';
    const positionOf = (id: string | number) => rowsRef.current.findIndex((a) => a.id === id) + 1;
    const announcements: Announcements = {
      onDragStart: ({ active }) => `${nameOf(active.id)} 계정을 집었습니다. 지금 ${positionOf(active.id)}번째 자리입니다.`,
      onDragOver: ({ active, over }) => {
        if (over?.id === active.id) return undefined;
        return over
          ? `${nameOf(active.id)} 계정이 ${positionOf(over.id)}번째 자리 위에 있습니다.`
          : `${nameOf(active.id)} 계정이 놓을 자리 밖에 있습니다.`;
      },
      onDragEnd: ({ active, over }) =>
        over && over.id !== active.id
          ? `${nameOf(active.id)} 계정을 놓았습니다.`
          : `${nameOf(active.id)} 계정을 놓았습니다. 순서는 그대로입니다.`,
      onDragCancel: ({ active }) => `${nameOf(active.id)} 계정 이동을 취소했습니다.`,
    };
    return { announcements, screenReaderInstructions: SCREEN_READER_INSTRUCTIONS };
  }, [rowsRef]);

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

  return (
    // 탭 본문 전체가 「계정」 도움말 절로 이어진다(WP-1507). 줄 메뉴·대화상자는 각자 더 좁은 절을 단다.
    <div className="space-y-6" data-help="agents.accounts">
      <div className="rounded-md border">
        {/* 아주 넓은 화면(xl)만 칸 너비를 고정 비율로(table-fixed) — 긴 이름·이유가 옆 칸을 밀지 않게.
            그보다 좁은 표(md~lg, 본문 폭 700px 안팎)에서 고정 비율이면 유형 배지가 옆 칸을 덮어, 유형 칸을 숨기고(배지는 이름 옆) 자동 배치로 둔다.
            break-keep — 한글 낱말 가운데서 줄이 끊기지 않게(「초기 / 화」). */}
        <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={handleDragEnd} accessibility={accessibility}>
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
              <TableHead className="hidden md:table-cell xl:w-[12%]">5시간</TableHead>
              <TableHead className="hidden md:table-cell xl:w-[14%]">주간</TableHead>
              <TableHead className="hidden md:table-cell xl:w-[17%]">쓰는 AI</TableHead>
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
            ) : rows.length === 0 ? (
              <TableEmptyRow colSpan={COLUMNS} message="계정 없음" />
            ) : (
              // 처리기는 setState 그대로 넘긴다(참조 고정) — 줄마다 새 함수를 만들면 메모한 줄이 늘 다시 그려진다(WP-1693).
              // onMove 도 useCallback 으로 고정 — 줄에는 처음·끝 여부(불리언)만 내린다.
              <SortableContext items={rowIds} strategy={verticalListSortingStrategy}>
                {rows.map((a, i) => (
                  <AccountRow
                    key={a.id}
                    account={a}
                    now={now}
                    isFirst={i === 0}
                    isLast={i === rows.length - 1}
                    onEdit={setEditing}
                    onDelete={setDeleting}
                    onMove={onMove}
                  />
                ))}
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
        description={`「${deleting?.label ?? ''}」 계정을 삭제해요. 되돌릴 수 없어요.`}
        impact={deleting && deleting.agents.length > 0 ? `이 계정을 쓰는 AI 가 ${deleting.agents.length}명 있어요 — ${IN_USE_MESSAGE}.` : null}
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
  isFirst,
  isLast,
  onEdit,
  onDelete,
  onMove,
}: {
  account: AgentAccountResponse;
  now: Date;
  /** 맨 위 줄 — 메뉴 「위로 이동」을 막는다. */
  isFirst: boolean;
  /** 맨 아래 줄 — 메뉴 「아래로 이동」을 막는다. */
  isLast: boolean;
  onEdit: AccountAction;
  onDelete: AccountAction;
  onMove: AccountMove;
}) {
  // 손잡이에서만 끌기가 시작된다(⋯ 메뉴·링크와 제스처 분리).
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } = useSortableItem({ id: a.id });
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
        <AccountMenu account={a} isFirst={isFirst} isLast={isLast} onEdit={onEdit} onDelete={onDelete} onMove={onMove} />
      </TableCell>
    </TableRow>
  );
});

/** 줄 끝 ⋯ 메뉴(수정·위로/아래로 이동·삭제) — 시계와 무관해 메모한다(WP-1693). 줄마다 Radix 메뉴가 있어 300줄을 함께 다시 그리면 비싸다. */
const AccountMenu = memo(function AccountMenu({
  account: a,
  isFirst,
  isLast,
  onEdit,
  onDelete,
  onMove,
}: {
  account: AgentAccountResponse;
  isFirst: boolean;
  isLast: boolean;
  onEdit: AccountAction;
  onDelete: AccountAction;
  onMove: AccountMove;
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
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
      <DropdownMenuContent align="end" data-help="agents.accounts.menu">
        <DropdownMenuItem onSelect={() => onEdit(a)} data-testid={`agent-account-edit-${a.id}`}>
          수정
        </DropdownMenuItem>
        {/* 끌기의 키보드·좁은 폭(손잡이 숨김) 대체 — 맨 위·맨 아래에서는 막는다. */}
        <DropdownMenuItem disabled={isFirst} onSelect={() => onMove(a.id, -1)} data-testid={`agent-account-move-up-${a.id}`}>
          <ArrowUp />
          위로 이동
        </DropdownMenuItem>
        <DropdownMenuItem disabled={isLast} onSelect={() => onMove(a.id, 1)} data-testid={`agent-account-move-down-${a.id}`}>
          <ArrowDown />
          아래로 이동
        </DropdownMenuItem>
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
