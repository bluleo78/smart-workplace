// 「모든 이슈」(/issues) 화면의 주소·서버 파라미터 규칙(WP-2316).
// 프로젝트 화면과 같은 필터 직렬화를 쓰고 프로젝트 범위(project=CLA,IMS)만 더한다 — IssueFilters 타입은 건드리지 않는다.
import { applyListOrderParams, issueFilterParams } from '../api/issues'
import type { IssueFilterOptions, IssueFilters } from '../types/issue'
import type { ProjectResponse } from '../types/project'
import { csv, withDefaultIssueScope, withListOrder } from './issueFilters'
import { statusNameKey } from './issueGrouping'

/** 주소의 project(CSV)를 프로젝트 키 목록으로 — trim·대문자·빈 값·중복 제거(서버 정규화와 같은 규칙, 순서 유지). */
export function parseProjectKeys(sp: URLSearchParams): string[] {
  return [...new Set(csv(sp.get('project')).map((s) => s.toUpperCase()))]
}

/** 주소 파라미터에 프로젝트 키를 싣는다(원본은 건드리지 않는다) — 키가 없으면 project 를 지워 전체 범위로 돌아간다. */
export function withProjectKeys(params: URLSearchParams, keys: string[]): URLSearchParams {
  const next = new URLSearchParams(params)
  if (keys.length === 0) next.delete('project')
  else next.set('project', keys.join(','))
  return next
}

/** 「모든 이슈」 이름 필터(WP-2317) — 라벨(AND)·유형(OR)·상태 이름(OR). 프로젝트마다 id 가 다른 같은 이름을 한 칩으로 고르게 이름으로 다룬다. */
export type AllIssueNameFilters = { labels: string[]; types: string[]; statuses: string[] }

/** 이름 필터가 비었는지. */
export const EMPTY_NAME_FILTERS: AllIssueNameFilters = { labels: [], types: [], statuses: [] }

// 서버가 id 로 읽는 토큰(label·type) — 이름 필터가 읽거나 지우지 않는다(WP-2317). 서버 IssueFilterResolver 는 Long.parseLong 으로
// 가르므로 부호(+/-)와 비ASCII 숫자(전각·아랍 숫자)도 id 로 읽는다 — 같은 기준이어야 그런 이름이 칩에 남아 다른 id 로 걸리지 않는다.
const isIdToken = (t: string) => /^[+-]?\p{Nd}+$/u.test(t)

// 파라미터 값들 → CSV 토큰(trim·빈 값·중복 제거, 대소문자 보존: 표기 맞춤은 서버로 보낼 때 선택지로 한다).
const tokens = (raw: string[]): string[] => [...new Set(raw.flatMap((v) => csv(v)))]

// 이름 목록 — id 토큰은 뺀다(label·type 만 — 서버는 statusName 을 숫자여도 이름으로 읽는다).
const nameList = (raw: string[]): string[] => tokens(raw).filter((t) => !isIdToken(t))

/**
 * 주소의 label·type·statusName 을 이름 목록으로(WP-2317). label 은 이름 하나가 한 AND 토큰이라 파라미터가 여럿일 수 있어 모두 읽는다.
 * 각 값은 CSV 로도 받는다(손으로 쓴 주소 호환). label·type 의 숫자 토큰은 id 필터라 이름으로 읽지 않는다(선택지를 기다릴 까닭이 없다).
 * statusName 은 서버가 숫자여도 이름으로 읽으므로(「2025」 같은 상태) 숫자 토큰도 이름으로 읽는다.
 */
export function parseNameFilters(sp: URLSearchParams): AllIssueNameFilters {
  return {
    labels: nameList(sp.getAll('label')),
    types: nameList(sp.getAll('type')),
    statuses: tokens(sp.getAll('statusName')),
  }
}

/**
 * 주소 파라미터에 이름 필터를 싣는다(원본은 건드리지 않는다, WP-2317) — 이름이 빈 목록이면 이름 토큰만 지운다.
 * label·type 에 이미 있는 숫자 토큰(id 필터)은 그대로 남긴다 — id 는 parseFilters 가 소유한다.
 * label 은 이름마다 파라미터 하나(AND), type·statusName 은 CSV. 읽을 때는 모든 값을 CSV 로 가르므로 쉼표 든 이름은 둘로 읽힌다 —
 * 그래서 쉼표 든 이름은 칩 선택지에서 뺀다(isFilterableName·isFilterableStatusName).
 */
export function withNameFilters(params: URLSearchParams, f: AllIssueNameFilters): URLSearchParams {
  const next = new URLSearchParams(params)
  const labelIds = tokens(params.getAll('label')).filter(isIdToken)
  next.delete('label')
  if (labelIds.length) next.append('label', labelIds.join(','))
  for (const l of f.labels) next.append('label', l)
  const typeTokens = [...tokens(params.getAll('type')).filter(isIdToken), ...f.types]
  if (typeTokens.length) next.set('type', typeTokens.join(','))
  else next.delete('type')
  if (f.statuses.length) next.set('statusName', f.statuses.join(','))
  else next.delete('statusName')
  return next
}

/** 이름 필터가 하나라도 있으면 선택지 없이는 서버 파라미터를 못 만든다 — 목록 조회를 선택지가 올 때까지 미룰지 판정(WP-2317). */
export function needsFilterOptions(names: AllIssueNameFilters): boolean {
  return names.labels.length + names.types.length + names.statuses.length > 0
}

/**
 * 라벨·유형 이름 필터로 고를 수 있는 이름인지(WP-2317) — 서버가 id 로 읽는 이름(숫자·부호 숫자)은 주소에서 id 토큰으로 읽히고,
 * 쉼표 든 이름은 CSV 로 갈라져 둘로 읽힌다. 둘 다 서버로도 보내지 않으므로(resolveNames) 칩 선택지에서도 뺀다.
 */
export function isFilterableName(name: string): boolean {
  return isFilterableStatusName(name) && !isIdToken(name.trim())
}

/** 상태 이름 필터로 고를 수 있는 이름인지(WP-2317) — 서버가 statusName 은 숫자여도 이름으로 읽으므로 쉼표 든 이름만 뺀다. */
export function isFilterableStatusName(name: string): boolean {
  return !name.includes(',')
}

// 라벨·유형 이름 비교 키 — 서버 선택지 중복 제거와 같이 대소문자·앞뒤 공백을 무시한다.
const nameKey = (n: string) => n.trim().toLowerCase()

/**
 * 고른 이름을 선택지 표기로 맞춰 보낼 목록으로 — 선택지에 없는 이름(권한 밖·사라진 라벨·오래된 주소)은 뺀다.
 * 고를 수 없는 이름(filterable 거짓 — 서버가 id 로 읽거나 CSV 로 갈라지는 이름)은 보내지 않는다(WP-2317).
 * 비교 키는 종류마다 서버와 같게 넘긴다 — 상태는 statusNameKey(NFC·줄바꿈 정리), 라벨·유형은 nameKey.
 */
function resolveNames(
  picked: string[],
  known: readonly string[],
  filterable: (n: string) => boolean = isFilterableName,
  key: (n: string) => string = nameKey,
): string[] {
  const byKey = new Map(known.map((k) => [key(k), k]))
  const out: string[] = []
  for (const n of picked) {
    if (!filterable(n)) continue
    const hit = byKey.get(key(n))
    if (hit && !out.includes(hit)) out.push(hit)
  }
  return out
}

// 그룹 기준 → 서버 정렬 맨 앞 키와 방향. priority 의 asc 는 서버 순위 HIGHEST(0)→LOWEST 라 클라이언트 버킷 순(매우 높음→매우 낮음)과 같다.
const GROUP_SORT_PREFIX: Record<string, string> = { project: 'project', status: 'statusName', priority: 'priority' }

/**
 * /me/issues·/me/issues/group-counts 에 보낼 서버 파라미터 — 프로젝트 목록과 같은 기본 범위(withDefaultIssueScope)·정렬 주입(withListOrder)·
 * 서버 직렬화(issueFilterParams, applyListOrderParams)를 그대로 쓰고 project·이름 필터만 더한다.
 * (URL 용 filtersToParams 가 아니라 서버 표현을 쓴다 — 서버가 받는 이름은 hideInactiveClosed·excludeEpics 등이다.)
 * 정렬·완료 아래로는 목록 검색에만 의미가 있고 총계 요청은 서버가 무시하므로 같은 파라미터를 함께 쓴다.
 *
 * 그룹이 「프로젝트」·「상태」·「우선순위」면 서버 정렬 맨 앞에 그 키(project·statusName·priority, asc)를 붙인다(WP-2316 리뷰·WP-2317) —
 * 서버가 30건씩 주는 행을 브라우저가 받은 만큼만 묶으면, 최근 수정 순으로는 다음 쪽에서 이미 지나친 묶음 사이로 행이 끼어든다.
 * 묶음 키 순으로 받으면 한 묶음 행이 쪽을 넘어 연속이고 새 묶음은 뒤에만 붙는다(클라이언트 묶음 순서와 같은 순서). 고른 정렬은 묶음 안 순서로
 * 뒤에 남는다 — 방향은 키와 자리별로 짝지어 보낸다(서버는 방향 값이 하나면 모든 키에 적용해, 고른 방향이 묶음 순까지 뒤집지 않게).
 * 담당자 그룹은 한 이슈가 여러 묶음에 들 수 있어 서버 정렬로 잇지 않는다(접두 없음).
 *
 * 이름 필터(names)는 선택지(options)에 있는 이름만 선택지 표기로 보낸다 — options 가 아직 없으면(needsFilterOptions) 호출부가 조회를 미룬다.
 */
export function allIssuesServerParams(
  projectKeys: string[],
  filters: IssueFilters,
  groupBy: string | null,
  names: AllIssueNameFilters = EMPTY_NAME_FILTERS,
  options?: IssueFilterOptions,
): URLSearchParams {
  // 이름 필터는 선택지에 있는 것만 보낸다 — 기본 범위 판정에도 쓰므로 먼저 푼다.
  const labels = options ? resolveNames(names.labels, options.labels.map((x) => x.name)) : []
  const types = options ? resolveNames(names.types, options.types.map((x) => x.name)) : []
  const statuses = options ? resolveNames(names.statuses, options.statuses.map((x) => x.name), isFilterableStatusName, statusNameKey) : []
  const scoped = withListOrder(withDefaultIssueScope(filters, { types: types.length > 0, statuses: statuses.length > 0 }), groupBy)
  const params = issueFilterParams(scoped)
  applyListOrderParams(params, scoped, false)
  const prefix = groupBy ? GROUP_SORT_PREFIX[groupBy] : undefined
  if (prefix) {
    // 고른 정렬이 같은 키를 이미 포함하면 접두가 이긴다(서버는 중복 정렬 키를 받지 않을 수 있다).
    const sorts = (params.get('sort') ?? '').split(',').filter(Boolean)
    const dirs = (params.get('direction') ?? '').split(',').filter(Boolean)
    const restSort: string[] = []
    const restDir: string[] = []
    sorts.forEach((k, i) => {
      if (k === prefix) return
      restSort.push(k)
      restDir.push(dirs[i] ?? dirs[0] ?? 'asc')
    })
    params.set('sort', [prefix, ...restSort].join(','))
    params.set('direction', ['asc', ...restDir].join(','))
  }
  if (projectKeys.length) params.set('project', projectKeys.join(','))
  // 주소의 id 필터(labelIds·typeIds)는 그대로 두고 이름을 더한다 — 서버는 label·type 토큰을 이름이나 id 로 읽는다.
  // 서버는 label 을 CSV 한 값으로만 읽는다(여러 label= 파라미터면 첫 값만) — 기존 id 토큰과 이름을 한 값으로 합쳐 보낸다(토큰마다 AND).
  if (labels.length) params.set('label', [...csv(params.get('label')), ...labels].join(','))
  if (types.length) params.set('type', [...csv(params.get('type')), ...types].join(','))
  if (statuses.length) params.set('statusName', statuses.join(','))
  return params
}

/**
 * 프로젝트 칩 선택지(WP-2316) — 목록 범위(서버 memberScopeCondition: 내가 멤버인 프로젝트, 부서 멤버 포함)와 같은 프로젝트만.
 * 프로젝트 목록(useAllProjects)은 ADMIN 에게 모든 프로젝트를 주므로 그대로 쓰면 골라도 0건인 프로젝트가 선택지에 섞인다.
 * 멤버 판정은 ADMIN 우회가 없는 viewerRole(서버 effectiveRole — 부서 멤버 포함)로 하고, 구버전 서버(viewerRole 없음)는 viewerIsMember 로 본다.
 * 주소로 이미 고른 키는 선택지에 남긴다 — 칩에서 해제할 수 있어야 한다.
 */
export function listScopeProjects(projects: readonly ProjectResponse[], selectedKeys: readonly string[]): ProjectResponse[] {
  return projects.filter((p) => {
    if (selectedKeys.includes(p.key)) return true
    return p.viewerRole === undefined ? p.viewerIsMember : p.viewerRole != null
  })
}

/**
 * 주소의 프로젝트 키를 내가 볼 수 있는 키와 볼 수 없는 키로 가른다(WP-2318) — 저장 뷰·공유받은 주소에는 내가 멤버가 아닌 프로젝트 키가 남을 수 있다.
 * visibleKeys 가 undefined(프로젝트 목록 로딩 중)면 아직 판정할 수 없어 모두 visible 로 둔다. 대소문자 무시, 원래 순서 유지.
 */
export function splitVisibleProjectKeys(
  keys: string[],
  visibleKeys: string[] | undefined,
): { visible: string[]; hidden: string[] } {
  if (visibleKeys === undefined) return { visible: keys, hidden: [] }
  const set = new Set(visibleKeys.map((k) => k.toUpperCase()))
  const visible: string[] = []
  const hidden: string[] = []
  for (const k of keys) (set.has(k.toUpperCase()) ? visible : hidden).push(k)
  return { visible, hidden }
}
