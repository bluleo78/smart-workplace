// 이슈 상세에서 마일스톤을 연결/해제하는 픽커. CyclePickerPopover 사용성 미러이나
// 마일스톤은 이슈당 1개(단일 선택)이므로 클릭 즉시 onChange 호출 + 팝오버 닫힘.

import { Flag } from 'lucide-react';
import { useRef, useState } from 'react';

import { Popover, PopoverContent, PopoverTrigger } from '@/components/overlay/popover';
import { Button } from '@/components/ui/button';
import { useRestoreFocusAfterPick } from '@/hooks/useRestoreFocusOnExit';
import { labelWithValue } from '@/lib/labelWithValue';
import { SELECTED_ROW_CLASS } from '@/lib/selectionStyles';
import { cn } from '@/lib/utils';

import { useMilestones } from '../../../hooks/queries/useMilestones';

interface MilestonePickerPopoverProps {
  projectKey: string;
  /** 현재 연결된 마일스톤 id, 없으면 null */
  value: number | null;
  disabled?: boolean;
  /** 마일스톤 선택 시 id, 해제 시 null 반환 */
  onChange: (milestoneId: number | null) => void;
}

export function MilestonePickerPopover({
  projectKey,
  value,
  disabled,
  onChange,
}: MilestonePickerPopoverProps) {
  const milestones = useMilestones(projectKey);
  const [open, setOpen] = useState(false);
  // 고른 뒤 저장 중 잠금(disabled)으로 초점이 body 로 빠지면 마일스톤 단추로 되돌린다(WP-3551).
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const markPicked = useRestoreFocusAfterPick(disabled ?? false, triggerRef);

  const current = (milestones.data ?? []).find((m) => m.id === value) ?? null;

  function handleSelect(id: number | null) {
    markPicked();
    onChange(id);
    setOpen(false);
  }

  return (
    <div data-testid="milestone-picker">
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <Button
            variant="outline"
            size="sm"
            disabled={disabled}
            // 이름에 보이는 값(마일스톤 이름/없음)을 붙인다 — aria-label 이 안쪽 글자를 덮어써 값을 못 읽었다(WP-853).
            aria-label={labelWithValue('마일스톤 선택', current ? current.name : '없음')}
            data-testid="milestone-picker-trigger"
            ref={triggerRef}
            className="w-full justify-start gap-2 font-normal"
          >
            <Flag className="h-4 w-4 shrink-0 text-muted-foreground" />
            {current ? <span>{current.name}</span> : <span className="text-muted-foreground">없음</span>}
          </Button>
        </PopoverTrigger>
        {/* WP-2058: role=dialog 이름 — 스크린리더가 어느 칸의 팝오버인지 읽게 한다 */}
        <PopoverContent className="w-72 p-2" data-testid="milestone-picker-popover" aria-label="마일스톤 선택">
          <div className="max-h-64 space-y-1 overflow-y-auto">
            {/* 선택 해제 옵션 — 항상 최상단 노출 */}
            <button
              type="button"
              className="flex w-full cursor-pointer items-center rounded p-1 text-left text-sm text-muted-foreground hover:bg-accent"
              onClick={() => handleSelect(null)}
              data-testid="milestone-option-clear"
            >
              없음
            </button>
            {(milestones.data ?? []).map((m) => (
              <button
                key={m.id}
                type="button"
                className={cn('flex w-full cursor-pointer items-center gap-2 rounded p-1 text-left hover:bg-accent', m.id === value && SELECTED_ROW_CLASS)}
                onClick={() => handleSelect(m.id)}
                data-testid={`milestone-option-${m.id}`}
                aria-pressed={m.id === value}
              >
                <span className="text-sm">{m.name}</span>
              </button>
            ))}
            {(milestones.data?.length ?? 0) === 0 && (
              <p className="py-2 text-center text-xs text-muted-foreground">마일스톤 없음</p>
            )}
          </div>
        </PopoverContent>
      </Popover>
    </div>
  );
}
