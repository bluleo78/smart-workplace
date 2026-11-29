import { ChevronRight, CircleAlert, TriangleAlert } from 'lucide-react'

import { Button } from '@/components/ui/button'
import type { WorkflowProblem } from '@/lib/workflows'

import { type GraphProblems, nodeLabel } from './drawerModel'
import { DrawerSection } from './DrawerShell'
import type { WorkflowGraph } from './graphYaml'
import { WorkflowValidationFailure } from './WorkflowProblemsPanel'

/**
 * 워크플로우 서랍의 「문제」 절(WP-2180) — 검사 결과를 줄로 보이고, 줄을 누르면 그 노드로 간다.
 * 문제가 없고 검사 중·실패도 아니면 절 자체를 그리지 않는다(빈 절은 소음).
 * 줄 = 전체가 단추(노드 이름 굵게 + 문구 + 꺾쇠). 「질문 경로 추가」는 단추 안의 단추가 되지 않게 형제로 두어
 * 눌러도 줄 선택(onSelectProblem)이 일어나지 않는다. 검사 중·실패 안내는 옛 WorkflowProblemsList 의 동작을 그대로 옮겼다.
 * readOnly(초안을 못 고침)나 stale(지난 결과) 이면 편집하는 빠른 조치를 끈다.
 */
export function ProblemsSection({ problems: gp, graph, readOnly, onSelectProblem, onAddAskPath }: {
  problems: GraphProblems
  graph: WorkflowGraph
  readOnly: boolean
  onSelectProblem: (problem: WorkflowProblem) => void
  onAddAskPath: (nodeKey: string) => void
}) {
  const { problems, checking, failed, stale, onRetry } = gp
  if (problems.length === 0 && !checking && !failed) return null
  return (
    <DrawerSection title="문제">
      {failed && <p className="text-sm text-muted-foreground"><WorkflowValidationFailure onRetry={onRetry} /></p>}
      {!failed && problems.length === 0 && <p className="text-sm text-muted-foreground">검증 중…</p>}
      {!failed && problems.length > 0 && (
        <ul className="space-y-1">
          {problems.map((problem, index) => {
            const error = problem.severity === 'ERROR'
            const node = problem.nodeKey ? graph.nodes.find((n) => n.key === problem.nodeKey) : undefined
            const askFix = problem.code === 'ASK_PATH_MISSING' && problem.nodeKey
            return (
              <li key={`${problem.code}:${problem.line}:${problem.column}:${index}`} className="flex items-start gap-1">
                <button
                  type="button"
                  onClick={() => onSelectProblem(problem)}
                  className="flex min-h-10 min-w-0 flex-1 items-start gap-1.5 rounded-sm px-1 py-1.5 text-left text-sm hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring"
                >
                  {error
                    ? <CircleAlert className="mt-0.5 size-3.5 shrink-0 text-destructive" aria-hidden="true" />
                    : <TriangleAlert className="mt-0.5 size-3.5 shrink-0 text-warning-text" aria-hidden="true" />}
                  <span className="sr-only">{error ? '오류' : '경고'}</span>
                  <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                    {problem.nodeKey && <><strong className="font-semibold">{nodeLabel(node, problem.nodeKey)}</strong>{' '}</>}
                    {problem.message}
                  </span>
                  <ChevronRight className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
                </button>
                {askFix && (
                  <Button
                    type="button" variant="outline" size="sm" className="shrink-0 pointer-coarse:h-10"
                    disabled={readOnly || stale}
                    onClick={(e) => { e.stopPropagation(); onAddAskPath(problem.nodeKey!) }}
                  >질문 경로 추가</Button>
                )}
              </li>
            )
          })}
        </ul>
      )}
    </DrawerSection>
  )
}
