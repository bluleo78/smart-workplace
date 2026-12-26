// 에이전트 목록의 그룹 머리줄·「비어 있음」 줄·이름 입력(WP-2916). WP-2905 에서 AI 계정 목록도 같은 부품을 쓰도록
// noun(삭제 설명의 대상 이름)·testIdPrefix(data-testid 접두어)를 받게 넓혔다 — 기본값은 에이전트라 기존 동작·testid 는 그대로.
// 머리줄은 끌 수 없지만 끌어 놓을 자리라 useSortableItem 으로 등록만 한다(draggable 끔). 데이터 줄과 같은 칸 수·같은 반응형 숨김 클래스를 쓴다(colSpan 금지) —
// 칸 너비가 데이터 줄과 어긋나지 않게 하려는 것.

import { CSS } from '@dnd-kit/utilities';
import { ArrowDown, ArrowUp, ChevronRight, MoreHorizontal, Pencil, Trash2 } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';

import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/overlay/dropdown-menu';
import { Button } from '@/components/ui/button';
import { DeleteConfirmDialog } from '@/components/ui/delete-confirm-dialog';
import { Input } from '@/components/ui/input';
import { TableCell, TableRow } from '@/components/ui/table';
import { useSingleLineEnter } from '@/hooks/useSingleLineEnter';
import { preventHeldEnter } from '@/lib/busyControl';
import { useSortableItem } from '@/lib/dnd/useSortableItem';
import { cn } from '@/lib/utils';

import { extractApiErrorCode } from '../../../../lib/api-error';
import { useMenuPickFocus } from './useMenuPickFocus';

/** 이름 중복(409) 서버 코드 — 입력 아래에 문구로 보인다. 에이전트(AGENT_GROUP_NAME_TAKEN)·계정(AGENT_ACCOUNT_GROUP_NAME_TAKEN) 둘 다 이 꼴이다. */
const NAME_TAKEN_CODE = /^AGENT_(ACCOUNT_)?GROUP_NAME_TAKEN$/;
const NAME_TAKEN_TEXT = '같은 이름의 그룹이 있어요.';

/** testid 접두어 기본값 — 에이전트 목록. 계정 목록은 'agent-account' 를 넘긴다. */
const DEFAULT_TEST_ID_PREFIX = 'agent';
/** 삭제 설명에 쓰는 대상 이름 기본값 — 에이전트 목록. 계정 목록은 '계정' 을 넘긴다. */
const DEFAULT_NOUN = '에이전트';

/** 데이터 줄의 가운데 칸(실행 방식·계정·상태·실행 환경·생성일)과 같은 숨김 클래스 — 머리줄·빈 줄이 칸 수를 맞추는 데 쓴다. */
const SPACER_CELL_CLASSES = [
  'hidden md:table-cell',
  'hidden xl:table-cell',
  'hidden md:table-cell',
  'hidden xl:table-cell',
  'hidden 2xl:table-cell',
] as const;

/** 이름 칸 기본 클래스 — 에이전트 표는 이름 칸이 남는 폭을 모두 받는다(데이터 줄의 이름 칸과 같다). */
const DEFAULT_NAME_CELL_CLASS = 'w-full max-w-0';

/**
 * 가운데 빈 칸들을 데이터 줄과 같은 꼴로 만든다 — classes 는 데이터 줄의 가운데 칸마다의 숨김 클래스(기본: 에이전트 표).
 * 계정 표는 칸 구성이 달라 자기 목록을 넘긴다(WP-2905).
 */
function SpacerCells({ classes = SPACER_CELL_CLASSES }: { classes?: readonly string[] }) {
  return (
    <>
      {classes.map((c, i) => (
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
  testIdPrefix = DEFAULT_TEST_ID_PREFIX,
  placeholder,
  submitLabel,
  hint,
}: {
  initial?: string;
  /** 저장 — 실패하면 던진다(이름 중복은 여기서 문구로 보이고, 나머지는 훅이 토스트로 알린다). */
  onSubmit: (name: string) => Promise<unknown>;
  onCancel: () => void;
  /** data-testid 접두어 — `${testIdPrefix}-group-name-input`. */
  testIdPrefix?: string;
  /** 입력 자리표시(새 그룹 줄). */
  placeholder?: string;
  /** 주면 입력 옆에 저장 단추를 둔다 — 누르면 Enter 와 같다(새 그룹 줄의 「만들기」). */
  submitLabel?: string;
  /** 입력 아래 작은 안내 — 오류 문구가 있으면 오류가 먼저 보인다. */
  hint?: string;
}) {
  const [value, setValue] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const enterKey = useSingleLineEnter();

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
      if (NAME_TAKEN_CODE.test(extractApiErrorCode(e) ?? '')) setError(NAME_TAKEN_TEXT);
    } finally {
      setBusy(false);
    }
  }

  return (
    // 새 그룹 줄(만들기 단추가 있을 때)은 좁은 이름 칸(계정 표)에서도 입력이 찌그러지지 않게 제 폭을 갖고, 옆 빈 칸으로 넘쳐 보인다.
    <div className={cn('min-w-0', submitLabel && 'w-max')}>
      <div className="flex items-center gap-2">
        <Input
          autoFocus
          value={value}
          placeholder={placeholder}
          maxLength={40}
          aria-label="그룹 이름"
          aria-invalid={error ? true : undefined}
          data-testid={`${testIdPrefix}-group-name-input`}
          className={cn('h-8 max-w-64 text-sm', submitLabel && 'w-56 shrink-0')}
          onChange={(e) => {
            setValue(e.target.value);
            setError(null);
          }}
          onCompositionEnd={enterKey.onCompositionEnd}
          onKeyDown={(e) => {
            // 누르고 있는 Enter 도 거른다 — 「이름 바꾸기」를 고른 Enter 의 반복 입력이 방금 선 입력 칸을 바로 닫지 않게.
            enterKey.handleEnter(e, () => void submit());
            if (e.nativeEvent.isComposing) return;
            if (e.key === 'Escape') {
              e.preventDefault();
              e.stopPropagation();
              onCancel();
            }
          }}
        />
        {submitLabel ? (
          <Button type="button" size="sm" disabled={busy} data-testid={`${testIdPrefix}-group-create-submit`} onClick={() => void submit()}>
            {submitLabel}
          </Button>
        ) : null}
      </div>
      {error ? (
        <p role="alert" className="mt-1 text-xs text-destructive">
          {error}
        </p>
      ) : hint ? (
        <p className="mt-1 text-xs text-muted-foreground">{hint}</p>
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
  /** 삭제 확인 창이 닫힐 때의 초점 처리 — 지운 뒤에는 이 머리줄이 사라져 호출부가 갈 곳을 정한다(WP-3674). */
  onDeleteCloseAutoFocus?: (e: Event) => void;
  /** 삭제 설명의 대상 이름 — 「<noun> N개는 그룹 없음으로 옮겨집니다」. 기본 「에이전트」. */
  noun?: string;
  /** data-testid 접두어 — `${testIdPrefix}-group-header-…` 등. 기본 'agent'. */
  testIdPrefix?: string;
  /** 이름 칸과 메뉴 칸 사이 빈 칸들의 숨김 클래스 — 데이터 줄의 가운데 칸 구성과 같게 맞춘다(⋯ 가 같은 세로선). 기본은 에이전트 표. */
  spacerClasses?: readonly string[];
  /** 이름 칸 클래스 — 기본은 남는 폭을 모두 받는 칸(에이전트 표). */
  nameCellClassName?: string;
  /** 방금 만든 그룹 강조 — 잠깐 배경색을 입혀 어디에 생겼는지 알린다(WP-2955). */
  highlighted?: boolean;
  /** 접힌 그룹인가 — 접기 단추의 aria-expanded·쉐브론 방향을 정한다(WP-2961). onToggleCollapse 가 있을 때만 쓴다. */
  collapsed?: boolean;
  /**
   * 이름 단추를 눌러 접고 펴는 동작 — 없으면 단추 없이 같은 꼴의 글자만 그린다(접기를 안 쓰는 목록).
   * 줄 id 를 받아 부른다 — 호출 쪽이 줄마다 새 함수를 만들지 않고 고정된 토글을 그대로 넘기게 하려는 것(WP-2961 리뷰 후속).
   */
  onToggleCollapse?: (rowId: string) => void;
}

/** 머리줄 이름 단추·글자가 같이 쓰는 레이아웃 클래스 — 이슈 목록 그룹 머리(IssueListView)와 같다. */
const HEADER_LABEL_CLASS = 'flex min-h-8 w-full min-w-0 items-center gap-1.5 rounded text-left text-xs font-semibold text-muted-foreground';

/**
 * 머리줄 이름 영역 — 이름과 개수를 한 줄에 둔다(「 · 」 구분점 없음, 개수는 font-normal).
 * onToggleCollapse 가 있으면 쉐브론+이름+개수 전체가 접기 단추(aria-expanded), 없으면 같은 레이아웃의 span(쉐브론 없음).
 */
function HeaderLabel({
  name,
  count,
  tid,
  groupKey,
  rowId,
  collapsed,
  onToggleCollapse,
}: {
  name: string;
  count: number;
  tid: string;
  groupKey: string;
  rowId: string;
  collapsed: boolean;
  onToggleCollapse?: (rowId: string) => void;
}) {
  const content = (
    <>
      <span className="min-w-0 truncate" title={name}>
        {name}
      </span>
      <span className="shrink-0 font-normal" data-testid={`${tid}-group-count-${groupKey}`}>
        {count}
      </span>
    </>
  );
  if (!onToggleCollapse) return <span className={HEADER_LABEL_CLASS}>{content}</span>;
  return (
    <button
      type="button"
      onClick={() => onToggleCollapse(rowId)}
      // 이름·개수 글자만으로는 무엇을 하는 단추인지 알 수 없다 — 「<그룹 이름> 접기/펼치기」로 이름을 붙인다(WP-2961 리뷰 후속).
      aria-label={`${name} ${collapsed ? '펼치기' : '접기'}`}
      aria-expanded={!collapsed}
      data-testid={`${tid}-group-toggle-${groupKey}`}
      className={cn(
        HEADER_LABEL_CLASS,
        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring max-lg:min-h-11',
      )}
    >
      <ChevronRight className={cn('size-3.5 shrink-0 transition-transform', !collapsed && 'rotate-90')} aria-hidden="true" />
      {content}
    </button>
  );
}

/** 그룹 머리줄 — 「<이름> <개수>」(이슈 목록 그룹 머리 꼴), 이름이 접기 단추. 그룹이면 ⋯ 메뉴(이름 바꾸기·위로·아래로·삭제). */
export function AgentGroupHeaderRow(p: HeaderProps) {
  const { noun = DEFAULT_NOUN, testIdPrefix: tid = DEFAULT_TEST_ID_PREFIX, nameCellClassName = DEFAULT_NAME_CELL_CLASS } = p;
  const { setNodeRef, transform, transition } = useSortableItem({
    id: p.rowId,
    // 끌 수는 없지만 놓을 자리다 — 소속 바꾸기 목적지. 개인 비서 머리줄만 둘 다 끈다.
    disabled: p.droppable ? { draggable: true, droppable: false } : { draggable: true, droppable: true },
  });
  const [renaming, setRenaming] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const menuButtonRef = useRef<HTMLButtonElement>(null);
  const nameCellRef = useRef<HTMLTableCellElement>(null);
  // 「이름 바꾸기」로 닫힌 메뉴는 ⋯ 대신 방금 선 입력 칸에 초점을 둔다(WP-3673).
  const renameFocus = useMenuPickFocus(
    () => setRenaming(true),
    () => nameCellRef.current?.querySelector('input')?.focus(),
  );

  // 입력을 끝낸다 — 초점이 입력 칸에 남아 있을 때만 ⋯ 로 돌린다(저장을 기다리며 다른 곳으로 옮긴 초점은 둔다).
  function endRename() {
    const input = nameCellRef.current?.querySelector('input');
    if (input && input === document.activeElement) menuButtonRef.current?.focus();
    setRenaming(false);
  }
  // 그룹 머리줄만 ⋯ 메뉴·이름 바꾸기를 가진다 — 한 번 좁혀 쓴다(그룹 없음·개인 비서는 null)
  const gid = p.groupId;
  const key = p.groupId == null ? p.rowId.replace('group:', '') : String(p.groupId);

  return (
    <TableRow
      ref={setNodeRef}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      // 칸 위아래 여백을 없애 줄 높이를 ⋯ 단추 높이(36px)로 줄인다 — 이슈 목록 그룹 머리(32px)에 가깝게. 기본 칸 여백(p-2)에
      // ⋯ 단추가 더해져 머리줄이 53px 로 커 보이던 것. ⋯ 단추는 계정·에이전트 줄의 ⋯ 와 같은 크기·세로선이어야 해 줄이지 않는다(WP-2961).
      // 방금 만든 그룹이면 강조 배경이 기본 띠를 덮는다(WP-2955).
      className={cn('bg-muted/40 transition-colors hover:bg-muted/40 [&>td]:py-0', p.highlighted && 'bg-primary/10 hover:bg-primary/10')}
      data-highlighted={p.highlighted ? 'true' : undefined}
      data-testid={`${tid}-group-header-${key}`}
      // 삭제 뒤 초점이 갈 이웃 후보 — ⋯ 메뉴가 있는 머리줄만(WP-3674).
      data-focus-row={!p.fixed && gid != null ? `${tid}-group-${gid}` : undefined}
    >
      <TableCell className="hidden w-8 px-1 md:table-cell" />
      <TableCell ref={nameCellRef} className={nameCellClassName}>
        {renaming && gid != null ? (
          <GroupNameInput
            initial={p.name}
            testIdPrefix={tid}
            onCancel={endRename}
            onSubmit={async (name) => {
              await p.onRename(gid, name);
              endRename();
            }}
          />
        ) : (
          <HeaderLabel
            name={p.name}
            count={p.count}
            tid={tid}
            groupKey={key}
            rowId={p.rowId}
            collapsed={p.collapsed ?? false}
            onToggleCollapse={p.onToggleCollapse}
          />
        )}
      </TableCell>
      <SpacerCells classes={p.spacerClasses} />
      <TableCell className="w-14">
        {p.fixed || gid == null ? null : (
          <>
            <DropdownMenu onOpenChange={renameFocus.onOpenChange}>
              <DropdownMenuTrigger
                asChild
                // 이름 입력을 끝낸 Enter 를 길게 누르고 있으면 반복 입력이 ⋯ 로 넘어와 메뉴를 연다 — 반복은 무시한다.
                onKeyDown={preventHeldEnter}
              >
                <Button ref={menuButtonRef} variant="ghost" size="icon" aria-label={`${p.name} 그룹 메뉴`} data-testid={`${tid}-group-menu-${gid}`}>
                  <MoreHorizontal className="size-4" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" onClick={(e) => e.stopPropagation()} onCloseAutoFocus={renameFocus.onCloseAutoFocus}>
                <DropdownMenuItem onSelect={renameFocus.onPick} data-testid={`${tid}-group-rename-${gid}`}>
                  <Pencil />
                  이름 바꾸기
                </DropdownMenuItem>
                <DropdownMenuItem disabled={p.isFirst} onSelect={() => p.onMove(gid, -1)} data-testid={`${tid}-group-move-up-${gid}`}>
                  <ArrowUp />
                  위로 이동
                </DropdownMenuItem>
                <DropdownMenuItem disabled={p.isLast} onSelect={() => p.onMove(gid, 1)} data-testid={`${tid}-group-move-down-${gid}`}>
                  <ArrowDown />
                  아래로 이동
                </DropdownMenuItem>
                <DropdownMenuItem variant="destructive" onSelect={() => setDeleteOpen(true)} data-testid={`${tid}-group-delete-${gid}`}>
                  <Trash2 />
                  그룹 삭제…
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
            <DeleteConfirmDialog
              entityName="그룹"
              itemName={p.name}
              // 소속 항목(에이전트·계정)이 있으면 어디로 가는지만 알리고, 없으면 설명 없이 확인만 받는다.
              description={p.count > 0 ? `${noun} ${p.count}개는 그룹 없음으로 옮겨집니다` : ''}
              open={deleteOpen}
              onOpenChange={setDeleteOpen}
              onConfirm={() => p.onDelete(gid)}
              onCloseAutoFocus={p.onDeleteCloseAutoFocus}
              confirmTestId={`${tid}-group-delete-confirm-${gid}`}
            />
          </>
        )}
      </TableCell>
    </TableRow>
  );
}

/** 비어 있는 그룹 줄 — 끌어 넣을 놓을 자리. */
export function AgentGroupEmptyRow({
  rowId,
  groupId,
  testIdPrefix = DEFAULT_TEST_ID_PREFIX,
  spacerClasses,
  nameCellClassName = DEFAULT_NAME_CELL_CLASS,
}: {
  rowId: string;
  groupId: number | null;
  testIdPrefix?: string;
  /** 데이터 줄의 가운데 칸 숨김 클래스 — 기본은 에이전트 표(머리줄과 같다). */
  spacerClasses?: readonly string[];
  nameCellClassName?: string;
}) {
  const { setNodeRef, transform, transition } = useSortableItem({ id: rowId, disabled: { draggable: true, droppable: false } });
  return (
    <TableRow
      ref={setNodeRef}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      className="hover:bg-transparent"
      data-testid={`${testIdPrefix}-group-empty-${groupId ?? 'none'}`}
    >
      <TableCell className="hidden w-8 px-1 md:table-cell" />
      <TableCell className={cn(nameCellClassName, 'text-xs text-muted-foreground')}>비어 있음</TableCell>
      <SpacerCells classes={spacerClasses} />
      <TableCell className="w-14" />
    </TableRow>
  );
}

/**
 * 새 그룹 줄(WP-2955) — 「+ 그룹」을 누르면 표 안에 끼는 이름 입력 줄. 목록·계정 탭이 함께 쓴다.
 * 머리줄과 같은 칸 구성이라 칸 너비가 어긋나지 않는다. 마운트하면 화면 안으로 스크롤하고,
 * Esc 로 닫으면 돌려줄 곳(없으면 처음 그릴 때 포커스가 있던 요소)에 포커스를 돌려 키보드 흐름이 끊기지 않게 한다.
 */
export function AgentGroupCreateRow({
  onSubmit,
  onCancel,
  returnFocusTo,
  testIdPrefix = DEFAULT_TEST_ID_PREFIX,
  nameCellClass = DEFAULT_NAME_CELL_CLASS,
  spacerClasses,
  focusKey,
}: {
  onSubmit: (name: string) => Promise<unknown>;
  onCancel: () => void;
  /** 바뀔 때마다 입력에 포커스를 주고 화면 안으로 스크롤한다 — 이미 열린 줄을 다시 열어 달라는 요청(입력한 글자는 그대로). */
  focusKey?: unknown;
  /** Esc 취소 뒤 포커스를 돌려줄 곳. 없으면 처음 그릴 때의 document.activeElement. */
  returnFocusTo?: () => HTMLElement | null;
  testIdPrefix?: string;
  nameCellClass?: string;
  spacerClasses?: readonly string[];
}) {
  const rowRef = useRef<HTMLTableRowElement>(null);
  // 처음 그릴 때의 포커스 — 입력의 autoFocus 가 가져가기 전에 잡아 둔다(렌더 중 한 번만).
  const opener = useRef<Element | null | undefined>(undefined);
  if (opener.current === undefined) opener.current = typeof document === 'undefined' ? null : document.activeElement;

  useEffect(() => {
    rowRef.current?.scrollIntoView?.({ block: 'nearest' });
  }, []);

  // 열린 줄을 다시 열라는 요청(머리 「+ 그룹」 다시 누름·다른 행의 「새 그룹…」) — 입력으로 포커스를 다시 가져온다. 한 틱 늦추는 것은 그 클릭이 끝난 뒤에 옮기기 위함이다.
  // 행 메뉴가 닫히며 ⋯ 로 포커스를 되돌리는 것은 useMenuPickFocus 가 막는다. 처음 마운트는 autoFocus 가 맡는다.
  const firstFocusKey = useRef(true);
  useEffect(() => {
    if (firstFocusKey.current) {
      firstFocusKey.current = false;
      return;
    }
    const timer = setTimeout(() => {
      rowRef.current?.querySelector('input')?.focus();
      rowRef.current?.scrollIntoView?.({ block: 'nearest' });
    }, 0);
    return () => clearTimeout(timer);
  }, [focusKey]);

  // Esc·만들기 뒤 포커스를 돌려줄 곳 — 줄이 사라지면 포커스가 body 로 떨어지므로 직접 옮긴다.
  function restoreFocus() {
    const target = returnFocusTo ? returnFocusTo() : opener.current;
    if (target instanceof HTMLElement) target.focus();
  }
  function cancel() {
    onCancel();
    restoreFocus();
  }
  async function submit(name: string) {
    await onSubmit(name);
    restoreFocus();
  }

  return (
    <TableRow ref={rowRef} className="hover:bg-transparent" data-testid={`${testIdPrefix}-group-create-row`}>
      <TableCell className="hidden w-8 px-1 md:table-cell" />
      <TableCell className={nameCellClass}>
        <GroupNameInput
          testIdPrefix={testIdPrefix}
          placeholder="새 그룹 이름"
          submitLabel="만들기"
          hint="Enter 만들기 · Esc 취소"
          onSubmit={submit}
          onCancel={cancel}
        />
      </TableCell>
      <SpacerCells classes={spacerClasses} />
      <TableCell className="w-14" />
    </TableRow>
  );
}
