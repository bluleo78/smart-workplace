// 「모든 이슈」(/issues) 화면의 주소·서버 파라미터 규칙(WP-2316).
// 프로젝트 화면과 같은 필터 직렬화를 쓰고 프로젝트 범위(project=CLA,IMS)만 더한다 — IssueFilters 타입은 건드리지 않는다.
import { applyListOrderParams, issueFilterParams } from '../api/issues'
import type { IssueFilters } from '../types/issue'
import type { ProjectResponse } from '../types/project'
import { csv, withDefaultIssueScope, withListOrder } from './issueFilters'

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

/**
 * /me/issues·/me/issues/group-counts 에 보낼 서버 파라미터 — 프로젝트 목록과 같은 기본 범위(withDefaultIssueScope)·정렬 주입(withListOrder)·
 * 서버 직렬화(issueFilterParams, applyListOrderParams)를 그대로 쓰고 project 만 더한다.
 * (URL 용 filtersToParams 가 아니라 서버 표현을 쓴다 — 서버가 받는 이름은 hideInactiveClosed·excludeEpics 등이다.)
 * 정렬·완료 아래로는 목록 검색에만 의미가 있고 총계 요청은 서버가 무시하므로 같은 파라미터를 함께 쓴다.
 *
 * 그룹이 「프로젝트」면 서버 정렬 맨 앞에 프로젝트 키(asc)를 붙인다(WP-2316 리뷰) — 서버가 30건씩 주는 행을 브라우저가 받은 만큼만
 * 묶으면, 최근 수정 순으로는 다음 쪽에서 이미 지나친 묶음 사이로 행이 끼어든다. 프로젝트 키 순으로 받으면 한 프로젝트 행이 쪽을 넘어
 * 연속이고 새 묶음은 뒤에만 붙는다(groupByProject 의 키 오름차순과 같은 순서). 고른 정렬은 묶음 안 순서로 뒤에 남는다 —
 * 방향은 키와 자리별로 짝지어 보낸다(서버는 방향 값이 하나면 모든 키에 적용해, 고른 방향이 프로젝트 순까지 뒤집지 않게).
 */
export function allIssuesServerParams(projectKeys: string[], filters: IssueFilters, groupBy: string | null): URLSearchParams {
  const scoped = withListOrder(withDefaultIssueScope(filters), groupBy)
  const params = issueFilterParams(scoped)
  applyListOrderParams(params, scoped, false)
  if (groupBy === 'project') {
    const sort = params.get('sort')
    const direction = params.get('direction')
    params.set('sort', sort ? `project,${sort}` : 'project')
    params.set('direction', direction ? `asc,${direction}` : 'asc')
  }
  if (projectKeys.length) params.set('project', projectKeys.join(','))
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
