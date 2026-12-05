// 모든 이슈(/issues, WP-2316) — 내가 멤버인 모든 프로젝트의 이슈를 한 목록으로 본다.
// 주소가 단일 source of truth: project(CSV 키)·status·priority·assignee·closed·sort·direction·group(none)·cols.
// 목록 본체는 프로젝트 이슈 목록(IssueListView)에 scope={kind:'all'} 만 주어 그대로 쓴다(데이터 훅만 /me/issues 용으로 바뀐다).
import { useCallback, useMemo, useState } from 'react'
import { useSearchParams } from 'react-router-dom'

import { useRegisterAiScreenContext } from '@/components/ai/screen-context/useAiScreenContext'
import { type FacetDef, type FilterValue, QuickFilterBar } from '@/components/filter'
import { FilterLine } from '@/components/filter/FilterLine'
import { ShowAllClosedToggle } from '@/components/issue/ShowAllClosedToggle'
import { Page, pageGutterClass } from '@/components/layout/Page'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/overlay/select'
import { FilterInput } from '@/components/ui/filter-input'
import { useAllMembers } from '@/hooks/queries/useMembers'
import { useAllProjects } from '@/hooks/queries/useProjects'
import { useAuth } from '@/hooks/useAuth'
import { useDocumentTitle } from '@/hooks/useDocumentTitle'
import { useSearchDraft } from '@/hooks/useSearchDraft'
import { buildAllIssuesContext } from '@/lib/aiScreenContext/builders/allIssues'
import { listScopeProjects, parseProjectKeys, withProjectKeys } from '@/lib/allIssuesParams'
import { isCustomColumnKey } from '@/lib/issueListColumns'

import { overridesClosedHiding, parseFilters } from '../../lib/issueFilters'
import { ISSUE_PRIORITY_OPTIONS, ISSUE_STATUS_OPTIONS } from '../../lib/issueGrouping'
import { sortOf } from '../../lib/issueSort'
import type { IssueListGroupBy } from '../../types/issue'
import { meFacetParams } from '../me/meFacetParams'
import { IssueColumnPicker } from '../projects/components/IssueColumnPicker'
import { IssueListView } from '../projects/components/IssueListView'
import { IssueSortMenu } from '../projects/components/IssueSortMenu'
import { assigneeFacetValue, assigneeFilterFromFacet, buildAssigneeFacet } from '../projects/hooks/assigneeFacet'
import { useIssueListColumns } from '../projects/hooks/useIssueListColumns'
import { useSetIssueSort } from '../projects/hooks/useIssueSortParam'
import { useWriteLiveParams } from '../projects/hooks/useWriteLiveParams'
import { buildProjectFacet, PROJECT_FACET_KEY } from './ProjectFacet'

/** 열 구성을 기억하는 자리의 가짜 프로젝트 키 — 실제 프로젝트 키(영문 대문자·숫자)와 겹치지 않는 글자. */
const ALL_COLUMNS_KEY = '__all__'

/** 값이 있으면 쉼표로 이어 주소 파라미터에 쓰고, 비면 파라미터를 지운다 — 필터 칩 변경을 주소에 반영하는 반복을 한곳에 둔다. */
function setCsvParam(p: URLSearchParams, key: string, values: string[]) {
  if (values.length) p.set(key, values.join(','))
  else p.delete(key)
}

/** 칩으로 바로 보일 facet — 프로젝트가 맨 앞. */
const QUICK_CHIPS: readonly string[] = [PROJECT_FACET_KEY, 'status', 'priority', 'assignee']

/** 그룹 선택지 — 이번 범위는 프로젝트·없음 둘뿐(기본 프로젝트). */
const GROUP_OPTIONS = [
  { value: 'project', label: '프로젝트' },
  { value: 'none', label: '없음' },
]

/** 주소 group 값 → 실제 그룹. 없음만 group=none 으로 남기고, 그 밖(없거나 다른 화면의 값)은 모두 프로젝트(기본). */
function groupOf(params: URLSearchParams): IssueListGroupBy | null {
  return params.get('group') === 'none' ? null : 'project'
}

export default function AllIssuesPage() {
  useDocumentTitle(['모든 이슈'])
  const [params] = useSearchParams()
  // params 가 바뀔 때만 새 객체 — 목록 쿼리 키·화면 컨텍스트가 매 렌더 다시 계산되지 않게.
  const filters = useMemo(() => parseFilters(params), [params])
  const projectKeys = useMemo(() => parseProjectKeys(params), [params])
  const groupBy = groupOf(params)
  const writeLive = useWriteLiveParams()
  const setSort = useSetIssueSort()
  const { user } = useAuth()

  // 프로젝트 목록(칩 선택지·묶음 머리 이름) — 이슈 사이드바와 같은 캐시. 못 받으면 이름 없이 키만 보인다.
  const projects = useAllProjects()
  const projectList = useMemo(() => projects.data?.content ?? [], [projects.data])
  const projectNames = useMemo(() => new Map(projectList.map((p) => [p.key, p.name] as const)), [projectList])
  // 프로젝트 칩 선택지 — 목록 범위(내가 멤버인 프로젝트)와 같은 프로젝트만. 이름 표(projectNames)는 범위 밖 이슈(OPEN 에 올린 것)에도 쓰므로 전체를 둔다.
  const projectOptions = useMemo(() => listScopeProjects(projectList, projectKeys), [projectList, projectKeys])
  // 담당자 칩 선택지 — 워크스페이스 구성원 전부(여러 프로젝트를 걸치므로 한 프로젝트의 멤버가 아니다). 첫 100명만 받으면 그 뒤는 못 고른다.
  const members = useAllMembers('ALL')

  // 선택 열 — 커스텀 필드 열은 프로젝트별 정의라 이 화면엔 없다(목록이 거르지 않으므로 여기서 뺀다).
  const columnState = useIssueListColumns(ALL_COLUMNS_KEY, filters.closedIn != null)
  const columns = useMemo(() => columnState.columns.filter((k) => !isCustomColumnKey(k)), [columnState.columns])
  const chosenColumns = useMemo(() => columnState.chosen.filter((k) => !isCustomColumnKey(k)), [columnState.chosen])

  // 목록이 보고하는 건수 — AI 화면 컨텍스트용. 값이 같으면 이전 상태를 돌려 재계산을 건너뛴다.
  const [loaded, setLoaded] = useState<{ count: number; hasMore: boolean } | null>(null)
  const onLoadedChange = useCallback(
    (count: number, hasMore: boolean) =>
      setLoaded((prev) => (prev && prev.count === count && prev.hasMore === hasMore ? prev : { count, hasMore })),
    [],
  )
  const facets = useMemo(() => meFacetParams(params), [params])
  const screenContext = useMemo(
    () => buildAllIssuesContext({ projectKeys, facets, count: loaded?.count, hasMore: loaded?.hasMore }),
    [projectKeys, facets, loaded],
  )
  useRegisterAiScreenContext(screenContext)

  const facetDefs: FacetDef[] = [
    buildProjectFacet(projectOptions),
    { key: 'status', label: '상태 범주', options: ISSUE_STATUS_OPTIONS },
    { key: 'priority', label: '우선순위', options: ISSUE_PRIORITY_OPTIONS },
    buildAssigneeFacet(members.data ?? [], user?.id),
  ]
  const filterValue: FilterValue = {
    [PROJECT_FACET_KEY]: projectKeys,
    status: filters.statuses,
    priority: filters.priorities,
    assignee: assigneeFacetValue(filters.assigneeIds, filters.includeUnassigned),
  }

  // facet 값 → 주소. 다른 키(정렬·그룹·열)는 보존하고, 비면 그 키를 지운다(project 는 withProjectKeys 가 지운다).
  function onFilterChange(next: FilterValue) {
    writeLive((live) => {
      const p = withProjectKeys(live, (next[PROJECT_FACET_KEY] ?? []).map(String))
      setCsvParam(p, 'status', (next.status ?? []).map(String))
      setCsvParam(p, 'priority', (next.priority ?? []).map(String))
      const { assigneeIds, includeUnassigned } = assigneeFilterFromFacet(next.assignee)
      setCsvParam(p, 'assignee', [...assigneeIds.map(String), ...(includeUnassigned ? ['null'] : [])])
      return p
    })
  }

  // 키워드(제목·키) — 입력은 draft 에 바로, 주소 q 는 debounce 뒤(한글 조합 보호). 비면 q 를 지운다.
  const { draft: qDraft, setDraft: setQDraft } = useSearchDraft(filters.q, (q) =>
    writeLive((live) => {
      const p = new URLSearchParams(live)
      if (q) p.set('q', q)
      else p.delete('q')
      return p
    }),
  )

  function setGroup(v: string) {
    writeLive((live) => {
      const p = new URLSearchParams(live)
      if (v === 'none') p.set('group', 'none')
      else p.delete('group')
      return p
    })
  }

  function toggleShowAllClosed() {
    writeLive((live) => {
      const p = new URLSearchParams(live)
      if (filters.showAllClosed) p.delete('closed')
      else p.set('closed', 'all')
      return p
    })
  }

  return (
    <Page>
      <Page.Header title="모든 이슈" mobile="hidden" />
      <Page.Body padded={false} className={`flex-col ${pageGutterClass}`}>
        {/* 필터 줄 — 맨 앞 「프로젝트」 칩 + 상태 범주·우선순위·담당자, 오른쪽 끝에 완료 모두 보기·그룹·정렬·열. 모바일은 기존 칩 줄·목록의 모바일 동작을 그대로 쓴다. */}
        <FilterLine
          className="py-2"
          data-testid="all-issues-filter"
          keyword={<FilterInput value={qDraft} onChange={setQDraft} placeholder="제목·키" aria-label="이슈 필터: 제목·키" />}
          chips={<QuickFilterBar facets={facetDefs} value={filterValue} onChange={onFilterChange} defaultChips={QUICK_CHIPS} />}
          end={
            <>
              <ShowAllClosedToggle on={filters.showAllClosed} overridden={overridesClosedHiding(filters)} onToggle={toggleShowAllClosed} />
              <div className="flex items-center gap-1">
                <span className="text-xs text-muted-foreground">그룹</span>
                <Select value={groupBy ?? 'none'} onValueChange={setGroup}>
                  <SelectTrigger size="sm" className="w-28" aria-label="그룹 기준" data-testid="group-by-trigger">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {GROUP_OPTIONS.map((o) => (
                      <SelectItem key={o.value} value={o.value} data-testid={`group-by-${o.value}`}>
                        {o.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <IssueSortMenu sort={sortOf(filters)} onChange={setSort} />
              <IssueColumnPicker
                columns={chosenColumns}
                autoClosed={filters.closedIn != null && !columnState.chosen.includes('closed')}
                fieldDefs={[]}
                onChange={columnState.setChosen}
                onReset={columnState.reset}
              />
            </>
          }
        />
        <div className="min-h-0 flex-1 overflow-auto">
          <IssueListView
            projectKey=""
            scope={{ kind: 'all', projectKeys, projectNames }}
            filters={filters}
            columns={columns}
            groupBy={groupBy}
            onLoadedChange={onLoadedChange}
          />
        </div>
      </Page.Body>
    </Page>
  )
}
