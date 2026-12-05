// 모든 이슈(/issues, WP-2316) — 내가 멤버인 모든 프로젝트의 이슈를 한 목록으로 본다.
// 주소가 단일 source of truth: project(CSV 키)·status·statusName·priority·assignee·label·type·closedIn·closed·sort·direction·group·cols.
// 라벨(AND)·유형(OR)·상태는 프로젝트마다 id 가 달라 이름으로 거른다(WP-2317) — 선택지는 /me/issue-filter-options, 그룹 머리 총계는 서버(group-counts).
// 목록 본체는 프로젝트 이슈 목록(IssueListView)에 scope={kind:'all'} 만 주어 그대로 쓴다(데이터 훅만 /me/issues 용으로 바뀐다).
import { useCallback, useMemo, useState } from 'react'
import { useSearchParams } from 'react-router-dom'

import { useRegisterAiScreenContext } from '@/components/ai/screen-context/useAiScreenContext'
import { type FacetDef, type FilterValue, QuickFilterBar } from '@/components/filter'
import { FilterLine } from '@/components/filter/FilterLine'
import { ShowAllClosedToggle } from '@/components/issue/ShowAllClosedToggle'
import { IssueTypeBadge } from '@/components/issueTypes/IssueTypeBadge'
import { LabelChip } from '@/components/labels/LabelChip'
import { Page, pageGutterClass } from '@/components/layout/Page'
import { LoadErrorState } from '@/components/LoadErrorState'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/overlay/select'
import { FilterInput } from '@/components/ui/filter-input'
import { useIssueFilterOptions } from '@/hooks/queries/useAllIssues'
import { useAllProjects } from '@/hooks/queries/useProjects'
import { useAuth } from '@/hooks/useAuth'
import { useDocumentTitle } from '@/hooks/useDocumentTitle'
import { useSearchDraft } from '@/hooks/useSearchDraft'
import { buildAllIssuesContext } from '@/lib/aiScreenContext/builders/allIssues'
import { isFilterableName, isFilterableStatusName, listScopeProjects, needsFilterOptions, parseNameFilters, parseProjectKeys, withNameFilters, withProjectKeys } from '@/lib/allIssuesParams'
import { CLOSED_PRESETS, closedRangeLabel } from '@/lib/closedRange'
import { kstDateKey } from '@/lib/formatters'
import { isCustomColumnKey } from '@/lib/issueListColumns'

import { overridesClosedHiding, parseFilters } from '../../lib/issueFilters'
import { ISSUE_PRIORITY_OPTIONS } from '../../lib/issueGrouping'
import { sortOf } from '../../lib/issueSort'
import type { IssueListGroupBy } from '../../types/issue'
import type { IconName } from '../../types/issueType'
import type { ColorToken } from '../../types/label'
import { meFacetParams } from '../me/meFacetParams'
import { ClosedRangeExtra } from '../projects/components/ClosedRangeExtra'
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

/** 상태 이름 칩의 facet 키 — 주소 statusName. 예전 「상태 범주」 칩(status)은 뺐지만 주소 status 는 계속 동작한다. */
const STATUS_NAME_FACET_KEY = 'statusName'

/** 칩으로 바로 보일 facet — 프로젝트 · 상태 · 우선순위 · 담당자 · 라벨 · 유형 · 완료일(WP-2317). */
const QUICK_CHIPS: readonly string[] = [PROJECT_FACET_KEY, STATUS_NAME_FACET_KEY, 'priority', 'assignee', 'label', 'type', 'closedIn']

/** 그룹 선택지 — 프로젝트(기본)·상태·담당자·우선순위·없음. 서버가 총계를 내는 기준만(WP-2317). */
const GROUP_OPTIONS = [
  { value: 'project', label: '프로젝트' },
  { value: 'status', label: '상태' },
  { value: 'assignee', label: '담당자' },
  { value: 'priority', label: '우선순위' },
  { value: 'none', label: '없음' },
]

/** 주소 group 값 → 실제 그룹. 없음만 group=none, 상태·담당자·우선순위는 그대로, 그 밖(없거나 다른 화면의 값)은 프로젝트(기본). */
function groupOf(params: URLSearchParams): IssueListGroupBy | null {
  const g = params.get('group')
  if (g === 'none') return null
  return g === 'status' || g === 'assignee' || g === 'priority' ? g : 'project'
}

export default function AllIssuesPage() {
  useDocumentTitle(['모든 이슈'])
  const [params] = useSearchParams()
  // params 가 바뀔 때만 새 객체 — 목록 쿼리 키·화면 컨텍스트가 매 렌더 다시 계산되지 않게.
  const filters = useMemo(() => parseFilters(params), [params])
  const projectKeys = useMemo(() => parseProjectKeys(params), [params])
  // 이름 필터(라벨·유형·상태 이름) — 주소에서 읽는다. 선택지가 와야 서버 파라미터를 만들 수 있다.
  const names = useMemo(() => parseNameFilters(params), [params])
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
  // 이름 필터 선택지(WP-2317) — 고른 프로젝트 범위의 라벨·상태·유형·담당자(서버가 같은 이름은 하나로 합쳐 준다).
  const filterOptions = useIssueFilterOptions(projectKeys)
  const options = filterOptions.data
  // 이름 필터가 주소에 있는데 선택지를 못 받으면 목록 조회가 영영 대기한다 — 빈 목록 대신 오류와 다시 시도를 보인다.
  const optionsFailed = needsFilterOptions(names) && filterOptions.isError && options == null
  // 완료일 프리셋의 날짜 범위 표기 기준(KST 정오) — 프로젝트 목록과 같다.
  const todayKey = kstDateKey(new Date())
  const todayNoon = useMemo(() => new Date(`${todayKey}T12:00:00+09:00`), [todayKey])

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
    () => buildAllIssuesContext({ projectKeys, facets, names, closedIn: filters.closedIn, count: loaded?.count, hasMore: loaded?.hasMore }),
    [projectKeys, facets, names, filters.closedIn, loaded],
  )
  useRegisterAiScreenContext(screenContext)

  // facet 정의 — 칩 순서는 QUICK_CHIPS 가 정한다. 라벨·유형·상태는 값이 id 가 아니라 이름(WP-2317).
  const userId = user?.id
  const facetDefs: FacetDef[] = useMemo(
    () => [
      buildProjectFacet(projectOptions),
      { key: STATUS_NAME_FACET_KEY, label: '상태', options: (options?.statuses ?? []).filter((s) => isFilterableStatusName(s.name)).map((s) => ({ value: s.name, label: s.name })) },
      { key: 'priority', label: '우선순위', options: ISSUE_PRIORITY_OPTIONS },
      buildAssigneeFacet(options?.members ?? [], userId),
      {
        key: 'label',
        label: '라벨',
        // 서버가 고른 라벨을 AND 로 건다(모두 가진 이슈만) — 다른 칩(OR)과 구분 표시.
        combineMode: 'and',
        // 숫자만·쉼표 든 이름은 주소에서 다른 뜻으로 읽혀 고를 수 없게 뺀다(WP-2317).
        options: (options?.labels ?? []).filter((l) => isFilterableName(l.name)).map((l) => ({
          value: l.name,
          label: l.name,
          render: <LabelChip label={{ id: 0, name: l.name, colorToken: (l.colorToken ?? 'GRAY') as ColorToken }} size="sm" />,
        })),
      },
      {
        key: 'type',
        label: '유형',
        options: (options?.types ?? []).filter((t) => isFilterableName(t.name)).map((t) => ({
          value: t.name,
          label: t.name,
          render: <IssueTypeBadge type={{ id: 0, name: t.name, colorToken: (t.colorToken ?? 'GRAY') as ColorToken, icon: (t.icon ?? 'Circle') as IconName }} size="sm" />,
        })),
      },
      // 완료일 — 프로젝트 목록과 같은 단일 선택(프리셋 또는 기간 직접 지정).
      {
        key: 'closedIn',
        label: '완료일',
        single: true,
        options: CLOSED_PRESETS.map((p) => ({ value: p.value, label: closedRangeLabel(p.value, todayNoon) })),
        valueLabel: (v) => closedRangeLabel(String(v), todayNoon) || undefined,
        renderExtra: (args) => <ClosedRangeExtra {...args} />,
      },
  
    ],
    [projectOptions, options, userId, todayNoon],
  )
  const filterValue: FilterValue = {
    [PROJECT_FACET_KEY]: projectKeys,
    [STATUS_NAME_FACET_KEY]: names.statuses,
    priority: filters.priorities,
    assignee: assigneeFacetValue(filters.assigneeIds, filters.includeUnassigned),
    label: names.labels,
    type: names.types,
    closedIn: filters.closedIn ? [filters.closedIn] : [],
  }

  // facet 값 → 주소. 다른 키(정렬·그룹·열)는 보존하고, 비면 그 키를 지운다(project 는 withProjectKeys 가 지운다).
  // 주소의 status(상태 범주)는 칩이 없어도 그대로 둔다 — 손으로 쓴 주소·딥링크가 계속 동작하게. 이름 토큰은 withNameFilters 가 쓴다(label·type 의 숫자 id 토큰은 보존).
  function onFilterChange(next: FilterValue) {
    writeLive((live) => {
      const withProject = withProjectKeys(live, (next[PROJECT_FACET_KEY] ?? []).map(String))
      const p = withNameFilters(withProject, {
        labels: (next.label ?? []).map(String),
        types: (next.type ?? []).map(String),
        statuses: (next[STATUS_NAME_FACET_KEY] ?? []).map(String),
      })
      const closedIn = next.closedIn?.[0]
      if (closedIn != null) p.set('closedIn', String(closedIn))
      else p.delete('closedIn')
      setCsvParam(p, 'priority', (next.priority ?? []).map(String))
      const { assigneeIds, includeUnassigned } = assigneeFilterFromFacet(next.assignee)
      setCsvParam(p, 'assignee', [...assigneeIds.map(String), ...(includeUnassigned ? ['null'] : [])])
      // 칩을 모두 비우면(「필터 지우기」) 칩이 없는 옛 상태 범주(status)도 함께 지운다 — 보이지 않는 조건이 목록을 계속 거르지 않게.
      if (Object.values(next).every((v) => !v || v.length === 0)) p.delete('status')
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
      if (v === 'project') p.delete('group')
      else p.set('group', v)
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
        {/* 필터 줄 — 맨 앞 「프로젝트」 칩 + 상태·우선순위·담당자·라벨·유형·완료일, 오른쪽 끝에 완료 모두 보기·그룹·정렬·열. 모바일은 기존 칩 줄·목록의 모바일 동작을 그대로 쓴다. */}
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
          {optionsFailed ? (
            <LoadErrorState title="필터 선택지를 불러오지 못했어요" queries={[filterOptions]} testId="all-issues-options-error" />
          ) : (
            <IssueListView
              projectKey=""
              scope={{ kind: 'all', projectKeys, projectNames, names, options }}
              filters={filters}
              columns={columns}
              groupBy={groupBy}
              onLoadedChange={onLoadedChange}
            />
          )}
        </div>
      </Page.Body>
    </Page>
  )
}
