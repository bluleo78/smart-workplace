// 모바일 경로 판정 순수 함수 테스트 — 탭바 표시 여부·뒤로가기 대상이 경로 표(spec 3.4)와 일치하는지 고정.
import { describe, expect, it } from 'vitest'

import { isTabRoot, moduleRootFor, norm, resolveBackTarget } from './routes'

describe('isTabRoot', () => {
  it.each([
    '/', '/chat', '/mail', '/mail/3', '/tasks', '/calendar', '/drive', '/wiki', '/wiki/spaces/1',
    '/contacts', '/apps',
    // 게시판(WP-3158) — 게시판 글 목록·최근 글·북마크가 목록 화면이다.
    '/board', '/board/7', '/board/recent', '/board/bookmarks', '/board/must-read', '/board/drafts',
    // 결재(WP-3194) — 결재 앱 첫 화면과 각 함 목록이 목록 화면이다.
    '/approval', '/approval/pending', '/approval/my-drafts',
  ])('%s 는 탭 루트', (p) => expect(isTabRoot(p)).toBe(true))

  it('/notifications 는 탭바에 고정됐을 때만 탭 루트(기본 구성에선 푸시 화면)', () => {
    expect(isTabRoot('/notifications')).toBe(false)
    expect(isTabRoot('/notifications', ['home', 'chat', 'mail'])).toBe(false)
    expect(isTabRoot('/notifications', ['home', 'notifications', 'mail'])).toBe(true)
  })

  it.each([
    '/chat/channels/1', '/chat/dms/2', '/chat/new', '/chat/threads/inbox',
    '/projects', '/projects/MOB', '/projects/MOB/issues/1', '/me/tasks/assigned', '/me/ai-tasks',
    '/drive/spaces/5', '/drive/attachments', '/wiki/spaces/1/pages/2',
    '/settings/profile', '/settings', '/profile', '/apps/tabs',
    '/board/new', '/board/7/settings', '/board/7/write', '/board/posts/5', '/board/posts/5/edit', '/board/drafts/7',
    '/approval/documents/9', '/approval/new', '/approval/documents/9/edit',
  ])('%s 는 상세', (p) => expect(isTabRoot(p)).toBe(false))

  it('끝 슬래시를 무시한다', () => expect(isTabRoot('/chat/')).toBe(true))
})

describe('moduleRootFor', () => {
  it.each([
    ['/chat/channels/1', '/chat'],
    // 프로젝트 탭의 상세(이슈·버전 등)는 그 탭 목록의 정식 주소로(WP-2085·WP-2114).
    ['/projects/MOB/issues/1', '/projects/MOB/issues'],
    ['/projects/MOB/versions/3', '/projects/MOB/versions'],
    ['/projects/MOB/versions/3/', '/projects/MOB/versions'],
    // 위 규칙에 걸리지 않는 프로젝트 하위 경로는 그 프로젝트로(PROJECT_SUB 폴백).
    ['/projects/MOB/versions/3/x', '/projects/MOB'],
    // 설정은 데스크탑 「프로젝트로 돌아가기」와 같이 이슈 목록 주소로(WP-2085).
    ['/projects/MOB/settings', '/projects/MOB/issues'],
    // 프로젝트 탭 길(WP-1477)은 이슈 탭(/projects/:key/issues)과 같은 곳으로 — 탭은 하위 화면이 아니다.
    ['/projects/MOB/overview', '/tasks'],
    ['/projects/MOB/issues', '/tasks'],
    ['/projects/MOB/timeline', '/tasks'],
    ['/projects/MOB/cycles', '/tasks'],
    ['/projects/MOB/versions', '/tasks'],
    ['/projects/MOB/cycles/', '/tasks'],
    ['/projects/MOB', '/tasks'],
    // 노트 탭(WP-1481): 목록(/notes)은 탭 길과 같게 작업 모듈 루트로, 페이지(/notes/:id)는 목록으로.
    ['/projects/MOB/notes', '/tasks'],
    ['/projects/MOB/notes/', '/tasks'],
    ['/projects/MOB/notes/21', '/projects/MOB/notes'],
    ['/notifications', '/'],
    ['/me/tasks/assigned', '/tasks'],
    ['/drive/spaces/5', '/drive'],
    ['/wiki/spaces/1/pages/2', '/wiki'],
    ['/settings/notifications', '/settings'],
    // /settings 목록 자체는 탭 루트가 아니므로 진입점(앱 목록)으로 — 자기 자신으로의 루프 방지.
    ['/settings', '/apps'],
    ['/settings/', '/apps'],
    ['/mail/3', '/mail'],
    ['/profile', '/apps'],
    ['/unknown', '/'],
    // 게시판(WP-3158) — 쓰기·설정은 그 게시판, 글 고치기는 그 글, 글은 모듈 루트.
    ['/board/7/write', '/board/7'],
    ['/board/7/settings', '/board/7'],
    ['/board/posts/5/edit', '/board/posts/5'],
    ['/board/posts/5', '/board'],
    ['/board/new', '/board'],
    ['/board/drafts/7', '/board/drafts'],
    // 결재(WP-3194) — 문서는 모듈 루트로, 함 목록은 탭 루트라 자기 자신.
    ['/approval/documents/9', '/approval'],
    ['/approval/pending', '/approval'],
    // 새 기안·고치기(WP-3193) — 고치기는 그 문서로.
    ['/approval/new', '/approval'],
    ['/approval/documents/9/edit', '/approval/documents/9'],
  ])('%s → %s', (p, root) => expect(moduleRootFor(p)).toBe(root))
})

describe('resolveBackTarget', () => {
  it('앱 내 히스토리가 있으면 -1', () => expect(resolveBackTarget('/chat/channels/1', 3)).toBe(-1))
  it('딥링크 첫 진입(idx 0)이면 모듈 루트', () => expect(resolveBackTarget('/chat/channels/1', 0)).toBe('/chat'))
  it('설정 목록 딥링크는 앱 목록으로', () => expect(resolveBackTarget('/settings', 0)).toBe('/apps'))
  it('idx 가 없으면 모듈 루트', () => expect(resolveBackTarget('/me/tasks/assigned', undefined)).toBe('/tasks'))
  it('알림 딥링크는 홈으로', () => expect(resolveBackTarget('/notifications', 0)).toBe('/'))
  // 결재 문서(WP-3194 리뷰 후속) — 이력 없이 연 문서는 ?box= 로 온 함으로, 모르는 함·없으면 결재 대기로.
  it('결재 문서 딥링크는 ?box= 의 함으로', () => expect(resolveBackTarget('/approval/documents/9', 0, '?box=my-drafts')).toBe('/approval/my-drafts'))
  it('결재 문서 ?box= 가 모르는 함이면 결재 대기', () => expect(resolveBackTarget('/approval/documents/9', 0, '?box=nope')).toBe('/approval/pending'))
  it('결재 문서 ?box= 가 없으면 결재 대기', () => expect(resolveBackTarget('/approval/documents/9', 0)).toBe('/approval/pending'))
  it('결재 문서도 앱 안 이력이 있으면 -1', () => expect(resolveBackTarget('/approval/documents/9', 2, '?box=my-drafts')).toBe(-1))
})

describe('norm', () => {
  it('끝 슬래시를 제거하되 루트는 유지', () => {
    expect(norm('/chat/')).toBe('/chat')
    expect(norm('/chat//')).toBe('/chat')
    expect(norm('/')).toBe('/')
  })
})
