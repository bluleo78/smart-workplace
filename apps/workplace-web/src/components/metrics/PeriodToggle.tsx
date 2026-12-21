// 기간 고르기 단추 묶음(WP-1822) — 값 하나를 고르는 분절 단추. 선택 상태는 aria-pressed 로 알린다.
import { cn } from '@/lib/utils'

/** 제네릭 값 T 를 고르는 단추 묶음. 접근성 이름('aria-label')은 필수 — 묶음이 무엇을 고르는지 알려야 한다. */
export function PeriodToggle<T extends string>({
  options,
  value,
  onChange,
  'aria-label': ariaLabel,
  className,
}: {
  options: { value: T; label: string }[]
  value: T
  onChange: (v: T) => void
  'aria-label': string
  className?: string
}) {
  return (
    <div
      role="group"
      aria-label={ariaLabel}
      // p-px: 단추 32px + 테두리 2px + 패딩 2px = 바깥 36px 로 설정 화면 헤더 액션 단추와 높이를 맞춘다(WP-3124)
      className={cn('inline-flex rounded-md border border-border p-px', className)}
    >
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          aria-pressed={value === o.value}
          onClick={() => onChange(o.value)}
          className={cn(
            // whitespace-nowrap: 좁은 모바일 ⋯ 팝오버에서도 '1시간' 같은 라벨이 글자 중간에서 줄바꿈되지 않게 한다
            // min-h-8·min-w-8: 최소 클릭 타겟 32×32px 기준을 라벨 길이와 무관하게 구조로 보장한다 —
            // 지금 라벨('1시간'·'토큰' 등)은 폭 38px 이상이라 min-w-8 이 보이는 폭을 바꾸지 않는다(WP-3124)
            'min-h-8 min-w-8 inline-flex items-center whitespace-nowrap rounded px-2.5 py-1 text-xs',
            value === o.value ? 'bg-muted font-medium text-foreground' : 'text-muted-foreground hover:text-foreground',
          )}
        >
          {o.label}
        </button>
      ))}
    </div>
  )
}
