// 기안 화면의 기안 부서 칸(WP-3399) — 소속이 둘 이상이면 고르고, 하나면 이름만 보인다.
// 부서 목록은 기본 결재선 응답에 실려 온다.
import type { UseQueryResult } from '@tanstack/react-query'
import { useId, useState } from 'react'

import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/overlay/select'
import { Label } from '@/components/ui/label'
import { Skeleton } from '@/components/ui/skeleton'
import type { DefaultLineSuggestion } from '@/types/approval'

interface Props {
  suggestion: UseQueryResult<DefaultLineSuggestion>
  /** 고른 기안 부서 — null 이면 서버가 계산에 쓴 부서. */
  deptId: number | null
  onDeptChange: (deptId: number) => void
}

export function ComposeDeptField({ suggestion, deptId, onDeptChange }: Props) {
  const id = useId()
  // 부서를 바꾸면 새로 받는 동안 data 가 비므로, 마지막으로 받은 부서 목록을 쥐어 칸이 사라지지 않게 한다.
  const [kept, setKept] = useState(suggestion.data)
  if (suggestion.data && suggestion.data !== kept) setKept(suggestion.data)

  // 처음 받는 동안은 같은 높이를 잡아 둔다 — 뒤늦게 나타나 제목이 밀리지 않게.
  if (!kept && suggestion.isLoading) {
    return (
      <div aria-hidden="true" data-testid="approval-dept-skeleton" className="space-y-2">
        <Skeleton className="h-3.5 w-16" />
        <Skeleton className="h-9 w-full" />
      </div>
    )
  }
  const departments = kept?.departments ?? []
  if (departments.length === 0) return null
  const value = deptId ?? kept?.departmentId

  return (
    <div className="min-w-0 space-y-2">
      {departments.length > 1 ? (
        <>
          <Label htmlFor={id}>기안 부서</Label>
          <Select value={value == null ? '' : String(value)} onValueChange={(v) => onDeptChange(Number(v))}>
            {/* 긴 부서 이름의 말줄임은 공용 SelectTrigger 가 한다. */}
            <SelectTrigger id={id} className="w-full min-w-0">
              <SelectValue />
            </SelectTrigger>
            <SelectContent position="popper" className="max-w-[calc(100vw-2rem)]">
              {departments.map((d) => (
                <SelectItem key={d.id} value={String(d.id)} className="break-all">
                  {d.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </>
      ) : (
        <>
          <span className="block text-sm leading-none font-medium">기안 부서</span>
          <p className="flex h-9 min-w-0 items-center text-sm">
            <span className="truncate">{departments[0].name}</span>
          </p>
        </>
      )}
    </div>
  )
}
