// 모바일 아젠다 칩 줄 맨 앞 「◷ 기간」 칩(WP-247) — 기본값이어도 강조 표시. 누르면 데스크톱 드롭다운과 같은 선택지의 시트.
// 「직접 지정」은 시트 목록 아래 날짜 두 칸(PeriodRangeForm). 대체 기간이면 목록 아래(직접 지정 위)에 이유를 적는다.
import { format, parseISO } from 'date-fns';
import { CalendarRange, ChevronDown } from 'lucide-react';
import { useMemo, useState } from 'react';

import { MobilePickerSheet } from '@/components/mobile/MobilePickerSheet';
import { cn } from '@/lib/utils';
import type { CycleResponse } from '@/types/cycle';

import { MOBILE_CHIP, MOBILE_CHIP_ACTIVE } from '../components/mobile/chipStyles';
import { periodOptions, periodOptionToParam, periodOptionValue } from './periodOptions';
import { PeriodRangeForm } from './PeriodRangeForm';
import { periodDisplayLabel, periodLabelParts } from './timelineData';
import type { PeriodParam, TimelinePeriod } from './timelineTypes';

export function TimelinePeriodChip({
  param, period, cycles, onChange,
}: { param: PeriodParam; period: TimelinePeriod | null; cycles: CycleResponse[]; onChange: (p: PeriodParam) => void }) {
  const [open, setOpen] = useState(false);
  // 선택지는 사이클·오늘(일 단위)에만 달라진다 — 날짜 키로 메모를 고정한다.
  const todayKey = format(new Date(), 'yyyy-MM-dd');
  const options = useMemo(
    () => periodOptions(cycles, parseISO(todayKey)).map((o) => ({ value: o.value, label: o.label, hint: o.hint ?? undefined })),
    [cycles, todayKey],
  );
  // 칩은 좁아 기간을 빼고 이름만 — 전체면 「전체」, 「사이클 없음」이면 그 이름(WP-1330). 「(예정)」은 이름이 말줄임돼도 남게 따로 둔다(WP-3533).
  const label = periodDisplayLabel(param, period);
  const { name, mark } = periodLabelParts(param, period);
  return (
    <>
      <button
        type="button"
        data-testid="agenda-chip-period"
        title={label}
        onClick={() => setOpen(true)}
        className={cn(MOBILE_CHIP, MOBILE_CHIP_ACTIVE, 'shrink-0')}
      >
        <CalendarRange className="size-3.5" aria-hidden />
        {/* 두 칸을 한 묶음으로 — 칩의 아이콘 간격이 이름과 「(예정)」 사이에 끼지 않게. 앞 공백이 사라지지 않게 whitespace-pre. */}
        <span className="flex">
          <span data-testid="agenda-chip-period-name" className="max-w-[8rem] truncate">{name}</span>
          {mark && <span className="whitespace-pre">{mark}</span>}
        </span>
        <ChevronDown className="size-3.5" aria-hidden />
      </button>
      <MobilePickerSheet
        open={open}
        onClose={() => setOpen(false)}
        title="조회 기간"
        testId="agenda-period-sheet"
        options={options}
        value={periodOptionValue(param)}
        onSelect={(v) => onChange(periodOptionToParam(v))}
        listFooter={
          <div className="border-t px-4 pt-3 pb-2">
            {period?.fallbackNote && <p className="pb-2 text-xs text-muted-foreground">{period.fallbackNote}</p>}
            <p className="pb-1.5 text-xs text-muted-foreground">직접 지정</p>
            <PeriodRangeForm
              initial={param.kind === 'range' ? { from: param.from, to: param.to } : null}
              inputClassName="h-11 text-base"
              buttonClassName="h-11"
              onApply={(from, to) => {
                setOpen(false);
                onChange({ kind: 'range', from, to });
              }}
            />
          </div>
        }
      />
    </>
  );
}
