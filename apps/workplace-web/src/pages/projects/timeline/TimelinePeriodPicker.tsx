// 타임라인 필터바 맨 앞 「◷ 기간」 드롭다운(WP-247) — 기간도 「어떤 이슈를 볼지」 정하는 필터라 담당자·상태 옆에 둔다.
// 기본값이어도 강조 표시로 라벨을 늘 보여 지금 걸러져 있음을 알린다. title 툴팁은 라벨 전체(말줄임돼도 읽히게, WP-3533)이고 대체 기간이면 이유를 덧붙인다.
import { format, parseISO } from 'date-fns';
import { CalendarRange, Check, ChevronDown } from 'lucide-react';
import { useMemo, useState } from 'react';

import { Popover, PopoverContent, PopoverTrigger } from '@/components/overlay/popover';
import { Button } from '@/components/ui/button';
import { SELECTED_ROW_CLASS, TOGGLE_ON_CLASS } from '@/lib/selectionStyles';
import { cn } from '@/lib/utils';
import type { CycleResponse } from '@/types/cycle';

import { periodOptions, periodOptionToParam, periodOptionValue } from './periodOptions';
import { PeriodRangeForm } from './PeriodRangeForm';
import { periodDisplayLabel, periodLabelParts } from './timelineData';
import type { PeriodParam, TimelinePeriod } from './timelineTypes';

const GROUP_LABEL = { cycle: '사이클', preset: '기간', all: null } as const;

export function TimelinePeriodPicker({
  param, period, cycles, onChange,
}: { param: PeriodParam; period: TimelinePeriod | null; cycles: CycleResponse[]; onChange: (p: PeriodParam) => void }) {
  const [open, setOpen] = useState(false);
  // 선택지는 사이클·오늘(일 단위)에만 달라진다 — 날짜 키로 메모를 고정한다.
  const todayKey = format(new Date(), 'yyyy-MM-dd');
  const options = useMemo(() => periodOptions(cycles, parseISO(todayKey)), [cycles, todayKey]);
  const current = periodOptionValue(param);
  const label = periodDisplayLabel(param, period);
  const { name, span } = periodLabelParts(param, period);
  const pick = (p: PeriodParam) => {
    setOpen(false);
    onChange(p);
  };
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          variant="outline"
          size="sm"
          data-testid="timeline-period-trigger"
          title={period?.fallbackNote ? `${label}\n${period.fallbackNote}` : label}
          // 필터 줄이 좁으면 단추가 줄어 뒤의 담당자·「필터」를 화면 안에 남긴다 — Button 기본 shrink-0 을 덮는다(WP-3533).
          // min-w-20 은 두 아이콘과 짧은 이름이 들어가는 폭 — 더 줄면 아이콘이 옆 아바타에 겹친다.
          className={cn(TOGGLE_ON_CLASS, 'min-w-20 shrink font-medium')}
        >
          <CalendarRange className="size-3.5" aria-hidden />
          {/* 두 칸을 한 묶음으로 — 단추의 아이콘 간격이 이름과 기간 사이에 끼지 않게. 긴 이름은 이름이 먼저 줄고 기간은 그다음이다(WP-3533). */}
          <span className="flex min-w-0 overflow-hidden">
            {/* 세 글자를 넘는 이름은 먼저 줄되 min-w-6 으로 흔적을 남긴다. 「S1」처럼 세 글자 이하는 줄이면 도움말 패널을 연 1024px 창에서 0px 로 사라져, 이름은 두고 기간이 대신 줄게 한다(WP-3533). */}
            <span data-testid="timeline-period-name" className={cn('max-w-[16rem] truncate', name.length > 3 ? 'min-w-6 shrink-[999]' : 'shrink-0')}>{name}</span>
            {/* 기간 앞의 ` · ` 공백이 사라지지 않게 whitespace-pre. */}
            {span && <span className="min-w-0 overflow-hidden text-ellipsis whitespace-pre">{span}</span>}
          </span>
          <ChevronDown className="size-3.5" aria-hidden />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" aria-label="조회 기간" className="w-80 p-1" data-testid="timeline-period-popover">
        {/* 메뉴(role=menu) 안에 폼을 둘 수 없어(ARIA) 선택지는 aria-pressed 버튼 묶음(role=group), 직접 지정 폼은 묶음 밖에 둔다. */}
        {/* 대체 기간이면 이유를 맨 위에(트리거 title 툴팁과 같은 문구). */}
        {period?.fallbackNote && (
          <p data-testid="timeline-period-fallback-note" className="px-2 py-1.5 text-xs text-muted-foreground">
            {period.fallbackNote}
          </p>
        )}
        <div>
          {(['cycle', 'preset', 'all'] as const).map((g) => (
            <div key={g} className={cn(g !== 'cycle' && 'mt-1 border-t pt-1')}>
              {GROUP_LABEL[g] && <p className="px-2 pt-1 pb-0.5 text-xs text-muted-foreground" aria-hidden="true">{GROUP_LABEL[g]}</p>}
              <div role="group" aria-label={GROUP_LABEL[g] ?? '전체'}>
                {options.filter((o) => o.group === g).map((o) => (
                  <button
                    key={o.value}
                    type="button"
                    aria-pressed={current === o.value}
                    title={o.label}
                    data-testid={`timeline-period-option-${o.value}`}
                    onClick={() => pick(periodOptionToParam(o.value))}
                    className={cn('flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-sm hover:bg-muted', current === o.value && SELECTED_ROW_CLASS)}
                  >
                    <span className="min-w-0 flex-1 truncate">{o.label}</span>
                    {o.hint && <span className="shrink-0 text-xs font-normal text-muted-foreground">{o.hint}</span>}
                    <Check className={cn('size-3.5 shrink-0', current !== o.value && 'invisible')} aria-hidden />
                  </button>
                ))}
              </div>
              {g === 'preset' && (
                <div className="px-2 pt-1 pb-1.5">
                  <p className="pb-1 text-xs text-muted-foreground">직접 지정</p>
                  <PeriodRangeForm
                    initial={param.kind === 'range' ? { from: param.from, to: param.to } : null}
                    onApply={(from, to) => pick({ kind: 'range', from, to })}
                  />
                </div>
              )}
            </div>
          ))}
        </div>
      </PopoverContent>
    </Popover>
  );
}
