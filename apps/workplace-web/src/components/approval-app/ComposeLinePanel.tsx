// 기안 화면의 결재선 패널(WP-3193) — 기안 부서와 결재선. 평소에는 읽는 목록이고 「바꾸기」를 누르면 그 자리에서 편집한다
// (대화상자를 쓰지 않아 사람 고르기 팝오버의 포커스 충돌이 없고 모바일에서도 같은 모양).
import type { UseQueryResult } from '@tanstack/react-query'
import { useId, useState } from 'react'

import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { type ComposeStep, MAX_STEPS } from '@/lib/approval/compose'
import { unknownUserLabel } from '@/lib/approval/display'
import { STEP_KIND_LABELS } from '@/lib/approvalFormDraft'
import { cn } from '@/lib/utils'
import { nativeSelectClass } from '@/pages/settings/apps/approvalEditorParts'
import type { DefaultLineSuggestion } from '@/types/approval'

import { ApprovalStepRows } from './ApprovalStepRows'

interface Props {
  suggestion: UseQueryResult<DefaultLineSuggestion>
  /** 지금 보낼 결재선 — 손대기 전에는 부르는 쪽이 기본 결재선을 넣어 준다. */
  steps: ComposeStep[]
  /** 사용자가 결재선을 손댔는지. */
  customized: boolean
  /** 고른 기안 부서 — null 이면 서버가 계산에 쓴 부서. */
  deptId: number | null
  onDeptChange: (deptId: number) => void
  onStepsChange: (steps: ComposeStep[]) => void
  onReset: () => void
  drafterId: number
  error?: string
}

export function ComposeLinePanel({
  suggestion,
  steps,
  customized,
  deptId,
  onDeptChange,
  onStepsChange,
  onReset,
  drafterId,
  error,
}: Props) {
  const id = useId()
  const [editing, setEditing] = useState(false)
  // 부서를 바꾸면 새로 받는 동안 data 가 비므로, 마지막으로 받은 부서 목록을 쥐어 select 가 사라지지 않게 한다.
  const [kept, setKept] = useState(suggestion.data)
  if (suggestion.data && suggestion.data !== kept) setKept(suggestion.data)
  const departments = kept?.departments ?? []

  // 손댄 결재선은 기본 결재선 조회와 무관하게 보인다.
  const loading = !customized && suggestion.isLoading
  const failed = !customized && suggestion.isError && !suggestion.data
  const emptyMessage = !failed && steps.length === 0 ? '결재자를 지정해 주세요' : undefined

  return (
    <section aria-labelledby={`${id}-title`} className="min-w-0 space-y-3">
      {departments.length > 0 && (
        <div className="flex min-w-0 flex-col gap-1">
          {departments.length > 1 ? (
            <>
              <label htmlFor={`${id}-dept`} className="text-xs font-medium text-muted-foreground">
                기안 부서
              </label>
              <select
                id={`${id}-dept`}
                className={cn(nativeSelectClass, 'w-full')}
                value={deptId ?? kept?.departmentId ?? ''}
                onChange={(e) => onDeptChange(Number(e.target.value))}
              >
                {departments.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name}
                  </option>
                ))}
              </select>
            </>
          ) : (
            <>
              <span className="text-xs font-medium text-muted-foreground">기안 부서</span>
              <span className="truncate text-sm">{departments[0].name}</span>
            </>
          )}
        </div>
      )}

      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <h2 id={`${id}-title`} className="text-sm font-semibold">
            결재선
          </h2>
          {!customized && <p className="text-xs text-muted-foreground">양식 기본 결재선(조직도 기준)</p>}
        </div>
        <div className="flex flex-wrap items-center gap-1">
          {customized && (
            <Button type="button" variant="ghost" size="sm" onClick={onReset}>
              기본 결재선으로
            </Button>
          )}
          {!loading && (
            <Button type="button" variant="outline" size="sm" onClick={() => setEditing((v) => !v)}>
              {editing ? '완료' : '바꾸기'}
            </Button>
          )}
        </div>
      </div>

      {loading ? (
        <div role="status" aria-label="기본 결재선을 불러오는 중" className="space-y-2">
          <Skeleton className="h-6 w-full" />
          <Skeleton className="h-6 w-2/3" />
        </div>
      ) : (
        <>
          {failed && (
            <div className="flex flex-wrap items-center gap-2">
              <p className="text-sm text-destructive">기본 결재선을 불러오지 못했습니다</p>
              <Button type="button" variant="outline" size="sm" onClick={() => void suggestion.refetch()}>
                다시 시도
              </Button>
            </div>
          )}
          {editing ? (
            <ApprovalStepRows steps={steps} onChange={onStepsChange} max={MAX_STEPS} excludeUserIds={new Set([drafterId])} />
          ) : (
            steps.length > 0 && (
              <ol aria-label="결재선 단계" className="space-y-2">
                {steps.map((s, i) => (
                  <li key={i} className="flex min-w-0 items-center gap-2 text-sm">
                    <Badge variant="outline">{STEP_KIND_LABELS[s.kind]}</Badge>
                    <span className="truncate">
                      {s.userId == null ? '사람 미지정' : (s.userName ?? unknownUserLabel(s.userId))}
                    </span>
                  </li>
                ))}
              </ol>
            )
          )}
        </>
      )}
      {/* 검증 오류가 있으면 그것만 — 빈 결재선 안내와 같은 말을 두 번 하지 않는다. */}
      {!loading &&
        (error ? (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        ) : (
          emptyMessage && <p className="text-sm text-muted-foreground">{emptyMessage}</p>
        ))}
    </section>
  )
}
