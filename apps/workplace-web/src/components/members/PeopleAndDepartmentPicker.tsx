// 사람·조직 고르기 창(WP-1023·WP-1048, 공통화 WP-1052) — 사람·조직도 부서·내 그룹을 한 검색창에서 섹션으로 나눠 보인다.
// 노트 공유 「사람·팀 추가」에서 시작했고, 노트 스페이스 멤버 추가(WP-1052)도 같은 창을 쓴다 — 쓰는 곳마다 다른 점은 옵션으로 고른다:
//   내 그룹 섹션(showPersonalGroups — 스페이스 멤버는 그룹 자체를 멤버로 두지 않아 끈다), AI 에이전트 포함(includeAgents —
//   스페이스 일을 AI 에게도 맡길 수 있게), data-testid 접두사(testIdPrefix — 기본 share-target 이라 공유 쪽 테스트가 그대로다),
//   조직도 부서 섹션(onSelectDepartment 를 줄 때만 — 공개 채널 초대(WP-1058)는 부서를 멤버로 둘 수 없어 주지 않고 사람·내 그룹만 보인다).
// - 사람: 구성원 디렉터리 이어 받기(useUserSearchInfinite, 300ms debounce) — 같은 /members 조회지만 이어 받기 캐시 키라
//   사람 고르기 팝오버(MemberSearchPopover, 한 페이지)와 캐시는 따로다. 거르기(비활성 제외)는 같다. 창이 열렸을 때만 받는다.
//   20명씩 받고 목록 끝(사람 섹션 끝 sentinel)에 닿으면 다음 20명을 이어 받는다(WP-1225 — 한 페이지만 받아 검색 없이는 21번째부터 닿을 수 없었다).
//   이미 추가된 사람은 서버 순서 그 자리에 비활성으로 둔다(숨기거나 뒤로 옮기지 않는다 — 아래 personItems 주석).
//   공유하는 나·공유를 만든 사람(excludeUserIds)은 이미 열 수 있어 후보에서 뺀다. 이름 옆에 소속 부서를 보여 같은 이름을 가른다(WP-1048).
// - 조직도 부서·내 그룹: 그룹 트리(GET /user-groups, 공유 조직도 + 내 개인 그룹만 온다)를 한 번 받아 브라우저에서 이름·상위 경로로 거른다.
//   트리를 못 받으면(권한·오류) 그룹 섹션만 빠지고 사람 검색은 그대로 쓴다 — 공유 창 전체를 막지 않는다.
//   다만 불러오지 못한 것(연결이 끊겨 멈춘 것 포함)은 알린다(WP-3281, 사람 조회도 같다) — 보일 후보가 없으면 「결과가 없습니다」 대신, 있으면 목록 위 안내 줄로.
// - 종류 탭(WP-1048): 전체·사람·조직·내 그룹 — 사람이 많아도 조직만 골라 볼 수 있다. 검색어가 없으면 조직도를 맨 위에 둔다
//   (사람 기본 목록이 첫 화면을 채워 조직도가 안 보이던 VOC). 사람 검색 결과가 오면 사람을 먼저 둔다(이름으로 찾는 일이 많다).
// - 조직·그룹 펼치기(WP-1048): 행의 ▸(또는 → 키)로 그 자리에서 하위 부서와 구성원을 펼친다. 조직도 부서의 구성원은 하위 부서까지 모은
//   구성원이다(WP-1052 — 부서를 대상으로 더하면 하위 부서 사람도 들어가는데, 고를 때는 직속만 보여 범위가 어긋났다). 내 그룹은 직속 구성원.
//   행을 고르면 그 조직을 추가하고,
//   펼친 구성원 행을 고르면 그 사람만 추가한다. 검색어가 없으면 최상위 조직만 보이고 펼쳐 내려간다.
// - 키보드: cmdk 목록이라 ↑↓ 로 섹션을 넘나들며 고르고 Enter 로 더한다. 검색어를 치면 고를 수 있는 첫 후보가 잡혀 바로 Enter 로 더할 수 있다.
// - 읽기 도구(WP-1065): 후보가 listbox option 이라 펼침 상태·상위 그룹은 이름 안의 화면 밖 글로, → / ← 안내는 검색창 설명으로,
//   펼치고 접은 결과는 상태 영역(role=status)으로 알린다.
//   검색어·종류 탭이 바뀌면 검색 중·0건·실패·n건도 따로 둔 상태 영역(ResultStatus)으로 알린다(WP-3261).
// - 이미 지정한 사람·부서는 비활성 + 「(이미 추가됨)」, 상위 부서가 이미 대상인 부서는 비활성 + 「상위 부서에 포함됨」.
//   고르면 검색어만 비우고 팝오버는 열어 둔다(연속 추가). 내 그룹은 고르면 하위 그룹 구성원까지 한 명씩 펼쳐 더한다.
// - 비모달 팝오버 + 휠 전파 차단(WP-1048 → WP-1380): 공유 창(Dialog)이 바깥 스크롤을 막는데(RemoveScroll) 팝오버는 포털이라 그 밖으로 보여,
//   목록이 휠로 움직이지 않았다(WP-1048). 처음엔 modal 로 팝오버를 스스로 스크롤 잠금 범위로 만들었으나, modal 은 바깥 포인터 이벤트를 막아
//   열린 채로 대화상자의 「저장」을 누르면 첫 클릭이 창 닫기로만 쓰였다(WP-1380). 그래서 modal 을 빼고, 팝오버 안의 wheel/touchmove 를
//   React 가 포털 컨테이너에서 멈춰(stopPropagation) document 의 RemoveScroll 리스너까지 가지 않게 해 안쪽 목록이 스크롤되게 한다.

import { type FetchStatus, useQueries } from '@tanstack/react-query'
import { Building2, ChevronRight, Users } from 'lucide-react'
import { useEffect, useId, useState } from 'react'

import { Popover, PopoverContent, PopoverTrigger } from '@/components/overlay/popover'
import { ResultStatus } from '@/components/ResultStatus'
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from '@/components/ui/command'
import { LoadMoreFooter } from '@/components/ui/load-more-footer'
import { failedWithoutData, pausedWithoutData, type QueryFailureState } from '@/lib/queryFailure'
import { cn, directionParticle, usernameHandle } from '@/lib/utils'
import type { UserKind } from '@/types/user'

import { userGroupsApi } from '../../api/userGroups'
import { groupAllMembersQuery } from '../../hooks/queries/useGroupMemberSearch'
import { userGroupKeys } from '../../hooks/queries/userGroupKeys'
import { useUserGroups } from '../../hooks/queries/useUserGroups'
import { useUserSearchInfinite } from '../../hooks/queries/useUserSearch'
import { useDebounceValue } from '../../hooks/useDebounceValue'
import type { UserGroupMemberHit, UserGroupNode } from '../../types/userGroup'
import { AgentBadge } from '../users/AgentBadge'
import { filterGroupOptions, flattenGroupTree, type GroupOption } from './groupOptions'

/**
 * 검색어가 없을 때 그룹 섹션마다 보이는 최상위 줄 수 — 「전체」 탭은 사람·조직·내 그룹이 한 목록이라 큰 조직도가 사람 섹션을 밀어내지 않게 짧게,
 * 그 종류만 보는 「조직」·「내 그룹」 탭은 넉넉하게(아주 큰 조직도에서도 목록이 끝없이 길어지지 않게). 잘리면 섹션 끝에 남은 수와 찾는 길을
 * 알린다(WP-1064 — 탭의 수보다 목록이 짧은데 안내가 없어 나머지 부서가 없는 줄 알았다).
 */
const GROUPS_WITHOUT_QUERY_ALL = 20
const GROUPS_WITHOUT_QUERY_KIND = 200

/** 종류 탭 — 전체 또는 한 종류만. */
type TargetKind = 'all' | 'people' | 'departments' | 'groups'

/** 조직·그룹 섹션의 한 줄 — 그룹 행, 펼친 그룹의 직속 구성원 행, 펼친 그룹의 구성원을 받는 중·없음 안내. */
type GroupRow =
  | {
      type: 'group'
      option: GroupOption
      node: UserGroupNode
      depth: number
      showPath: boolean
      /** 펼쳐서 보이는 하위 그룹이면 품은 그룹 이름 — 들여쓰기 대신 읽기 도구에 읽힌다(WP-1065). */
      parentName?: string
    }
  | {
      type: 'member'
      groupId: number
      ancestorIds: number[]
      /** 구성원 — 내 그룹 직속 구성원도 같은 모양으로 맞춘다(groupId 는 그 그룹, groupPath 는 빈 배열). */
      member: UserGroupMemberHit
      depth: number
      /** 품은(펼친) 그룹 이름(WP-1065). */
      parentName: string
    }
  | { type: 'note'; groupId: number; text: string; depth: number }

export interface PeopleAndDepartmentPickerProps {
  open: boolean
  onOpenChange: (next: boolean) => void
  trigger: React.ReactNode
  /** 이미 지정한 사람 id — 비활성으로 보인다. */
  existingUserIds: Set<number>
  /** 이미 지정한 조직도 부서 id — 비활성으로 보인다. 그룹을 남기지 않는 곳(일정 참석자 — 사람으로 풀어 넣는다)은 주지 않는다. */
  existingGroupIds?: Set<number>
  /** 후보에서 뺄 사람 — 공유하는 나·공유를 만든 사람(이미 열 수 있다). 없으면 빼지 않는다. */
  excludeUserIds?: Set<number>
  /**
   * 사람 한 명을 지정한 사람으로 더한다(사람 검색 행·펼친 구성원 행). 둘째 인자는 고른 줄의 표시 정보 — 칩을 서버 응답 전에 그리는 곳(일정 만들기
   * 참석자, WP-1059)이 다시 찾지 않게 넘긴다.
   */
  onSelectPerson: (userId: number, person: PickedPerson) => void
  /**
   * 조직도 부서를 대상으로 더한다(부서 행으로 저장 — 구성원은 열 때마다 다시 본다). 주지 않으면 조직 섹션·탭을 숨긴다 —
   * 부서를 멤버로 둘 수 없는 곳(공개 채널 초대, WP-1058).
   */
  onSelectDepartment?: (group: GroupOption) => void
  /** 내 그룹을 고른다 — 지금 사람 구성원을 지정한 사람으로 펼쳐 더한다(그룹 행은 남기지 않는다). showPersonalGroups 일 때만 부른다. */
  onSelectPersonalGroup?: (group: GroupOption) => void
  /** 내 그룹 섹션·탭을 보일지 — 기본 true(노트 공유). 스페이스 멤버 추가는 끈다. */
  showPersonalGroups?: boolean
  /**
   * 사람 줄 오른쪽의 짧은 안내 — 고를 수는 있지만 알아 둘 점이 있는 사람(채널에 부서로만 들어와 있어 초대하면 직접 멤버로 남는 사람, WP-1058).
   * null 이면 아무것도 붙이지 않는다. 이미 추가된 사람은 「(이미 추가됨)」이 먼저다.
   */
  personNote?: (userId: number) => string | null
  /** 사람 후보에 AI 에이전트도 넣을지 — 기본 false(사람만). 노트 스페이스 멤버 추가는 켠다. */
  includeAgents?: boolean
  /** data-testid 접두사 — 기본 share-target(노트 공유). 한 화면에 둘이 있어도 테스트가 가려 잡게. */
  testIdPrefix?: string
  /** 검색창 안내 문구 — 기본은 내 그룹 여부에 따라 고른다. */
  placeholder?: string
  /** 후보 목록 아래에 붙는 영역 — 조직·내 그룹을 고른 뒤 그 자리에서 확인을 받는 곳(일정 참석자의 인원 확인, WP-1059). */
  footer?: React.ReactNode
}

/** 고른 사람 줄의 표시 정보 — onSelectPerson 둘째 인자. */
export interface PickedPerson {
  name: string
  /** 사용자 종류 — 호출처가 AI 를 가려내는 데 쓴다(WP-3171) */
  kind?: UserKind
}

/** 빈 집합 — excludeUserIds 를 주지 않은 호출부의 기본값(렌더마다 새로 만들지 않게 모듈에 하나). */
const NO_ONE: ReadonlySet<number> = new Set()

/**
 * 이 키의 첫 데이터를 받지 못한 상태 — 실패했거나, 연결이 끊겨 조회가 멈췄다(WP-3281). 멈춘 조회(fetchStatus 'paused')는 isLoading 도
 * errorUpdateCount 도 걸리지 않아 「결과가 없습니다」로 보였다(재시도를 기다리다 끊긴 경우도 같다). 다시 연결되면 조회가 이어진다.
 */
function withoutData(q: QueryFailureState & { fetchStatus: FetchStatus }): boolean {
  return failedWithoutData(q) || pausedWithoutData(q)
}

/**
 * 펼친 그룹의 구성원 조회 상태 — 구성원 줄과 펼침 공지가 같은 판정을 쓴다(WP-3370). 연결이 끊겨 멈춘 첫 조회는 isError 가 아니라
 * pending 으로 남아 「불러오는 중」이 끝나지 않으므로 실패로 본다. 실패 뒤 다시 받는 중(pending·fetching)은 받는 중이다.
 */
function memberLoad(q: {
  data?: unknown
  isError: boolean
  isPending: boolean
  fetchStatus: FetchStatus
}): 'loading' | 'failed' | 'ready' {
  if (q.isError || pausedWithoutData(q)) return 'failed'
  return q.isPending ? 'loading' : 'ready'
}

/** 트리를 id → 노드로 — 검색으로 찾은 그룹(평면 목록)을 펼칠 때 하위 노드를 찾는다. */
function indexTree(nodes: UserGroupNode[], into = new Map<number, UserGroupNode>()): Map<number, UserGroupNode> {
  for (const n of nodes) {
    into.set(n.id, n)
    indexTree(n.children ?? [], into)
  }
  return into
}

export function PeopleAndDepartmentPicker({
  open,
  onOpenChange,
  trigger,
  existingUserIds,
  existingGroupIds = NO_ONE as Set<number>,
  excludeUserIds = NO_ONE as Set<number>,
  onSelectPerson,
  onSelectDepartment,
  onSelectPersonalGroup,
  showPersonalGroups = true,
  personNote,
  includeAgents = false,
  testIdPrefix = 'share-target',
  placeholder,
  footer,
}: PeopleAndDepartmentPickerProps) {
  const tid = (suffix: string) => `${testIdPrefix}-${suffix}`
  // 조직도 부서 섹션은 부서를 고를 곳이 있을 때만 보인다(WP-1058).
  const showDepartments = onSelectDepartment != null
  // 검색창 안내·키 안내의 대상 — 보이는 섹션만 이어 붙인다(「이름·부서·그룹으로 검색」, 「조직·그룹은 오른쪽 화살표로…」).
  const searchTargets = ['이름', showDepartments && '부서', showPersonalGroups && '그룹'].filter(Boolean).join('·')
  const expandTargets = [showDepartments && '조직', showPersonalGroups && '그룹'].filter(Boolean).join('·')
  // 검색창 안내 문구 — 보이는 안내와 같은 값을 cmdk 의 label 로도 넘겨 접근 가능한 이름이 된다(WP-2967).
  const searchPlaceholder = placeholder ?? `${searchTargets}${directionParticle(searchTargets)} 검색`
  const [query, setQuery] = useState('')
  // 검색창의 키 안내(aria-describedby) — 펼침은 → / ← 로만 하므로 읽기 도구 사용자에게 알린다(WP-1065).
  const keyHintId = useId()
  // 마지막으로 펼치거나 접은 그룹 — 선택(aria-activedescendant)이 그대로라 읽기 도구가 바뀐 이름을 다시 읽지 않으므로,
  // 상태 영역(role=status)이 「개발팀 펼침 — 하위 1개, 구성원 2명」처럼 결과를 알린다(WP-1065).
  const [announcedId, setAnnouncedId] = useState<number | null>(null)
  const [kind, setKind] = useState<TargetKind>('all')
  const [expanded, setExpanded] = useState<Set<number>>(() => new Set())
  const debounced = useDebounceValue(query, 300)
  // 창이 열렸을 때만 받는다 — 닫혀도 마운트된 채인 창이 포커스·stale 마다 받아 둔 모든 페이지를 다시 받지 않게(WP-1225).
  const people = useUserSearchInfinite(debounced, includeAgents ? 'ALL' : 'HUMAN', { enabled: open })
  // 창이 닫히면(안에서 닫든 부모가 open 을 내리든) 이어 받은 사람 페이지를 첫 페이지만 남긴다 — 다시 열 때 받아 둔 페이지를
  // 모두 차례로 다시 받지 않게(WP-1225). onOpenChange 가 아니라 open 을 지켜봐야 부모가 닫는 경우도 놓치지 않는다.
  const { trimPickerPages } = people
  useEffect(() => {
    if (!open) trimPickerPages()
  }, [open, trimPickerPages])
  // 후보 목록(CommandList)의 스크롤 요소 — 사람 섹션 끝 sentinel 의 IntersectionObserver root(useLoadMoreSentinel: 자체 스크롤 목록은
  // root 를 넘겨야 선행 로드 여유가 먹는다). 팝오버가 열려 목록이 붙은 뒤에 observer 를 걸도록 콜백 ref 를 state 로 받는다.
  const [listEl, setListEl] = useState<HTMLDivElement | null>(null)
  // 그룹 트리는 검색창을 열 때만 받는다 — 공유 창을 열 때마다(닫힌 검색 버튼만 있어도) 조직도를 받지 않게.
  const groups = useUserGroups(open)
  // 조직도 부서 id — 펼칠 때 하위 포함 구성원을 받을지(부서), 직속 구성원을 받을지(내 그룹) 가른다.
  const sharedIds = new Set(flattenGroupTree(groups.data?.shared ?? []).map((o) => o.id))
  // 펼친 그룹의 구성원 — 펼칠 때 받는다. 조직도 부서는 하위 부서까지(빈 검색어 구성원 찾기 — 공유 창·스페이스 멤버 창의 부서 펼침과 같은 캐시),
  // 내 그룹은 그룹 상세의 직속 구성원(연락처 조직도와 같은 캐시 — 하위 그룹은 줄로 따로 펼친다).
  const expandedIds = [...expanded]
  const details = useQueries({
    queries: expandedIds.map((id) =>
      sharedIds.has(id)
        ? groupAllMembersQuery(id)
        : {
            queryKey: userGroupKeys.detail(id),
            queryFn: () => userGroupsApi.detail(id).then((r) => r.data),
            // 상세의 직속 구성원을 부서 구성원과 같은 모양(UserGroupMemberHit)으로 맞춘다.
            select: (d: Awaited<ReturnType<typeof userGroupsApi.detail>>['data']): UserGroupMemberHit[] =>
              d.members.map((m) => ({ ...m, groupId: id, groupPath: [] })),
            staleTime: 10_000,
          },
    ),
  })
  const detailOf = new Map(expandedIds.map((id, i) => [id, details[i]]))
  /**
   * 펼친 그룹 아래 줄로 보일 구성원 — 조직도 부서는 하위 부서까지 모은 구성원, 내 그룹은 직속 구성원(위 조회).
   * 펼친 줄과 펼침 알림(WP-1065)의 구성원 수가 같은 기준이게 한 곳에서 거른다.
   */
  const visibleMembers = (groupId: number) =>
    ((detailOf.get(groupId)?.data as UserGroupMemberHit[] | undefined) ?? []).filter(
      (m) => m.targetType === 'MEMBER' && !excludeUserIds.has(m.targetId),
    )

  const q = query.trim()
  // 사람 목록은 debounce 된 검색어(300ms)의 결과다 — 그사이 목록은 이전 검색어의 것이라, 순서를 정하거나 고르게 하면
  // 「개발」을 치고 바로 Enter 를 눌렀을 때 이전 목록의 첫 사람에게 공유된다. 사람 섹션 자리는 사람 검색어로 정하고,
  // 지금 검색어의 결과가 아니면 사람 줄을 고르지 못하게 한다(조직·그룹은 브라우저에서 바로 걸러 지금 검색어 그대로다).
  const peopleQuery = debounced.trim()
  const peopleFresh = peopleQuery === q
  // 사람 후보 — 비활성 사용자·나·공유를 만든 사람은 빼고, 이미 지정한 사람은 서버 순서 그 자리에 비활성 「(이미 추가됨)」으로 둔다(WP-1225).
  // 숨기거나 뒤로 옮기지 않는 까닭: 숨기면 이미 추가된 사람이 많을 때 사람 섹션이 비어 sentinel 이 계속 보여 디렉터리 전체를 연달아 받고
  // (멤버 300/320 이면 빈 섹션으로 16번), 다음 페이지를 못 받으면 그 사람들이 끝내 안 보이며, 탭 수와 보이는 줄 수가 어긋난다.
  // 자리를 지키면 회색 줄도 자리를 차지해 sentinel 이 끝에 닿을 때만 받는다. 고를 수 있는 사람에 닿는 길은 이어 받기 자체가 보장한다.
  // 사람 줄을 고를 수 있는지는 existingUserIds 로 가른다 — 렌더(비활성 「이미 추가됨」)와 Enter 첫 후보(selectablePeople) 두 곳이 같은 판정을 쓴다.
  const morePeople = people.hasNextPage === true
  const personItems = people.candidates.filter((u) => u.isActive !== false && !excludeUserIds.has(u.id))
  // 탭의 사람 수 — 보이는 사람 줄 수와 같다. 다 받았으면 정확한 수, 더 받을 게 있으면 지금까지 받은 수에 「+」(WP-1225 — 전에는 한 페이지뿐이라
  // 늘 「20+」에 머물렀다). 총원(totalElements)을 쓰지 않는 까닭: 받지 않은 쪽에 나·공유를 만든 사람(excludeUserIds)이 있는지 알 수 없다.
  const peopleCount = people.data ? (morePeople ? `${personItems.length}+` : String(personItems.length)) : undefined

  const sharedTree = groups.data?.shared ?? []
  const personalTree = groups.data?.personal ?? []
  const nodeById = indexTree([...sharedTree, ...personalTree])
  // id → 그룹 줄(상위·하위 id) — 접을 때 하위까지 함께 접고, ← 로 상위를 접는다.
  const optionById = new Map([...flattenGroupTree(sharedTree), ...flattenGroupTree(personalTree)].map((o) => [o.id, o]))

  // 고를 수 없는 부서와 그 까닭 — 이미 대상이거나, 상위 부서가 이미 대상이라 하위 부서 구성원도 이미 열 수 있다(하위 부서 포함 규칙).
  const departmentBlock = (g: GroupOption): string | null =>
    existingGroupIds.has(g.id) ? '(이미 추가됨)' : g.ancestorIds.some((id) => existingGroupIds.has(id)) ? '상위 부서에 포함됨' : null

  /**
   * 조직·그룹 섹션의 줄을 만든다 — 검색어가 없으면 최상위부터 펼친 만큼, 있으면 찾은 그룹을 평면으로(상위 경로와 함께) 두고 펼친 그룹 아래에
   * 하위 그룹·직속 구성원을 끼운다. 펼친 상위 아래 이미 그린 그룹은 다시 그리지 않는다(같은 값이 두 줄이면 cmdk 선택이 어긋난다).
   */
  const buildRows = (tree: UserGroupNode[]) => {
    const all = flattenGroupTree(tree)
    const optionOf = new Map(all.map((o) => [o.id, o]))
    // 검색어가 없을 때만 최상위 줄을 탭에 맞는 수로 자른다 — 검색하면 모두에서 찾는다.
    const roots = q ? [] : all.filter((o) => o.ancestorIds.length === 0)
    const limit = kind === 'all' ? GROUPS_WITHOUT_QUERY_ALL : GROUPS_WITHOUT_QUERY_KIND
    const starts = q ? filterGroupOptions(all, q) : roots.slice(0, limit)
    const rows: GroupRow[] = []
    const seen = new Set<number>()
    const walk = (option: GroupOption, depth: number, showPath: boolean, parentName?: string) => {
      const node = nodeById.get(option.id)
      if (!node || seen.has(option.id)) return
      seen.add(option.id)
      rows.push({ type: 'group', option, node, depth, showPath, parentName })
      if (!expanded.has(option.id)) return
      for (const child of node.children ?? []) {
        const childOption = optionOf.get(child.id)
        if (childOption) walk(childOption, depth + 1, false, node.name)
      }
      const detail = detailOf.get(option.id)
      const members = visibleMembers(option.id)
      for (const member of members) {
        rows.push({
          type: 'member',
          groupId: option.id,
          ancestorIds: option.ancestorIds,
          member,
          parentName: node.name,
          depth: depth + 1,
        })
      }
      const load = detail && memberLoad(detail)
      if (load === 'loading')
        rows.push({
          type: 'note',
          groupId: option.id,
          text: '구성원을 불러오는 중…',
          depth: depth + 1,
        })
      else if (load === 'failed')
        rows.push({
          type: 'note',
          groupId: option.id,
          text: '구성원을 불러오지 못했습니다',
          depth: depth + 1,
        })
      else if (members.length === 0 && (node.children ?? []).length === 0)
        rows.push({
          type: 'note',
          groupId: option.id,
          text: '구성원이 없습니다',
          depth: depth + 1,
        })
    }
    for (const s of starts) walk(s, 0, q !== '')
    // 탭의 수는 찾은 그룹 수(검색어가 없으면 전체) — 펼친 줄·구성원은 세지 않는다. hidden 은 잘라서 안 보이는 최상위 줄 수.
    return { rows, count: q ? starts.length : all.length, hidden: roots.length - (q ? 0 : starts.length) }
  }
  const departments = buildRows(sharedTree)
  const personalGroups = buildRows(showPersonalGroups ? personalTree : [])

  const show = (k: Exclude<TargetKind, 'all'>) =>
    (kind === 'all' || kind === k) && (k !== 'groups' || showPersonalGroups) && (k !== 'departments' || showDepartments)
  const peopleShown = show('people') ? personItems : []
  const departmentRows = show('departments') ? departments.rows : []
  const personalRows = show('groups') ? personalGroups.rows : []
  // 사람 섹션을 그릴지 — 보일 사람이 없어도 더 받을 게 있으면 그린다(끝 sentinel 이 있어야 이어 받는다 — 받은 쪽이 모두 나·공유를 만든 사람인 경우).
  const peopleVisible = show('people') && (peopleShown.length > 0 || morePeople)
  const nothing = !peopleVisible && departmentRows.length === 0 && personalRows.length === 0

  // 받는 중·실패는 지금 탭에 보이는 섹션만 본다(WP-3281) — 보이지 않는 조회를 기다리거나 그 실패를 말하지 않는다.
  const groupsShown = show('departments') || show('groups')
  const shownLoading = (show('people') && people.isLoading) || (groupsShown && groups.isLoading)
  // 첫 조회가 데이터 없이 실패하거나 멈춘 것만 — 다음 페이지 실패(LoadMoreFooter 가 알린다)·데이터가 남은 재조회 실패는 아니다.
  const peopleFailed = !shownLoading && show('people') && withoutData(people)
  const groupsFailed = !shownLoading && groupsShown && withoutData(groups)
  // 실패 문구(WP-3281) — 조직도는 보이는 섹션 이름으로 말하고, 둘 다 실패하면 사람 먼저 잇는다. 실패가 없으면 null.
  const failureText: string | null =
    [
      // 검색어 없이 연 창의 기본 목록은 검색한 적이 없으므로 「검색」이라고 말하지 않는다.
      peopleFailed &&
        (!peopleQuery
          ? '사람을 불러오지 못했습니다'
          : nothing && !groupsFailed
            ? '검색에 실패했습니다'
            : '사람 검색에 실패했습니다'),
      groupsFailed &&
        (show('departments') && show('groups')
          ? '조직도·내 그룹을 불러오지 못했습니다'
          : show('departments')
            ? '조직도를 불러오지 못했습니다'
            : '내 그룹을 불러오지 못했습니다'),
    ]
      .filter(Boolean)
      .join(' · ') || null
  // 보일 후보가 없을 때의 안내 — 화면(CommandEmpty)과 검색 상태 공지가 같은 값을 써 어긋나지 않게 한다(WP-3261).
  const emptyText: string | null = !nothing ? null : shownLoading ? '검색 중…' : (failureText ?? '결과가 없습니다')
  // 지금 탭에 보이는 후보 수 — 사람 줄 + 찾은 부서·내 그룹(탭 숫자와 같은 기준, 펼친 줄은 세지 않는다).
  const resultCount =
    peopleShown.length + (show('departments') ? departments.count : 0) + (show('groups') ? personalGroups.count : 0)
  // 검색 상태 공지(WP-3261) — 상태 종류를 먼저 가른다. 빈 문자열은 알릴 것이 없는 상태(검색어 없는 기본 목록 등). 이전 검색어의 결과는 ResultStatus 의 ready 가 막는다.
  // 후보가 없으면 위 화면 문구를 그대로 따른다. 「받는 중」은 위 shownLoading — 「사람」 탭에서 조직도를 기다리느라 이미 보이는 사람 수를 늦게 알리지 않는다.
  const resultState = emptyText ?? (!q ? '' : shownLoading ? '검색 중…' : resultCount === 0 ? '' : 'count')
  const countText =
    resultState === 'count' ? `후보 ${resultCount}건${show('people') && morePeople ? ' 이상' : ''}` : resultState
  // 후보가 있는데 한쪽 조회가 실패했으면 실패 문구를 건수 뒤에 잇는다(건수가 없으면 실패 문구만, WP-3281).
  // 후보가 없을 때는 emptyText 가 이미 실패 문구이고, 받는 중에는 failureText 가 null 이다.
  const resultText = nothing || !failureText ? countText : [countText, failureText].filter(Boolean).join(', ')

  /** 펼친 구성원 행을 고를 수 없는 까닭 — 이미 지정한 사람이거나, 그 조직(또는 상위 조직)이 이미 대상이라 이미 열 수 있다. */
  const memberBlock = (row: Extract<GroupRow, { type: 'member' }>, department: boolean): string | null => {
    if (existingUserIds.has(row.member.targetId)) return '(이미 추가됨)'
    // 하위 부서 구성원은 그 사람이 속한 하위 부서(와 그 상위)가 이미 대상인지도 본다 — 펼친 부서보다 아래 부서만 더해 둔 경우.
    const own = optionById.get(row.member.groupId)
    const covering = [row.groupId, ...row.ancestorIds, row.member.groupId, ...(own?.ancestorIds ?? [])]
    if (department && covering.some((id) => existingGroupIds.has(id))) return '조직에 포함됨'
    return null
  }
  const groupValue = (department: boolean, id: number) => `${department ? 'dept' : 'group'}-${id}`
  const memberValue = (department: boolean, groupId: number, userId: number) =>
    `${department ? 'dept' : 'group'}-member-${groupId}-${userId}`

  // 키보드로 고른 후보 — 목록에서 사라지면(사람 검색이 debounce 뒤 다시 와 그 사람이 빠지는 등) 고를 수 있는 첫 후보로 옮긴다.
  // cmdk 에 맡기면 사라진 후보에 선택이 남아, 부서 이름을 치고 바로 Enter 를 눌러도 아무것도 고르지 않는다. 효과 없이 렌더에서 정한다.
  // 순서는 화면 순서와 같게(검색어가 없으면 조직도 먼저) — 첫 후보가 맨 위 줄이어야 Enter 가 보이는 첫 줄을 고른다.
  const [active, setActive] = useState('')
  const selectableGroupRows = (rows: GroupRow[], department: boolean) =>
    rows.flatMap((r) => {
      if (r.type === 'group') return department && departmentBlock(r.option) ? [] : [groupValue(department, r.option.id)]
      if (r.type === 'member') return memberBlock(r, department) ? [] : [memberValue(department, r.groupId, r.member.targetId)]
      return []
    })
  const selectablePeople = peopleFresh ? peopleShown.filter((u) => !existingUserIds.has(u.id)).map((u) => `user-${u.id}`) : []
  const selectableGroups = [...selectableGroupRows(departmentRows, true), ...selectableGroupRows(personalRows, false)]
  const selectable = peopleQuery ? [...selectablePeople, ...selectableGroups] : [...selectableGroups, ...selectablePeople]
  const current = selectable.includes(active) ? active : (selectable[0] ?? '')
  const pick = (fn: () => void) => {
    fn()
    setQuery('')
  }
  // 접으면 그 아래 펼쳐 둔 하위 그룹도 함께 접는다 — 숨은 하위의 구성원 조회가 남아 다시 받거나, 다시 펼칠 때 하위가 펼친 채로 튀어나오지 않게.
  const toggle = (id: number, next = !expanded.has(id)) => {
    setAnnouncedId(id)
    setExpanded((prev) => {
      const s = new Set(prev)
      if (next) s.add(id)
      else for (const sub of optionById.get(id)?.subtreeIds ?? [id]) s.delete(sub)
      return s
    })
  }
  // → 는 지금 고른 조직·그룹을 펼치고 ← 는 접는다 — 검색창에서 손을 떼지 않고 조직도를 내려간다.
  // ← 는 고른 줄이 펼친 그룹이면 그 그룹을, 아니면(구성원 줄·접힌 하위 그룹) 그 줄을 품은 그룹을 접는다.
  // 검색어 안에서 글자 커서를 옮기는 중이면(→ 는 끝이 아닐 때, ← 는 처음이 아닐 때) 가로채지 않는다.
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return
    const input = e.target instanceof HTMLInputElement ? e.target : null
    if (input && input.selectionStart !== input.selectionEnd) return
    if (input && e.key === 'ArrowRight' && input.selectionEnd !== input.value.length) return
    if (input && e.key === 'ArrowLeft' && input.selectionStart !== 0) return
    const group = /^(dept|group)-(\d+)$/.exec(current)
    const member = /^(dept|group)-member-(\d+)-\d+$/.exec(current)
    let target: number | undefined
    if (e.key === 'ArrowRight') target = group ? Number(group[2]) : undefined
    else if (member) target = Number(member[2])
    else if (group) {
      const id = Number(group[2])
      const parent = optionById.get(id)?.ancestorIds.at(-1)
      // 검색으로 평평하게 보이는 하위 그룹은 상위가 펼쳐져 있지 않다 — 보이지 않는 상위를 접는 대신 키를 그대로 둔다.
      target = expanded.has(id) ? id : parent != null && expanded.has(parent) ? parent : undefined
    }
    if (target == null) return
    e.preventDefault()
    if (e.key === 'ArrowRight') {
      toggle(target, true)
      return
    }
    // 접으면 고른 줄(구성원·하위 그룹)이 사라진다 — 고른 줄이 사라지면 cmdk 가 맨 위 줄을 고르므로, 선택을 먼저 접을 그룹으로
    // 옮겨 커밋한 뒤 다음 틱에 접는다. 그래야 다음 Enter·→ 가 맨 위 줄이 아니라 방금 접은 그룹에 간다.
    const collapse = target
    setActive(`${(group ?? member)![1]}-${collapse}`)
    setTimeout(() => toggle(collapse, false), 0)
  }
  // 닫으면 탭·펼침·선택·검색어를 처음으로 — 다시 열 때 이전 탭(「내 그룹」만 등)·펼침이 남아 있거나 펼친 그룹 조회가 남지 않게.
  const handleOpenChange = (next: boolean) => {
    if (!next) {
      setKind('all')
      setExpanded(new Set())
      setAnnouncedId(null)
      setActive('')
      setQuery('')
    }
    onOpenChange(next)
  }

  /**
   * 조직·그룹 섹션 — department 면 조직도(고르면 부서 행), 아니면 내 그룹(고르면 구성원을 한 명씩). hidden 은 잘린 최상위 줄 수 — 섹션
   * 끝에 남은 수와 찾는 길(「전체」 탭이면 종류 탭·검색, 종류 탭이면 검색)을 알려 「목록에 없으니 고를 수 없다」고 여기지 않게 한다(WP-1064).
   */
  const groupSection = (rows: GroupRow[], department: boolean, hidden: number) => {
    const testId = department ? tid('departments') : tid('personal-groups')
    const label = department ? '조직' : '내 그룹'
    return (
      <CommandGroup heading={department ? '조직도' : '내 그룹'} data-testid={testId}>
        {rows.map((r) => {
          const indent = { paddingLeft: `${8 + r.depth * 16}px` }
          if (r.type === 'note')
            return (
              <div key={`n${r.groupId}`} style={indent} className="py-1.5 pr-2 text-xs text-muted-foreground">
                <span className="ml-7">{r.text}</span>
              </div>
            )
          if (r.type === 'member') {
            const blocked = memberBlock(r, department)
            return (
              <CommandItem
                key={`m${r.groupId}-${r.member.targetId}`}
                value={memberValue(department, r.groupId, r.member.targetId)}
                disabled={blocked != null}
                // 그룹에는 AI 를 넣을 수 없다(서버 UserGroupService 가 거절) — 구성원은 항상 사람이라 kind 를 넘기지 않는다.
                onSelect={() => pick(() => onSelectPerson(r.member.targetId, { name: r.member.name }))}
                style={indent}
                data-testid={tid(`member-${r.groupId}-${r.member.targetId}`)}
                className="flex items-center gap-2"
              >
                {/* 펼침 단추 자리만큼 비워 그룹 이름과 줄을 맞춘다. */}
                <span className="size-5 shrink-0" aria-hidden="true" />
                {/* 들여쓰기는 눈에만 보여 읽기 도구에는 어느 그룹 아래인지 이름 앞에 읽힌다(WP-1065). */}
                <span className="sr-only">{r.parentName} 구성원,</span>
                <PersonAvatar name={r.member.name} />
                <span className="min-w-0 truncate">{r.member.name}</span>
                {/* 하위 부서 사람은 소속 경로(펼친 부서 이름은 빼고 그 아래만 — 공유 창 부서 펼침과 같은 표기), 직속이면 직함. */}
                {r.member.groupPath.length > 1 ? (
                  <span className="truncate text-xs text-muted-foreground">{r.member.groupPath.slice(1).join(' › ')}</span>
                ) : (
                  r.member.title && <span className="truncate text-xs text-muted-foreground">{r.member.title}</span>
                )}
                <span className="ml-auto shrink-0 text-xs text-muted-foreground">{blocked ?? '사람만 추가'}</span>
              </CommandItem>
            )
          }
          const { option, node } = r
          const blocked = department ? departmentBlock(option) : null
          const open = expanded.has(option.id)
          return (
            <CommandItem
              key={`g${option.id}`}
              value={groupValue(department, option.id)}
              disabled={blocked != null}
              onSelect={() => pick(() => (department ? onSelectDepartment?.(option) : onSelectPersonalGroup?.(option)))}
              style={indent}
              data-testid={department ? tid(`department-${option.id}`) : tid(`personal-group-${option.id}`)}
              className="flex items-center gap-2"
            >
              {/* 펼침 단추 — 행을 고르지 않고(조직 추가 아님) 그 자리에서 하위 부서·구성원만 펼친다. 검색창 포커스는 그대로 둔다.
                  고를 수 없는(이미 추가한) 조직도 펼쳐 볼 수 있게 비활성 행의 pointer-events-none 을 단추만 되살린다. */}
              {/* 목록 안의 단추는 읽기 도구·Tab 에 따로 잡히지 않게 숨긴다(포커스는 검색창에 두고 → / ← 로 같은 일을 한다).
                  그 키와 펼침 상태는 행 이름 끝·검색창 설명으로 읽힌다(WP-1065). */}
              <button
                type="button"
                tabIndex={-1}
                aria-hidden="true"
                className="pointer-events-auto flex size-5 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-muted"
                onMouseDown={(e) => e.preventDefault()}
                onClick={(e) => {
                  e.stopPropagation()
                  toggle(option.id)
                }}
                data-testid={tid(`expand-${option.id}`)}
              >
                <ChevronRight className={cn('size-3.5 transition-transform', open && 'rotate-90')} aria-hidden="true" />
              </button>
              <span aria-hidden="true" className="flex size-6 shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground">
                {department ? <Building2 className="size-3.5" /> : <Users className="size-3.5" />}
              </span>
              <span className="min-w-0 truncate">
                {/* 펼쳐서 보이는 하위 그룹 — 어느 그룹 아래인지 읽기 도구에 알린다(검색 결과는 상위 경로를 눈으로도 보인다, WP-1065). */}
                {r.parentName && <span className="sr-only">{r.parentName} 하위,</span>}
                <span className={cn(r.depth === 0 && 'font-medium')}>{node.name}</span>
                {/* 검색으로 찾은 하위 그룹은 상위 경로와 함께(「개발본부 › 플랫폼팀」) — 이름이 같은 하위 그룹을 가린다. */}
                {r.showPath && option.path && <span className="ml-1.5 text-xs text-muted-foreground">{option.path}</span>}
              </span>
              <span className="shrink-0 rounded border px-1 text-[11px] leading-4 text-muted-foreground">
                {department ? '조직' : '내 그룹'}
              </span>
              <span className="ml-auto shrink-0 text-xs text-muted-foreground">
                {department ? (blocked ?? '하위 부서 포함') : '구성원을 한 명씩 추가'}
              </span>
              {/* 펼침 상태 — 후보는 listbox 의 option 이라 aria-expanded 를 둘 수 없어(ARIA 1.2 허용 속성 아님) 이름 끝에 읽힌다(WP-1065).
                  고를 수 없는 행은 키보드 선택이 건너뛰어 키로 펼칠 수 없으니 키 안내를 붙이지 않는다. 화살표 기호는 읽기 도구가 건너뛸 수 있어 말로 쓴다. */}
              <span className="sr-only">
                ({open ? '펼침' : '접힘'}
                {blocked == null && (open ? ' — 왼쪽 화살표로 접기' : ' — 오른쪽 화살표로 펼치기')})
              </span>
            </CommandItem>
          )
        })}
        {hidden > 0 && (
          // 수는 잘린 최상위 줄만 센다 — 탭의 수(하위 포함 전체)와 헷갈리지 않게 「최상위」를 붙인다.
          <div className="px-2 py-1.5 text-xs text-muted-foreground" data-testid={`${testId}-more`}>
            최상위 {label} {hidden}개 더 있음 — {kind === 'all' ? `「${label}」 탭이나 이름 검색으로` : '이름 검색으로'} 찾으세요
          </div>
        )}
      </CommandGroup>
    )
  }

  const peopleSection = (
    <CommandGroup heading="사람" data-testid={tid('people')}>
      {peopleShown.map((u) => {
        const added = existingUserIds.has(u.id)
        // 고를 수 있는 사람에게만 붙는 안내(WP-1058) — 이미 추가된 사람은 「(이미 추가됨)」이 먼저다.
        const note = added ? null : personNote?.(u.id)
        return (
          <CommandItem
            key={`u${u.id}`}
            value={`user-${u.id}`}
            // 이전 검색어의 사람(지금 검색어의 결과가 오기 전)은 고를 수 없다 — 고를 후보가 없을 때 cmdk 가 첫 줄을 스스로 골라
            // Enter 로 엉뚱한 사람이 더해지지 않게(지금 검색어에 맞는 조직이 이미 추가돼 비활성일 때 등).
            disabled={added || !peopleFresh}
            onSelect={() => pick(() => onSelectPerson(u.id, { name: u.name, kind: u.kind }))}
            data-testid={tid(`person-${u.id}`)}
            className="flex items-center gap-2"
          >
            <PersonAvatar name={u.name} />
            <span className="truncate font-medium">{u.name}</span>
            {/* 소속 부서(없으면 아이디)로 같은 이름을 가른다. */}
            <span className="truncate text-xs text-muted-foreground">{u.department ?? usernameHandle(u.username)}</span>
            {u.kind === 'AGENT' && <AgentBadge size="xs" />}
            {added && <span className="ml-auto shrink-0 text-xs text-muted-foreground">(이미 추가됨)</span>}
            {note && (
              <span className="ml-auto truncate text-xs text-muted-foreground" data-testid={tid(`person-note-${u.id}`)}>
                {note}
              </span>
            )}
          </CommandItem>
        )
      })}
      {/* 목록 끝 sentinel — 닿으면 다음 20명을 받는다(WP-1225). 받은 뒤에도 보이면(고를 사람이 적어 목록이 짧으면) 이어서 받는다.
          검색어가 있으면 사람 섹션이 맨 위라 조직도 섹션 위에 놓이지만, 그 자리까지 내려야 받으므로 화면 순서대로다. */}
      <LoadMoreFooter query={people} root={listEl} className="py-1.5" data-testid={tid('people-more')} />
    </CommandGroup>
  )

  /**
   * 펼치거나 접은 결과 한 줄 — 펼쳤으면 받는 중·실패·하위 수와 구성원 수(펼친 줄과 같은 visibleMembers 기준 — 조직도 부서는
   * 하위 부서까지 모은 구성원, 내 그룹은 직속 구성원)를 함께 알린다(WP-1065).
   */
  const announcement = (() => {
    const node = announcedId == null ? undefined : nodeById.get(announcedId)
    if (!node) return ''
    // 펼침 여부는 expanded 에서 읽는다 — 상위를 접어 함께 접힌 경우도 같은 값이다.
    if (!expanded.has(node.id)) return `${node.name} 접힘`
    const detail = detailOf.get(node.id)
    const load = detail ? memberLoad(detail) : 'loading'
    if (load === 'loading') return `${node.name} 펼침 — 구성원을 불러오는 중`
    if (load === 'failed') return `${node.name} 펼침 — 구성원을 불러오지 못했습니다`
    return `${node.name} 펼침 — 하위 ${(node.children ?? []).length}개, 구성원 ${visibleMembers(node.id).length}명`
  })()

  // 조직도를 받지 못했으면 조직·내 그룹 수를 붙이지 않는다 — 「0」은 없다는 뜻으로 읽힌다(사람 탭과 같은 규칙, WP-3281).
  const tabs: { kind: TargetKind; label: string; count?: number | string }[] = [
    { kind: 'all', label: '전체' },
    { kind: 'people', label: '사람', count: peopleCount },
    ...(showDepartments ? [{ kind: 'departments' as const, label: '조직', count: groups.data && departments.count }] : []),
    ...(showPersonalGroups ? [{ kind: 'groups' as const, label: '내 그룹', count: groups.data && personalGroups.count }] : []),
  ]

  return (
    <Popover open={open} onOpenChange={handleOpenChange}>
      <PopoverTrigger asChild>{trigger}</PopoverTrigger>
      {/* 가장자리 16px — 390 화면에서 팝오버가 오른쪽 끝에 붙지 않게(MemberSearchPopover 와 같은 폭·여백).
          높이는 Radix 가 준 남은 높이까지만 — 아래 확인 줄(footer)이 붙어도 창이 화면 밖으로 늘지 않고 후보 목록이 줄어 스크롤한다(WP-1113).
          최소 높이(min-h-60)는 최대 높이보다 앞선다 — 이쪽 남은 높이가 그보다 작으면 창이 넘쳐 Radix 가 반대쪽으로 뒤집는다.
          최소가 없으면 창이 늘 남은 높이에 맞춰 줄어 뒤집히지 않고, 좁은 쪽에 후보가 한두 줄만 보인다. */}
      <PopoverContent
        aria-label="사람·조직 선택"
        className="flex max-h-(--radix-popover-content-available-height) min-h-60 w-[min(380px,calc(100vw-32px))] flex-col p-0"
        align="start"
        collisionPadding={16}
        data-testid={tid('search')}
        // 바깥(Dialog RemoveScroll)의 스크롤 잠금 리스너가 이 목록의 휠·터치 이동을 막지 않게 여기서 전파를 끊는다(WP-1380)
        onWheel={(e) => e.stopPropagation()}
        onTouchMove={(e) => e.stopPropagation()}
      >
        <Command className="min-h-0 flex-1" label={searchPlaceholder} shouldFilter={false} value={current} onValueChange={setActive} onKeyDown={onKeyDown}>
          <CommandInput
            value={query}
            onValueChange={setQuery}
            placeholder={searchPlaceholder}
            aria-describedby={keyHintId}
          />
          <p role="status" className="sr-only" data-testid={tid('announcement')}>
            {announcement}
          </p>
          {/* 검색어·탭·상태 종류·실패 문구가 바뀔 때만 다시 알린다 — 건수는 키에 넣지 않아 이어 받기로 수가 늘어도 다시 읽지 않고 문구만 소리 없이 맞춘다(WP-3261, WP-3395). */}
          <ResultStatus
            conditionKey={JSON.stringify([q, kind, resultState, failureText])}
            ready={peopleFresh}
            text={resultText}
            testId={tid('result-status')}
            // 연결이 끊긴 채 열면 첫 렌더부터 실패 문구가 보인다 — 키가 바뀌지 않으니 처음 것도 알린다. 정상으로 연 기본 목록은 알리지 않는다(WP-3281).
            announceInitial={failureText != null}
          />
          <p id={keyHintId} className="sr-only">
            위·아래 화살표로 후보를 고르고 Enter 로 추가합니다. {expandTargets && `${expandTargets}은 오른쪽 화살표로 펼쳐 하위와 구성원을 보고 왼쪽 화살표로 접습니다. `}
            검색어 가운데에 커서가 있으면 커서만 움직입니다.
          </p>
          {/* 종류 탭 — 누른 종류만 보인다. 수는 지금 검색어에 맞는 후보 수. */}
          <div role="group" aria-label="후보 종류" className="flex gap-1 border-b px-2 py-1.5">
            {tabs.map((t) => (
              <button
                key={t.kind}
                type="button"
                aria-pressed={kind === t.kind}
                onClick={() => setKind(t.kind)}
                className={cn(
                  'rounded-md px-2 py-0.5 text-xs text-muted-foreground hover:bg-muted',
                  kind === t.kind && 'bg-accent font-medium text-accent-foreground',
                )}
                data-testid={tid(`tab-${t.kind}`)}
              >
                {t.label}
                {t.count != null && <span className="ml-1 tabular-nums">{t.count}</span>}
              </button>
            ))}
          </div>
          {/* 후보가 있을 때의 조회 실패(WP-3281) — 목록(listbox) 밖에 둔다: 후보가 아닌 글이고, 목록을 스크롤해도 남아야 한다.
              읽어 주는 일은 위 ResultStatus 하나가 하므로 role 을 붙이지 않는다. */}
          {!nothing && failureText && (
            <p className="px-3 py-2 text-xs text-destructive" data-testid={tid('load-failure')}>
              {failureText}
            </p>
          )}
          <CommandList ref={setListEl} label="사람·팀 후보" className="min-h-0">
            {emptyText && <CommandEmpty>{emptyText}</CommandEmpty>}
            {peopleQuery && peopleVisible && peopleSection}
            {departmentRows.length > 0 && groupSection(departmentRows, true, departments.hidden)}
            {personalRows.length > 0 && groupSection(personalRows, false, personalGroups.hidden)}
            {!peopleQuery && peopleVisible && peopleSection}
          </CommandList>
        </Command>
        {/* 확인 줄은 줄어들지 않는다 — 좁은 화면에선 후보 목록이 대신 줄어든다. */}
        {footer && <div className="shrink-0">{footer}</div>}
      </PopoverContent>
    </Popover>
  )
}

/** 사람 행의 머리글자 동그라미 — 공유 창 지정한 사람 목록과 같은 모양. */
function PersonAvatar({ name }: { name: string }) {
  return (
    <span aria-hidden="true" className="flex size-6 shrink-0 items-center justify-center rounded-full bg-muted text-[11px] font-medium">
      {name.slice(0, 1)}
    </span>
  )
}
