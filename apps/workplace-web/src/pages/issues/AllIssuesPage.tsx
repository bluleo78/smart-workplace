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
import { isFilterableName, isFilterableStatusName, listScopeProjects, needsFilterOptions, parseNameFilters, parseProjectKeys, splitVisibleProjectKeys, withNameFilters, withProjectKeys } from '@/lib/allIssuesParams'
import { allIssuesResultKey } from '@/lib/allIssuesViewQuery'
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
import { IssueFilterEmptyState } from '../projects/components/IssueFilterEmptyState'
import { IssueListView } from '../projects/components/IssueListView'
import { IssueSortMenu } from '../projects/components/IssueSortMenu'
import { assigneeFacetValue, assigneeFilterFromFacet, buildAssigneeFacet } from '../projects/hooks/assigneeFacet'
import { useIssueListColumns } from '../projects/hooks/useIssueListColumns'
import { useSetIssueSort } from '../projects/hooks/useIssueSortParam'
import { useWriteLiveParams } from '../projects/hooks/useWriteLiveParams'
import { type AllIssuesReported,AllIssuesResultStatus } from './AllIssuesResultStatus'
import { AllIssuesViewChips } from './AllIssuesViewChips'
import { buildProjectFacet, PROJECT_FACET_KEY } from './ProjectFacet'

/** 열 구성을 기억하는 자리의 가짜 프로젝트 키 — 실제 프로젝트 키(영문 대문자·숫자)와 겹치지 않는 글자. */
const ALL_COLUMNS_KEY = '__all__'

/** 결과 영역 id — 검색 입력의 aria-controls 가 가리켜, 입력이 어느 영역을 바꾸는지 보조기기에 알린다(WP-2486). */
const RESULTS_ID = 'all-issues-results'

/** 값이 있으면 쉼표로 이어 주소 파라미터에 쓰고, 비면 파라미터를 지운다 — 필터 칩 변경을 주소에 반영하는 반복을 한곳에 둔다. */
function setCsvParam(p: URLSearchParams, key: string, values: string[]) {
  if (values.length) p.set(key, values.join(','))
  else p.delete(key)
}

/** 두 프로젝트 키 목록이 같은 집합인가(대소문자·순서 무시) — 프로젝트 칩을 사용자가 바꿨는지 가른다. */
function sameKeys(a: string[], b: string[]): boolean {
  const norm = (keys: string[]) => [...new Set(keys.map((k) => k.toUpperCase()))].sort().join(',')
  return norm(a) === norm(b)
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
  const urlProjectKeys = useMemo(() => parseProjectKeys(params), [params])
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
  // 주소의 프로젝트 키 중 내가 볼 수 없는 것(공유받은 뷰·옛 주소에 남은 키)은 칩·서버 요청에서 뺀다(WP-2318) — 주소는 고치지 않는다.
  // 서버 범위(멤버 + OPEN 에 내가 올린 이슈)는 내 프로젝트 목록(멤버 + OPEN 전체)의 부분집합이라, 목록에 없는 키만 「볼 수 없음」으로 본다 —
  // 멤버만 보면 OPEN 에 올린 이슈의 프로젝트(?project=OSS)를 잘못 숨긴다. 프로젝트 목록을 아직 못 받았으면 판정하지 않는다(안내·제외 없음).
  const visibleKeys = useMemo(
    () => (projects.data ? projectList.map((p) => p.key) : undefined),
    [projects.data, projectList],
  )
  const { visible: projectKeys, hidden: hiddenKeys } = useMemo(
    () => splitVisibleProjectKeys(urlProjectKeys, visibleKeys),
    [urlProjectKeys, visibleKeys],
  )
  // 프로젝트 목록을 받은 뒤 주소의 키가 하나도 보이지 않으면(전부 볼 수 없음) 목록 요청을 보내지 않는다. 로딩 중(visibleKeys 없음)은 해당 없음.
  const allHidden = projectKeys.length === 0 && hiddenKeys.length > 0
  // 프로젝트 칩 선택지 — 목록 범위(내가 멤버인 프로젝트)와 같은 프로젝트만. 이름 표(projectNames)는 범위 밖 이슈(OPEN 에 올린 것)에도 쓰므로 전체를 둔다.
  const projectOptions = useMemo(() => listScopeProjects(projectList, projectKeys), [projectList, projectKeys])
  // 이름 필터 선택지(WP-2317) — 고른 프로젝트 범위의 라벨·상태·유형·담당자(서버가 같은 이름은 하나로 합쳐 준다).
  // 전부 볼 수 없는 상태(allHidden)는 빈 키가 「모든 프로젝트」로 읽히므로 선택지 조회를 끈다.
  const filterOptions = useIssueFilterOptions(projectKeys, !allHidden)
  const options = filterOptions.data
  // 검색용 선택지(WP-2440) — 선택지는 keepPreviousData 라 프로젝트를 바꾼 직후엔 이전 프로젝트 선택지(placeholder)가 남는다.
  // 그걸로 이름 필터(라벨·유형·상태)를 id 로 풀면 새 프로젝트에 잘못된 요청이 나가므로, placeholder 동안은 undefined 로 넘겨
  // 훅의 이름 필터 게이트가 새 선택지가 올 때까지 요청을 막게 한다. 칩 선택지(facetDefs)는 깜빡임 방지로 계속 placeholder 를 쓴다.
  const searchOptions = filterOptions.isPlaceholderData ? undefined : options
  // 이름 필터가 주소에 있는데 선택지를 못 받으면 목록 조회가 영영 대기한다 — 빈 목록 대신 오류와 다시 시도를 보인다.
  const optionsFailed = needsFilterOptions(names) && filterOptions.isError && options == null
  // 완료일 프리셋의 날짜 범위 표기 기준(KST 정오) — 프로젝트 목록과 같다.
  const todayKey = kstDateKey(new Date())
  const todayNoon = useMemo(() => new Date(`${todayKey}T12:00:00+09:00`), [todayKey])

  // 선택 열 — 커스텀 필드 열은 프로젝트별 정의라 이 화면엔 없다(목록이 거르지 않으므로 여기서 뺀다).
  const columnState = useIssueListColumns(ALL_COLUMNS_KEY, filters.closedIn != null)
  const columns = useMemo(() => columnState.columns.filter((k) => !isCustomColumnKey(k)), [columnState.columns])
  const chosenColumns = useMemo(() => columnState.chosen.filter((k) => !isCustomColumnKey(k)), [columnState.chosen])

  // 결과 건수 안내(WP-2486) — 건수와 함께 「그 보고가 나온 조건 키」를 둔다. 정렬·그룹·열은 건수와 무관하니 키에서 뺀다.
  // 콜백이 키에 의존하므로 조건이 바뀌면 목록이 (자리채움이 끝난 새 결과로) 다시 보고해 새 키가 붙는다.
  // 키 계산은 공용 함수가 맡는다(정렬·그룹·열만 빼고 closed=all 은 결과를 바꾸므로 남긴다).
  const listKey = useMemo(() => allIssuesResultKey(params.toString()), [params])
  // 목록 조회 실패(실패 여부·누적 횟수) — IssueListView 가 마운트 때 false 로 먼저 알리므로 false 는 「실패 없음」이다.
  const [listFailure, setListFailure] = useState({ failed: false, count: 0 })
  const onFailedChange = useCallback(
    (failed: boolean, count: number) => setListFailure((prev) => (prev.failed === failed && prev.count === count ? prev : { failed, count })),
    [],
  )
  const [reported, setReported] = useState<AllIssuesReported | null>(null)
  const onLoadedChange = useCallback(
    (count: number, hasMore: boolean, settled: boolean) => {
      setReported((prev) =>
        prev && prev.key === listKey && prev.count === count && prev.hasMore === hasMore && prev.settled === settled
          ? prev
          : { key: listKey, count, hasMore, settled },
      )
    },
    [listKey],
  )
  // 목록이 그려지지 않는 화면(전부 볼 수 없음·필터 선택지 실패)에서는 목록이 언마운트돼 옛 보고·실패가 남는다 —
  // 그대로 두면 이미 본 조건으로 돌아왔을 때 남은 건수를 새 결과로 알리거나 새 결과 뒤에도 바른 건수를 다시 읽지 못한다.
  // 그래서 목록이 없는 동안 비워 두고, 목록이 다시 마운트돼 새로 보고할 때만 안내하게 한다(렌더 중 상태 보정).
  const listShown = !allHidden && !optionsFailed
  if (!listShown && (reported !== null || listFailure.failed || listFailure.count !== 0)) {
    setReported(null)
    setListFailure({ failed: false, count: 0 })
  }
  // 주소의 프로젝트가 모두 볼 수 없는 것이면 목록을 부르지 않아 보고가 없다 — 0건으로 안내한다.
  const announced = useMemo(
    () => (allHidden ? { key: listKey, count: 0, hasMore: false, settled: true } : reported),
    [allHidden, listKey, reported],
  )
  // 실패 — 목록 조회 실패나 필터 선택지 실패. 목록을 부르지 않는 allHidden 은 실패가 아니다.
  // 목록이 없는 동안 listFailure 는 위에서 비워 두므로 optionsFailed 와 listFailure.failed 를 그대로 합친다.
  // failureSeq: 선택지 실패는 한 번 알리면 되니 0, 목록 실패는 누적 실패 횟수 — 다시 시도가 또 실패하면 다시 알리게 한다.
  const announcedFailed = !allHidden && (optionsFailed || listFailure.failed)
  const failureSeq = listFailure.count
  // AI 화면 컨텍스트의 건수 — 지금 조건(listKey)에서 나온 보고만 쓴다(WP-2489). 조건이 바뀐 뒤 새 결과가 오기 전이나
  // 실패에서 돌아와 목록이 다시 보고하기 전에는 이전 조건의 건수가 남아 있으므로 싣지 않는다.
  // 값(원시)만 꺼내 memo 의존성으로 쓴다 — 같은 건수에서 settled 만 바뀐 보고로 화면 컨텍스트를 다시 등록하지 않게.
  const currentReport = reported && reported.key === listKey ? reported : null
  const reportedCount = currentReport?.count
  const reportedHasMore = currentReport?.hasMore
  const facets = useMemo(() => meFacetParams(params), [params])
  const screenContext = useMemo(
    () =>
      buildAllIssuesContext({
        projectKeys,
        hiddenProjectKeys: hiddenKeys,
        allHidden,
        facets,
        names,
        closedIn: filters.closedIn,
        // 전부 볼 수 없으면 목록을 부르지 않으므로 이전 건수를 쓰지 않고 0 건으로 둔다.
        count: allHidden ? 0 : reportedCount,
        hasMore: allHidden ? false : reportedHasMore,
        // 목록을 못 보이는 동안(선택지·목록 실패, WP-2489) — builder 가 건수를 빼고 「불러오지 못함」을 싣는다.
        loadFailed: announcedFailed,
      }),
    [projectKeys, hiddenKeys, allHidden, facets, names, filters.closedIn, reportedCount, reportedHasMore, announcedFailed],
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
      // 볼 수 없는 키는 칩에 없어 next 에 안 담긴다 — 다른 칩만 바꿀 때는 주소를 고치지 않는다는 규칙대로 뒤에 붙여 보존한다.
      // 사용자가 프로젝트 칩을 바꾸거나 칩을 모두 비우면 그 선택이 프로젝트 조건 전체다 — 숨긴 키를 버린다(WP-2318 리뷰 후속:
      // 그러지 않으면 ?project=CLA,SECRET 에서 CLA 를 지울 때 ?project=SECRET 이 남아 빈 목록에 갇힌다).
      const nextKeys = (next[PROJECT_FACET_KEY] ?? []).map(String)
      const cleared = Object.values(next).every((v) => !v || v.length === 0)
      // 렌더 때 값이 아니라 지금 주소(live)로 가른다 — 칩 대화상자가 열린 사이 뷰를 바꿔도 새 주소의 숨긴 키를 기준으로 한다.
      const current = splitVisibleProjectKeys(parseProjectKeys(live), visibleKeys)
      const keepHidden = !cleared && sameKeys(nextKeys, current.visible)
      const withProject = withProjectKeys(live, keepHidden ? [...nextKeys, ...current.hidden] : nextKeys)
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
      if (cleared) p.delete('status')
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
        {/* 저장 뷰 칩 — 필터 칩 줄 위(WP-2318). */}
        <AllIssuesViewChips />
        {/* WP-2486: 필터·검색 결과 건수를 스크린리더에 알리는 화면 밖 live region(4.1.3). */}
        <AllIssuesResultStatus filterKey={listKey} reported={announced} failed={announcedFailed} failureSeq={failureSeq} />
        <FilterLine
          className="py-2"
          data-testid="all-issues-filter"
          keyword={<FilterInput value={qDraft} onChange={setQDraft} placeholder="제목·키" aria-label="이슈 필터: 제목·키" aria-controls={RESULTS_ID} />}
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
        {hiddenKeys.length > 0 && (
          <p role="status" className="pb-2 text-xs text-muted-foreground" data-testid="all-issues-hidden-projects">
            볼 수 없는 프로젝트 {hiddenKeys.length}개({hiddenKeys.join(', ')})는 빠졌습니다
          </p>
        )}
        <div id={RESULTS_ID} className="min-h-0 flex-1 overflow-auto">
          {allHidden ? (
            // 주소의 프로젝트 키가 모두 내가 볼 수 없는 것 — 빈 키를 서버가 「내 모든 프로젝트」로 읽어 범위가 넓어지지 않게 목록을 부르지 않고 빈 결과를 보인다.
            <IssueFilterEmptyState />
          ) : optionsFailed ? (
            <LoadErrorState title="필터 선택지를 불러오지 못했습니다" queries={[filterOptions]} testId="all-issues-options-error" />
          ) : (
            <IssueListView
              projectKey=""
              scope={{ kind: 'all', projectKeys, projectNames, names, options: searchOptions }}
              filters={filters}
              columns={columns}
              groupBy={groupBy}
              onLoadedChange={onLoadedChange}
              onFailedChange={onFailedChange}
            />
          )}
        </div>
      </Page.Body>
    </Page>
  )
}
