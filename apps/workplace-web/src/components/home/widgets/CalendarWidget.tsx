import { CalendarDays } from 'lucide-react';
import { Link } from 'react-router-dom';

import { EmptyState } from '@/components/layout/EmptyState';
import { Skeleton } from '@/components/ui/skeleton';
import { useVisibleCalendarEvents } from '@/hooks/queries/useVisibleCalendarEvents';
import { calendarEventPath } from '@/lib/appUrl';
import { eventsInRange, resolveCalendarRange } from '@/lib/calendarRange';
import { formatLocalClockTime24 } from '@/lib/formatters';
import type { CalendarEvent } from '@/types/calendar';

import { useWidgetLoadError } from './useWidgetLoadError';
import { WidgetError } from './WidgetError';
import { WidgetFrame } from './WidgetFrame';

/**
 * #460: 캘린더 위젯 — show_calendar 위젯 지시를 받아 지정 범위의 일정 목록을 표시한다.
 * params: { from?, to? }. 미지정 시 오늘 00:00~24:00 를 기본 범위로 사용.
 * 항목 클릭 시 /calendar 딥링크.
 * followCalendarLayers: 홈 대시보드 카드만 true — 캘린더 화면에서 끈 캘린더의 일정을 뺀다(WP-2199). AI 채팅 패널은 AI 가 말한 일정이 그대로 보여야 해서 false(기본).
 * 조회 결과는 모드와 관계없이 조회 범위와 날짜로 겹치는 일정만 남긴다(WP-2200).
 */
export default function CalendarWidget({
  params,
  previewData,
  followCalendarLayers = false,
}: {
  params?: Record<string, unknown>
  previewData?: CalendarEvent[]
  followCalendarLayers?: boolean
}) {
  const { from, to } = resolveCalendarRange(params);

  // 홈 대시보드에서는 캘린더 화면에서 끈 캘린더의 일정을 뺀다(WP-2199) — 같은 홈의 오늘 일정 본문·요약과 건수가 어긋나지 않게.
  const query = useVisibleCalendarEvents(from, to, { enabled: !previewData, applyLayers: followCalendarLayers });
  const { data: queryData, isLoading } = query;
  // 실패·끊김 안내 — 범위(params)가 바뀌면 앞 범위의 끊김을 잇지 않는다.
  const loadError = useWidgetLoadError(previewData ? [] : [query], params);

  // 실패 안내는 로딩보다 먼저 본다 — 다시 부르는 동안에도 안내를 그대로 둬야 다시 시도의 초점이 남는다(WP-881).
  if (loadError) {
    return (
      <WidgetFrame title="일정">
        <WidgetError {...loadError} testId="calendar-error" />
      </WidgetFrame>
    );
  }

  if (!previewData && isLoading) {
    return (
      <WidgetFrame title="일정">
        <Skeleton className="h-24 w-full" />
      </WidgetFrame>
    );
  }

  // 서버가 조회 범위 밖 종일 일정(어제 등)을 함께 돌려줄 수 있어 날짜로 다시 거른다(WP-2200). previewData 는 이미 고른 데이터라 거르지 않는다.
  const items = previewData ?? eventsInRange(queryData ?? [], from, to);
  return (
    <WidgetFrame title="일정">
      {items.length > 0 ? (
        <ul className="divide-y" data-testid="calendar-items">
          {items.map((ev) => (
            <li key={`${ev.id}-${ev.occurrenceDate ?? ev.startsAt}`}>
              {/* 일정(반복이면 그 회차) 상세로 딥링크 — 경로 규칙은 calendarEventPath(WP-2682) */}
              <Link
                to={calendarEventPath(ev.id, ev.occurrenceDate)}
                aria-label={`일정 열기: ${ev.title}`}
                className="flex items-center gap-2 py-2 text-sm hover:text-ai-accent"
              >
                <span className="w-12 shrink-0 text-xs text-muted-foreground">
                  {ev.allDay ? '종일' : formatLocalClockTime24(ev.startsAt)}
                </span>
                {/* 말줄임(truncate)으로 잘린 제목을 호버로 전부 읽게 title 에 전체 제목을 단다(WP-2752) */}
                <span className="flex-1 truncate" title={ev.title}>
                  {ev.title}
                </span>
              </Link>
            </li>
          ))}
        </ul>
      ) : (
        <EmptyState
          icon={CalendarDays}
          title="일정이 없습니다"
          description="이 기간에 등록된 일정이 없습니다."
          testId="calendar-empty"
          variant="widget"
        />
      )}
    </WidgetFrame>
  );
}
