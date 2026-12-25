import { CalendarDays, MapPin } from 'lucide-react';

import { EmptyState } from '@/components/layout/EmptyState';
import { Skeleton } from '@/components/ui/skeleton';
import { useCalendarEvent } from '@/hooks/queries/useCalendarEvent';
import { isNotFoundOrForbiddenError } from '@/lib/api-error';
import { formatDateMonthDay, formatLocalClockRange24, formatLocalClockTime24, isNextMidnightEnd } from '@/lib/formatters';
import { useFailureKindWithoutData } from '@/lib/queryFailure';

import { useWidgetLoadError } from './useWidgetLoadError';
import { WidgetError } from './WidgetError';
import { WidgetFrame } from './WidgetFrame';

// 일정 기간 텍스트 — 날짜 + 시각(allDay 면 날짜만). 다음 날 0시에 끝나는 하루 일정은 「22:00 – 24:00」(캘린더와 동일).
function formatRange(startsAt: string, endsAt: string, allDay: boolean): string {
  const startDate = formatDateMonthDay(startsAt);
  if (allDay) return startDate;
  const start = new Date(startsAt);
  const end = new Date(endsAt);
  // 끝이 정확히 다음 날 0시면 끝 날짜는 1ms 앞(= 시작과 같은 날)으로 본다.
  const lastMoment = isNextMidnightEnd(start, end) ? new Date(end.getTime() - 1) : end;
  const endDate = formatDateMonthDay(lastMoment.toISOString());
  if (startDate === endDate) return `${startDate} ${formatLocalClockRange24(start, end)}`;
  return `${startDate} ${formatLocalClockTime24(startsAt)} – ${formatDateMonthDay(endsAt)} ${formatLocalClockTime24(endsAt)}`;
}

/**
 * #460: 단일 일정 상세 위젯 — show_event 위젯 지시를 받아 특정 일정 상세를 표시한다.
 * params: { eventId }. eventId 누락 시 WidgetError.
 */
export default function EventWidget({ params }: { params?: Record<string, unknown> }) {
  const eventId = typeof params?.eventId === 'number' ? params.eventId : undefined;

  const query = useCalendarEvent(eventId);
  const { data, isLoading, refetch } = query;

  // WP-2791: 다시 열었을 때 일정이 삭제됐거나 볼 권한이 없어 404·403 이면 다시 시도로 풀리지 않으므로 안내만 보인다(DriveWidget WP-2576 방식).
  // 다시 부르는 동안 안내가 바뀌지 않게 훅으로 판정을 잇는다 — 훅이라 early return 앞에 둔다.
  const gone = useFailureKindWithoutData(query, eventId, isNotFoundOrForbiddenError) === true;
  const loadError = useWidgetLoadError(eventId === undefined ? [] : [query], eventId);

  // eventId 누락 — 정적 파라미터 오류: 재시도 버튼 없이 안내 메시지만 표시.
  if (eventId === undefined) {
    return (
      <WidgetFrame title="일정 상세">
        <EmptyState
          icon={CalendarDays}
          title="일정 ID가 없습니다"
          description="일정 ID를 지정하여 다시 요청해 보세요."
          testId="event-error"
          variant="widget"
        />
      </WidgetFrame>
    );
  }

  if (gone) {
    return (
      <WidgetFrame title="일정 상세">
        <EmptyState
          icon={CalendarDays}
          title="일정을 찾을 수 없습니다"
          description="삭제됐거나 볼 권한이 없습니다."
          testId="event-gone"
          variant="widget"
        />
      </WidgetFrame>
    );
  }

  // 실패 안내는 로딩보다 먼저 본다 — 다시 부르는 동안에도 안내를 그대로 둬야 다시 시도의 초점이 남는다(WP-881).
  // 로딩이 끝났는데 데이터가 없는 경우(!data)도 같은 실패 안내로 둔다 — 그 판정은 로딩 뒤에 해야 스켈레톤을 가리지 않는다.
  if (loadError || (!isLoading && !data)) {
    return (
      <WidgetFrame title="일정 상세">
        <WidgetError {...(loadError ?? { onRetry: () => refetch(), retrying: query.isFetching })} testId="event-error" />
      </WidgetFrame>
    );
  }

  if (isLoading || !data) {
    return (
      <WidgetFrame title="일정 상세">
        <Skeleton className="h-24 w-full" />
      </WidgetFrame>
    );
  }

  return (
    <WidgetFrame title="일정 상세">
      <div className="space-y-2 p-2 text-sm" data-testid="event-detail">
        {/* 제목 */}
        <p className="font-semibold">{data.title}</p>
        {/* 기간 */}
        <p className="text-xs text-muted-foreground">
          {formatRange(data.startsAt, data.endsAt, data.allDay)}
        </p>
        {/* 장소 */}
        {data.location && (
          <p className="flex items-center gap-1 text-xs text-muted-foreground">
            <MapPin className="size-3 shrink-0" aria-hidden />
            {data.location}
          </p>
        )}
        {/* 설명 */}
        {data.description && (
          <p className="whitespace-pre-wrap text-xs">{data.description}</p>
        )}
      </div>
    </WidgetFrame>
  );
}
