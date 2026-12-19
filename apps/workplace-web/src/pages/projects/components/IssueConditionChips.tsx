// 이슈 탭 조건 칩(WP-1478) — 「오래 멈춤」「기다리는 중」「마감 …」처럼 빠른 필터 facet 이 없는 조건을 지울 수 있는 칩으로 보인다.
// 데스크톱 필터 줄(빠른 필터 칩 뒤)과 모바일 툴바 칩 줄이 같은 컴포넌트를 쓴다 — 모양만 variant 로 다르다.
import { X } from 'lucide-react'

import type { IssueConditionChip, IssueConditionKey } from '@/lib/issueConditionChips'
import { cn } from '@/lib/utils'

import { HIT_EXPAND, MOBILE_CHIP_ACTIVE } from './mobile/chipStyles'

export function IssueConditionChips({
  chips,
  onRemove,
  variant = 'desktop',
}: {
  chips: IssueConditionChip[]
  onRemove: (key: IssueConditionKey) => void
  variant?: 'desktop' | 'mobile'
}) {
  if (chips.length === 0) return null
  return (
    <>
      {chips.map((c) =>
        variant === 'desktop' ? (
          // 걸린 빠른 필터 칩과 같은 모양(primary 틴트) — 본문은 누를 것이 없어 글만, × 로 이 조건만 지운다.
          // 테두리를 outline 으로 쓴다(WP-3095) — `border` 는 h-8 안에서 2px 를 차지해 안쪽 `h-full` × 단추가
          // 30px 로 줄어 최소 32px 타겟에 못 미쳤다. outline 은 박스를 재지 않아 × 도 32px 이 되고,
          // `-outline-offset-1` 로 눈에 보이는 테두리 자리는 그대로다(QuickFilterBar QuickChip 와 같은 방식).
          // 모바일 variant 는 `border` 를 그대로 둔다 — HIT_EXPAND 가 터치 영역을 44px 로 벌려 주고,
          // 색을 바꾸는 MOBILE_CHIP_ACTIVE 는 MOBILE_CHIP 공용 상수와 함께 쓰기 때문이다.
          <span
            key={c.key}
            className="inline-flex h-8 shrink-0 items-center rounded-md outline-1 -outline-offset-1 outline-primary/40 bg-primary/10 pl-2.5 text-sm font-medium whitespace-nowrap text-primary"
            data-testid={`condition-chip-${c.key}`}
          >
            {c.label}
            <button
              type="button"
              aria-label={`${c.label} 조건 지우기`}
              data-testid={`condition-chip-${c.key}-remove`}
              // 최소 32×32 타겟(WP-3095) — 아이콘 14px+좌우 12px 인 26px 폭은 기준에 못 미쳤다.
              // min-w-8 + justify-center 로 폭 32 에 아이콘을 가운데 둔다(칩 폭은 6px 넓어진다).
              className="ml-1 inline-flex h-full min-w-8 items-center justify-center rounded-md px-1.5 hover:bg-primary/15"
              onClick={() => onRemove(c.key)}
            >
              <X className="size-3.5" />
            </button>
          </span>
        ) : (
          <span
            key={c.key}
            className={cn('inline-flex h-8 shrink-0 items-center rounded-full border pl-3 text-sm whitespace-nowrap', MOBILE_CHIP_ACTIVE)}
            data-testid={`condition-chip-${c.key}`}
          >
            {c.label}
            <button
              type="button"
              aria-label={`${c.label} 조건 지우기`}
              data-testid={`condition-chip-${c.key}-remove`}
              // 최소 32×32 타겟(WP-3095) — 모바일도 폭 32 유지(HIT_EXPAND 는 높이만 44 로 넓힌다).
              className={cn(HIT_EXPAND, 'inline-flex h-full min-w-8 items-center justify-center pl-1 pr-2.5')}
              onClick={() => onRemove(c.key)}
            >
              <X className="size-3.5" />
            </button>
          </span>
        ),
      )}
    </>
  )
}
