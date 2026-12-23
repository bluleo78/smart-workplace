// 브라우저 탭 제목(document.title) 규칙 — WP-814.
// 형식은 「{항목} · {화면} · Gen:iA Works」: 탭이 좁아도 앞쪽 글자로 구분되고, 공개 노트 공유 페이지와 같은 모양이다.
import { boxFromSlug } from './approval/boxes'

/** 탭 제목 끝에 붙는 앱 이름. */
export const APP_TITLE = 'Gen:iA Works'

/** 드라이브 공유 링크 화면(/s/:token) 이름 — 탭 제목 기본값과 그 화면의 대표 제목(h1)이 같이 쓴다(WP-1429). */
export const SHARE_LINK_TITLE = '공유 링크'

/** 제목 조각 — 비었거나 거짓 값인 조각은 건너뛴다(로딩 중 이름이 아직 없을 때 등). */
export type TitlePart = string | null | undefined | false

/** 조각들을 「 · 」로 잇고 앱 이름을 붙인다. 조각이 모두 비면 앱 이름만. */
export function formatDocumentTitle(parts: readonly TitlePart[]): string {
  const filled = parts.map((p) => (typeof p === 'string' ? p.trim() : '')).filter((p) => p.length > 0)
  return [...filled, APP_TITLE].join(' · ')
}

// 설정 하위 화면 이름 — SettingsSidebar 의 메뉴 이름과 같게 둔다.
const SETTINGS_TITLES: Record<string, string> = {
  profile: '프로필',
  mail: '메일 계정',
  display: '화면',
  notifications: '알림',
  assistant: 'AI 비서',
  tokens: 'API 토큰',
  'my-shares': '내 공유',
  users: '구성원',
  agents: '에이전트',
  roles: '역할',
  sso: 'SSO',
  holidays: '휴무일',
  'audit-logs': '감사 로그',
  'help-metrics': '도움말 측정',
  'ai-status': 'AI 현황',
  'ai-policy': 'AI 정책',
}

// 설정 › 앱 설정 하위 화면 이름(WP-887) — /settings/apps/{앱}. 사이드바 「앱 설정」 항목 이름과 같게 둔다.
const SETTINGS_APP_TITLES: Record<string, string> = {
  work: '작업 관리',
  wiki: '노트',
}

/**
 * 주소만으로 정하는 화면 이름 조각 — 항목 이름(이슈·채널·노트 등)을 모르는 기본값이다.
 * 항목을 연 화면은 useDocumentTitle 로 이 값을 덮는다. 모르는 주소면 빈 배열(앱 이름만).
 * 이름은 사이드 레일·2차 사이드바의 메뉴 이름과 같게 둔다.
 */
export function routeTitleParts(pathname: string): string[] {
  const seg = pathname.split('/').filter(Boolean)
  const [first, second, third] = seg
  switch (first) {
    case undefined:
      return ['홈']
    case 'login':
      return ['로그인']
    case 'signup':
      return ['회원가입']
    case 's':
      // 드라이브 공유 링크(/s/:token) — 화면이 파일 이름을 알면 useDocumentTitle 로 앞에 붙인다(WP-1429).
      return [SHARE_LINK_TITLE]
    case 'notifications':
      return ['알림']
    case 'apps':
      return ['앱']
    case 'tasks':
    case 'projects':
      return ['작업 관리']
    case 'me':
      if (second === 'ai-tasks') return ['AI 위임 작업']
      return ['내 작업']
    case 'chat':
      if (second === 'new') return ['새 메시지', '대화']
      if (second === 'threads') return ['스레드', '대화']
      return ['대화']
    case 'mail':
      return ['메일']
    case 'calendar':
      return ['캘린더']
    case 'drive':
      if (second === 'attachments') return ['첨부 모아보기', '드라이브']
      if (second === 'shared') return ['공유받은 항목', '드라이브']
      return ['드라이브']
    case 'wiki':
      return ['노트']
    case 'contacts':
      return ['연락처']
    case 'board':
      // 게시판·글 이름은 화면이 useDocumentTitle 로 덮는다(WP-3158).
      if (second === 'must-read') return ['필독', '게시판']
      if (second === 'drafts') return ['AI 초안', '게시판']
      if (second === 'recent') return ['최근 글', '게시판']
      if (second === 'bookmarks') return ['북마크', '게시판']
      if (second === 'new') return ['게시판 만들기', '게시판']
      return ['게시판']
    case 'approval': {
      // 결재 함 이름이 앞(WP-3194) — 문서(documents)·모르는 함은 앱 이름만이고 문서 제목은 화면이 덮는다.
      if (second === 'new') return ['새 기안', '결재']
      const box = boxFromSlug(second)
      return box ? [box.label, '결재'] : ['결재']
    }
    case 'oauth':
      // 앱 연결 동의 화면(/oauth/authorize, WP-1686). /oauth/m365/callback 같은 팝업 착지는 이름을 붙이지 않는다.
      return second === 'authorize' ? ['앱 연결'] : []
    case 'settings': {
      const sub = second === 'apps' ? (third ? SETTINGS_APP_TITLES[third] : undefined) : second ? SETTINGS_TITLES[second] : undefined
      return sub ? [sub, '설정'] : ['설정']
    }
    default:
      return []
  }
}
