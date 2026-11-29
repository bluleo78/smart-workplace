import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import type { WorkflowProblem } from '@/lib/workflows'

/** 심각도별 글자 색·라벨 — 오류만 ERROR, 나머지는 경고로 본다. */
const SEVERITY_TONE = {
  ERROR: { label: '오류', text: 'text-destructive-text' },
  WARNING: { label: '경고', text: 'text-warning-text' },
} as const

/** 알 수 없는 심각도는 경고로 본다 — 표에 없는 값으로 렌더가 던지지 않게. */
function severityTone(severity: string) {
  return SEVERITY_TONE[severity === 'ERROR' ? 'ERROR' : 'WARNING']
}

/**
 * 검사 결과 목록 + 빠른 고침(「질문 경로 추가」「YAML 오류 확인」) — 배지 팝오버가 쓴다(WP-2091). 워크플로우 서랍의 「문제」 절은 ProblemsSection 이 따로 그린다(WP-2180).
 * 문제가 없으면 검증 중/문제 없음 문구를 보인다(문제가 있을 땐 검증 중 문구를 배지가 따로 그린다). 실패 안내는 배지가 따로 그린다.
 * readOnly 면 편집하는 빠른 조치를, stale 이면 두 조치를 끈다.
 */
export function WorkflowProblemsList({ problems, checking, stale, readOnly, onAddAskPath, onOpenYaml }: {
  problems: WorkflowProblem[]
  checking: boolean
  stale: boolean
  readOnly: boolean
  onAddAskPath: (nodeKey: string) => void
  onOpenYaml: () => void
}) {
  if (problems.length === 0) return <p className="text-sm text-muted-foreground">{checking ? '검증 중…' : '문제가 없습니다.'}</p>
  const errors = problems.filter((p) => p.severity === 'ERROR').length
  // ASK_PATH_MISSING 은 해당 노드에 질문 경로를 더하는 빠른 조치를 준다
  const askProblem = problems.find((p) => p.code === 'ASK_PATH_MISSING' && p.nodeKey)
  return (
    <div className="space-y-2 text-sm">
      <ul className="space-y-1">
        {problems.map((problem, index) => {
          const tone = severityTone(problem.severity)
          return (
            <li key={`${problem.code}:${problem.line}:${problem.column}:${index}`}>
              <div className="flex flex-wrap items-baseline gap-x-2">
                <span className={cn('shrink-0 font-medium', tone.text)}>{tone.label}</span>
                <span className="min-w-0 [overflow-wrap:anywhere]">{problem.message}</span>
                {problem.nodeKey && <span className="shrink-0 text-xs text-muted-foreground">({problem.nodeKey})</span>}
              </div>
            </li>
          )
        })}
      </ul>
      {(askProblem || errors > 0) && (
        <div className="flex flex-wrap gap-2">
          {askProblem?.nodeKey && (
            <Button type="button" variant="outline" size="sm" disabled={readOnly || stale} onClick={() => onAddAskPath(askProblem.nodeKey!)}>질문 경로 추가</Button>
          )}
          {errors > 0 && <Button type="button" variant="outline" size="sm" disabled={stale} onClick={onOpenYaml}>YAML 오류 확인</Button>}
        </div>
      )}
    </div>
  )
}
