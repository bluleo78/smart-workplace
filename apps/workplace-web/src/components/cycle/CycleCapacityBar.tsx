// 사이클 담은 양 / 팀 가용량 막대(WP-2308) — 담은 이슈의 예상 시간 합을 가용량에 견줘 보인다.
import { capacitySummary } from '../../lib/cycleMeta';
import { cn } from '../../lib/utils';
import type { CycleProgress } from '../../types/cycle';

/**
 * 담은 양 줄 — 가용량·담은 양이 모두 없으면 아무것도 그리지 않는다.
 * 가용량이 있으면 막대(채움은 최대 100%)를 그리고 넘치면 경고색(destructive)과 「6시간 넘침」을 보인다.
 * 가용량이 없으면 막대 없이 글자만(0 나누기 방지).
 */
export function CycleCapacityBar({
  capacity,
  progress,
  cycleId,
}: {
  capacity: number | null;
  progress: CycleProgress | undefined;
  cycleId: number;
}) {
  const s = capacitySummary(capacity, progress);
  if (!s) return null;
  const over = s.overflowText !== null;
  return (
    <div className="space-y-1" data-testid={`cycle-capacity-${cycleId}`}>
      {s.percent !== null && (
        <div
          role="progressbar"
          aria-label="담은 양 / 팀 가용량"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.min(s.percent, 100)}
          aria-valuetext={s.label}
          className="flex h-2 w-full overflow-hidden rounded bg-muted"
        >
          <div
            data-testid={`cycle-capacity-fill-${cycleId}`}
            className={cn(over ? 'bg-destructive' : 'bg-primary')}
            style={{ width: `${Math.min(s.percent, 100)}%` }}
          />
        </div>
      )}
      <div className="flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
        <span>{s.label}</span>
        {s.overflowText && <span className="font-medium text-destructive">{s.overflowText}</span>}
        {s.timeText && <span>{s.timeText}</span>}
      </div>
    </div>
  );
}
