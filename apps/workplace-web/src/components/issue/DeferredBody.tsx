// 이슈 본문 — 긴 본문은 첫 페인트 뒤에 InlineEditableBody 를 마운트한다(WP-2803).
// 왜: 긴 본문의 마크다운 렌더가 첫 진입 한 덩어리 render 에 들어가 정지를 키운다. 그 자리는 스켈레톤으로 높이를 잡아 둔다.
// 짧은(2000자 이하)·빈 본문은 지연 없이 바로 그린다. useDeferredMount 는 조건 없이 호출한다(훅 규칙).
import { Skeleton } from '@/components/ui/skeleton'
import { useDeferredMount } from '@/hooks/useDeferredMount'

import { deferBodySkeletonLines, shouldDeferBody } from './deferBody'
import { InlineEditableBody } from './InlineEditableBody'

type Props = Parameters<typeof InlineEditableBody>[0]

export function DeferredBody(props: Props) {
  // 지연할 본문(길다)일 때만 첫 페인트 뒤로 미룬다 — 짧은 본문은 훅이 곧바로 true 를 돌려줘 재렌더가 없다.
  const mounted = useDeferredMount(shouldDeferBody(props.body))
  if (!mounted) {
    const lines = deferBodySkeletonLines(props.body)
    return (
      <div role="status" aria-busy="true" aria-label="본문 불러오는 중" className="space-y-2">
        {Array.from({ length: lines }, (_, i) => (
          // 마지막 줄만 짧게 — 문단 끝 모양.
          <Skeleton key={i} className={i === lines - 1 ? 'h-4 w-2/3 motion-reduce:animate-none' : 'h-4 w-full motion-reduce:animate-none'} />
        ))}
      </div>
    )
  }
  return <InlineEditableBody {...props} />
}
