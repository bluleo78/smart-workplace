// 데스크톱 뷰어 머리 줄의 제목 칸(WP-3483) — 상단 가운데 AI·검색·「?」 묶음이 위에 뜨면 긴 제목을 묶음 앞에서 자른다.
import { useRef } from 'react'

import { useHeaderDensity } from '../layout/HeaderDensityContext'
import { useAiChipClamp } from '../layout/useAiChipClamp'
import type { ViewerItem } from './types'
import { ViewerTitle } from './ViewerMobileBars'

/**
 * clamp 면 제목을 묶음 왼쪽 16px 앞에서 자른다. 묶음이 페이지 헤더 안으로 들어가(docked) 있으면 자르지 않는다.
 * 바깥 flex-1 칸은 두고 안쪽만 자른다 — 오른쪽 단추 줄이 왼쪽으로 따라오지 않게.
 * 별도 컴포넌트인 까닭: 다이얼로그 포털이 내용을 늦게 붙여, 뷰어 본체의 효과가 돌 때는 ref 가 비어 있다.
 */
export function ViewerHeaderTitle({ item, meta, clamp }: { item: ViewerItem; meta: string; clamp: boolean }) {
  const ref = useRef<HTMLDivElement>(null)
  const { docked } = useHeaderDensity()
  // 최소 폭을 두지 않는다 — 자리가 그보다 좁으면 묶음이 제목을 덮는다. 페이지 헤더가 없는 화면은 헤더 안으로 넣을 자리도 없다.
  useAiChipClamp(ref, !clamp || docked, 0)
  return (
    <div className="min-w-0 flex-1" data-ai-cover-title={clamp ? '' : undefined}>
      <div ref={ref} className="min-w-0">
        <ViewerTitle item={item} meta={meta} />
      </div>
    </div>
  )
}
