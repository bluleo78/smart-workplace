// 에이전트 목록의 그룹 머리줄·「비어 있음」 줄·이름 입력(WP-2916).
// 머리줄은 끌 수 없지만 끌어 놓을 자리라 useSortableItem 으로 등록만 한다(draggable 끔). 데이터 줄과 같은 칸 수·같은 반응형 숨김 클래스를 쓴다(colSpan 금지) —
// 칸 너비가 데이터 줄과 어긋나지 않게 하려는 것.

import { CSS } from '@dnd-kit/utilities';
import { ArrowDown, ArrowUp, MoreHorizontal, Pencil, Trash2 } from 'lucide-react';
import { useState } from 'react';

import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/overlay/dropdown-menu';
import { Button } from '@/components/ui/button';
import { DeleteConfirmDialog } from '@/components/ui/delete-confirm-dialog';
import { Input } from '@/components/ui/input';
import { TableCell, TableRow } from '@/components/ui/table';
import { useSortableItem } from '@/lib/dnd/useSortableItem';

import { extractApiErrorCode } from '../../../../lib/api-error';

/** 이름 중복(409) 서버 코드 — 입력 아래에 문구로 보인다. */
const NAME_TAKEN_CODE = 'AGENT_GROUP_NAME_TAKEN';
const NAME_TAKEN_TEXT = '같은 이름의 그룹이 있어요.';

/** 데이터 줄의 가운데 칸(실행 방식·계정·상태·실행 환경·생성일)과 같은 숨김 클래스 — 머리줄·빈 줄이 칸 수를 맞추는 데 쓴다. */
const SPACER_CELL_CLASSES = [
  'hidden md:table-cell',
  'hidden xl:table-cell',
  'hidden md:table-cell',
  'hidden xl:table-cell',
  'hidden 2xl:table-cell',
] as const;

/** 손잡이 칸 + 가운데 빈 칸들 + (필요하면) 메뉴 칸을 데이터 줄과 같은 꼴로 만든다. */
function SpacerCells() {
  return (
    <>
      {SPACER_CELL_CLASSES.map((c, i) => (
        <TableCell key={i} className={c} />
      ))}
    </>
  );
}

/**
 * 그룹 이름 입력 — Enter 로 저장, Esc 로 취소. 이름 중복(409)이면 입력을 둔 채 아래에 오류를 보인다.
 * 한글 조합 중 Enter 는 글자 확정이라 저장하지 않는다.
 */
export function GroupNameInput({
  initial = '',
  onSubmit,
  onCancel,
}: {
  initial?: string;
  /** 저장 — 실패하면 던진다(이름 중복은 여기서 문구로 보이고, 나머지는 훅이 토스트로 알린다). */
  onSubmit: (name: string) => Promise<unknown>;
  onCancel: () => void;
}) {
  const [value, setValue] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit() {
    const name = value.trim();
    if (!name || busy) return;
    if (name === initial) {
      onCancel();
      return;
    }
    setBusy(true);
    try {
      await onSubmit(name);
    } catch (e) {
      if (extractApiErrorCode(e) === NAME_TAKEN_CODE) setError(NAME_TAKEN_TEXT);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="min-w-0">
      <Input
        autoFocus
        value={value}
        maxLength={40}
        aria-label="그룹 이름"
        aria-invalid={error ? true : undefined}
        data-testid="agent-group-name-input"
        className="h-8 max-w-64 text-sm"
        onChange={(e) => {
          setValue(e.target.value);
          setError(null);
        }}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return;
          if (e.key === 'Enter') {
            e.preventDefault();
            void submit();
          } else if (e.key === 'Escape') {
            e.preventDefault();
            e.stopPropagation();
            onCancel();
          }
        }}
      />
      {error ? (
        <p role="alert" className="mt-1 text-xs text-destructive">
          {error}
        </p>
      ) : null}
    </div>
  );
}

interface HeaderProps {
  /** 줄 id — group:<id> · group:none · group:personal. */
  rowId: string;
  /** 그룹 id(그룹 없음·개인 비서는 null). */
  groupId: number | null;
  name: string;
  count: number;
  /** 그룹 없음·개인 비서 — ⋯ 메뉴가 없다. */
  fixed: boolean;
  /** 놓을 자리 여부 — 개인 비서 머리줄은 아니다. */
  droppable: boolean;
  isFirst: boolean;
  isLast: boolean;
  onMove: (id: number, delta: -1 | 1) => void;
  onRename: (id: number, name: string) => Promise<unknown>;
  onDelete: (id: number) => void;
}

/** 그룹 머리줄 — 「<이름> · <개수>」, 그룹이면 ⋯ 메뉴(이름 바꾸기·위로·아래로·삭제). */
export function AgentGroupHeaderRow(p: HeaderProps) {
  const { setNodeRef, transform, transition } = useSortableItem({
    id: p.rowId,
    // 끌 수는 없지만 놓을 자리다 — 소속 바꾸기 목적지. 개인 비서 머리줄만 둘 다 끈다.
    disabled: p.droppable ? { draggable: true, droppable: false } : { draggable: true, droppable: true },
  });
  const [renaming, setRenaming] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  // 그룹 머리줄만 ⋯ 메뉴·이름 바꾸기를 가진다 — 한 번 좁혀 쓴다(그룹 없음·개인 비서는 null)
  const gid = p.groupId;
  const key = p.groupId == null ? p.rowId.replace('group:', '') : String(p.groupId);

  return (
    <TableRow
      ref={setNodeRef}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      className="bg-muted/30 hover:bg-muted/30"
      data-testid={`agent-group-header-${key}`}
    >
      <TableCell className="hidden w-8 px-1 md:table-cell" />
      <TableCell className="w-full max-w-0">
        {renaming && gid != null ? (
          <GroupNameInput
            initial={p.name}
            onCancel={() => setRenaming(false)}
            onSubmit={async (name) => {
              await p.onRename(gid, name);
              setRenaming(false);
            }}
          />
        ) : (
          <span className="block truncate text-xs font-semibold text-muted-foreground" title={p.name}>
            {p.name} · {p.count}
          </span>
        )}
      </TableCell>
      <SpacerCells />
      <TableCell className="w-14">
        {p.fixed || gid == null ? null : (
          <>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="ghost" size="icon" aria-label={`${p.name} 그룹 메뉴`} data-testid={`agent-group-menu-${gid}`}>
                  <MoreHorizontal className="size-4" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" onClick={(e) => e.stopPropagation()}>
                <DropdownMenuItem onSelect={() => setRenaming(true)} data-testid={`agent-group-rename-${gid}`}>
                  <Pencil />
                  이름 바꾸기
                </DropdownMenuItem>
                <DropdownMenuItem disabled={p.isFirst} onSelect={() => p.onMove(gid, -1)} data-testid={`agent-group-move-up-${gid}`}>
                  <ArrowUp />
                  위로 이동
                </DropdownMenuItem>
                <DropdownMenuItem disabled={p.isLast} onSelect={() => p.onMove(gid, 1)} data-testid={`agent-group-move-down-${gid}`}>
                  <ArrowDown />
                  아래로 이동
                </DropdownMenuItem>
                <DropdownMenuItem variant="destructive" onSelect={() => setDeleteOpen(true)} data-testid={`agent-group-delete-${gid}`}>
                  <Trash2 />
                  그룹 삭제…
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
            <DeleteConfirmDialog
              entityName="그룹"
              itemName={p.name}
              // 소속 에이전트가 있으면 어디로 가는지만 알리고, 없으면 설명 없이 확인만 받는다.
              description={p.count > 0 ? `에이전트 ${p.count}개는 그룹 없음으로 옮겨집니다` : ''}
              open={deleteOpen}
              onOpenChange={setDeleteOpen}
              onConfirm={() => p.onDelete(gid)}
              confirmTestId={`agent-group-delete-confirm-${gid}`}
            />
          </>
        )}
      </TableCell>
    </TableRow>
  );
}

/** 비어 있는 그룹 줄 — 끌어 넣을 놓을 자리. */
export function AgentGroupEmptyRow({ rowId, groupId }: { rowId: string; groupId: number | null }) {
  const { setNodeRef, transform, transition } = useSortableItem({ id: rowId, disabled: { draggable: true, droppable: false } });
  return (
    <TableRow
      ref={setNodeRef}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      className="hover:bg-transparent"
      data-testid={`agent-group-empty-${groupId ?? 'none'}`}
    >
      <TableCell className="hidden w-8 px-1 md:table-cell" />
      <TableCell className="w-full max-w-0 text-xs text-muted-foreground">비어 있음</TableCell>
      <SpacerCells />
      <TableCell className="w-14" />
    </TableRow>
  );
}
