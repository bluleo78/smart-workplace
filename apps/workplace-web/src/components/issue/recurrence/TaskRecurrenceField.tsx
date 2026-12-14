// 이슈 상세(데스크톱 개인 작업·팀 이슈)의 「AI 에게 맡기기」 속성(WP-989, WP-1314) — 요약 버튼(「내 AI 비서 · ↻ 매주 월·수 08:30」/「안 함」)
// + 상태 줄(다음 실행·멈춤), 누르면 편집기 팝오버. 일정 조회는 이 칸이 있을 때만 한다.
// WP-1313: 일정이 있으면 상태 줄 옆에 「지금 실행」 — 다음 회차를 기다리지 않고 한 번 실행한다(결과는 채팅에 「[지금 실행]」으로).
// WP-1413: 요약을 두 줄로 — 1줄 봇 아이콘 + AI 이름, 2줄 반복 아이콘 + 일정(흐린 작은 글자). AI 이름이 먼저 읽히고 긴 일정이 이름과 섞여 꺾이지 않게.
import { Bot, Repeat } from 'lucide-react';
import { useState } from 'react';

import { Popover, PopoverContent, PopoverTrigger } from '@/components/overlay/popover';
import { Button } from '@/components/ui/button';
import { useIssueRecurrence } from '@/hooks/queries/useIssueRecurrence';
import { aiHandoffLabel, aiHandoffParts } from '@/lib/issueRecurrence';
import { cn } from '@/lib/utils';

import { RecurrenceRunNowButton } from './RecurrenceRunNowButton';
import { TaskRecurrenceEditor, TaskRecurrenceStatus } from './TaskRecurrenceEditor';

export function TaskRecurrenceField({
  projectKey,
  number,
  disabled = false,
}: {
  projectKey: string;
  number: number;
  /** 이슈를 고칠 수 없는 사람(팀 이슈 읽기 전용)이면 잠근다. */
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const q = useIssueRecurrence(projectKey, number);
  const r = q.data ?? null;
  // 접근성 이름은 한 줄 문구 그대로, 화면은 부분(AI 이름·일정)으로 두 줄을 그린다(WP-1413).
  const text = aiHandoffLabel(r);
  const parts = aiHandoffParts(r);
  // 조회 실패 — 「반복 안 함」으로 보이면 없는 줄 알고 새로 만들어 덮어쓸 수 있다. 실패를 알리고 다시 시도만 둔다(편집 막음).
  if (q.isError) {
    return (
      <div className="flex items-center gap-2 text-sm" role="alert" data-testid="task-recurrence-error-state">
        <span className="text-destructive">실행 일정을 불러오지 못했어요</span>
        <Button variant="outline" size="xs" disabled={q.isFetching} onClick={() => void q.refetch()}>
          다시 시도
        </Button>
      </div>
    );
  }
  return (
    // WP-2829: 일정이 있으면 트리거와 상태 줄을 테두리 하나인 상자로 묶는다(상태 줄이 트리거 테두리 밖에 떠 보이던 것을 막는다).
    // 상자의 테두리·모서리가 바깥 모양을 맡고, 안의 트리거는 테두리 없는 ghost 로 둔다. 일정이 없으면 예전처럼 outline 트리거 하나.
    <div
      className={cn(r && 'rounded-md border border-input bg-background')}
      data-testid={r ? 'task-recurrence-box' : undefined}
    >
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <Button
            variant={r ? 'ghost' : 'outline'}
            size="sm"
            aria-label={`AI 에게 맡기기: ${text}`}
            data-testid="task-recurrence-trigger"
            // 조회 전에는 폼 초기값을 모르니 잠근다(실패하면 다시 열어 새로 만들 수 있게 풀어 둔다).
            disabled={q.isLoading || disabled}
            // WP-1388: 공용 Button 은 한 줄 고정(whitespace-nowrap·h-8)이라 긴 일정 문구가 속성 칸 밖으로 잘렸다 — 칸 폭 안에서 줄바꿈한다(말줄임 안 함).
            // 한 줄일 때는 min-h-8 + 위아래 5px 로 예전 h-8(32px) 높이를 지킨다.
            // WP-1809: 짧은 문구도 글자 폭이 아니라 칸 폭 가득(w-full)으로 그려 위 칸들과 오른쪽 끝을 맞추고, 글은 왼쪽(justify-start)에 둔다.
            className={cn(
              'h-auto min-h-8 w-full items-start justify-start py-[5px] text-left whitespace-normal',
              // WP-2829: 상자 안 트리거는 아래 모서리를 각지게 — 상자에 overflow-hidden 을 두면 초점 링이 잘려 쓰지 않는다.
              r && 'rounded-b-none',
              !r && 'text-muted-foreground',
            )}
          >
            {/* 여러 줄일 때 아이콘은 첫 줄 가운데에 맞춘다(글줄 20px − 아이콘 16px = 위 2px). */}
            <Bot className="mt-0.5 h-4 w-4" aria-hidden />
            {parts ? (
              <span className="flex min-w-0 flex-col">
                <span className="break-words" data-testid="task-recurrence-trigger-agent">
                  {parts.agent}
                </span>
                {/* 일정 줄 — 반복 아이콘과 흐린 작은 글자. 한 번만은 되풀이가 아니라 아이콘을 두지 않는다(한 줄 문구의 ↻ 와 같은 규칙). */}
                <span className="flex items-start gap-1 text-xs font-normal text-muted-foreground">
                  {parts.repeating && (
                    <Repeat className="mt-0.5 size-3 shrink-0" aria-hidden data-testid="task-recurrence-trigger-repeat" />
                  )}
                  <span className="min-w-0 break-words" data-testid="task-recurrence-trigger-schedule">
                    {parts.schedule}
                  </span>
                </span>
              </span>
            ) : (
              <span className="min-w-0 break-words">{text}</span>
            )}
          </Button>
        </PopoverTrigger>
        {/* 「몇 시간마다」(WP-1373)를 고르면 간격·시간대·요일이 펼쳐져 키가 커진다 — 화면 높이를 넘으면 위가 잘려
            담당 AI·칩 줄이 안 보였다. Radix 가 주는 남은 높이 안에서 스크롤한다.
            aria-label 은 role=dialog 이름 — 스크린리더가 어느 칸의 팝오버인지 읽게 한다(WP-2058). */}
        <PopoverContent
          align="start"
          className="max-h-(--radix-popover-content-available-height) w-80 overflow-y-auto"
          data-testid="task-recurrence-popover"
          aria-label="AI 에게 맡기기 설정"
        >
          {/* 열 때마다 지금 값으로 폼을 새로 시작한다(PopoverContent 는 닫히면 언마운트). */}
          <TaskRecurrenceEditor projectKey={projectKey} number={number} recurrence={r} onDone={() => setOpen(false)} />
        </PopoverContent>
      </Popover>
      {/* WP-1809: 「다음 실행」 은 왼쪽, 「지금 실행」 은 상자 오른쪽 끝. 버튼을 감싼 이유 툴팁 감싸개(span)의 ml-auto 가 오른쪽 끝을 지킨다(WP-1852) — justify-between 만으로는
          상태 문구가 없을 때(꺼짐·다음 실행 없음이면 TaskRecurrenceStatus 가 null)나 줄이 꺾일 때 버튼이 왼쪽에 붙었다.
          WP-2829: 상태 줄은 상자 안에서 트리거와 같은 가로 여백(px-2.5 — size=sm 트리거가 아이콘을 품으면 has-[>svg]:px-2.5)으로 맞춘다. 상태 문구는 자기 칸 안에서 줄바꿈(긴 실패 사유가 잘리지 않게), 버튼은 줄지 않고 오른쪽 끝에 둔다. */}
      {r ? (
        <div className="flex items-center gap-2 border-t border-input px-2.5 py-1.5" data-testid="task-recurrence-status-row">
          <TaskRecurrenceStatus recurrence={r} className="min-w-0 flex-1 break-words" />
          <RecurrenceRunNowButton projectKey={projectKey} number={number} recurrence={r} locked={disabled} className="ml-auto shrink-0" />
        </div>
      ) : null}
    </div>
  );
}
