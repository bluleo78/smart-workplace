// 폴더 고르기 창의 보이는 틀(WP-3357) — 대화상자·대상 이름 줄·공간 상자(▾)·경로 줄·새 폴더·폴더 목록·안내 자리·취소/확정.
// 데이터 조회·API 호출·드라이브 규칙은 쓰는 쪽(FolderPickerModal·M365FolderPicker)이, 위치·입력 상태는 useFolderPickerPath 가 갖는다.
import { ChevronRight, Files, Folder, FolderOpen, FolderPlus, HardDrive, Loader2 } from 'lucide-react'
import { type ReactNode, useLayoutEffect, useRef } from 'react'

import { LoadErrorState, type RetryableQuery } from '@/components/LoadErrorState'
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue } from '@/components/overlay/select'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { BUSY_PRIMARY_CLASS } from '@/lib/busyControl'
import { isImeComposing } from '@/lib/imeKey'
import { cn } from '@/lib/utils'

import { FileTypeIcon } from './FileTypeIcon'
import type { FolderPickerPath } from './useFolderPickerPath'

/** 이동·복사의 대상(WP-3315) — 제목 아래 종류 아이콘 + 이름 한 줄. 여러 개면 kind='many' 와 「N개 항목」. */
export interface FolderPickerSubject {
  label: string
  kind: 'file' | 'folder' | 'many'
  mimeType?: string
}

/** 공간 상자의 선택지 묶음 하나. */
export interface FolderPickerSpaceGroup {
  label: string
  options: { value: string; label: string }[]
}

/** 목록 행 공통 — 높이 36px, 배경 호버, 초점 링은 스크롤 상자에 잘리지 않게 안쪽에 그린다. */
const ROW_CLASS =
  'flex h-9 w-full items-center gap-2 px-2 text-left text-sm hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset focus-visible:outline-hidden'

/**
 * 경로 막대의 공간 상자 — 아이콘 + 공간 이름 단계(rootLabel). 모든 모드가 같은 모양이고(WP-3315),
 * 후보(groups 합계)가 둘 이상일 때만 ▾ 를 붙인다.
 * 값 글자는 옆 공간 이름 단추가 대신하므로 트리거는 ▾ 만 보이고 스크린리더에는 현재 공간 이름을 읽어 준다.
 */
function SpaceBox({
  groups,
  ariaLabel,
  value,
  rootLabel,
  onChange,
}: {
  groups: FolderPickerSpaceGroup[]
  ariaLabel: string
  value: string
  rootLabel: ReactNode
  onChange?: (value: string) => void
}) {
  return (
    <span className="flex min-w-0 items-stretch overflow-hidden rounded-md border">
      <span className="flex min-w-0 items-center gap-1.5 px-2 py-1">
        <HardDrive className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden />
        {rootLabel}
      </span>
      {groups.reduce((n, g) => n + g.options.length, 0) > 1 && (
        <Select value={value} onValueChange={onChange}>
          <SelectTrigger
            className="h-auto w-auto shrink-0 rounded-none border-0 border-l px-1.5 py-1 shadow-none focus-visible:ring-inset data-[size=default]:h-auto"
            aria-label={ariaLabel}
            data-testid="folder-picker-space-select"
          >
            {/* 공간 이름은 왼쪽에 이미 보이므로 ▾ 안의 값은 화면 읽기 프로그램에만 읽힌다.
                SelectValue 에 직접 sr-only 를 주면 트리거의 값 칸 클래스(block truncate)가 display 를 덮어 보이게 되어 span 으로 감싼다. */}
            <span className="sr-only">
              <SelectValue />
            </span>
          </SelectTrigger>
          {/* 긴 공간 이름이 좁은 화면 밖으로 나가지 않게 폭을 막고 이름은 줄바꿈한다. */}
          <SelectContent position="popper" className="max-w-[calc(100vw-2rem)]">
            {groups.map(
              (group) =>
                group.options.length > 0 && (
                  <SelectGroup key={group.label}>
                    <SelectLabel>{group.label}</SelectLabel>
                    {group.options.map((o) => (
                      <SelectItem key={o.value} value={o.value}>
                        <HardDrive className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden />
                        <span className="min-w-0 break-all whitespace-normal">{o.label}</span>
                      </SelectItem>
                    ))}
                  </SelectGroup>
                ),
            )}
          </SelectContent>
        </Select>
      )}
    </span>
  )
}

export function FolderPickerView<Id extends string | number>({
  title,
  subject,
  picker,
  spaceName,
  spaceGroups = [],
  spaceValue = '',
  spaceLabel = '',
  onSpaceChange,
  canCreate,
  pathNotice,
  folders,
  disabledFolderIds,
  files: fileRows,
  loadError,
  listStatus,
  emptyText,
  notice,
  footerStart,
  confirm,
  onClose,
  onCloseAutoFocus,
}: {
  title: string
  subject?: FolderPickerSubject
  picker: FolderPickerPath<Id>
  /** 경로 첫 단계의 이름 — 공간·라이브러리. */
  spaceName: string
  spaceGroups?: FolderPickerSpaceGroup[]
  spaceValue?: string
  /** 공간 상자의 접근 이름. */
  spaceLabel?: string
  onSpaceChange?: (value: string) => void
  canCreate: boolean
  /** 경로 줄 바로 아래 안내(경로를 불러오는 중 등). */
  pathNotice?: ReactNode
  folders: { id: Id; name: string }[]
  disabledFolderIds: readonly Id[]
  /** 폴더 아래 파일 행 — 파일 고르기에서만 넘긴다(빈 배열도 파일 고르기다). */
  files?: { key: string | number; name: string; icon: ReactNode; testId: string; onClick: () => void }[]
  /** 목록을 받지 못했다(WP-3373) — 보일 줄이 없으면 목록 자리에, 파일 고르기에서 폴더 행이 남아 있으면 그 아래에 다시 시도와 함께 알린다. */
  loadError?: { title: string; queries: RetryableQuery[]; error: unknown } | null
  /** 목록 안 상태 줄(불러오는 중·실패). */
  listStatus?: ReactNode
  /** 빈 상태 글자 — null 이면 그리지 않는다. 새 폴더 입력 중에는 숨긴다. */
  emptyText: string | null
  /** 목록 아래 안내 자리. */
  notice?: ReactNode
  /** 푸터 왼쪽(저장될 위치 요약). */
  footerStart?: ReactNode
  /**
   * 확정 단추 — 꺼지는 조건은 쓰는 쪽이 계산한다. 없으면 「취소」만.
   * busy 는 처리 중 — 방금 누른 초점을 지키게 끄지 않고 aria-disabled 로 잠근다. submitting 이면 도는 표시도 보인다(WP-3373).
   * focusCancelWhenOff 는 초점이 있던 확정 단추가 꺼지거나 위치가 되돌아갔을 때 초점을 「취소」로 옮긴다(WP-3373).
   */
  confirm?: {
    label: string
    disabled: boolean
    busy?: boolean
    submitting?: boolean
    focusCancelWhenOff?: boolean
    onClick: () => void
  }
  onClose: () => void
  onCloseAutoFocus?: (e: Event) => void
}) {
  const { trail, settled, draft, newBusy, goneNotice, locked, go, closeNew } = picker
  const files = fileRows ?? []
  // 보일 줄이 하나도 없으면 가운데 빈 상태, 폴더만 있으면(파일 고르기) 그 아래 짧은 글자.
  const emptyFull = folders.length === 0 && files.length === 0
  const listRef = useRef<HTMLUListElement>(null)
  // 새 폴더 입력 줄이 열려 있으면 입력 줄이 먼저다.
  const loadErrorProps = loadError && !draft ? { ...loadError, variant: 'inline' as const, testId: 'folder-picker-load-error' } : null

  const confirmRef = useRef<HTMLButtonElement>(null)
  const cancelRef = useRef<HTMLButtonElement>(null)
  // 확정 단추의 초점을 「취소」로 옮기는 때 — 단추가 꺼지면 초점이 본문으로 빠지고, 고른 위치가 없어져 창이 되돌아오면
  // 이어 누른 Enter 가 고르지 않은 위치로 옮기거나 복사한다.
  // 브라우저는 단추가 꺼지는 순간 초점을 본문으로 빼서 이 효과가 돌 때는 이미 늦다 — React 는 그 blur 를 알리지 않으므로
  // 단추에 초점이 있었는지를 따로 기억해 가른다.
  const confirmFocused = useRef(false)
  const leaveConfirm = Boolean(confirm?.focusCancelWhenOff && (confirm.disabled || goneNotice))
  useLayoutEffect(() => {
    if (!leaveConfirm || !confirmFocused.current) return
    confirmFocused.current = false
    const active = document.activeElement
    if (!active || active === document.body || active === confirmRef.current) cancelRef.current?.focus()
  }, [leaveConfirm, confirm?.disabled, goneNotice])

  /** 경로 첫 단계(공간 이름) 글자 — SpaceBox 안에 놓인다. 지금 위치가 아니면 눌러 루트로 돌아간다. */
  const rootLabel =
    // 위치가 정해지기 전에는 루트도 눌러서 골라야 한다.
    trail.length > 0 || !settled ? (
      <button
        type="button"
        onClick={() => go([])}
        className="truncate text-primary hover:underline"
        title={spaceName}
        data-testid="folder-picker-space-root"
      >
        {spaceName}
      </button>
    ) : (
      <span aria-current="location" className="truncate font-medium" title={spaceName} data-testid="folder-picker-space-root">
        {spaceName}
      </span>
    )

  // 경로 줄은 늘 한 줄(창 높이 고정) — 단계는 줄어들며 말줄임하고 구분 기호·`…` 는 줄지 않는다.
  // 폴더가 3단계를 넘으면 마지막 두 단계만 보이고 앞은 `…` 하나로 접는다(WP-3315).
  const hidden = trail.length > 3 ? trail.slice(0, -2) : []
  const hiddenNames = hidden.map((t) => t.name).join(' › ')
  const separator = <ChevronRight className="h-3 w-3 shrink-0 text-muted-foreground" aria-hidden />

  return (
    // open 고정 true — 부모가 마운트/언마운트로 열기·닫기 제어함
    <Dialog open onOpenChange={(open) => { if (!open) onClose() }}>
      <DialogContent
        className="sm:max-w-md"
        data-testid="folder-picker"
        onCloseAutoFocus={onCloseAutoFocus}
        // 입력 줄이 열려 있으면 Esc 는 창을 닫지 않는다.
        // 요청 중·IME 조합 중(조합 취소용)이면 입력 줄도 두고, 그 밖에는 입력 줄만 닫는다.
        onEscapeKeyDown={(e) => {
          if (!draft) return
          e.preventDefault()
          if (!newBusy && !isImeComposing(e)) closeNew()
        }}
      >
        {/* 좁은 폭에서도 제목은 아래 이름 줄과 함께 왼쪽 정렬(WP-3315) — 오른쪽 여백(닫기 단추 자리)은 남긴다. */}
        <DialogHeader className="min-w-0 text-left">
          <DialogTitle className="pl-0">{title}</DialogTitle>
          {subject ? (
            // 대상(저장할 파일·옮길 항목) — 스크린리더용 설명을 겸한다.
            <DialogDescription className="flex min-w-0 items-center gap-2" data-testid="folder-picker-file">
              {subject.kind === 'file' ? (
                <FileTypeIcon mimeType={subject.mimeType ?? ''} />
              ) : subject.kind === 'folder' ? (
                <Folder className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
              ) : (
                <Files className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
              )}
              <span className="truncate" title={subject.label}>{subject.label}</span>
            </DialogDescription>
          ) : (
            <DialogDescription className="sr-only">{title}</DialogDescription>
          )}
        </DialogHeader>
        {/* 경로 줄·안내·목록은 한 묶음 — 경로와 목록 사이는 16px. */}
        <div className="flex min-w-0 flex-col gap-4">
          {/* 경로 막대 + 「새 폴더」 — 버튼은 같은 줄 오른쪽 끝(WP-1527) */}
          <div className="flex min-w-0 items-center gap-2">
            <nav aria-label="폴더 경로" className="flex min-w-0 flex-1 items-center gap-x-1 text-sm" data-testid="folder-picker-path">
              <SpaceBox
                groups={spaceGroups}
                ariaLabel={spaceLabel}
                value={spaceValue}
                rootLabel={rootLabel}
                onChange={onSpaceChange}
              />
              {hidden.length > 0 && (
                <span className="relative flex shrink-0 items-center gap-1">
                  {separator}
                  <span className="text-muted-foreground" title={hiddenNames} aria-hidden>…</span>
                  {/* 접힌 폴더 이름은 화면 읽기 프로그램에 그대로 읽어 준다. */}
                  <span className="sr-only">{hiddenNames}</span>
                </span>
              )}
              {trail.slice(hidden.length).map((step, shownIndex) => {
                // 접힌 만큼 밀어 원래 경로의 자리를 쓴다 — 중간 단계로 돌아갈 때 이 자리까지 자른다.
                const i = hidden.length + shownIndex
                return (
                  <span key={step.id} className="flex min-w-0 items-center gap-1">
                    {separator}
                    {i < trail.length - 1 ? (
                      <button
                        type="button"
                        onClick={() => go(trail.slice(0, i + 1))}
                        className="max-w-40 truncate text-primary hover:underline"
                        title={step.name}
                      >
                        {step.name}
                      </button>
                    ) : (
                      <span aria-current="location" className="max-w-40 truncate font-medium" title={step.name}>
                        {step.name}
                      </span>
                    )}
                  </span>
                )
              })}
            </nav>
            {canCreate && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                aria-label="새 폴더"
                onClick={picker.openNew}
                disabled={draft !== null || !settled || locked}
                className="shrink-0 text-muted-foreground"
                data-testid="folder-picker-new"
              >
                <FolderPlus aria-hidden />
                {/* 좁은 폭은 아이콘만 — 접근 이름은 aria-label 이 지킨다. */}
                <span className="hidden sm:inline">새 폴더</span>
              </Button>
            )}
          </div>
          {pathNotice}
          {goneNotice && (
            <p role="status" className="text-xs text-muted-foreground" data-testid="folder-picker-gone-notice">
              {goneNotice}
            </p>
          )}
          {/* 보일 줄이 없이 실패했으면 목록 자리에 안내를 놓는다 — 다시 시도 뒤 초점을 LoadErrorState 가 이 자리에서 찾는다. */}
          {loadErrorProps && emptyFull ? (
            <LoadErrorState {...loadErrorProps} className="h-60 justify-center overflow-auto rounded-md border" />
          ) : (
            <ul ref={listRef} className="h-60 overflow-auto rounded-md border p-1">
              {draft && (
                <li className="px-2 py-1">
                  <div className="flex items-center gap-2">
                    <Folder className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
                    <Input
                      autoFocus
                      value={draft.name}
                      onChange={(e) => picker.changeNewName(e.target.value)}
                      onKeyDown={picker.onNewKey}
                      onCompositionEnd={picker.onCompositionEnd}
                      placeholder="새 폴더 이름"
                      aria-label="새 폴더 이름"
                      aria-invalid={draft.error ? true : undefined}
                      readOnly={newBusy}
                      aria-busy={newBusy || undefined}
                      className="h-8 text-sm"
                      data-testid="folder-picker-new-input"
                    />
                  </div>
                  {draft.error && (
                    <p role="alert" className="mt-1 pl-6 text-xs text-destructive" data-testid="folder-picker-new-error">
                      {draft.error}
                    </p>
                  )}
                </li>
              )}
              {folders.map((f) => (
                <li key={f.id}>
                  <button
                    type="button"
                    disabled={disabledFolderIds.includes(f.id)}
                    onClick={() => go([...trail, { id: f.id, name: f.name }])}
                    className={cn(ROW_CLASS, 'disabled:opacity-40 disabled:hover:bg-transparent')}
                  >
                    {/* 폴더 아이콘 — lucide Folder SVG, DrivePage와 일관성 유지 */}
                    <Folder className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
                    {/* WP-2739: 말줄임으로 잘린 폴더 이름을 호버 title 로 전체 읽게 한다(WP-2736 과 같은 방식). */}
                    <span className="min-w-0 flex-1 truncate" title={f.name}>{f.name}</span>
                    <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
                  </button>
                </li>
              ))}
              {files.map((f) => (
                <li key={`file-${f.key}`}>
                  <button type="button" onClick={f.onClick} className={ROW_CLASS} data-testid={f.testId}>
                    {f.icon}
                    <span className="truncate" title={f.name}>{f.name}</span>
                  </button>
                </li>
              ))}
              {/* 파일 고르기에서 폴더 행이 남은 채 실패 — 폴더 행은 두고 「파일 없음」 자리에 알린다. */}
              {/* 줄은 늘 둔다 — 안내와 함께 사라지면 대화상자가 초점을 창으로 먼저 가져가 다음 초점을 고르지 못한다. */}
              {fileRows && (
                <li className="empty:hidden">
                  {loadErrorProps && (
                    <LoadErrorState
                      {...loadErrorProps}
                      focusAfterRetry={() => listRef.current?.querySelector<HTMLButtonElement>('button:not([disabled])') ?? null}
                    />
                  )}
                </li>
              )}
              {listStatus}
              {!draft && emptyText && (
                <li
                  className={cn(
                    'text-center text-xs text-muted-foreground',
                    emptyFull ? 'flex h-full flex-col items-center justify-center gap-1' : 'py-2',
                  )}
                >
                  {emptyFull && <FolderOpen className="h-5 w-5" aria-hidden />}
                  {emptyText}
                </li>
              )}
            </ul>
          )}
          {notice}
        </div>
        <DialogFooter className={cn(footerStart && 'flex-col items-stretch sm:flex-row sm:items-center sm:justify-between')}>
          {footerStart}
          {/* 좁은 폭에서는 단추가 반반 — flex-1 은 테두리 있는 「취소」만 2px 넓어져 같은 폭의 격자 열을 쓴다. */}
          <div className="grid w-full auto-cols-fr grid-flow-col gap-2 sm:flex sm:w-auto">
            <Button ref={cancelRef} type="button" variant="outline" onClick={onClose}>
              취소
            </Button>
            {confirm && (
              <Button
                ref={confirmRef}
                type="button"
                disabled={confirm.disabled}
                onFocus={() => { confirmFocused.current = true }}
                onBlur={() => { confirmFocused.current = false }}
                aria-disabled={confirm.busy || undefined}
                aria-busy={confirm.busy || undefined}
                className={cn(confirm.busy && ['cursor-progress', BUSY_PRIMARY_CLASS])}
                onClick={() => {
                  // aria-disabled 는 누르기를 막지 않아 여기서 무시한다.
                  if (confirm.busy) return
                  confirm.onClick()
                }}
                data-testid="folder-picker-confirm"
              >
                {confirm.submitting && <Loader2 aria-hidden className="animate-spin motion-reduce:animate-none" />}
                {confirm.label}
              </Button>
            )}
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
