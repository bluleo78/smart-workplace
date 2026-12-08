import type { WorkflowProblem } from '@/lib/workflows'

/**
 * 밑줄 층을 그릴 구간으로 나눈다 — 문제 줄은 줄 하나짜리 구간(severity 포함), 문제 없는 연속 줄은 한 구간.
 * WP-2546: 투명 글자 층에서 모든 줄 글자를 다시 배치하면 긴 YAML 의 탭 표시가 늦어진다 — 문제 없는 구간은 글자 없이 줄 수만큼의 높이로만 그리도록 구간으로 묶는다.
 * start 는 구간 첫 줄의 1-기반 번호다.
 */
export function splitUnderlineSegments(
  lines: string[],
  severityByLine: Map<number, WorkflowProblem['severity']>,
): Array<{ start: number; lines: string[]; severity?: WorkflowProblem['severity'] }> {
  const segments: Array<{ start: number; lines: string[]; severity?: WorkflowProblem['severity'] }> = []
  lines.forEach((line, index) => {
    const severity = severityByLine.get(index + 1)
    const last = segments[segments.length - 1]
    if (!severity && last && !last.severity) last.lines.push(line)
    else segments.push(severity ? { start: index + 1, lines: [line], severity } : { start: index + 1, lines: [line] })
  })
  return segments
}
