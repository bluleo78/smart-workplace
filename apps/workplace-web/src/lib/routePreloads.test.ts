// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'

import { preloadableLazy } from './preloadableLazy'
import { type Preload, type RoutePreloadKey, selectRoutePreloads, startRoutePreloads } from './routePreloads'

// 테스트 대역(vi.fn)을 표 로더로 본다 — preloadableLazy 표식은 타입에만 있어 대역에 한 번 붙인다(WP-2104 — 실제 앱만 표식을 강제).
// 같은 함수를 그대로 돌려줘 호출 여부 단언은 대역 그대로 한다.
const asPreload = (fn: () => Promise<unknown>) => fn as Preload

// 일부 키만 채운 로더 맵을 전체 Record 로 본다 — 고르지 않은 키는 호출되지 않아야 하므로 비워 둔다.
const partial = (loaders: Partial<Record<RoutePreloadKey, () => Promise<unknown>>>) =>
  Object.fromEntries(Object.entries(loaders).map(([key, fn]) => [key, asPreload(fn)])) as Record<RoutePreloadKey, Preload>

describe('Preload 타입 표식(WP-2104)', () => {
  it('preloadableLazy 가 돌려준 로더만 표 로더로 받는다 — 일반 import 함수는 타입 검사에서 막힌다', () => {
    const [, loader] = preloadableLazy(() => Promise.resolve({ default: () => null }))
    const ok: Preload = loader
    const plain = () => Promise.resolve({ default: () => null })
    // @ts-expect-error 일반 import 함수에는 preloadableLazy 표식이 없어 표 로더가 될 수 없다
    const rejected: Preload = plain
    expect(typeof ok).toBe('function')
    expect(rejected).toBe(plain)
  })
})

describe('selectRoutePreloads', () => {
  it('AI 위임 작업 주소는 화면 청크를 받는다(WP-3218)', () => {
    expect(selectRoutePreloads('/me/ai-tasks')).toEqual(['aiTasks'])
    expect(selectRoutePreloads('/me/ai-tasks/')).toEqual(['aiTasks'])
    expect(selectRoutePreloads('/me/ai-tasks/x')).toEqual([])
    expect(selectRoutePreloads('/me')).toEqual([])
  })

  it('첫 일치 항목의 키를 돌려준다', () => {
    expect(selectRoutePreloads('/projects/WP')).toEqual(['projectTabs', 'projectIssues'])
    expect(selectRoutePreloads('/projects/WP/')).toEqual(['projectTabs', 'projectIssues'])
    expect(selectRoutePreloads('/projects/WP/timeline')).toEqual(['projectTabs'])
    expect(selectRoutePreloads('/projects')).toEqual(['projectList'])
    expect(selectRoutePreloads('/mail/inbox/3')).toEqual(['mailLayout', 'mailInbox'])
  })
  it('프로젝트 탭 라우트만 탭 청크를 받는다', () => {
    expect(selectRoutePreloads('/projects/WP/notes')).toEqual(['projectTabs'])
    expect(selectRoutePreloads('/projects/WP/notes/5')).toEqual(['projectTabs'])
    expect(selectRoutePreloads('/projects/WP/versions')).toEqual(['projectTabs'])
    expect(selectRoutePreloads('/projects/WP/workflow')).toEqual(['projectTabs', 'projectWorkflow'])
    expect(selectRoutePreloads('/projects/WP/versions/3')).toEqual([])
    expect(selectRoutePreloads('/projects/WP/settings')).toEqual([])
  })
  it('게시판 주소는 레이아웃을, 목록 주소는 글 목록 청크까지 받는다(WP-3158)', () => {
    expect(selectRoutePreloads('/board')).toEqual(['boardLayout', 'boardList'])
    expect(selectRoutePreloads('/board/7')).toEqual(['boardLayout', 'boardList'])
    expect(selectRoutePreloads('/board/posts/5')).toEqual(['boardLayout'])
    expect(selectRoutePreloads('/board/recent')).toEqual(['boardLayout'])
    expect(selectRoutePreloads('/board/must-read')).toEqual(['boardLayout'])
    expect(selectRoutePreloads('/boards')).toEqual([])
  })
  it('워크플로우 탭 첫 주소는 탭 레이아웃과 화면 청크를 받는다(WP-3222)', () => {
    expect(selectRoutePreloads('/projects/AB/workflow')).toEqual(['projectTabs', 'projectWorkflow'])
    expect(selectRoutePreloads('/projects/AB/workflow/')).toEqual(['projectTabs', 'projectWorkflow'])
    expect(selectRoutePreloads('/projects/AB/timeline')).toEqual(['projectTabs'])
    expect(selectRoutePreloads('/projects/AB/workflowx')).toEqual([])
    expect(selectRoutePreloads('/projects/workflow')).not.toContain('projectWorkflow')
  })
  it('이슈 상세 주소는 상세 청크만 받는다(WP-2074)', () => {
    expect(selectRoutePreloads('/projects/WP/issues/12')).toEqual(['issueDetail'])
    expect(selectRoutePreloads('/projects/WP/issues/12/')).toEqual(['issueDetail'])
    expect(selectRoutePreloads('/projects/WP/issues/abc')).toEqual([])
    expect(selectRoutePreloads('/projects/WP/issues/0')).toEqual([])
    expect(selectRoutePreloads('/projects/WP/issues/12/edit')).toEqual([])
    expect(selectRoutePreloads('/projects/WP/issues')).toEqual(['projectTabs', 'projectIssues'])
  })
  it('모든 이슈 화면은 페이지 청크를 미리 받는다(WP-3203)', () => {
    expect(selectRoutePreloads('/issues')).toEqual(['allIssues'])
    expect(selectRoutePreloads('/issues/')).toEqual(['allIssues'])
    expect(selectRoutePreloads('/issuesfoo')).toEqual([])
    expect(selectRoutePreloads('/issues-x')).toEqual([])
    expect(selectRoutePreloads('/projects/AB/issues')).toEqual(['projectTabs', 'projectIssues'])
  })
  it('관리 화면 목록 주소는 설정 레이아웃과 그 페이지 청크를 받는다(WP-2080)', () => {
    expect(selectRoutePreloads('/settings/users')).toEqual(['settingsLayout', 'adminUsers'])
    expect(selectRoutePreloads('/settings/users/')).toEqual(['settingsLayout', 'adminUsers'])
    expect(selectRoutePreloads('/settings/audit-logs')).toEqual(['settingsLayout', 'adminAuditLogs'])
    expect(selectRoutePreloads('/settings/roles')).toEqual(['settingsLayout', 'adminRoles'])
    expect(selectRoutePreloads('/settings/agents')).toEqual(['settingsLayout', 'adminAgents'])
    expect(selectRoutePreloads('/settings/agents/locations')).toEqual(['settingsLayout', 'adminAgents'])
    expect(selectRoutePreloads('/settings/agents/accounts')).toEqual(['settingsLayout', 'adminAgents'])
    expect(selectRoutePreloads('/settings/agents/settings')).toEqual(['settingsLayout', 'adminAgents'])
  })
  it('관리 화면 상세·이름이 다른 주소는 받지 않는다(WP-2080)', () => {
    expect(selectRoutePreloads('/settings/users/5')).toEqual([])
    expect(selectRoutePreloads('/settings/roles/2')).toEqual([])
    expect(selectRoutePreloads('/settings/agents/7')).toEqual([])
    expect(selectRoutePreloads('/settings/usersx')).toEqual([])
    expect(selectRoutePreloads('/settings/roles-old')).toEqual([])
    expect(selectRoutePreloads('/settings/profile')).toEqual([])
  })
  it('셸 밖 화면은 아무것도 미리 받지 않는다', () => {
    expect(selectRoutePreloads('/mail/compose')).toEqual([])
    expect(selectRoutePreloads('/wiki/share/abc')).toEqual([])
    expect(selectRoutePreloads('/wiki/open/1')).toEqual([])
  })
  it('셸 안 위키·메일 화면은 받는다', () => {
    // 노트 화면 청크(wikiPage)는 루트(인덱스가 곧장 스페이스로 옮긴다)와 spaces 주소만 받는다(WP-3208)
    expect(selectRoutePreloads('/wiki')).toEqual(['wikiLayout', 'wikiIndex', 'wikiPage'])
    expect(selectRoutePreloads('/wiki/spaces/1')).toEqual(['wikiLayout', 'wikiPage'])
    expect(selectRoutePreloads('/wiki/spaces/1/pages/2')).toEqual(['wikiLayout', 'wikiPage'])
    expect(selectRoutePreloads('/wiki/recent')).toEqual(['wikiLayout'])
    expect(selectRoutePreloads('/wiki/starred')).toEqual(['wikiLayout'])
    expect(selectRoutePreloads('/mail/7')).toEqual(['mailLayout', 'mailInbox'])
  })
  it('채팅은 루트만 목록 청크, 깊은 주소는 레이아웃만 받는다', () => {
    expect(selectRoutePreloads('/chat')).toEqual(['chatLayout', 'chatList'])
    expect(selectRoutePreloads('/chat/')).toEqual(['chatLayout', 'chatList'])
    expect(selectRoutePreloads('/chat/threads/inbox')).toEqual(['chatLayout'])
  })
  it('드라이브 루트·공간 주소는 파일 화면 청크까지 받고, 그 밖의 화면은 레이아웃만 받는다(WP-3211)', () => {
    // 루트는 인덱스가 곧장 공간으로 옮기므로 파일 화면 청크도 함께 받는다
    expect(selectRoutePreloads('/drive')).toEqual(['driveLayout', 'driveIndex', 'drivePage'])
    expect(selectRoutePreloads('/drive/')).toEqual(['driveLayout', 'driveIndex', 'drivePage'])
    expect(selectRoutePreloads('/drive/spaces/3')).toEqual(['driveLayout', 'drivePage'])
    expect(selectRoutePreloads('/drive/spaces/3/')).toEqual(['driveLayout', 'drivePage'])
    for (const path of ['/drive/shared', '/drive/starred', '/drive/recent', '/drive/attachments', '/drive/m365/drives/a']) {
      expect(selectRoutePreloads(path)).toEqual(['driveLayout'])
    }
  })
  it('채널·DM 대화 주소는 레이아웃과 그 화면 청크를 받는다(WP-3213)', () => {
    expect(selectRoutePreloads('/chat/channels/1')).toEqual(['chatLayout', 'chatChannel'])
    expect(selectRoutePreloads('/chat/channels/12/')).toEqual(['chatLayout', 'chatChannel'])
    expect(selectRoutePreloads('/chat/dms/7')).toEqual(['chatLayout', 'chatDm'])
    expect(selectRoutePreloads('/chat/dms/7/')).toEqual(['chatLayout', 'chatDm'])
    // 셀프 DM 리다이렉트·숫자가 아니거나 0인 id·하위 경로·다른 채팅 화면은 레이아웃만
    expect(selectRoutePreloads('/chat/dms/self')).toEqual(['chatLayout'])
    expect(selectRoutePreloads('/chat/channels/0')).toEqual(['chatLayout'])
    expect(selectRoutePreloads('/chat/channels/abc')).toEqual(['chatLayout'])
    expect(selectRoutePreloads('/chat/channels/5/x')).toEqual(['chatLayout'])
    expect(selectRoutePreloads('/chat/dms/0')).toEqual(['chatLayout'])
    expect(selectRoutePreloads('/chat/dms/7/x')).toEqual(['chatLayout'])
    expect(selectRoutePreloads('/chat/new')).toEqual(['chatLayout'])
  })
  it('캘린더 주소는 캘린더 레이아웃과 페이지 청크를 받는다(WP-3215)', () => {
    expect(selectRoutePreloads('/calendar')).toEqual(['calendarLayout', 'calendarPage'])
    expect(selectRoutePreloads('/calendar/')).toEqual(['calendarLayout', 'calendarPage'])
    expect(selectRoutePreloads('/calendar-x')).toEqual([])
    // 캘린더 하위 라우트는 없다 — 깊은 주소는 NotFound 라 청크를 받지 않는다
    expect(selectRoutePreloads('/calendar/week')).toEqual([])
  })
  it('연락처 루트만 레이아웃과 목록 청크를 받는다(WP-3217)', () => {
    expect(selectRoutePreloads('/contacts')).toEqual(['contactsLayout', 'contactsPage'])
    expect(selectRoutePreloads('/contacts/')).toEqual(['contactsLayout', 'contactsPage'])
    expect(selectRoutePreloads('/contacts/5')).toEqual([])
    expect(selectRoutePreloads('/contactsx')).toEqual([])
  })
  it('모듈 이름 경계에서만 일치한다', () => {
    expect(selectRoutePreloads('/chatroom')).toEqual([])
    expect(selectRoutePreloads('/drive-x')).toEqual([])
  })
  it('일치가 없으면 빈 배열', () => {
    expect(selectRoutePreloads('/nope')).toEqual([])
    expect(selectRoutePreloads('')).toEqual([])
  })
})

describe('startRoutePreloads', () => {
  const onUnhandled = vi.fn()
  afterEach(() => {
    window.removeEventListener('unhandledrejection', onUnhandled)
    onUnhandled.mockClear()
  })

  it('고른 로더만 부르고 실패는 삼킨다', async () => {
    window.addEventListener('unhandledrejection', onUnhandled)
    const mailLayout = vi.fn().mockResolvedValue(1)
    // 거부 약속의 catch 호출 여부를 직접 본다 — 환경이 unhandled 거부를 이벤트로 알려주지 않아도 .catch 제거를 잡는다
    const rejected = Promise.reject(new Error('x'))
    const catchSpy = vi.spyOn(rejected, 'catch')
    const mailInbox = vi.fn().mockReturnValue(rejected)
    const home = vi.fn()
    startRoutePreloads('/mail', partial({ mailLayout, mailInbox, home }))
    // 거부는 마이크로태스크 뒤에 unhandledrejection 으로 번지므로 매크로태스크까지 기다린다
    await new Promise((r) => setTimeout(r, 0))
    expect(mailLayout).toHaveBeenCalledTimes(1)
    expect(mailInbox).toHaveBeenCalledTimes(1)
    expect(home).not.toHaveBeenCalled()
    expect(catchSpy).toHaveBeenCalledTimes(1)
    expect(onUnhandled).not.toHaveBeenCalled()
  })
})

describe('startInitialRoutePreloads', () => {
  it('같은 문서에서 여러 번 불러도 처음 한 번만 미리 받는다(App 다시 마운트)', async () => {
    // 모듈 안의 「이미 시작함」 표시를 새로 시작하려고 모듈을 다시 불러온다
    vi.resetModules()
    const { startInitialRoutePreloads } = await import('./routePreloads')
    const mailLayout = vi.fn().mockResolvedValue(1)
    const mailInbox = vi.fn().mockResolvedValue(1)
    const loaders = partial({ mailLayout, mailInbox })
    startInitialRoutePreloads('/mail', loaders)
    startInitialRoutePreloads('/mail', loaders)
    startInitialRoutePreloads('/mail/3', loaders)
    expect(mailLayout).toHaveBeenCalledTimes(1)
    expect(mailInbox).toHaveBeenCalledTimes(1)
  })
})

describe('startInitialRoutePreloadsIfSignedIn (WP-2087)', () => {
  // 모듈의 「이미 시작함」 표시를 케이스마다 새로 쓰려고 모듈을 다시 불러온다
  async function load() {
    vi.resetModules()
    return (await import('./routePreloads')).startInitialRoutePreloadsIfSignedIn
  }

  it('콜백 시점에 세션 힌트가 사라졌으면 미리 받지 않는다(refresh 거절)', async () => {
    const start = await load()
    const mailLayout = vi.fn().mockResolvedValue(1)
    start(partial({ mailLayout }), () => false, '/mail')
    expect(mailLayout).not.toHaveBeenCalled()
  })

  it('공개 화면(로그인 등)이면 미리 받지 않고, 이후 앱 주소에서는 받을 수 있다', async () => {
    const start = await load()
    const mailLayout = vi.fn().mockResolvedValue(1)
    const loaders = partial({ mailLayout, mailInbox: vi.fn().mockResolvedValue(1) })
    start(loaders, () => true, '/login')
    expect(mailLayout).not.toHaveBeenCalled()
    start(loaders, () => true, '/mail')
    expect(mailLayout).toHaveBeenCalledTimes(1)
  })
})
