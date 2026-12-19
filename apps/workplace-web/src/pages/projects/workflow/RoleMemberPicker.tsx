import { Bot, User } from 'lucide-react'
import { useState } from 'react'

import { Popover, PopoverContent, PopoverTrigger } from '@/components/overlay/popover'
import { Button } from '@/components/ui/button'
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from '@/components/ui/command'
import { AgentBadge } from '@/components/users/AgentBadge'
import { AgentGroupTag } from '@/components/users/AgentGroupTag'
import { useProjectMembers } from '@/hooks/queries/useProjectMembers'
import { assigneeSectionsForQuery, assigneeSectionTestId, isAssigneeSearch } from '@/lib/assigneeSections'
import { usernameHandle } from '@/lib/utils'

/**
 * 역할 구성원 고르기(WP-2180) — 「+ 구성원」 단추가 프로젝트 구성원 목록(검색)을 연다. 앱의 담당자 고르기와 같은 팝오버 모양.
 * 이미 지정된 사람(excludeIds, 사용자 id)은 후보에서 뺀다. AI(AGENT)는 Bot 아이콘으로 구분한다.
 * WP-2918: 검색어가 없으면 사람 → AI · <그룹> → AI · 그룹 없음 구역(CommandGroup heading)으로 나누고, 검색 중에는 머리말 없는 평평한 목록 + AI 행 배지·그룹 꼬리표.
 * 그룹명으로도 찾도록 CommandItem value 에 그룹명을 넣는다(cmdk 기본 필터가 value 를 맞춘다).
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
  // cmdk 검색어 — 구역 머리말을 보일지(검색 중엔 숨김) 정하려고 상태로 잡는다. 닫을 때 비운다.
  const [query, setQuery] = useState('')
  const members = useProjectMembers(projectKey)
  // id 로 비교해 같은 사람을 두 번 넣지 않는다
  const candidates = (members.data ?? []).filter((m) => !excludeIds.includes(m.userId))
  const searching = isAssigneeSearch(query)
  const sections = assigneeSectionsForQuery(candidates, query)
  return (
    <Popover open={open} onOpenChange={(next) => { setOpen(next); if (!next) setQuery('') }}>
      <PopoverTrigger asChild>
        <Button type="button" variant="outline" size="sm" className="pointer-coarse:h-10" disabled={disabled}>{label}</Button>
      </PopoverTrigger>
      <PopoverContent className="w-80 p-0" align="start" aria-label="구성원 선택">
        {/* 보이는 안내와 같은 값을 cmdk 의 label 로 넘겨 접근 가능한 이름이 된다(WP-2967). */}
        <Command label="구성원 검색">
          <CommandInput placeholder="구성원 검색" value={query} onValueChange={setQuery} />
          {/* cmdk 는 label 이 없으면 목록 이름을 영어 "Suggestions" 로 달아, 한국어 접근 이름을 준다(WP-3020). */}
          <CommandList label="구성원 후보">
            <CommandEmpty>결과 없음</CommandEmpty>
            {sections.map((section) => (
              <CommandGroup
                key={section.key}
                // 머리말은 검색이 없을 때만(WP-2918) — 클래스는 공용 구역 머리말에 맞춘다(cmdk 기본 heading 스타일 덮어쓰기).
                heading={searching ? undefined : <span data-testid={assigneeSectionTestId(section.key)}>{section.heading}</span>}
                className="[&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:pt-2 [&_[cmdk-group-heading]]:pb-1 [&_[cmdk-group-heading]]:text-xs [&_[cmdk-group-heading]]:font-semibold [&_[cmdk-group-heading]]:text-muted-foreground"
              >
                {section.members.map((m) => (
                  <CommandItem
                    key={m.userId}
                    // 이름·아이디에 그룹명까지 — cmdk 기본 필터가 그룹명 검색을 맞춘다(WP-2918)
                    value={`${m.name} ${m.username} ${m.agentGroup?.name ?? ''}`}
                    onSelect={() => { onPick({ userId: m.userId, username: m.username, name: m.name, kind: m.kind }); setOpen(false); setQuery('') }}
                  >
                    {m.kind === 'AGENT' ? <Bot aria-hidden="true" /> : <User aria-hidden="true" />}
                    <span className="min-w-0 truncate">{m.name}</span>
                    {/* 구역 안에서는 머리말이 AI 임을 말하므로 배지·꼬리표는 검색 중에만(WP-2918) */}
                    {searching && m.kind === 'AGENT' && <AgentBadge size="xs" />}
                    {searching && m.agentGroup && <AgentGroupTag data-testid={`assignee-group-${m.userId}`} name={m.agentGroup.name} />}
                    <span className="ml-auto min-w-0 truncate text-xs text-muted-foreground">{usernameHandle(m.username)}</span>
                  </CommandItem>
                ))}
              </CommandGroup>
            ))}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  )
}
