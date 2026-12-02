import { Bot, User } from 'lucide-react'
import { useState } from 'react'

import { Popover, PopoverContent, PopoverTrigger } from '@/components/overlay/popover'
import { Button } from '@/components/ui/button'
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from '@/components/ui/command'
import { useProjectMembers } from '@/hooks/queries/useProjectMembers'
import { usernameHandle } from '@/lib/utils'

/**
 * 역할 구성원 고르기(WP-2180) — 「+ 구성원」 단추가 프로젝트 구성원 목록(검색)을 연다. 앱의 담당자 고르기와 같은 팝오버 모양.
 * 이미 지정된 사람(excludeIds, 사용자 id)은 후보에서 뺀다. AI(AGENT)는 Bot 아이콘으로 구분한다.
 * 하나를 고르면 onPick(구성원) 을 부르고 닫는다 — 지정표는 id 로 저장하므로 id·kind 까지 넘긴다(WP-2261). 여러 명은 다시 열어 더한다.
 */
export function RoleMemberPicker({ projectKey, excludeIds, disabled = false, label = '+ 구성원', onPick }: {
  projectKey: string
  excludeIds: number[]
  disabled?: boolean
  /** 트리거 단추 글자 */
  label?: string
  onPick: (member: { userId: number; username: string; name: string; kind: string }) => void
}) {
  const [open, setOpen] = useState(false)
  const members = useProjectMembers(projectKey)
  // id 로 비교해 같은 사람을 두 번 넣지 않는다
  const candidates = (members.data ?? []).filter((m) => !excludeIds.includes(m.userId))
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button type="button" variant="outline" size="sm" className="pointer-coarse:h-10" disabled={disabled}>{label}</Button>
      </PopoverTrigger>
      <PopoverContent className="w-64 p-0" align="start" aria-label="구성원 선택">
        <Command>
          <CommandInput placeholder="구성원 검색" aria-label="구성원 검색" />
          <CommandList>
            <CommandEmpty>결과 없음</CommandEmpty>
            <CommandGroup>
              {candidates.map((m) => (
                <CommandItem
                  key={m.userId}
                  value={`${m.name} ${m.username}`}
                  onSelect={() => { onPick({ userId: m.userId, username: m.username, name: m.name, kind: m.kind }); setOpen(false) }}
                >
                  {m.kind === 'AGENT' ? <Bot aria-hidden="true" /> : <User aria-hidden="true" />}
                  <span className="min-w-0 truncate">{m.name}</span>
                  <span className="ml-auto min-w-0 truncate text-xs text-muted-foreground">{usernameHandle(m.username)}</span>
                </CommandItem>
              ))}
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  )
}
