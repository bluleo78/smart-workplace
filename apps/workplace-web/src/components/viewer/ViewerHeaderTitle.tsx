// 데스크톱 뷰어 머리 줄의 제목 칸(WP-3483·WP-3490) — 상단 가운데 AI·검색·「?」 묶음이 위에 뜨므로 긴 제목을 묶음 앞에서 자른다.
import { useRef } from 'react'

import { COVER_TITLE_ATTR, COVER_TITLE_MODAL } from '../layout/headerDensity'
import { useHeaderDensity } from '../layout/HeaderDensityContext'
import { useAiChipClamp } from '../layout/useAiChipClamp'
import type { ViewerItem } from './types'
import { ViewerTitle } from './ViewerMobileBars'

/**
 * 제목을 묶음 왼쪽 16px 앞에서 자른다. 묶음이 페이지 헤더 안으로 들어가(docked) 있으면 자르지 않는다.
 * modal 은 옆 패널(AI·도움말)이 없어 화면 전체를 덮은 배치(훅의 covers — 도움말과 공존하는 창은 Dialog 의 modal 이 늘 false 다, WP-3507) —
 * 표식 값으로 알려 묶음을 가려진 페이지 헤더에 넣지 않게 한다. 값만 바뀌고 노드는 남으므로 읽는 쪽은 속성 변화를 본다.
 * 바깥 flex-1 칸은 두고 안쪽만 자른다 — 오른쪽 단추 줄이 왼쪽으로 따라오지 않게.
 * 별도 컴포넌트인 까닭: 다이얼로그 포털이 내용을 늦게 붙여, 뷰어 본체의 효과가 돌 때는 ref 가 비어 있다.
 */
export function ViewerHeaderTitle({ item, meta, modal }: { item: ViewerItem; meta: string; modal: boolean }) {
  const ref = useRef<HTMLDivElement>(null)
  const { docked } = useHeaderDensity()
  // 최소 폭을 두지 않는다 — 자리가 그보다 좁으면 묶음이 제목을 덮는다. 페이지 헤더가 없는 화면은 헤더 안으로 넣을 자리도 없다.
  useAiChipClamp(ref, docked, 0)
  return (
    <div className="min-w-0 flex-1" {...{ [COVER_TITLE_ATTR]: modal ? COVER_TITLE_MODAL : '' }}>
      <div ref={ref} className="min-w-0">
        <ViewerTitle item={item} meta={meta} />
      </div>
    </div>
  )
}
