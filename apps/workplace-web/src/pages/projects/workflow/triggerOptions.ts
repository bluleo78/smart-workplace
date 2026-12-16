// 트리거·시작 조건 값 고르기 공용 — 프로젝트의 유형·라벨·상태 이름 목록과 현재 값 맞추기(WP-2182).
import { getIssueTypeLabel } from '@/lib/issueTypeLabels'
import type { IssueTypeResponse } from '@/types/issueType'

/** 고르기 항목 하나 — value 는 YAML 에 적는 이름, aliases 는 같은 항목으로 읽을 다른 표기(시스템 유형 코드 등). */
export interface NameOption {
  value: string
  label: string
  aliases?: string[]
  /** 묶음 머리(예: 담당자 구역 「사람」·「AI · 그룹」, WP-2918) — 있으면 같은 값이 이어진 항목을 한 묶음으로 보인다. */
  group?: string
  /** 묶음을 가르는 키 — 머리 글자가 같아도 키가 다르면 다른 묶음이다(「그룹 없음」이라는 이름의 그룹 등). 없으면 group 글자로 가른다. */
  groupKey?: string
}

/** 비교용 정규화 — 서버와 같이 대소문자·앞뒤 공백을 무시한다. */
export function normName(s: string): string {
  return s.trim().toLowerCase()
}

/**
 * 프로젝트 이슈 유형 → 고르기 항목. 시스템 유형은 서버에 코드(BUG)로 저장되고 화면에 「버그」로 보인다 —
 * YAML 에는 사람이 읽는 화면 이름을 적고(서버는 둘 다 받는다) 코드는 같은 항목으로 읽는 별칭으로 둔다.
 */
export function issueTypeOptions(types: readonly IssueTypeResponse[] | undefined): NameOption[] {
  return (types ?? []).map((t) => {
    const label = getIssueTypeLabel(t.name)
    return { value: label, label, aliases: label === t.name ? [] : [t.name] }
  })
}

/** 이름만 쓰는 목록(라벨·상태) → 고르기 항목 */
export function plainOptions(names: readonly string[] | undefined): NameOption[] {
  return (names ?? []).map((n) => ({ value: n, label: n }))
}

/**
 * YAML 의 현재 값을 목록 항목의 값으로 맞춘다 — 대소문자·공백이 달라도, 별칭(코드)이어도 그 항목으로 본다.
 * 목록에 없으면 값 그대로(칸이 그 값을 한 항목으로 보여 준다). 값이 없으면 undefined.
 */
export function canonicalName(options: readonly NameOption[], value: string | undefined): string | undefined {
  if (value === undefined) return undefined
  const n = normName(value)
  const hit = options.find((o) => normName(o.value) === n || o.aliases?.some((a) => normName(a) === n))
  return hit?.value ?? value
}
