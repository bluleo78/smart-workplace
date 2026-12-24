// 사이클 완료 창의 「기간 안에 완료한 다른 이슈」 칸(WP-2497) — 사이클 기간 안에 끝냈지만 이 사이클에 담지 않은 이슈를
// 「사이클 없음」/「다른 사이클」 두 묶음으로 보이고, 체크한 이슈를 완료와 함께 사이클에 넣게 한다.
// 상태(체크 집합)는 창 본문이 갖고, 이 컴포넌트는 그리기만 한다 — 완료 요청 본문 조립이 같은 집합을 써야 하므로.
import { useMemo } from 'react';

import { Checkbox } from '@/components/ui/checkbox';
import { LOCKED_LABEL_CLASS, lockedCheckboxProps } from '@/lib/busyControl';
import { formatClosedDay, groupCompleteCandidates, hasNoCycle } from '@/lib/cycleComplete';
import { cn } from '@/lib/utils';
import type { CompleteCandidate } from '@/types/cycle';

/** 묶음 하나 — 머리(고정)와 행들. 묶음이 비면 그리지 않는다. */
function Group({
  testId,
  label,
  items,
  projectKey,
  selected,
  locked,
  onToggle,
}: {
  testId: string;
  label: string;
  items: CompleteCandidate[];
  projectKey: string;
  selected: Set<number>;
  /** 완료하는 동안 — disabled 는 초점을 잃으므로 aria-disabled 로 알리고 누르기를 무시한다(WP-3427). */
  locked: boolean;
  onToggle: (n: number) => void;
}) {
  if (items.length === 0) return null;
  return (
    <div data-testid={testId}>
      {/* 스크롤해도 어느 묶음인지 보이게 머리를 위에 붙인다. */}
      <div className="sticky top-0 bg-background px-3 py-1 text-xs font-medium text-muted-foreground">{label}</div>
      {items.map((c) => (
        <label key={c.number} className={cn('flex cursor-pointer items-center gap-2 px-3 py-1.5 text-sm', locked && LOCKED_LABEL_CLASS)}>
          <Checkbox
            checked={selected.has(c.number)}
            {...lockedCheckboxProps(locked, () => onToggle(c.number))}
            data-testid={`cycle-complete-include-${c.number}`}
          />
          {/* 1줄째 키·제목(말줄임), 2줄째 완료일(+다른 사이클 이름) — 이름이 길어도 가로로 넘치지 않게 min-w-0 열에 둔다. */}
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2">
              <span className="shrink-0 text-xs text-muted-foreground">
                {projectKey}-{c.number}
              </span>
              <span className="min-w-0 flex-1 truncate">{c.title}</span>
            </div>
            <div className="truncate text-xs text-muted-foreground">
              {formatClosedDay(c.closedAt)}
              {!hasNoCycle(c) ? ` · ${c.otherCycles.map((o) => o.name).join(', ')}` : ''}
            </div>
          </div>
        </label>
      ))}
    </div>
  );
}

/**
 * 완료 후보 칸. 후보가 없으면 그리지 않고, 조회가 실패하면 한 줄 안내만 보인다 — 어느 쪽이든 완료는 막지 않는다.
 * 서버 응답은 200건 상한이라 total 이 items 보다 크면 머리 수는 전체, 목록은 일부다.
 */
export function CycleCompleteIncludeSection({
  projectKey,
  items,
  total,
  isError,
  selected,
  locked,
  onToggle,
}: {
  projectKey: string;
  items: CompleteCandidate[];
  total: number;
  isError: boolean;
  selected: Set<number>;
  /** 완료하는 동안 — disabled 는 초점을 잃으므로 aria-disabled 로 알리고 누르기를 무시한다(WP-3427). */
  locked: boolean;
  onToggle: (n: number) => void;
}) {
  // 훅은 조기 반환 앞에서 — 묶음 나누기는 items 가 바뀔 때만.
  const { noCycle, otherCycle } = useMemo(() => groupCompleteCandidates(items), [items]);
  if (isError) {
    return (
      <p className="text-sm text-destructive" data-testid="cycle-complete-include-error">
        완료 이슈 후보를 불러오지 못했습니다
      </p>
    );
  }
  if (items.length === 0) return null;
  const groups = [
    { testId: 'cycle-complete-include-group-none', label: '사이클 없음', items: noCycle },
    { testId: 'cycle-complete-include-group-other', label: '다른 사이클', items: otherCycle },
  ];
  return (
    <div className="space-y-2" data-testid="cycle-complete-include">
      <div className="flex items-center justify-between gap-2 text-sm">
        <span className="font-medium" data-testid="cycle-complete-include-count">
          기간 안에 완료한 다른 이슈 {total}개
        </span>
        <span className="text-xs text-muted-foreground" data-testid="cycle-complete-include-selected">
          {selected.size}개 넣음
        </span>
      </div>
      {/* 서버는 최근 완료순 200건까지만 주므로 total 이 더 크면 일부만 보인다는 것을 알린다. */}
      {total > items.length && (
        <p className="text-xs text-muted-foreground" data-testid="cycle-complete-include-partial">
          최근 완료한 {items.length}개만 보입니다
        </p>
      )}
      <div className="max-h-56 overflow-y-auto rounded-lg border" data-testid="cycle-complete-include-list">
        {groups.map((g) => (
          <Group
            key={g.testId}
            {...g}
            projectKey={projectKey}
            selected={selected}
            locked={locked}
            onToggle={onToggle}
          />
        ))}
      </div>
      {/* 다른 사이클 묶음이 있을 때만 — 그 이슈가 원래 사이클에서 빠진다는 안내. */}
      {otherCycle.length > 0 && (
        <p className="text-xs text-muted-foreground" data-testid="cycle-complete-include-note">
          다른 사이클 이슈를 넣으면 그 사이클에서 빠집니다.
        </p>
      )}
    </div>
  );
}
