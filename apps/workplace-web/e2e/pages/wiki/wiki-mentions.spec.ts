// 위키 @ 통합 멘션 E2E — 백엔드 없이 route 모킹.
// (a) '@' 입력 → 통합 검색 API 호출(query param) → 후보 렌더 → 선택 시 칩 삽입,
// (b) 멘션 포함 본문이 동기화 서버 문서(마크다운)에 토큰(<#page:id>·<@id>)으로 저장(입력→저장본, WP-172),
// (c) 토큰 포함 본문 로드 → 에디터에 칩 렌더(라운드트립) + 무편집 저장 시 본문 토큰 동일성.
// 백링크 패널(목록·이동·없으면 숨김)은 src/pages/wiki/wikiPage.test.tsx 가 지킨다(WP-983).
import type {
  IssueResponse,
  IssueSearchResponse,
} from '../../../src/types/issue'
import type { PageResponse } from '../../../src/types/common'
import type { MemberSummary } from '../../../src/types/member'
import type {
  WikiBacklink,
  WikiMentionRef,
  WikiPageDetail,
  WikiPageSummary,
  WikiRole,
  WikiSearchResult,
  WikiSpace,
} from '../../../src/types/wiki'
import { createMember } from '../../factories/auth.factory'
import { wikiSearchResult } from '../../factories/wiki.factory'
import { createPageResponse, mockApi } from '../../fixtures/api-mock'
import { expect, test } from '../../fixtures/auth.fixture'
import { seedCollabFor } from '../../fixtures/collab'
import { trackRequests } from '../../fixtures/requests'
import { computedBgs } from '../../fixtures/selection'
import { expectStays, nextFrame, stableBox } from '../../fixtures/wait'
import { savedMarkdown, wikiEditorOpener } from '../../fixtures/wiki-mock'

const SPACE_ID = 1
const PAGE_ID = 400

function space(role: WikiRole): WikiSpace {
  return {
    id: SPACE_ID,
    type: 'TEAM',
    name: '팀 위키',
    ownerId: 1,
    role,
    createdAt: '2026-06-01T00:00:00Z',
  }
}

function pageDetail(body: string): WikiPageDetail {
  return {
    id: PAGE_ID,
    spaceId: SPACE_ID,
    parentId: null,
    title: '멘션 대상 페이지',
    body,
    version: 1,
    updatedBy: 1,
    updatedAt: '2026-06-01T00:00:00Z',
    aiLastUsedAt: null,
    aiLastAction: null,
  }
}

// 검색 모킹 데이터 — 타입 적용(스펙 변경 시 컴파일 에러).
// 유저 후보는 구성원 디렉터리(/members) 응답 — MemberSummary 형태다(#833).
const USER: MemberSummary = createMember({
  userId: 7,
  username: 'alice',
  email: 'alice@example.com',
  name: '앨리스',
})
const WIKI_PAGE = wikiSearchResult({
  id: 55,
  spaceId: SPACE_ID,
  spaceName: '팀 위키',
  title: '온보딩 가이드',
  snippet: '신규 입사자…',
  updatedAt: '2026-06-01T00:00:00Z',
})
const ISSUE: IssueResponse = {
  id: 99,
  projectKey: 'WP',
  number: 12,
  title: '로그인 버그',
  status: 'TODO',
  statusId: 1,
  statusName: '할 일',
  priority: 'MID',
  dueDate: null,
  startDate: null,
  milestoneId: null,
  reporterId: 1,
  createdAt: '2026-06-01T00:00:00Z',
  updatedAt: '2026-06-01T00:00:00Z',
  labels: [],
  attachmentCount: 0,
  type: null,
  assignees: [],
  parent: null,
  childCount: 0,
  childDoneCount: 0,
  blockedBy: [],
  blocks: [],
  blocked: false,
  customFields: [],
}

const open = wikiEditorOpener(SPACE_ID, PAGE_ID)

// 공통 모킹: 스페이스 + 트리 + 멤버 빈 스텁 + 페이지 GET/PUT(제목 저장). 본문 저장 결과는 동기화 서버에서 읽는다.
async function setupWikiMocks(
  page: import('@playwright/test').Page,
  opts: {
    role: WikiRole
    body: string
    mentions?: WikiMentionRef[]
    backlinks?: WikiBacklink[]
  },
) {
  // 에디터 본문·역할은 동기화 서버 문서에서 온다(WP-172) — 모킹한 상세 본문·스페이스 역할과 같게 시드한다.
  await seedCollabFor(page, PAGE_ID, opts.body, opts.role)
  await page.route(
    (url) => url.pathname === '/api/v1/wiki/spaces',
    (route) =>
      route.request().method() === 'GET'
        ? route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify([space(opts.role)]),
          })
        : route.fallback(),
  )

  await page.route(
    (url) => url.pathname === `/api/v1/wiki/spaces/${SPACE_ID}/pages`,
    (route) =>
      route.request().method() === 'GET'
        ? route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify([
              { id: PAGE_ID, parentId: null, title: '멘션 대상 페이지', position: 0 } as WikiPageSummary,
            ]),
          })
        : route.fallback(),
  )

  await page.route(
    (url) => url.pathname === `/api/v1/wiki/spaces/${SPACE_ID}/members`,
    (route) =>
      route.request().method() === 'GET'
        ? route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) })
        : route.fallback(),
  )

  // mentions 해소(칩 라벨) — 기본 빈 배열.
  await page.route(
    (url) => url.pathname === `/api/v1/wiki/pages/${PAGE_ID}/mentions`,
    (route) =>
      route.request().method() === 'GET'
        ? route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify(opts.mentions ?? []),
          })
        : route.fallback(),
  )

  // backlinks 해소(백링크 패널) — 기본 빈 배열.
  await page.route(
    (url) => url.pathname === `/api/v1/wiki/pages/${PAGE_ID}/backlinks`,
    (route) =>
      route.request().method() === 'GET'
        ? route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({ items: opts.backlinks ?? [] }),
          })
        : route.fallback(),
  )

  let version = 1
  await page.route(
    (url) => url.pathname === `/api/v1/wiki/pages/${PAGE_ID}`,
    (route) => {
      const method = route.request().method()
      if (method === 'GET') {
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify(pageDetail(opts.body)),
        })
      }
      if (method === 'PUT') {
        version += 1
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ ...pageDetail(opts.body), version }),
        })
      }
      return route.fallback()
    },
  )
}

// 통합 검색 3종(유저/위키/이슈) 모킹. 검색별 요청 tracker 를 돌려준다(query param 확인용).
async function setupSearchMocks(page: import('@playwright/test').Page) {
  const issueSearch = (url: URL) => url.pathname === '/api/v1/me/issues' && url.searchParams.has('q')
  const search = {
    users: trackRequests(page, 'ANY', '/api/v1/members'),
    wiki: trackRequests(page, 'ANY', '/api/v1/wiki/search'),
    issues: trackRequests(page, 'ANY', issueSearch),
  }
  // 유저 검색 — 구성원 디렉터리 GET /api/v1/members?search= (#833)
  await page.route(
    (url) => url.pathname === '/api/v1/members',
    (route) => {
      const body: PageResponse<MemberSummary> = {
        content: [USER],
        page: 0,
        size: 5,
        totalElements: 1,
        totalPages: 1,
      }
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) })
    },
  )
  // 위키 페이지 검색 — GET /api/v1/wiki/search?q=&spaceId=
  await page.route(
    (url) => url.pathname === '/api/v1/wiki/search',
    (route) => {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify([WIKI_PAGE] satisfies WikiSearchResult[]),
      })
    },
  )
  // 이슈 횡단 검색 — GET /api/v1/me/issues?q=  (fixture 의 기본 빈 스텁보다 우선)
  await page.route(
    issueSearch,
    (route) => {
      const body: IssueSearchResponse = { items: [ISSUE], nextCursor: null, hasMore: false }
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) })
    },
  )
  return search
}

test('위키 @ 멘션 — 통합 검색 호출 → 후보 렌더 → 페이지 선택 시 칩 삽입 + 저장 토큰', {
  tag: ['@input', '@smoke'],
}, async ({ authenticatedPage: page }) => {
  await setupWikiMocks(page, { role: 'EDITOR', body: '' })
  const search = await setupSearchMocks(page)

  await open(page)

  // (a) '@온보' 입력 → 통합 검색 트리거.
  await page.locator('.ProseMirror').click()
  await page.keyboard.type('@온보')

  // 검색 API 가 query param '온보' 로 호출됐는지(필터→query param 검증).
  await expect.poll(() => search.wiki.lastUrl()?.searchParams.get('q')).toBe('온보')
  await expect.poll(() => search.users.lastUrl()?.searchParams.get('search')).toBe('온보')
  await expect.poll(() => search.issues.lastUrl()?.searchParams.get('q')).toBe('온보')

  // 후보 팝업 + 세 타입 행 렌더.
  await expect(page.getByTestId('wiki-mention-popover')).toBeVisible()
  await expect(page.getByTestId(`wiki-mention-option-PAGE-${WIKI_PAGE.id}`)).toBeVisible()
  await expect(page.getByTestId(`wiki-mention-option-USER-${USER.userId}`)).toBeVisible()
  await expect(page.getByTestId(`wiki-mention-option-ISSUE-${ISSUE.id}`)).toBeVisible()

  // 페이지 후보 선택 → 칩(라벨) 삽입. PAGE 는 멘션이 아닌 참조 링크라 "@" 프리픽스 없음.
  // 누르는 순간(mousedown) 포커스가 에디터에 그대로 있어야 한다(WP-302) — 예전엔 포커스가 후보 버튼으로 갔다가
  // 삽입 명령의 focus() 로 다음 프레임에 돌아와, 그 틈에 친 키(' '·'@')가 에디터 밖으로 샜다(preview 에서 재현).
  // mousedown 의 기본 동작(포커스 이동)은 동기로 일어나므로 즉시 확인한다.
  await page.getByTestId(`wiki-mention-option-PAGE-${WIKI_PAGE.id}`).hover()
  await page.mouse.down()
  expect(await page.evaluate(() => !!document.activeElement?.closest('.ProseMirror'))).toBe(true)
  await page.mouse.up()
  // (c) 기다림 없이 곧바로 이어 친다 — 키 입력이 새지 않으면 두 번째 멘션 팝업이 뜬다.
  await page.keyboard.type(' @온보')
  await expect(page.locator('.ProseMirror span[data-mtype="PAGE"]')).toHaveText(WIKI_PAGE.title)
  await expect(page.getByTestId('wiki-mention-popover')).toBeVisible()

  // USER 멘션은 채팅 칩과 동일하게 "@" 프리픽스가 붙어야 한다(#703).
  await page.getByTestId(`wiki-mention-option-USER-${USER.userId}`).click()
  await expect(page.locator(`.ProseMirror span[data-mtype="USER"]`)).toHaveText(`@${USER.name}`)

  // (b) 동기화 서버에 저장된 마크다운에 페이지 토큰(<#page:55>)이 들어간다(입력→저장본).
  await expect.poll(() => savedMarkdown(page, PAGE_ID)).toContain(`<#page:${WIKI_PAGE.id}>`)
})

test('위키 @ 멘션 — 토큰 포함 본문 로드 시 칩 렌더 + 무편집 저장 라운드트립(토큰 동일성)', { tag: '@platform' }, async ({
  authenticatedPage: page,
}) => {
  // 본문에 유저·페이지 토큰이 텍스트로 들어있는 페이지. 로드 시 칩으로 치환돼야 한다.
  const BODY = '담당 <@7> 은 <#page:55> 문서를 본다'
  const MENTIONS: WikiMentionRef[] = [
    { type: 'USER', id: 7, label: '앨리스', spaceId: null, projectKey: null, number: null, inaccessible: false },
    { type: 'PAGE', id: 55, label: '온보딩 가이드', spaceId: SPACE_ID, projectKey: null, number: null, inaccessible: false },
  ]
  await setupWikiMocks(page, { role: 'EDITOR', body: BODY, mentions: MENTIONS })
  // 검색 모킹은 불필요하나 누수 방지로 깔아둔다.
  await setupSearchMocks(page)

  await open(page)

  // (c) 두 토큰이 칩(노드)으로 치환되고 라벨이 mentions 해소 결과로 채워진다.
  // USER 는 채팅 칩과 동일하게 "@" 프리픽스, PAGE는 참조 링크라 프리픽스 없음(#703).
  await expect(page.locator('.ProseMirror span[data-mtype="USER"]')).toHaveText('@앨리스')
  await expect(page.locator('.ProseMirror span[data-mtype="PAGE"]')).toHaveText('온보딩 가이드')
  // 토큰 텍스트는 더 이상 raw 로 보이지 않는다.
  await expect(page.locator('.ProseMirror')).not.toContainText('<@7>')
  await expect(page.locator('.ProseMirror')).not.toContainText('<#page:55>')

  // 무편집 상태에서 글자를 하나 더 쳐 저장을 유발 → 본문 토큰이 동일하게 보존돼야 한다(라운드트립).
  await page.locator('.ProseMirror').click()
  await page.keyboard.press('End')
  await page.keyboard.type('!')

  // 토큰뿐 아니라 주변 텍스트·공백까지 보존되는지(직렬화 인접성 회귀)를 함께 검증한다.
  await expect.poll(() => savedMarkdown(page, PAGE_ID)).toBe('담당 <@7> 은 <#page:55> 문서를 본다!')
})

test('위키 @ 멘션 — 검색 결과 없을 때 결과 없음 메시지 표시(피드백)', { tag: '@input' }, async ({
  authenticatedPage: page,
}) => {
  // 모든 검색 API 가 빈 배열/객체를 반환 → 후보 없음 상태를 재현.
  await setupWikiMocks(page, { role: 'EDITOR', body: '' })

  // 검색 API — 빈 결과 반환
  await page.route(
    (url) => url.pathname === '/api/v1/members',
    (route) => {
      const body: PageResponse<MemberSummary> =
        { content: [], page: 0, size: 5, totalElements: 0, totalPages: 0 }
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) })
    },
  )
  await page.route(
    (url) => url.pathname === '/api/v1/wiki/search',
    (route) =>
      route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) }),
  )
  await page.route(
    (url) => url.pathname === '/api/v1/me/issues' && url.searchParams.has('q'),
    (route) => {
      const body: import('../../../src/types/issue').IssueSearchResponse = {
        items: [],
        nextCursor: null,
        hasMore: false,
      }
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) })
    },
  )

  await open(page)

  // 존재하지 않는 이름 입력 → 결과 없음 팝업이 떠야 한다(null 반환으로 사라지면 회귀).
  await page.locator('.ProseMirror').click()
  await page.keyboard.type('@zzzzzzz')

  // 후보 팝업은 없고 "결과 없음" 메시지 div 가 보인다.
  await expect(page.getByTestId('wiki-mention-empty')).toBeVisible()
  await expect(page.getByTestId('wiki-mention-empty')).toHaveText('결과 없음')
  await expect(page.getByTestId('wiki-mention-popover')).toHaveCount(0)
})

test('위키 @ 멘션 — 검색이 모두 실패하면 실패를 알리고, 고쳐 치면 찾으며, Shift+Enter 는 줄을 바꾼다(WP-3412)', { tag: '@input' }, async ({
  authenticatedPage: page,
}) => {
  await setupWikiMocks(page, { role: 'EDITOR', body: '' })
  await setupSearchMocks(page)
  // 세 검색을 500 으로 덮는다(나중에 건 route 가 먼저) — down 을 끄면 위의 성공 모킹으로 넘어간다.
  let down = true
  await page.route(
    (url) =>
      url.pathname === '/api/v1/members' ||
      url.pathname === '/api/v1/wiki/search' ||
      (url.pathname === '/api/v1/me/issues' && url.searchParams.has('q')),
    (route) => (down ? route.fulfill({ status: 500, json: { message: '검색 실패' } }) : route.fallback()),
  )

  await open(page)
  await page.locator('.ProseMirror').click()
  await page.keyboard.type('@앨')
  await expect(page.getByTestId('wiki-mention-failed')).toHaveText('후보를 불러오지 못했습니다')

  down = false
  await page.keyboard.type('리')
  await expect(page.getByTestId(`wiki-mention-option-USER-${USER.userId}`)).toBeVisible()

  await page.keyboard.press('Shift+Enter')
  await expect(page.locator('.ProseMirror br:not(.ProseMirror-trailingBreak)')).toHaveCount(1)
  await expect(page.locator('.ProseMirror span[data-mtype]')).toHaveCount(0)
})

test('위키 @ 멘션 — VIEWER 는 @ 멘션 피커가 노출되지 않는다(역할 게이트)', { tag: '@input' }, async ({
  authenticatedPage: page,
}) => {
  await setupWikiMocks(page, { role: 'VIEWER', body: '' })
  const search = await setupSearchMocks(page)

  await open(page, { readOnly: true })

  // '@' 입력해도 allow 게이트(canEditRef=false)로 팝업이 뜨지 않고, 검색 API 도 호출되지 않는다.
  await page.locator('.ProseMirror').click()
  await page.keyboard.type('@온보')
  await expectStays(page, () => page.getByTestId('wiki-mention-popover').count(), 0)
  expect(search.wiki.count()).toBe(0)
})

// ── S4: 멘션 칩 내비게이션 ──────────────────────────────────────────────────
// 칩 노드 attrs 는 {mtype,id} 뿐이라 라우트의 spaceId/projectKey/number 는
// useWikiMentions 해소 결과(WikiMentionRef)에서 룩업한다(노드 attrs 미추가 결정).

test('위키 멘션 칩 — PAGE 칩 클릭 시 위키 페이지 경로로 이동(해소 spaceId 사용)', { tag: '@platform' }, async ({
  authenticatedPage: page,
}) => {
  // PAGE 토큰 본문 + 해소 결과(spaceId=1). 칩 클릭 시 /wiki/spaces/1/pages/55 로 이동해야 한다.
  const BODY = '<#page:55> 참고'
  const MENTIONS: WikiMentionRef[] = [
    { type: 'PAGE', id: 55, label: '온보딩 가이드', spaceId: SPACE_ID, projectKey: null, number: null, inaccessible: false },
  ]
  await setupWikiMocks(page, { role: 'EDITOR', body: BODY, mentions: MENTIONS })
  await setupSearchMocks(page)

  await open(page)
  await expect(page.locator('.ProseMirror span[data-mtype="PAGE"]')).toHaveText('온보딩 가이드')

  // 칩 클릭 → 라우트 이동(URL 검증).
  await page.locator('.ProseMirror span[data-mtype="PAGE"]').click()
  await page.waitForURL(`**/wiki/spaces/${SPACE_ID}/pages/55`)
  expect(new URL(page.url()).pathname).toBe(`/wiki/spaces/${SPACE_ID}/pages/55`)
})

test('위키 멘션 칩 — ISSUE 칩 클릭 시 이슈 상세 경로로 이동(해소 projectKey/number 사용)', { tag: '@platform' }, async ({
  authenticatedPage: page,
}) => {
  // ISSUE 토큰 본문 + 해소 결과(projectKey=WP, number=12). /projects/WP/issues/12 로 이동.
  const BODY = '<#issue:99> 확인'
  const MENTIONS: WikiMentionRef[] = [
    { type: 'ISSUE', id: 99, label: '로그인 버그', spaceId: null, projectKey: 'WP', number: 12, inaccessible: false },
  ]
  await setupWikiMocks(page, { role: 'EDITOR', body: BODY, mentions: MENTIONS })
  await setupSearchMocks(page)

  await open(page)
  await expect(page.locator('.ProseMirror span[data-mtype="ISSUE"]')).toHaveText('로그인 버그')

  await page.locator('.ProseMirror span[data-mtype="ISSUE"]').click()
  await page.waitForURL('**/projects/WP/issues/12')
  expect(new URL(page.url()).pathname).toBe('/projects/WP/issues/12')
})

// ── S4: 백링크 패널 ─────────────────────────────────────────────────────────

// ── 팝업 max-height 회귀 (#250)·화살표 스크롤 (WP-3294) ─────────────────────
// WikiMentionList 에 max-h-60(240px) 이 적용되어 결과가 많아도 팝업이 뷰포트를 넘지 않는다.
// 스크롤 밖의 후보를 화살표로 고르면 목록이 따라 스크롤된다.

test('위키 @ 멘션 팝업 — 결과 多 경우 max-height(240px) 스크롤이 생기고 화살표로 고른 후보가 늘 보인다', { tag: '@layout' }, async ({
  authenticatedPage: page,
}) => {
  // PER_TYPE=5 제한으로 유저·페이지·이슈 각 5개 = 총 15개 항목 렌더 → 팝업 높이가 240px 초과.
  const MANY_USERS: MemberSummary[] = Array.from({ length: 5 }, (_, i) =>
    createMember({
      userId: 200 + i,
      username: `user${i}`,
      email: `user${i}@example.com`,
      name: `유저 ${i + 1}`,
    }),
  )
  const MANY_PAGES: WikiSearchResult[] = Array.from({ length: 5 }, (_, i) =>
    wikiSearchResult({
      id: 100 + i,
      spaceId: SPACE_ID,
      spaceName: '팀 위키',
      title: `문서 ${i + 1}`,
      snippet: '내용',
      updatedAt: '2026-06-01T00:00:00Z',
    }),
  )
  const MANY_ISSUES: IssueResponse[] = Array.from({ length: 5 }, (_, i) => ({
    id: 300 + i,
    projectKey: 'WP',
    number: 100 + i,
    title: `이슈 ${i + 1}`,
    status: 'TODO' as const,
    statusId: 1,
    statusName: '할 일',
    priority: 'MID' as const,
    dueDate: null,
    startDate: null,
    milestoneId: null,
    reporterId: 1,
    createdAt: '2026-06-01T00:00:00Z',
    updatedAt: '2026-06-01T00:00:00Z',
    labels: [],
    attachmentCount: 0,
    type: null,
    assignees: [],
    parent: null,
    childCount: 0,
    childDoneCount: 0,
    blockedBy: [],
    blocks: [],
    blocked: false,
    customFields: [],
  }))

  // 검색 응답을 붙들어 「검색 중…」 한 줄로 작게 열린 뒤에 후보가 도착하게 한다.
  let releaseSearch = () => {}
  const searchReleased = new Promise<void>((resolve) => {
    releaseSearch = resolve
  })
  await setupWikiMocks(page, { role: 'EDITOR', body: '' })

  await page.route(
    (url) => url.pathname === '/api/v1/members',
    async (route) => {
      await searchReleased
      const body: PageResponse<MemberSummary> = {
        content: MANY_USERS,
        page: 0,
        size: 5,
        totalElements: 5,
        totalPages: 1,
      }
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) })
    },
  )
  await page.route(
    (url) => url.pathname === '/api/v1/wiki/search',
    (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(MANY_PAGES satisfies WikiSearchResult[]),
      }),
  )
  await page.route(
    (url) => url.pathname === '/api/v1/me/issues' && url.searchParams.has('q'),
    (route) => {
      const body: IssueSearchResponse = {
        items: MANY_ISSUES,
        nextCursor: null,
        hasMore: false,
      }
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) })
    },
  )

  await open(page)

  await page.locator('.ProseMirror').click()
  // 커서를 창 아래쪽에 둔다 — 「검색 중…」으로 작게 열린 팝업이 후보가 도착해 커져도 창 밖으로 나가지 않아야 한다(WP-3294).
  for (let i = 0; i < 18; i++) await page.keyboard.press('Enter')
  await page.keyboard.type('@문')
  await expect(page.getByTestId('wiki-mention-searching')).toBeInViewport({ ratio: 1 })
  releaseSearch()

  const popover = page.getByTestId('wiki-mention-popover')
  await expect(popover).toBeVisible()
  await expect(popover).toBeInViewport({ ratio: 1 })

  // max-height(240px = 15rem)가 적용되어 팝업 높이가 240px 이하여야 한다.
  const height = await popover.evaluate((el) => el.getBoundingClientRect().height)
  expect(height).toBeLessThanOrEqual(240)

  // 넘치는 항목은 스크롤로 접근 가능해야 한다(overflow 존재 = scrollHeight > clientHeight).
  const hasScroll = await popover.evaluate((el) => el.scrollHeight > el.clientHeight)
  expect(hasScroll).toBe(true)

  // 세 종류(유저·페이지·이슈)가 모두 도착한 뒤에 옮긴다 — 후보가 바뀌면 선택이 첫 후보로 돌아간다.
  const options = popover.getByRole('option')
  await expect(options).toHaveCount(15)

  // 고른 후보의 사각형이 목록의 보이는 사각형 안에 있는지(1px 오차).
  const selectedIsVisible = () =>
    popover.evaluate((list) => {
      const option = list.querySelector('[aria-selected="true"]')!.getBoundingClientRect()
      const box = list.getBoundingClientRect()
      return option.top >= box.top - 1 && option.bottom <= box.bottom + 1
    })

  // 마우스를 첫 후보 위에 둔 채 키보드로만 옮긴다 — 목록이 스크롤돼도 선택이 마우스 밑 후보로 튀지 않아야 한다.
  await options.first().hover()
  for (let i = 1; i < 15; i++) {
    await page.keyboard.press('ArrowDown')
    await expect(options.nth(i)).toHaveAttribute('aria-selected', 'true')
    await expect.poll(selectedIsVisible).toBe(true)
  }
  // 마지막에서 한 번 더 누르면 첫 후보로 돌아오고, 그 후보도 보인다.
  await page.keyboard.press('ArrowDown')
  await expect(options.first()).toHaveAttribute('aria-selected', 'true')
  await expect.poll(selectedIsVisible).toBe(true)

  // 휠로 굴리면 고른 후보도 보이는 영역 안으로 따라온다 — 아니면 화면 밖 후보가 Enter 로 들어간다.
  const scrollTop = () => popover.evaluate((el) => el.scrollTop)
  await options.first().hover()
  await page.mouse.wheel(0, 2000)
  await expect(options.first()).toHaveAttribute('aria-selected', 'false')
  await expect(options.last()).toBeInViewport()
  await expect.poll(selectedIsVisible).toBe(true)
  await page.mouse.wheel(0, -2000)
  await expect.poll(scrollTop).toBe(0)
  await expect.poll(selectedIsVisible).toBe(true)

  // 멈춘 마우스는 첫 후보 위에 있고 고른 후보는 그 아래다 — 마우스 밑 후보는 고른 후보와도, 보통 후보와도 다른 배경이다.
  await expect(options.first()).toHaveAttribute('aria-selected', 'false')
  const [selectedBg, plainBg] = await computedBgs(popover.locator('[aria-selected="true"]'), options.nth(1))
  const hoveredBg = async () => (await computedBgs(options.first()))[0]
  await expect.poll(hoveredBg).not.toBe(plainBg)
  expect(await hoveredBg()).not.toBe(selectedBg)

  // 목록만 스크롤되고 화면 전체는 밀리지 않는다 — 팝업은 body 에 붙어 있어 창 밖으로 나가면 문서가 함께 밀린다.
  expect(await page.evaluate(() => document.scrollingElement!.scrollTop)).toBe(0)
})

// ── 팝업 자리 유지·다시 치기 (WP-3314) ──────────────────────────────────────

test('위키 @ 멘션 — 커서가 창 아래쪽일 때 글자를 이어 쳐도 목록이 줄 위에 머문다(WP-3314)', { tag: '@layout' }, async ({
  authenticatedPage: page,
}) => {
  // 검색어마다 구성원 수가 달라 목록 높이가 크게 → 작게 → 크게 바뀐다. 페이지·이슈는 빈 결과.
  const COUNTS: Record<string, number> = { 문: 5, 문서: 1, 문서연: 5 }
  const MEMBERS = Array.from({ length: 5 }, (_, i) =>
    createMember({ userId: 100 + i, username: `m${i}`, email: `m${i}@example.com`, name: `문서연 ${i + 1}` }),
  )
  await setupWikiMocks(page, { role: 'EDITOR', body: Array.from({ length: 8 }, (_, i) => `문단 ${i + 1}`).join('\n\n') })
  await page.route(
    (url) => url.pathname === '/api/v1/members',
    (route) => {
      const content = MEMBERS.slice(0, COUNTS[new URL(route.request().url()).searchParams.get('search') ?? ''] ?? 0)
      return route.fulfill({ json: createPageResponse(content, { size: 5 }) })
    },
  )
  await mockApi(page, 'GET', '/api/v1/wiki/search', [])
  await mockApi(page, 'GET', '/api/v1/me/issues', { items: [], nextCursor: null, hasMore: false } satisfies IssueSearchResponse)

  await open(page)
  const lastLine = page.locator('.ProseMirror > p').last()
  await lastLine.click()
  await page.keyboard.press('End')
  // 커서 줄 하나는 아래에 더 들어가지만 후보 5개짜리 목록은 안 들어가는 높이로 창을 줄인다.
  const { y } = await stableBox(lastLine)
  await page.setViewportSize({ width: 1280, height: Math.round(y + 120) })

  const popover = page.getByTestId('wiki-mention-popover')
  const options = popover.getByRole('option')
  // 목록 아래끝이 입력 중인 줄의 위끝보다 위에 있는지(1px 오차).
  const isAboveLine = () =>
    page.evaluate(() => {
      const list = document.querySelector('[data-testid="wiki-mention-popover"]')!.getBoundingClientRect()
      const line = document.querySelector('.ProseMirror .suggestion')!.getBoundingClientRect()
      return list.bottom <= line.top + 1
    })

  await page.keyboard.type(' @문')
  await expect(options).toHaveCount(5)
  await expect.poll(isAboveLine).toBe(true)

  // 목록이 한 줄로 줄어 아래에도 들어가게 되어도 옮기지 않는다.
  await page.keyboard.type('서')
  await expect(options).toHaveCount(1)
  await nextFrame(page)
  await expectStays(page, isAboveLine, true)

  await page.keyboard.type('연')
  await expect(options).toHaveCount(5)
  await nextFrame(page)
  await expectStays(page, isAboveLine, true)
})

test('위키 @ 멘션 — 같은 말을 닫고 다시 쳐도 후보가 보인다(WP-3314)', { tag: '@input' }, async ({
  authenticatedPage: page,
}) => {
  await setupWikiMocks(page, { role: 'EDITOR', body: '' })
  const search = await setupSearchMocks(page)

  await open(page)
  await page.locator('.ProseMirror').click()
  const popover = page.getByTestId('wiki-mention-popover')
  const searching = page.getByTestId('wiki-mention-searching')

  await page.keyboard.type('@온보')
  await expect.poll(() => search.users.lastUrl()?.searchParams.get('search')).toBe('온보')
  await expect(popover).toBeVisible()
  await expect(searching).toHaveCount(0)
  const requests = search.users.count()

  await page.keyboard.press('Escape')
  await expect(popover).toBeHidden()
  for (let i = 0; i < 3; i++) await page.keyboard.press('Backspace')
  await page.keyboard.type('@온보')

  // 캐시에서 바로 나온 결과도 검색 중·결과 없음에 머물지 않는다.
  await expect(popover).toBeVisible()
  await expect(searching).toHaveCount(0)
  await expect(page.getByTestId('wiki-mention-empty')).toHaveCount(0)
  await expect(popover.getByRole('option').first()).toBeVisible()
  expect(search.users.count()).toBe(requests)
})
