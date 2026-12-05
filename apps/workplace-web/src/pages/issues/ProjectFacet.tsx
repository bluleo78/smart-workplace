// 「모든 이슈」 필터 줄의 「프로젝트」 facet(WP-2316) — 여러 프로젝트를 고르는 칩의 선택지 정의.
// QuickFilterBar 의 facet 부품을 그대로 쓰므로 칩 글자(「프로젝트: <첫 이름> +<나머지 수>」)·팝오버·「선택 해제」 가 다른 칩과 같다.
import type { FacetDef } from '@/components/filter'

import type { ProjectResponse } from '../../types/project'

/** facet 키 — 칩 testid(quick-filter-project)와 주소 project 와 이어진다. */
export const PROJECT_FACET_KEY = 'project'

/**
 * 프로젝트 facet. 선택지는 호출부가 목록 범위로 거른 프로젝트(listScopeProjects — 내가 멤버인 프로젝트)이고,
 * 값은 프로젝트 키(주소 project=CLA,IMS 와 같은 값)·글자는 이름이다.
 * 검색은 이름과 키 둘 다 맞춘다(searchText) — 사람은 이름으로, 키를 아는 사람은 키로 찾는다.
 */
export function buildProjectFacet(projects: readonly ProjectResponse[]): FacetDef {
  return {
    key: PROJECT_FACET_KEY,
    label: '프로젝트',
    options: projects.map((p) => ({
      value: p.key,
      label: p.name,
      searchText: p.key,
      render: (
        <span className="flex min-w-0 items-center gap-1.5 text-sm">
          <span className="truncate">{p.name}</span>
          <span className="shrink-0 text-xs text-muted-foreground">{p.key}</span>
        </span>
      ),
    })),
  }
}
