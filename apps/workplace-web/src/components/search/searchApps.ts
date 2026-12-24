// 통합 검색(WP-1353)의 앱·탭 정의 — 어떤 앱을 어떤 순서로 찾고, 지금 화면이 어느 앱인지.
// 순수 모듈(아이콘 참조만)이라 브라우저 없이 테스트한다.
import {
  BookOpen,
  Bot,
  CalendarDays,
  HardDrive,
  LayoutList,
  type LucideIcon,
  Mail,
  MessageSquare,
  Newspaper,
  Search,
  Users,
} from 'lucide-react'

/** 검색 대상 앱. */
export type SearchAppId = 'ai' | 'chat' | 'mail' | 'calendar' | 'issues' | 'drive' | 'wiki' | 'board' | 'contacts'

/** 팔레트 탭 — 전체 또는 앱 하나. */
export type SearchTabId = 'all' | SearchAppId

/** 탭 순서는 고정(전체·AI 대화·대화·메일·캘린더·작업·드라이브·노트·게시판·연락처). 아이콘은 AppRail 과 같게 — 같은 앱을 같은 그림으로 알아보게. */
export const SEARCH_TABS: { id: SearchTabId; label: string; icon: LucideIcon }[] = [
  { id: 'all', label: '전체', icon: Search },
  { id: 'ai', label: 'AI 대화', icon: Bot },
  { id: 'chat', label: '대화', icon: MessageSquare },
  { id: 'mail', label: '메일', icon: Mail },
  { id: 'calendar', label: '캘린더', icon: CalendarDays },
  { id: 'issues', label: '작업', icon: LayoutList },
  { id: 'drive', label: '드라이브', icon: HardDrive },
  { id: 'wiki', label: '노트', icon: BookOpen },
  { id: 'board', label: '게시판', icon: Newspaper },
  { id: 'contacts', label: '연락처', icon: Users },
]

/** 경로 첫 마디 → 앱. 홈·알림·설정 같은 곳은 없다. */
const APP_BY_SEGMENT: Record<string, SearchAppId> = {
  wiki: 'wiki',
  projects: 'issues',
  drive: 'drive',
  mail: 'mail',
  chat: 'chat',
  contacts: 'contacts',
  calendar: 'calendar',
  board: 'board',
}

/** 지금 화면이 속한 앱 — 「전체」 탭에서 그 앱 결과를 맨 위에 두려고 쓴다. 앱 밖이면 null. */
export function currentAppFromPath(pathname: string): SearchAppId | null {
  const segment = pathname.split('/')[1] ?? ''
  return APP_BY_SEGMENT[segment] ?? null
}

/**
 * 쓸 수 있는 탭 — AI 를 못 쓰는 사용자는 앱 셸이 AI 대화를 열 수 없어(결과를 골라도 갈 곳이 없다) 「AI 대화」 탭을 뺀다(WP-1898).
 * 순서는 SEARCH_TABS 그대로. 라벨·아이콘 조회는 전체 SEARCH_TABS 를 쓴다.
 */
export function visibleSearchTabs(aiAvailable: boolean): typeof SEARCH_TABS {
  return aiAvailable ? SEARCH_TABS : SEARCH_TABS.filter((t) => t.id !== 'ai')
}

/** 「전체」 탭의 그룹 순서 — 탭 순서에서 현재 앱을 맨 앞으로(나머지 상대 순서는 유지). AI 를 못 쓰면 'ai' 묶음(과 그 조회)을 뺀다(WP-1898). */
export function groupOrder(current: SearchAppId | null, aiAvailable: boolean): SearchAppId[] {
  const all = visibleSearchTabs(aiAvailable)
    .filter((t): t is (typeof SEARCH_TABS)[number] & { id: SearchAppId } => t.id !== 'all')
    .map((t) => t.id)
  return current && all.includes(current) ? [current, ...all.filter((id) => id !== current)] : all
}
