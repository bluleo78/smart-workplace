/**
 * 워크플로우 담당 지정표(WP-2231)의 순수 모델 — 서버 지정표·저장된 초안 YAML·프로젝트 구성원에서
 * 화면이 쓰는 값(요약·안내 문구·지정 가능 여부)을 계산한다. 화면에서 분리해 테스트가 쉽다.
 */
import { sameUsername } from '@/lib/utils'
import type { AssignmentEntry, AssignmentKind, AssignmentUser, WorkflowAssignments } from '@/lib/workflows'

import { parseWorkflowGraphCached } from './graphYaml'

/** 지정표에서 역할·노드 키에 맞는 줄을 찾는다(없으면 undefined). */
export function entryOf(view: WorkflowAssignments | undefined, kind: AssignmentKind, key: string): AssignmentEntry | undefined {
  return (kind === 'ROLE' ? view?.roles : view?.nodes)?.find((e) => e.key === key)
}

/** 활성 구성원 id — PUT 에는 이것만 보낸다(나간 사람 id 를 보내면 서버가 거절). */
export function activeIds(users: AssignmentUser[]): number[] {
  return users.filter((u) => u.active).map((u) => u.id)
}

/**
 * 화면이 본 담당 id(WP-3639) — PUT 의 expectedUserIds. 서버는 나간 사람까지 포함한 지금 담당과 비교하므로 걸러내지 않는다.
 * 줄이 없으면 빈 목록.
 */
export function viewedIds(view: WorkflowAssignments | undefined, kind: AssignmentKind, key: string): number[] {
  return (entryOf(view, kind, key)?.users ?? []).map((u) => u.id)
}

/** 프로젝트를 나간(active=false) 사람의 이름들. */
export function inactiveNames(users: AssignmentUser[]): string[] {
  return users.filter((u) => !u.active).map((u) => u.name)
}

/** 「N명(이름, 이름)」 + 끝말 안내 문구 — 이름이 없으면 null. prefix 는 「나간 사람 」 처럼 앞에 붙는 말. */
function countedNotice(names: string[], suffix: string, prefix = ''): string | null {
  return names.length === 0 ? null : `${prefix}${names.length}명(${names.join(', ')})${suffix}`
}

/** 저장 때 빠진 나간 사람 안내 — 없으면 null. */
export function leftNotice(names: string[]): string | null {
  return countedNotice(names, '은 지정에서 빠졌습니다', '나간 사람 ')
}

/** 옮기기에서 나간 사람이라 옮기지 않은 안내 — 없으면 null. */
export function notMovedLeftNotice(names: string[]): string | null {
  return countedNotice(names, '은 프로젝트를 나가 옮기지 않았습니다')
}

/** 옮기기에서 구성원이 아니라 옮기지 않은 사람(username) 안내 — 없으면 null. */
export function notMemberNotice(usernames: string[]): string | null {
  return countedNotice(usernames, '은 프로젝트 구성원이 아니라 옮기지 않았습니다')
}

/** 구성원 목록 한 줄(칩의 Bot 아이콘 판정용) */
export type MemberInfo = { userId: number; kind: string }

/** 프로젝트 구성원 중 AI(kind AGENT)인가 — 구성원 목록을 아직 못 받았으면 false. */
export function isAgentMember(members: MemberInfo[] | undefined, userId: number): boolean {
  return (members ?? []).some((m) => m.userId === userId && m.kind === 'AGENT')
}

/** 기존 활성 id 뒤에 새 id 를 합친다 — 순서 유지, 중복 제거. */
export function mergeIds(base: number[], extra: number[]): number[] {
  return [...new Set([...base, ...extra])]
}

/**
 * YAML members 의 username 을 프로젝트 구성원 id 로 바꾼다 — 대소문자 무시(sameUsername).
 * 같은 사람을 대소문자만 달리 두 번 적어도 id 는 한 번만(순서 유지), 구성원이 아니면 missing 에 원문을 담는다.
 */
export function resolveMembers(
  usernames: string[],
  members: { userId: number; username: string }[],
): { ids: number[]; missing: string[] } {
  const ids: number[] = []
  const missing: string[] = []
  for (const name of usernames) {
    const found = members.find((m) => sameUsername(m.username, name))
    if (!found) missing.push(name)
    else if (!ids.includes(found.userId)) ids.push(found.userId)
  }
  return { ids, missing }
}

/** 저장된 초안에서 지정할 수 있는 키 — roles 의 키, `assign: direct` 인 노드 키. 파싱 실패면 빈 집합. */
export function savedAssignableKeys(savedYaml: string | undefined): { roles: Set<string>; nodes: Set<string> } {
  const out = { roles: new Set<string>(), nodes: new Set<string>() }
  if (!savedYaml) return out
  // 읽기만 하므로 캐시판을 쓴다 — 같은 초안을 마운트마다 다시 파싱하지 않는다(WP-2812)
  const parsed = parseWorkflowGraphCached(savedYaml)
  if ('error' in parsed) return out
  for (const r of parsed.graph.roles) out.roles.add(r.key)
  for (const n of parsed.graph.nodes) if (n.assign === 'direct') out.nodes.add(n.key)
  return out
}

/** 지금 지정할 수 있는 키인가 — 저장된 초안에 있거나 서버 지정표에 그 줄이 있으면 true. */
export function canAssign(
  kind: AssignmentKind,
  key: string,
  saved: ReturnType<typeof savedAssignableKeys>,
  view: WorkflowAssignments | undefined,
): boolean {
  return (kind === 'ROLE' ? saved.roles : saved.nodes).has(key) || entryOf(view, kind, key) !== undefined
}

/** 노드 담당 방식 — 지정 없음·역할·직접 지정 */
export type AssignMode = 'none' | 'role' | 'direct'

/** 노드의 담당 방식 — assign: direct 가 우선(역할이 함께 적혀 있어도 직접 지정), 없으면 role 유무. */
export function assignModeOf(detail: { role?: string | null; assign?: 'direct' }): AssignMode {
  if (detail.assign === 'direct') return 'direct'
  return detail.role ? 'role' : 'none'
}

/** 역할 줄의 요약 — 0명 「지정 없음」, 1명 이름, 그 밖 「구성원 n명」(나간 사람도 센다). */
export function roleSummary(users: AssignmentUser[]): string {
  if (users.length === 0) return '지정 없음'
  return users.length === 1 ? users[0].name : `구성원 ${users.length}명`
}
