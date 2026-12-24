// 기안 화면의 결재선 카드(WP-3193·WP-3399). 평소에는 읽는 순서도이고 「편집」을 누르면 그 자리에서 편집한다
// (대화상자를 쓰지 않아 사람 고르기 팝오버의 포커스 충돌이 없고 모바일에서도 같은 모양).
import type { UseQueryResult } from '@tanstack/react-query'
import { Plus, UserPlus } from 'lucide-react'
import { type ReactNode, useEffect, useId, useRef, useState } from 'react'

import { Button } from '@/components/ui/button'
import { Separator } from '@/components/ui/separator'
import { Skeleton } from '@/components/ui/skeleton'
import { type ComposeStep, firstUnpicked, MAX_STEPS } from '@/lib/approval/compose'
import type { DefaultLineSuggestion } from '@/types/approval'

import { ApprovalStepRows } from './ApprovalStepRows'
import { ComposeLineSteps } from './ComposeLineSteps'

interface Props {
  suggestion: UseQueryResult<DefaultLineSuggestion>
  /** 지금 보낼 결재선 — 손대기 전에는 부르는 쪽이 기본 결재선을 넣어 준다. */
  steps: ComposeStep[]
  /** 사용자가 결재선을 손댔는지. */
  customized: boolean
  onStepsChange: (steps: ComposeStep[]) => void
  onReset: () => void
  drafterId: number
  error?: string
  /** 카드 맨 아래, 구분선 뒤에 두는 것(긴급 스위치). */
  footer?: ReactNode
}

export function ComposeLinePanel({ suggestion, steps, customized, onStepsChange, onReset, drafterId, error, footer }: Props) {
  const id = useId()
  const [editing, setEditing] = useState(false)
  // 편집 줄을 감싼 자리 — 「결재자 추가」 뒤 첫 줄의 사람 고르기를 여기서 찾는다.
  const rowsRef = useRef<HTMLDivElement>(null)
  const addApproverRef = useRef<HTMLButtonElement>(null)
  // 누른 단추가 사라지는 전환이라, 다시 그린 뒤 초점을 옮길 곳을 적어 둔다.
  const focusNext = useRef<'picker' | 'add' | null>(null)

  // 손댄 결재선은 기본 결재선 조회와 무관하게 보인다.
  const loading = !customized && suggestion.isLoading
  const failed = !customized && suggestion.isError && !suggestion.data
  const empty = !loading && !failed && !editing && steps.length === 0

  useEffect(() => {
    if (focusNext.current === 'picker') rowsRef.current?.querySelector<HTMLElement>('[data-step-person]')?.focus()
    if (focusNext.current === 'add') addApproverRef.current?.focus()
    focusNext.current = null
  })

  /** 빈 결재선에서 — 결재 한 줄을 만들고 편집을 연다. */
  const addApprover = () => {
    focusNext.current = 'picker'
    onStepsChange([{ kind: 'APPROVAL', userId: null, userName: null }])
    setEditing(true)
  }

  const toggleEditing = () => {
    // 단계를 다 지우고 닫으면 「완료」 자리에 아무 단추도 남지 않는다 — 「결재자 추가」로 옮긴다.
    if (editing && steps.length === 0) focusNext.current = 'add'
    setEditing((v) => !v)
  }

  return (
    <section aria-labelledby={`${id}-title`} className="min-w-0 space-y-3 rounded-lg border bg-card p-4">
      {/* data-error-area — 결재선 오류로 저장이 막히면 작성 화면이 이 안으로 초점을 옮긴다. data-error-focus 가 붙은 자리가 먼저다 —
          첫 단추인 「기본 결재선으로」에 초점이 가면 Enter 한 번에 결재선이 되돌아간다. */}
      <div data-error-area="line" className="min-w-0 space-y-3">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0">
            <h2 id={`${id}-title`} className="text-sm font-semibold">
              결재선
            </h2>
            {!customized && <p className="text-xs text-muted-foreground">조직도 기준 기본 결재선</p>}
          </div>
          <div className="flex flex-wrap items-center gap-1">
            {customized && (
              <Button type="button" variant="ghost" size="sm" onClick={onReset}>
                기본 결재선으로
              </Button>
            )}
            {!loading && !empty && (
              <Button type="button" variant="outline" size="sm" data-error-focus={editing ? undefined : true} onClick={toggleEditing}>
                {editing ? '완료' : '편집'}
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
              // 사람이 빠진 줄이 있으면 그 줄의 사람 고르기가 초점 자리다(ApprovalStepRows). 없을 때만 편집 줄 전체의 첫 요소로 간다.
              <div ref={rowsRef} data-error-focus={firstUnpicked(steps) < 0 || undefined} className="min-w-0">
                <ApprovalStepRows steps={steps} onChange={onStepsChange} max={MAX_STEPS} excludeUserIds={new Set([drafterId])} />
              </div>
            ) : empty ? (
              <div className="flex flex-col items-center gap-2 py-4 text-center">
                <UserPlus aria-hidden="true" className="size-8 text-muted-foreground" />
                <p className="text-sm text-muted-foreground">결재자가 없습니다</p>
                <Button ref={addApproverRef} type="button" size="sm" data-error-focus onClick={addApprover}>
                  <Plus aria-hidden="true" />
                  결재자 추가
                </Button>
              </div>
            ) : (
              <ComposeLineSteps steps={steps} />
            )}
          </>
        )}
        {!loading && error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
      </div>
      {footer && (
        <>
          <Separator />
          {footer}
        </>
      )}
    </section>
  )
}
