// 올리기 전 확인 창(WP-3310) — 지금 폴더에 같은 이름이 있는 파일만 모아 처리 방법을 고른다.
// 여기서 「업로드」를 누르기 전에는 겹치지 않은 파일도 올라가지 않는다. 취소·닫기는 아무것도 올리지 않는다.
import { Folder } from 'lucide-react'
import { useId, useState } from 'react'

import { FileTypeIcon } from '@/components/drive/FileTypeIcon'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/overlay/select'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { m365MetaLine } from '@/lib/m365Drive'

import type { M365ConflictChoice, M365ConflictRow } from './useM365Upload'

/** 처리 방법 — 첫 항목이 처음 값이다. */
const CHOICES: { value: M365ConflictChoice; label: string }[] = [
  { value: 'RENAME', label: '둘 다 보관' },
  { value: 'REPLACE', label: '덮어쓰기' },
  { value: 'SKIP', label: '건너뛰기' },
]

/** 겹친 것이 폴더면 덮어쓸 수 없다. */
const FOLDER_CHOICES = CHOICES.filter((c) => c.value !== 'REPLACE')

/** 처리 방법 선택 칸 — 줄과 「모두 적용」이 함께 쓴다. */
function ChoiceSelect({
  value,
  onChange,
  choices,
  label,
  id,
}: {
  value: M365ConflictChoice | ''
  onChange: (value: M365ConflictChoice) => void
  choices: typeof CHOICES
  label: string
  id?: string
}) {
  return (
    <Select value={value} onValueChange={(v) => onChange(v as M365ConflictChoice)}>
      <SelectTrigger id={id} aria-label={label} className="w-36 shrink-0">
        <SelectValue placeholder="선택" />
      </SelectTrigger>
      <SelectContent>
        {choices.map((c) => (
          <SelectItem key={c.value} value={c.value}>
            {c.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}

/**
 * 같은 이름의 파일 처리 방법 창. 마운트되어 있으면 열린 것이라 띄울 때마다 고른 값이 처음부터다.
 * totalCount 는 고른 파일 전체 수, returnFocus 는 닫힌 뒤 초점을 돌려줄 곳이다(확인 중에 단추가 꺼져 연 곳을 기억하지 못한다).
 */
export function M365UploadConflictDialog({
  rows,
  totalCount,
  onConfirm,
  onCancel,
  returnFocus,
}: {
  rows: M365ConflictRow[]
  totalCount: number
  onConfirm: (choices: Map<number, M365ConflictChoice>) => void
  onCancel: () => void
  returnFocus: () => void
}) {
  const [choices, setChoices] = useState(
    () => new Map<number, M365ConflictChoice>(rows.map((r) => [r.index, 'RENAME'])),
  )
  // 「모두 적용」에 보이는 값 — 줄을 따로 바꾸면 더는 모두에 적용된 값이 아니라 「선택」으로 돌린다(같은 값을 다시 적용할 수 있게).
  const [all, setAll] = useState<M365ConflictChoice | ''>('')
  const allId = useId()
  const skipped = [...choices.values()].filter((c) => c === 'SKIP').length
  const uploadCount = totalCount - skipped

  /** 모든 줄에 넣는다 — 폴더와 겹친 줄은 덮어쓸 수 없어 둘 다 보관으로 둔다. */
  const applyAll = (value: M365ConflictChoice) => {
    setAll(value)
    setChoices(new Map(rows.map((r) => [r.index, value === 'REPLACE' && r.existing.folder ? 'RENAME' : value])))
  }

  return (
    <Dialog open onOpenChange={(open) => !open && onCancel()}>
      {/* 창은 스크롤하지 않고 겹친 줄 목록만 스크롤한다 — 단추가 늘 보이게. */}
      <DialogContent
        className="flex flex-col overflow-hidden"
        onCloseAutoFocus={(e) => {
          e.preventDefault()
          returnFocus()
        }}
      >
        <DialogHeader>
          <DialogTitle>같은 이름의 파일 {rows.length}개</DialogTitle>
          <DialogDescription>이 폴더에 이미 있는 파일의 처리 방법</DialogDescription>
        </DialogHeader>
        <div className="flex items-center justify-between gap-3">
          <label htmlFor={allId} className="text-sm text-muted-foreground">
            모두 적용
          </label>
          <ChoiceSelect id={allId} label="모두 적용" value={all} onChange={applyAll} choices={CHOICES} />
        </div>
        <ul className="min-h-0 divide-y overflow-y-auto rounded-md border" data-testid="drive-m365-conflict-list">
          {rows.map((row) => (
            <li key={row.index} className="flex flex-col gap-2 px-3 py-2 sm:flex-row sm:items-center sm:gap-3">
              <div className="flex min-w-0 flex-1 items-center gap-3">
                {row.existing.folder ? (
                  <Folder className="h-8 w-8 shrink-0 p-1 text-muted-foreground" aria-hidden />
                ) : (
                  <FileTypeIcon mimeType={row.existing.mimeType ?? ''} className="h-8 w-8 shrink-0 p-1" />
                )}
                <div className="min-w-0">
                  <p className="truncate text-sm font-medium" title={row.name}>
                    {row.name}
                  </p>
                  <p className="truncate text-xs text-muted-foreground">기존: {m365MetaLine(row.existing)}</p>
                </div>
              </div>
              <div className="self-end sm:self-auto">
                <ChoiceSelect
                  label={`${row.name} 처리 방법`}
                  value={choices.get(row.index) ?? 'RENAME'}
                  choices={row.existing.folder ? FOLDER_CHOICES : CHOICES}
                  onChange={(value) => {
                    setAll('')
                    setChoices((prev) => new Map(prev).set(row.index, value))
                  }}
                />
              </div>
            </li>
          ))}
        </ul>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onCancel}>
            취소
          </Button>
          <Button type="button" disabled={uploadCount === 0} onClick={() => onConfirm(choices)}>
            파일 {uploadCount}개 업로드
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
