import { useMemo } from 'react'

import { useLabels } from '@/hooks/queries/useLabels'

import { type NameOption, plainOptions } from './triggerOptions'

/**
 * 프로젝트 라벨 이름 → 고르기 항목(WP-2186) — 트리거 절(라벨 거르기)과 시작 단계 절(라벨 조건)이 같은 목록을 쓴다.
 * 왜 훅으로 두나: 두 절이 라벨 조회와 항목 변환 memo 를 똑같이 되풀이하던 것을 한 곳에 모은다.
 * isLoading 은 「라벨이 없다」와 「아직 읽는 중」을 구별해야 하는 곳(시작 단계 「+ 조건」 거절 이유)이 쓴다.
 */
export function useProjectLabelOptions(projectKey: string): { labels: NameOption[]; isLoading: boolean } {
  const { data, isLoading } = useLabels(projectKey)
  const labels = useMemo(() => plainOptions(data?.map((label) => label.name)), [data])
  return { labels, isLoading }
}
