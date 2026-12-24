// 탭 제목 규칙(WP-814) — 조각 잇기와 주소별 기본 화면 이름.
import { describe, expect, it } from 'vitest'

import { APP_TITLE, formatDocumentTitle, routeTitleParts } from './documentTitle'

describe('formatDocumentTitle', () => {
  it('조각을 「 · 」로 잇고 앱 이름을 끝에 붙인다', () => {
    expect(formatDocumentTitle(['# 개발팀', '대화'])).toBe('# 개발팀 · 대화 · Gen:iA Works')
  })

  it('비었거나 공백뿐인 조각·거짓 값은 건너뛴다', () => {
    expect(formatDocumentTitle([null, '  ', undefined, false, '노트'])).toBe('노트 · Gen:iA Works')
  })

  it('조각이 없으면 앱 이름만', () => {
    expect(formatDocumentTitle([])).toBe(APP_TITLE)
  })
})

describe('routeTitleParts', () => {
  it.each([
    ['/', ['홈']],
    ['/chat', ['대화']],
    ['/chat/channels/3', ['대화']],
    ['/chat/new', ['새 메시지', '대화']],
    ['/chat/threads/inbox', ['스레드', '대화']],
    ['/mail/1', ['메일']],
    ['/calendar', ['캘린더']],
    ['/projects/WP/issues/3', ['작업 관리']],
    ['/me/tasks/assigned', ['내 작업']],
    ['/me/ai-tasks', ['AI 위임 작업']],
    ['/drive/spaces/2', ['드라이브']],
    ['/drive/attachments', ['첨부 모아보기', '드라이브']],
    ['/wiki/spaces/1/pages/9', ['노트']],
    ['/contacts', ['연락처']],
    // 게시판(WP-3158) — 모아 보기·만들기는 사이드바 메뉴 이름을 앞에 둔다. 게시판·글 이름은 화면이 덮는다.
    ['/board', ['게시판']],
    ['/board/7', ['게시판']],
    ['/board/posts/5', ['게시판']],
    ['/board/must-read', ['필독', '게시판']],
    ['/board/drafts', ['AI 초안', '게시판']],
    ['/board/drafts/7', ['AI 초안', '게시판']],
    ['/board/recent', ['최근 글', '게시판']],
    ['/board/bookmarks', ['북마크', '게시판']],
    ['/board/new', ['게시판 만들기', '게시판']],
    // 결재(WP-3194) — 함 이름이 앞, 문서·모르는 함은 앱 이름만(문서 제목은 화면이 덮는다).
    ['/approval', ['결재']],
    ['/approval/pending', ['결재 대기', '결재']],
    ['/approval/my-drafts', ['임시 저장', '결재']],
    ['/approval/new', ['새 기안', '결재']],
    ['/approval/nope', ['결재']],
    ['/approval/documents/9', ['결재']],
    ['/settings/profile', ['프로필', '설정']],
    ['/settings/users/4', ['구성원', '설정']],
    ['/settings/agents/settings', ['에이전트', '설정']],
    ['/settings', ['설정']],
    // 앱 설정(WP-887) — 세 번째 조각이 앱.
    ['/settings/apps/work', ['작업 관리', '설정']],
    ['/settings/apps/wiki', ['노트', '설정']],
    ['/settings/apps', ['설정']],
    ['/login', ['로그인']],
    // 드라이브 공유 링크(WP-1429) — 비로그인 화면도 화면 이름을 붙인다.
    ['/s/abc', ['공유 링크']],
    // Claude 앱 연결 동의 화면(WP-1686).
    ['/oauth/authorize', ['앱 연결']],
  ])('%s → %j', (path, parts) => {
    expect(routeTitleParts(path)).toEqual(parts)
  })

  it('모르는 주소는 빈 조각(앱 이름만)', () => {
    expect(routeTitleParts('/no-such-page')).toEqual([])
  })
})
