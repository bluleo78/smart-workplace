// 글쓰기·글 수정의 「작성자」·「작성일」 칸(WP-3446) — 옮겨 온 글의 원래 값을 남기려고 테넌트 관리자에게만 그린다.
import { Check, ChevronsUpDown } from 'lucide-react'
import { type RefObject, useState } from 'react'

import { Popover, PopoverContent, PopoverTrigger } from '@/components/overlay/popover'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from '@/components/ui/command'
import { FormError } from '@/components/ui/form-field'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { useMembers } from '@/hooks/queries/useMembers'
import { useDebounceValue } from '@/hooks/useDebounceValue'
import { cn, usernameHandle } from '@/lib/utils'

/** 고른 작성자 — userId 가 null 이면 지워진 사용자(「알 수 없음」). */
export interface BoardAuthor {
  userId: number | null
  name: string
}

const HELP_ID = 'board-authorship-help'
const ERROR_ID = 'board-created-at-error'

export function BoardAuthorshipFields({
  isNew,
  meId,
  author,
  onAuthorChange,
  createdAt,
  onCreatedAtChange,
  error,
  createdAtRef,
}: {
  isNew: boolean
  meId: number | null
  author: BoardAuthor
  onAuthorChange: (next: BoardAuthor) => void
  /** datetime-local 칸 값(KST). */
  createdAt: string
  onCreatedAtChange: (next: string) => void
  /** 작성일 칸의 오류 문구. */
  error: string | null
  /** 덜 넣은 날짜를 읽고 초점을 옮길 입력 요소. */
  createdAtRef: RefObject<HTMLInputElement | null>
}) {
  return (
    <div className="space-y-2">
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="min-w-0 space-y-2">
          <Label htmlFor="board-post-author">작성자</Label>
          <AuthorPicker
            value={author}
            label={isNew && author.userId === meId ? `${author.name} (나)` : author.name}
            onChange={onAuthorChange}
          />
        </div>
        <div className="min-w-0 space-y-2">
          <Label htmlFor="board-post-created-at">작성일</Label>
          <Input
            id="board-post-created-at"
            ref={createdAtRef}
            type="datetime-local"
            max="9999-12-31T23:59"
            className="pointer-coarse:h-11"
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? `${HELP_ID} ${ERROR_ID}` : HELP_ID}
            value={createdAt}
            onChange={(e) => onCreatedAtChange(e.target.value)}
          />
          <FormError id={ERROR_ID}>{error}</FormError>
        </div>
      </div>
      <p id={HELP_ID} className="text-xs text-muted-foreground">
        {isNew
          ? '관리자만 바꿀 수 있습니다. 작성일을 비워 두면 등록하는 시각이 들어가고, 작성일을 넣으면 새 글 알림을 보내지 않습니다.'
          : '관리자만 바꿀 수 있습니다.'}
      </p>
    </div>
  )
}

/** 작성자 고르기 — 구성원이 많아도 찾도록 검색어를 서버로 보낸다. 사람만, 정지된 구성원까지. */
function AuthorPicker({
  value,
  label,
  onChange,
}: {
  value: BoardAuthor
  label: string
  onChange: (next: BoardAuthor) => void
}) {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const debounced = useDebounceValue(query.trim(), 300)
  // 새 검색어의 결과가 오기 전 — 앞 결과를 남겨 두면 Enter 가 엉뚱한 사람을 고른다.
  const waiting = query.trim() !== debounced
  // 팝오버가 열렸을 때만 조회한다.
  const members = useMembers(
    { search: debounced || undefined, kind: 'HUMAN', includeInactive: true, size: 20 },
    { enabled: open },
  )
  // 닫을 때 검색어를 비운다 — 다음에 열면 기본 후보부터 보인다.
  const changeOpen = (next: boolean) => {
    setOpen(next)
    if (!next) setQuery('')
  }

  return (
    <Popover open={open} onOpenChange={changeOpen}>
      <PopoverTrigger asChild>
        <Button
          id="board-post-author"
          type="button"
          variant="outline"
          role="combobox"
          aria-expanded={open}
          aria-describedby={HELP_ID}
          className="w-full min-w-0 justify-between font-normal pointer-coarse:h-11"
        >
          <span className="truncate">{label}</span>
          <ChevronsUpDown aria-hidden="true" className="size-4 shrink-0 opacity-50" />
        </Button>
      </PopoverTrigger>
      <PopoverContent aria-label="작성자 선택" align="start" className="w-(--radix-popover-trigger-width) p-0">
        <Command shouldFilter={false} label="구성원 검색">
          <CommandInput value={query} onValueChange={setQuery} placeholder="구성원 검색" />
          <CommandList label="작성자 후보">
            {waiting || members.isLoading ? (
              <CommandEmpty>검색 중…</CommandEmpty>
            ) : members.isError ? (
              <CommandEmpty>검색에 실패했습니다</CommandEmpty>
            ) : (
              <>
                <CommandEmpty>결과 없음</CommandEmpty>
                <CommandGroup>
                  {(members.data?.content ?? []).map((m) => (
                    <CommandItem
                      key={m.userId}
                      value={String(m.userId)}
                      className="pointer-coarse:min-h-11"
                      onSelect={() => {
                        onChange({ userId: m.userId, name: m.name })
                        changeOpen(false)
                      }}
                    >
                      <Check aria-hidden="true" className={cn('size-4', value.userId === m.userId ? 'opacity-100' : 'opacity-0')} />
                      <span className="truncate">{m.name}</span>
                      {(!m.active || m.membershipStatus === 'SUSPENDED') && <Badge variant="secondary">정지됨</Badge>}
                      <span className="ml-auto truncate text-xs text-muted-foreground">{usernameHandle(m.username)}</span>
                    </CommandItem>
                  ))}
                </CommandGroup>
              </>
            )}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  )
}
