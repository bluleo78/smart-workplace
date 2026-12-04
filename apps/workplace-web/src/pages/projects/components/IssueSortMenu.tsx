// 이슈 목록·보드 「⇅ 정렬」 칩 + 메뉴(WP-1238) — 필터 막대 오른쪽 보기 설정 묶음에 놓는다.
// 한 기준만 고른다(수정일·마감일·우선순위·생성일·상태·담당자) + 오름차순/내림차순 + 「기본으로」.
// 값은 URL(sort·direction)이 원본이라 이 컴포넌트는 고른 값을 onChange 로만 넘긴다(저장은 useIssueFilterControls.setSort).
// 항목·체크·고른 뒤 값은 모바일 시트와 같은 sortMenuModel 에서 오고, 여기는 마크업만 맡는다.
import { ArrowUpDown } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';

import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/overlay/dropdown-menu';
import { Button } from '@/components/ui/button';
import { TOGGLE_ON_CLASS } from '@/lib/selectionStyles';
import { swallowNextClick } from '@/lib/swallowNextClick';
import { cn } from '@/lib/utils';

import {
  type ClosedLastToggle,
  DEFAULT_SORT,
  ISSUE_SORT_DIRECTION_LABEL,
  ISSUE_SORT_LABEL,
  type IssueSortValue,
  sortChipLabel,
  sortMenuModel,
  type SortMenuOption,
  type SubtasksToggle,
} from '../../../lib/issueSort';

const SECTION_LABEL_CLASS = 'text-xs font-normal text-muted-foreground';

export function IssueSortMenu({
  sort,
  onChange,
  closedLast,
  subtasks,
}: {
  /** 고른 정렬 — null 이면 기본(수정일 내림차순, 서버 기본). */
  sort: IssueSortValue | null;
  onChange: (next: IssueSortValue | null) => void;
  /** 「끝난 이슈 아래로」(WP-2103) — 그룹 없는 목록에서만 넘긴다. 없으면 항목을 숨긴다. */
  closedLast?: ClosedLastToggle;
  /** 「하위 태스크 표시」(WP-2346) — 목록·그룹·보드 모두에서 넘긴다. 없으면 항목을 숨긴다. */
  subtasks?: SubtasksToggle;
}) {
  const { keys, directions } = sortMenuModel(sort);
  // 「끝난 이슈 아래로」를 끈 것도 기본 순서가 아니다(WP-2103 리뷰 후속) — 칩 켜짐 모양·문구·「기본으로」 활성에 함께 반영한다.
  const closedMixed = closedLast?.on === false;
  // 하위 태스크를 숨긴 것도 기본 순서·범위가 아니다(WP-2346) — 칩 켜짐 모양과 「기본으로」 활성에 반영한다(칩 문구는 그대로).
  const subtasksHidden = subtasks?.on === false;
  const custom = sort != null || closedMixed || subtasksHidden;
  // 「기본으로」 — 컨트롤이 내려 준 토글의 resetOrder(정렬·표시 옵션을 한 번에 되돌림)를 쓰고, 토글이 없는 쓰는 곳은 정렬만 지운다.
  const resetToDefault = () => {
    const toggle = subtasks ?? closedLast;
    if (toggle) toggle.resetOrder();
    else onChange(null);
  };
  const [open, setOpen] = useState(false);
  const contentRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  // 바깥 누름은 캡처 단계에서 직접 잡아 닫고 이어지는 click 을 삼킨다(WP-2072 리뷰).
  // Radix 의 onPointerDownOutside 는 터치일 때 document 버블 click 에서야 불려, 그때는 아래 이슈 행의 onClick(상세 이동)이 이미 돌았다.
  // 마우스·터치·펜 모두 pointerdown 캡처가 click 보다 먼저라 한 곳에서 막는다. 트리거는 Radix 가 스스로 여닫으니 뺀다.
  // 그 누름도 아래로 보내지 않는다 — 행의 끌기(dnd-kit)·길게 누르기가 시작되지 않게(modal 일 때 body pointer-events 가 막던 것).
  // 우클릭·가운데 클릭이 만드는 contextmenu·auxclick 도 swallowNextClick 이 함께 삼킨다(행 우클릭 메뉴·새 탭 열기 막기).
  // 터치·펜은 누를 때 닫지 않고 그 누름이 탭으로 끝날 때(pointercancel 없이 pointerup) 닫는다(WP-2072 리뷰 후속) — 목록을 스크롤하려고
  // 누르기만 해도 메뉴가 닫히던 것. 스크롤이 되면 브라우저가 pointercancel 을 보내므로 그 누름은 잊고 메뉴를 열어 둔다.
  useEffect(() => {
    if (!open) return;
    const ac = new AbortController();
    const opts = { capture: true, signal: ac.signal };
    // 닫기를 미룬 터치·펜 누름의 pointerId — 그 누름의 pointerup 에서만 닫는다.
    let pendingPointerId: number | null = null;
    document.addEventListener(
      'pointerdown',
      (e) => {
        const target = e.target as Node | null;
        if (target && (contentRef.current?.contains(target) || triggerRef.current?.contains(target))) return;
        e.stopPropagation();
        swallowNextClick();
        // 터치·펜만 닫기를 미룬다 — 그 밖(마우스·알 수 없는 종류)은 pointerup 이 오리란 보장이 없어 바로 닫는다(자체 리뷰).
        if (e.pointerType !== 'touch' && e.pointerType !== 'pen') {
          setOpen(false);
          return;
        }
        pendingPointerId = e.pointerId;
      },
      opts,
    );
    document.addEventListener(
      'pointerup',
      (e) => {
        if (pendingPointerId === null || e.pointerId !== pendingPointerId) return;
        pendingPointerId = null;
        setOpen(false);
      },
      opts,
    );
    document.addEventListener(
      'pointercancel',
      (e) => {
        if (e.pointerId === pendingPointerId) pendingPointerId = null;
      },
      opts,
    );
    return () => ac.abort();
  }, [open]);
  // 한 묶음(기준 또는 방향)의 라디오 — 골라도 메뉴를 닫지 않는다(preventDefault): 기준을 고르고 이어서 방향을 바꾸며 뒤의 목록을 볼 수 있게(열 메뉴와 같다).
  // 기본 상태의 체크는 실제 순서인 수정일·내림차순이고, 그 조합을 다시 골라도 기본 그대로다(sortMenuModel).
  const radios = <T extends string>(options: SortMenuOption<T>[], testIdPrefix: string, hint?: (v: T) => string | null) => (
    <DropdownMenuRadioGroup value={options.find((o) => o.checked)?.value}>
      {options.map((o) => (
        <DropdownMenuRadioItem
          key={o.value}
          value={o.value}
          data-testid={`${testIdPrefix}-${o.value}`}
          onSelect={(e) => {
            e.preventDefault();
            onChange(o.next);
          }}
        >
          {o.label}
          {hint?.(o.value) && <span className="ml-auto text-xs text-muted-foreground">{hint(o.value)}</span>}
        </DropdownMenuRadioItem>
      ))}
    </DropdownMenuRadioGroup>
  );
  return (
    // modal={false}: modal 이면 열 때 body pointer-events·스크롤 잠금·aria-hidden 으로 문서 전체 스타일이 무효화되고
    // Presence·focus 가 동기 재계산을 강제해 300건 목록에서 열기 INP 가 ~500ms(CPU 4x)였다.
    // AuditResultFilter 와 같은 수정이니 지우지 말 것(WP-2072).
    // modal 이 아니면 바깥 클릭이 아래 요소(이슈 행 → 상세 이동)까지 가므로, 위 캡처 리스너가 그 클릭을 삼켜
    // modal 일 때처럼 「바깥 클릭은 닫기만」 하게 둔다.
    <DropdownMenu modal={false} open={open} onOpenChange={setOpen}>
      <DropdownMenuTrigger asChild>
        {/* 기본일 땐 「⇅ 정렬」만 보이는 수수한 칩, 고르거나 끝난 이슈를 섞으면 켜짐(primary) 표시 — 지금 순서가 기본이 아님을 알린다. */}
        <Button
          ref={triggerRef}
          variant="outline"
          size="sm"
          data-testid="issue-sort-chip"
          aria-label={`정렬 기준 — ${sort ? `${ISSUE_SORT_LABEL[sort.key]} ${ISSUE_SORT_DIRECTION_LABEL[sort.direction]}` : '기본(수정일)'}${closedMixed ? ', 끝난 이슈 섞음' : ''}`}
          className={cn(custom ? TOGGLE_ON_CLASS : 'text-muted-foreground')}
        >
          <ArrowUpDown aria-hidden="true" /> {sortChipLabel(sort, closedMixed)}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        className="w-48"
        data-testid="issue-sort-menu"
        ref={contentRef}
        // 위 캡처 리스너가 바깥 누름을 멈춰 Radix 의 onInteractOutside 가 불리지 않으니, Radix 는 바깥을 누른 줄 모르고
        // 닫을 때 칩으로 포커스를 되돌린다(눌린 검색 입력의 포커스를 빼앗음 — 리뷰 지적 2회차). 이 처리는 닫힌 뒤(setTimeout 0)에 불려
        // 브라우저가 누른 곳에 포커스를 이미 준 뒤라, 포커스가 메뉴 밖 어딘가에 있으면 그대로 둔다. body 면(빈 곳 누름·Esc·항목 고르기)
        // 칩으로 돌아가 키보드 사용자가 자리를 잃지 않게 둔다.
        onCloseAutoFocus={(e) => {
          const active = document.activeElement;
          if (active && active !== document.body && !contentRef.current?.contains(active)) e.preventDefault();
        }}
      >
        <DropdownMenuLabel className={SECTION_LABEL_CLASS}>정렬 기준</DropdownMenuLabel>
        {radios(keys, 'issue-sort-key', (k) => (k === DEFAULT_SORT.key ? '기본' : null))}
        <DropdownMenuSeparator />
        <DropdownMenuLabel className={SECTION_LABEL_CLASS}>방향</DropdownMenuLabel>
        {radios(directions, 'issue-sort-direction')}
        {subtasks && (
          <>
            <DropdownMenuSeparator />
            {/* 골라도 메뉴를 닫지 않는다 — 정렬 항목과 같다. 「기본으로」는 정렬·끝난 이슈 아래로와 함께 되돌린다. */}
            <DropdownMenuCheckboxItem
              checked={subtasks.on}
              data-testid="issue-sort-subtasks"
              onSelect={(e) => {
                e.preventDefault();
                subtasks.onChange(!subtasks.on);
              }}
            >
              하위 태스크 표시
            </DropdownMenuCheckboxItem>
          </>
        )}
        {closedLast && (
          <>
            <DropdownMenuSeparator />
            {/* 골라도 메뉴를 닫지 않는다 — 정렬 항목과 같다. 「기본으로」는 정렬과 이 설정을 함께 되돌린다. */}
            <DropdownMenuCheckboxItem
              checked={closedLast.on}
              data-testid="issue-sort-closed-last"
              onSelect={(e) => {
                e.preventDefault();
                closedLast.onChange(!closedLast.on);
              }}
            >
              끝난 이슈 아래로
            </DropdownMenuCheckboxItem>
          </>
        )}
        <DropdownMenuSeparator />
        <DropdownMenuItem
          data-testid="issue-sort-reset"
          disabled={!custom}
          onSelect={resetToDefault}
        >
          기본으로
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
