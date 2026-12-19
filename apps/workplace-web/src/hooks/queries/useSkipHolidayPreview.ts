// 실행 일정의 건너뜀 미리보기 훅(WP-3036) — 공휴일 조회는 캘린더가 쓰는 useHolidays(WP-3026)를 다시 쓴다.
import { useMemo } from 'react';

import {
  previewNextRun,
  type SkippedDay,
  skippedDaysNotice,
  skippedDaysOf,
  skipPreviewRangeFrom,
  supportsSkipHolidays,
  type TaskRecurrenceForm,
} from '@/lib/issueRecurrence';

import { useHolidays } from './useHolidays';

/**
 * 건너뛰기를 켠 일정에서 다음 실행부터 14일 안의 공휴일 중 일정이 도는 날을 한 줄로(notice),
 * 건너뛴 뒤의 다음 실행(nextRun)을 돌려준다. 꺼져 있거나 건너뛰기가 뜻 없는 빈도이거나 공휴일을 못 받았으면 notice 는 null 이고
 * nextRun 은 건너뛰기를 무시한 값이다(공휴일 조회 실패가 미리보기를 막지 않게).
 */
export function useSkipHolidayPreview(form: TaskRecurrenceForm): { notice: string | null; nextRun: Date | null } {
  // 건너뛰기를 무시한 다음 실행 — 조회 범위와 (건너뛸 날이 없을 때의) 결과가 함께 쓰므로 한 번만 구한다.
  const base = useMemo(() => previewNextRun(form), [form]);
  const range = useMemo(
    () => (form.skipHolidays && supportsSkipHolidays(form.freq) ? skipPreviewRangeFrom(base) : null),
    [form.skipHolidays, form.freq, base],
  );
  const holidays = useHolidays(range?.from ?? '', range?.to ?? '', { enabled: range != null });
  return useMemo(() => {
    // 맵(날짜 → 이름들)을 날짜·이름 한 건씩으로 편다. 조회 안 한 동안 맵은 비어 있다.
    // keepPreviousData 로 이전 기간 결과가 남아 있을 수 있어 현재 기간 [from, to] 밖 날짜는 거른다(YYYY-MM-DD 문자열 비교).
    const flat: SkippedDay[] = range
      ? [...holidays]
          .filter(([date]) => date >= range.from && date <= range.to)
          .flatMap(([date, names]) => names.map((name) => ({ date, name })))
      : [];
    const skipped = skippedDaysOf(form, flat);
    const skipDates = new Set(skipped.map((s) => s.date));
    return {
      notice: skippedDaysNotice(skipped),
      nextRun: skipDates.size > 0 ? previewNextRun(form, new Date(), skipDates) : base,
    };
  }, [form, holidays, range, base]);
}
