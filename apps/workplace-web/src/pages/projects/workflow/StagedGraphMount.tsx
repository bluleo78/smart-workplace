import type { ReactNode } from 'react'

import { type ParsedGraph, useStagedGraphMount } from './useStagedGraphMount'

/**
 * 그래프 보기(편집기)를 단계 마운트로 감싼다 — 훅을 그래프 보기 안쪽 컴포넌트에 두어 보기 전환 때마다 「마운트 때 판정」이 새로 돈다.
 * 왜: 훅을 탭 최상위(SelectedWorkflow)에 두면 ?view=yaml·runs 로 들어와 그래프로 바꿀 때 마운트 시점 입력이 아직 NOT_PARSED(오류 모양)라
 *     영영 쪼개지지 않았다. 그래프 보기를 열 때 이 컴포넌트가 마운트되므로 진짜 파싱 결과를 보고 판정한다(그래프를 떠났다 돌아와도 같다).
 */
export function StagedGraphMount({ parsed, skeleton, children }: { parsed: ParsedGraph; skeleton: ReactNode; children: ReactNode }) {
  const ready = useStagedGraphMount(parsed)
  return ready ? children : skeleton
}
