import { CircleAlert, TriangleAlert } from 'lucide-react'

import type { WorkflowProblem } from '@/lib/workflows'

/**
 * 서랍 칸 바로 아래에 붙는 검사 경고 줄(WP-2179) — 문제 하나에 한 줄, 오류는 destructive·경고는 warning 글자색.
 * 실시간 알림(role="alert")이 아니다: 서랍을 열 때마다 읽어 주면 시끄러우므로 일반 글로 두고 아이콘은 스크린리더에서 숨긴다.
 * 문제가 없으면 아무것도 그리지 않는다.
 */
export function FieldProblems({ problems }: { problems: WorkflowProblem[] }) {
  if (problems.length === 0) return null
  return (
    <ul className="space-y-1">
      {problems.map((problem, index) => {
        const error = problem.severity === 'ERROR'
        // 같은 코드·줄이 겹칠 수 있어 순번을 섞어 키를 만든다
        const key = `${problem.code}-${problem.line}-${problem.column}-${index}`
        return (
          <li key={key} className={`flex items-start gap-1.5 text-xs ${error ? 'text-destructive' : 'text-warning-text'}`}>
            {error
              ? <CircleAlert className="mt-px size-3.5 shrink-0" aria-hidden="true" />
              : <TriangleAlert className="mt-px size-3.5 shrink-0" aria-hidden="true" />}
            <span className="min-w-0 break-words">{problem.message}</span>
          </li>
        )
      })}
    </ul>
  )
}
