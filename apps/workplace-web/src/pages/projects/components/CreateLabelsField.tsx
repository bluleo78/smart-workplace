// 이슈 만들기 창(데스크톱)의 「라벨」 칸(WP-2311) — 고른 라벨 칩(× 로 빼기) + 「라벨 추가」 팝오버.
// 팝오버에는 아직 안 고른 라벨만 보이고, 하나를 누르면 바로 붙는다. 라벨 목록은 프로젝트 공통이라 개인 프로젝트도 이 칸을 쓴다.

import { Plus, X } from 'lucide-react';
import { useState } from 'react';

import { LabelChip } from '@/components/labels/LabelChip';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/overlay/popover';
import { Button } from '@/components/ui/button';

import type { LabelSummary } from '../../../types/label';

export function CreateLabelsField({
  labels,
  value,
  onChange,
}: {
  /** 프로젝트 라벨 전체. */
  labels: LabelSummary[];
  /** 고른 라벨 id. */
  value: number[];
  onChange: (ids: number[]) => void;
}) {
  const [open, setOpen] = useState(false);
  // 고른 순서가 아니라 프로젝트 목록 순서로 보인다.
  const chosen = labels.filter((l) => value.includes(l.id));
  const available = labels.filter((l) => !value.includes(l.id));
  return (
    <div className="space-y-2" data-testid="create-labels-field">
      <div className="flex items-center justify-between gap-2">
        <span className="text-sm font-medium">라벨</span>
        <Popover open={open} onOpenChange={setOpen}>
          <PopoverTrigger asChild>
            <Button type="button" variant="outline" size="sm" aria-label="라벨 추가" data-testid="label-add-trigger">
              <Plus className="h-4 w-4" aria-hidden />
            </Button>
          </PopoverTrigger>
          <PopoverContent align="end" collisionPadding={16} className="w-64 p-2" data-testid="label-add-popover" aria-label="라벨 선택">
            <div className="max-h-64 space-y-1 overflow-y-auto">
              {available.map((l) => (
                <button
                  key={l.id}
                  type="button"
                  aria-label={l.name}
                  className="flex w-full items-center rounded p-1 text-left hover:bg-accent"
                  onClick={() => {
                    onChange([...value, l.id]);
                    setOpen(false);
                  }}
                >
                  <LabelChip label={l} />
                </button>
              ))}
              {available.length === 0 && <p className="py-2 text-center text-xs text-muted-foreground">고를 라벨이 없습니다</p>}
            </div>
          </PopoverContent>
        </Popover>
      </div>
      <div className="flex flex-wrap gap-1" data-testid="create-labels">
        {chosen.map((l) => (
          <span key={l.id} className="inline-flex items-center gap-0.5">
            <LabelChip label={l} />
            <button
              type="button"
              aria-label={`${l.name} 라벨 빼기`}
              // 최소 32×32 타겟(WP-3095) — p-0.5+12px 인 16×16 은 최소 타겟에 한참 못 미쳤다.
              // min-h/w-8 로 32×32 를 확보하고 아이콘을 가운데 둔다(박스만 16→32 로 넓어진다).
              className="inline-flex min-h-8 min-w-8 items-center justify-center rounded p-0.5 text-muted-foreground hover:bg-accent"
              onClick={() => onChange(value.filter((id) => id !== l.id))}
            >
              <X className="h-3 w-3" aria-hidden />
            </button>
          </span>
        ))}
        {chosen.length === 0 && <span className="text-sm text-muted-foreground">없음</span>}
      </div>
    </div>
  );
}
