// WP-2877: AI 위임 작업 결과 안내 문구 — 보기·필터를 바꾼 뒤 스크린리더가 읽을 한 줄.
// 순수 함수로 두어 문구를 단위 테스트로 지킨다. 0건도 그대로 읽는다(「이슈별 · 차단됨 0건」).
import { formatNumber } from '@/lib/formatters'

/** 이슈별 보기 — 칩 라벨(칩이 없으면 「미완료」)과 서버 건수. */
export function aiIssuesResultText(stateLabel: string | null, count: number): string {
  return `이슈별 · ${stateLabel ?? '미완료'} ${formatNumber(count)}건`
}

/** AI별 보기 — 상태 필터 라벨(없으면 「전체」)과 거른 뒤 AI 수. */
export function aiAgentsResultText(rosterLabel: string | null, count: number): string {
  return `AI별 · ${rosterLabel ?? '전체'} ${formatNumber(count)}명`
}
