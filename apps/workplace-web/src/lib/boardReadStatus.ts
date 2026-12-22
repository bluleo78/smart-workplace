// 읽음 현황 명단 묶기(WP-3167) — 이름 검색 후 부서별로.
import type { PersonRef } from '@/types/board'

const NO_DEPARTMENT = '부서 없음'

/** 명단 한 사람 — 읽은 사람은 확인한 때가 있다. */
export type ReadStatusPerson = { person: PersonRef; confirmedAt?: string }

/** 부서 이름순, 「부서 없음」은 끝. 부서 안 순서는 받은 순서(이름순). */
export function groupByDepartment(people: ReadStatusPerson[], query: string) {
  const term = query.trim().toLowerCase()
  const groups = new Map<string, ReadStatusPerson[]>()
  for (const entry of people) {
    if (term && !entry.person.name.toLowerCase().includes(term)) continue
    const department = entry.person.department ?? NO_DEPARTMENT
    const group = groups.get(department)
    if (group) group.push(entry)
    else groups.set(department, [entry])
  }
  return [...groups].sort(([a], [b]) =>
    a === NO_DEPARTMENT ? 1 : b === NO_DEPARTMENT ? -1 : a.localeCompare(b, 'ko'),
  )
}
