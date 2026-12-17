import { ChevronDown } from 'lucide-react'
import type { ComponentProps } from 'react'

import { cn } from '@/lib/utils'

/** 워크플로우 화면 select 의 기본 모양(높이 32px·테두리·글자) — 이 컴포넌트만 쓴다. */
const workflowSelectClass = 'h-8 max-w-full rounded-md border border-input bg-background px-2 text-sm focus-visible:outline-ring'

/**
 * 워크플로우 화면 공용 select.
 * 네이티브 모양(appearance)을 끄고 화살표를 직접 그려, Safari 에서도 h-8 높이와 화살표 모양이 같게 한다.
 * 배치용 클래스(flex-1·min-w-0 등)는 wrapperClassName 으로 감싸개에, 테두리 상태 등은 className 으로 select 에 준다.
 * 터치 기기(pointer-coarse)에서는 누르기 쉬운 40px 로 키운다 — 호출부마다 붙이던 규칙을 여기 한 곳에 둔다.
 */
export function WorkflowSelect({
  wrapperClassName,
  className,
  children,
  ...props
}: ComponentProps<'select'> & { wrapperClassName?: string }) {
  return (
    // select 가 비활성이면 감싸개 전체(select·화살표)를 함께 흐린다 — 네이티브 모양을 꺼 브라우저가 흐려 주지 않는다.
    // 선택자는 바로 아래 select 로 좁힌다: :disabled 는 비활성 <option>(「고르세요」 자리표시 등)에도 맞아, 쓸 수 있는 select 까지 흐려졌다(PR #2973 리뷰)
    <span className={cn('relative inline-flex max-w-full has-[>select:disabled]:opacity-50', wrapperClassName)}>
      <select className={cn(workflowSelectClass, 'w-full min-w-0 appearance-none truncate pr-8 pointer-coarse:h-10 disabled:cursor-not-allowed', className)} {...props}>
        {children}
      </select>
      {/* 화살표는 장식이므로 클릭이 select 로 통과하도록 pointer-events-none */}
      <ChevronDown aria-hidden className="pointer-events-none absolute right-2 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
    </span>
  )
}
