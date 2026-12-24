// 모바일 경로 판정 — 탭바를 보일지(탭 루트), 뒤로가기가 어디로 갈지(모듈 루트)를 경로만으로 결정한다.
// 상태 없이 렌더 시점에 판정하므로 회전·딥링크 진입에도 일관된다.

import { boxBackPath } from '../approval/boxes'
import { PROJECT_TAB_PATHS, projectIssuesPath } from '../projectTabPaths'
import { DEFAULT_TAB_SLOTS } from './tabConfig'
import { ALL_TAB_IDS, MOBILE_TABS, type MobileTabId, under } from './tabs'

// 탭바를 보이는 루트 경로(정확 일치) — 탭 레지스트리의 각 탭 루트 + 앱 목록.
// 탭바 순서 편집(/apps/tabs)은 ‹·[저장] 헤더의 푸시 화면이라 탭바를 숨긴다(U2-2).
// '/mail/:accountId' 는 계정별 받은편지함 = 루트(isTabRoot 의 별도 규칙).
const EXACT_ROOTS = new Set([...ALL_TAB_IDS.map((id) => MOBILE_TABS[id].path), '/apps'])

// 탭 레지스트리에 없는 모듈의 상세 → 뒤로가기 시 돌아갈 루트(탭 match 보다 먼저 본다).
// 설정은 자체 목록(/settings)으로, 프로필·앱 목록 하위는 앱 목록으로 돌아간다.
const EXTRA_ROOTS: [match: (p: string) => boolean, root: string][] = [
  [under('/settings'), '/settings'],
  [under('/profile', '/apps'), '/apps'],
]

/** 끝 슬래시 제거('/' 는 유지) — '/chat/' 와 '/chat' 을 같은 경로로 취급한다. 모바일 경로 판정의 단일 정규화. */
export const norm = (p: string) => (p.length > 1 ? p.replace(/\/+$/, '') : p)

// 탭 루트가 아닌 모듈 "목록" 화면 → 뒤로가기 대상. 모듈 루트 자신으로 돌아가면 제자리 루프가 되므로
// 진입점(앱 목록)으로 보낸다. 예: /settings 는 앱 목록 → 설정으로 들어오는 화면.
// /notifications 는 🔔 로 들어오는 "푸시 화면"이라(탭바에 고정하지 않았다면) 뒤로가기 = 홈.
const LIST_PARENTS: Record<string, string> = { '/settings': '/apps', '/notifications': '/' }

// 프로젝트 하위 화면(/projects/:key/…) 폴백 — 아래 규칙(상세·설정·탭)에 걸리지 않는 경로의 뒤로가기 대상은 그 프로젝트.
const PROJECT_SUB = /^(\/projects\/[^/]+)\/.+$/

// 프로젝트 설정(/projects/:key/settings, WP-2085) — 데스크탑 「프로젝트로 돌아가기」와 같이 이슈 목록의 정식 주소로 돌아간다.
// 프로젝트 홈으로 보내면 기억한 탭(개요 등)으로 튕겨 버튼과 ‹ 의 도착지가 갈린다.
const PROJECT_SETTINGS = /^\/projects\/([^/]+)\/settings$/

// 프로젝트 탭 길(WP-1477) — 개요·타임라인·사이클·버전은 하위 화면이 아니라 프로젝트 화면(이슈 탭 /projects/:key/issues)의 다른 탭이다.
// 뒤로가기 대상을 이슈 탭과 같게(작업 모듈 루트) 둬, 탭에서 ‹ 를 누르면 프로젝트 화면을 떠난다(다른 탭으로 한 단계 내려가지 않는다).
// 탭 길 목록은 탭 정의(주소 해석)와 같은 한 곳(lib/projectTabPaths)에서 만든다 — 탭을 더할 때 한쪽만 고쳐 어긋나지 않게.
const PROJECT_TAB = new RegExp(`^(/projects/[^/]+)/(?:${PROJECT_TAB_PATHS.join('|')})$`)

// 프로젝트 탭의 상세(/projects/:key/<탭>/:id) — 뒤로가기 대상은 그 탭 목록의 정식 주소(/projects/:key/<탭>).
// 이슈 상세(WP-2085)·버전 상세(WP-2114)·노트 페이지(WP-1481 — 모바일은 노트 앱처럼 목록과 페이지 두 화면)가 여기에 든다.
// 프로젝트 홈으로 보내면 기억한 탭(개요 등)으로 튕겨 목록이 아닌 곳에 도착한다. 탭 길 목록은 PROJECT_TAB 과 같은 곳에서 만든다.
const PROJECT_TAB_DETAIL = new RegExp(`^(/projects/[^/]+/(?:${PROJECT_TAB_PATHS.join('|')}))/[^/]+$`)

// 노트 공간 목록(/wiki/spaces/:id) — 노트는 "공간 → 페이지" 2단 목록이라 공간을 고른 화면도 목록(탭 루트)이다(WP-178).
// 페이지(/wiki/spaces/:id/pages/:id)는 상세. 모듈 레이아웃도 이 판정으로 목록/상세를 가른다.
const WIKI_SPACE_LIST = /^\/wiki\/spaces\/[^/]+$/

// 게시판의 목록 화면(WP-3158) — /board 는 첫 게시판(/board/:id)으로 넘어가므로 게시판 글 목록·최근 글·북마크·필독(WP-3167)·AI 초안(WP-3169)도
// 탭 루트다.
// 만들기·설정·쓰기·글·고치기는 상세.
const BOARD_LIST = /^\/board\/(?:\d+|recent|bookmarks|must-read|drafts)$/

// AI 초안의 글쓰기 화면(WP-3169) — 뒤로가기는 초안 목록.
const BOARD_DRAFT = /^\/board\/drafts\/\d+$/

// 게시판 하위 화면의 뒤로가기 대상(WP-3158) — 쓰기·설정은 그 게시판, 글 고치기는 그 글.
const BOARD_SUB = /^(\/board\/(?:\d+|posts\/\d+))\/(?:write|settings|edit)$/

// 결재의 목록 화면(WP-3194) — /approval 은 결재 대기로 넘어가므로 각 함(/approval/:슬러그)이 탭 루트다. 문서(documents/:id)와 새 기안(new, WP-3193)은 상세.
const APPROVAL_BOX = /^\/approval\/(?!(?:documents|new)$)[^/]+$/

// 임시 저장 고치기의 뒤로가기 대상은 그 문서(WP-3193).
const APPROVAL_EDIT = /^(\/approval\/documents\/\d+)\/edit$/

/**
 * 탭바를 표시할 탭 루트 경로인가.
 * slots: 사용자 탭바 구성 — 알림(/notifications)은 탭바에 고정됐을 때만 탭 루트다(아니면 🔔 로 여는 푸시 화면:
 * 뒤로가기 헤더 + 탭바 숨김). 생략 시 기본 구성(알림 미포함) 기준.
 */
export function isTabRoot(pathname: string, slots: readonly MobileTabId[] = DEFAULT_TAB_SLOTS): boolean {
  const p = norm(pathname)
  if (p === MOBILE_TABS.notifications.path) return slots.includes('notifications')
  if (EXACT_ROOTS.has(p)) return true
  return /^\/mail\/[^/]+$/.test(p) || WIKI_SPACE_LIST.test(p) || BOARD_LIST.test(p) || APPROVAL_BOX.test(p)
}

/** 경로가 속한 모듈의 루트(뒤로가기 대상). 비탭루트 모듈 목록(/settings)은 진입점(/apps). 매칭 없으면 홈. */
export function moduleRootFor(pathname: string): string {
  const p = norm(pathname)
  if (LIST_PARENTS[p]) return LIST_PARENTS[p]
  const tabDetail = PROJECT_TAB_DETAIL.exec(p)
  if (tabDetail) return tabDetail[1]
  const projectTab = PROJECT_TAB.exec(p)
  if (projectTab) return moduleRootFor(projectTab[1])
  const settings = PROJECT_SETTINGS.exec(p)
  if (settings) return projectIssuesPath(settings[1])
  const project = PROJECT_SUB.exec(p)
  if (project) return project[1]
  const board = BOARD_SUB.exec(p)
  if (board) return board[1]
  if (BOARD_DRAFT.test(p)) return '/board/drafts'
  const approvalEdit = APPROVAL_EDIT.exec(p)
  if (approvalEdit) return approvalEdit[1]
  const extra = EXTRA_ROOTS.find(([match]) => match(p))
  if (extra) return extra[1]
  // 그 외엔 경로가 속한 탭(상세 포함 match)의 루트로. 어느 탭에도 속하지 않으면 홈.
  const tab = ALL_TAB_IDS.find((id) => MOBILE_TABS[id].match(p))
  return tab ? MOBILE_TABS[tab].path : '/'
}

// 결재 문서(WP-3194) — 주소의 ?box= 가 어느 함에서 왔는지 알려 준다.
const APPROVAL_DOCUMENT = /^\/approval\/documents\/[^/]+$/


/**
 * 기록 없이 갈 상위 화면 — 모듈 루트.
 * search: 주소의 쿼리 — 결재 문서만 모듈 루트 대신 ?box= 로 온 함(문서 화면의 돌아가기와 같은 곳)으로 돌려보낸다(임시 저장함에서 연 문서가 결재 대기로 가지 않게).
 */
export function parentPath(pathname: string, search = ''): string {
  if (APPROVAL_DOCUMENT.test(norm(pathname))) return boxBackPath(new URLSearchParams(search).get('box'))
  return moduleRootFor(pathname)
}

/**
 * 뒤로가기 대상. react-router 의 history.state.idx 가 0 보다 크면 앱 안에서 쌓인 기록이 있으니 -1,
 * 아니면(푸시 딥링크 첫 진입 등) 앱 밖으로 나가지 않도록 상위 화면 경로(parentPath)를 돌려준다.
 */
export function resolveBackTarget(pathname: string, historyIdx: number | null | undefined, search = ''): number | string {
  if (historyIdx && historyIdx > 0) return -1
  return parentPath(pathname, search)
}
