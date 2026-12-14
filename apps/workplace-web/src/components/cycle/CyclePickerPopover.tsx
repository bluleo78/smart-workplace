// 이슈 상세에서 사이클을 연결/해제하는 픽커. 닫힐 때 변경된 집합만 PUT.
import { CalendarRange } from 'lucide-react';
import { useId, useState } from 'react';

import { Popover, PopoverContent, PopoverTrigger } from '@/components/overlay/popover';
import { NoneValue } from '@/components/property/PropertyField';
import { Button } from '@/components/ui/button';

import { useCycles, useIssueCycles, useUpdateIssueCycles } from '../../hooks/queries/useCycles';
import { canPickCycle } from '../../lib/cycleMeta';
import { cycleTriggerDisplay, cycleTriggerText } from '../../lib/cycleTriggerDisplay';
import { labelWithValue } from '../../lib/labelWithValue';
import { cn } from '../../lib/utils';
import { CYCLE_STATUS_LABEL } from '../../types/cycle';

export function CyclePickerPopover({
  projectKey,
  issueNumber,
  disabled = false,
}: {
  projectKey: string;
  issueNumber: number;
  /** 워크플로 편집 권한이 없으면 트리거를 비활성(WP-481 — OPEN 비멤버가 골라도 저장 403 이었다). */
  disabled?: boolean;
}) {
  const cycles = useCycles(projectKey);
  const current = useIssueCycles(projectKey, issueNumber);
  const update = useUpdateIssueCycles(projectKey, issueNumber);
  const [open, setOpen] = useState(false);
  const [selected, setSelected] = useState<number[]>([]);
  // 오류 이유 글 id — 「다시 시도」 버튼이 aria-describedby 로 잇는다(비활성 버튼 안 글은 키보드로 닿지 않는다).
  const errorTextId = useId();

  function toggle(id: number) {
    setSelected((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  }

  function onOpenChange(next: boolean) {
    if (next) {
      setSelected((current.data ?? []).map((c) => c.id));
    } else {
      const before = (current.data ?? []).map((c) => c.id).sort((a, b) => a - b).join(',');
      const after = [...selected].sort((a, b) => a - b).join(',');
      if (before !== after) update.mutate(selected);
    }
    setOpen(next);
  }

  const attached = current.data ?? [];
  // 완료 사이클은 이미 붙어 있을 때만 고를 수 있다(새로 붙이면 서버가 거절 — WP-659).
  const attachedIds = new Set(attached.map((c) => c.id));
  // 붙은 사이클을 아직 못 읽었거나(로딩) 읽지 못했으면(오류) 값을 그리지 않는다 — 「없음」으로 단정하면 사이클이 붙은 이슈를 비어 보이게 한다(WP-2835 리뷰).
  const display = current.data ? cycleTriggerDisplay(current.data) : null;
  // 못 읽은 이유 — 접근 이름에 싣는다(안 그러면 「사이클 편집」만 읽혀 「붙은 것 없음」으로 들린다).
  const unreadText = display === null ? (current.isError ? '불러오지 못함' : '불러오는 중') : null;

  // 조회 실패 — 칸 안에 짧은 오류 문구와 「다시 시도」(refetch). 트리거는 계속 잠겨 있다(빈 선택으로 저장하면 붙은 사이클이 지워진다).
  // 데이터가 이미 있으면 재조회가 실패해도 칩을 그대로 보인다(잠그지 않음) — 오류 칸은 값을 아직 못 읽었을 때만.
  if (current.isError && !current.data) {
    return (
      <div data-testid="issue-cycles">
        <div className="flex h-8 w-full items-center rounded-md border bg-background shadow-xs dark:border-input dark:bg-input/30">
          <button
            type="button"
            disabled
            aria-label={labelWithValue('사이클 편집', unreadText)}
            data-testid="cycle-picker-trigger"
            className="flex h-full min-w-0 flex-1 items-center gap-2 px-3 text-left text-sm disabled:opacity-50"
          >
            <CalendarRange className="h-4 w-4 shrink-0 text-muted-foreground" />
            <span id={errorTextId} className="min-w-0 flex-1 truncate text-destructive" data-testid="cycle-load-error">
              불러오지 못했어요
            </span>
          </button>
          <Button
            type="button"
            variant="ghost"
            size="xs"
            className="mr-1"
            disabled={current.isFetching}
            aria-describedby={errorTextId}
            onClick={() => void current.refetch()}
            data-testid="cycle-load-retry"
          >
            다시 시도
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div data-testid="issue-cycles">
      <Popover open={open} onOpenChange={onOpenChange}>
        <PopoverTrigger asChild>
          <Button
            variant="outline"
            size="sm"
            // 보이는 값은 트리거 안(없음·칩·「외 N」, WP-2835), 접근 이름은 「사이클 편집: 이름들」(WP-853) — 붙은 게 없으면 접근 이름은 「사이클 편집」만.
            // 붙은 사이클을 아직 못 읽었거나 읽지 못했으면 열지 못하게 한다 — 빈 선택으로 시작해 닫을 때 PUT 하면 붙어 있던 사이클이 지워진다(WP-2835 리뷰).
            aria-label={labelWithValue('사이클 편집', unreadText, display && cycleTriggerText(display))}
            data-testid="cycle-picker-trigger"
            disabled={disabled || display === null}
            className="w-full justify-start gap-2 font-normal"
          >
            <CalendarRange className="h-4 w-4 shrink-0 text-muted-foreground" />
            {/* WP-2835: 값은 입력칸 안에 — 없음 / 칩 1~2개 / 세 개부터 「첫 이름 외 N」. 못 읽었으면(display=null) 비운다 */}
            <span className="flex min-w-0 flex-1 items-center gap-1">
              {display?.items.length === 0 && <NoneValue />}
              {display?.items.map((c) => (
                <span key={c.id} className="truncate rounded bg-muted px-1.5 py-0.5 text-xs" data-testid={`issue-cycle-chip-${c.id}`}>
                  {c.name}
                </span>
              ))}
              {/* 앞 공백 — 칩과 이어 「EIS-14 외 2」 로 읽히게(텍스트 추출·접근성 트리) */}
              {display !== null && display.more > 0 && (
                <span className="shrink-0 text-xs text-muted-foreground"> 외 {display.more}</span>
              )}
            </span>
          </Button>
        </PopoverTrigger>
        {/* WP-2058: role=dialog 이름 — 스크린리더가 어느 칸의 팝오버인지 읽게 한다 */}
        <PopoverContent className="w-72 p-2" data-testid="cycle-picker" aria-label="사이클 선택">
          <div className="max-h-64 space-y-1 overflow-y-auto">
            {(cycles.data ?? []).map((c) => {
              const pickable = canPickCycle(c, attachedIds);
              return (
              <label
                key={c.id}
                className={cn(
                  'flex items-center gap-2 rounded p-1',
                  pickable ? 'cursor-pointer hover:bg-accent' : 'cursor-not-allowed opacity-50',
                )}
                title={pickable ? undefined : '완료된 사이클에는 이슈를 추가할 수 없습니다'}
                data-testid={`cycle-option-${c.id}`}
              >
                <input
                  type="checkbox"
                  checked={selected.includes(c.id)}
                  disabled={!pickable}
                  onChange={() => toggle(c.id)}
                  aria-label={c.name}
                />
                <span className="text-sm">{c.name}</span>
                <span className="ml-auto text-xs text-muted-foreground">
                  {CYCLE_STATUS_LABEL[c.status] ?? c.status}
                </span>
              </label>
              );
            })}
            {(cycles.data?.length ?? 0) === 0 && (
              <p className="py-2 text-center text-xs text-muted-foreground">사이클 없음</p>
            )}
          </div>
        </PopoverContent>
      </Popover>
    </div>
  );
}
