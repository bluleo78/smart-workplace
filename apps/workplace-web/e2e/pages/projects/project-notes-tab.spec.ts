// 프로젝트 「노트」 탭(WP-1481) — 탭 → 노트 트리 → 페이지 본문이 이어서 보이는 배선.
// 탭 보이기·첫 페이지 이동·모바일 목록/상세·백링크 주소 같은 판정은 src/pages/projects/projectNotesTab*.test.tsx 가 지킨다.
import { createProject } from '../../factories/project.factory'
import { expect, test } from '../../fixtures/auth.fixture'
import { changeCollabRole, collabNsOf, controlCollabSocket, typeAtEnd } from '../../fixtures/collab'
import { pushHeldEvents, resourceChangedFrame } from '../../fixtures/gatedEvents'
import { mockWikiPageEditor } from '../../fixtures/wiki-mock'

const KEY = 'WP'
const SPACE_ID = 9
const PAGE_ID = 21

test('프로젝트 노트 탭: 탭을 누르면 트리와 첫 페이지 본문이 탭 안에 보인다', { tag: ['@wiring'] }, async ({ authenticatedPage: page }) => {
  await page.route(`**/api/v1/projects/${KEY}`, (r) => r.fulfill({ json: createProject({ key: KEY, name: '워크플레이스' }) }))
  await page.route(`**/api/v1/wiki/project-spaces/${KEY}`, (r) => r.fulfill({ json: { id: SPACE_ID, name: '워크플레이스', projectKey: KEY } }))
  // 페이지 상세·본문(동기화 서버)·트리를 시드한다 — 트리는 아래에서 두 페이지짜리로 덮는다.
  await mockWikiPageEditor(page, { spaceId: SPACE_ID, pageId: PAGE_ID, title: '첫번째', body: '프로젝트 노트 본문입니다' })
  await page.route(`**/api/v1/wiki/spaces/${SPACE_ID}/pages`, (r) =>
    r.fulfill({
      json: [
        { id: PAGE_ID, parentId: null, title: '첫번째', position: 0, aiLastUsedAt: null },
        { id: 22, parentId: null, title: '두번째', position: 1, aiLastUsedAt: null },
      ],
    }),
  )

  await page.goto(`/projects/${KEY}`)
  await page.getByRole('navigation', { name: '프로젝트 탭' }).getByRole('link', { name: '노트' }).click()

  await expect(page).toHaveURL(new RegExp(`/projects/${KEY}/notes/${PAGE_ID}$`))
  await expect(page.getByTestId('wiki-tree-row-22')).toBeVisible()
  await expect(page.locator('.ProseMirror')).toContainText('프로젝트 노트 본문입니다')
})

// 일반 노트의 못 보낸 글은 실제 동기화 연결이 끊긴 채 쌓인 것이라 브라우저·동기화 서버가 있어야 재현된다(WP-3477).
test('일반 노트: 못 보낸 글이 있는 채 프로젝트에서 빠져도 글이 남고, 못 보낸 글이 없으면 볼 수 없음 화면이다', { tag: ['@platform'] }, async ({ authenticatedPage: page }) => {
  // 끊겼다 다시 붙어 「권한 없음」 종단에 이르기까지 재연결 간격을 여러 번 기다린다.
  test.slow()
  const socket = await controlCollabSocket(page)
  let lost = false
  await page.route(`**/api/v1/projects/${KEY}`, (r) =>
    lost
      ? r.fulfill({ status: 403, json: { message: '권한 없음' } })
      : r.fulfill({ json: createProject({ key: KEY, name: '워크플레이스' }) }),
  )
  await page.route(`**/api/v1/wiki/project-spaces/${KEY}`, (r) => r.fulfill({ json: { id: SPACE_ID, name: '워크플레이스', projectKey: KEY } }))
  await mockWikiPageEditor(page, { spaceId: SPACE_ID, pageId: PAGE_ID, title: '첫번째', body: '프로젝트 노트 본문입니다' })
  // 서버가 멤버를 뺄 때 보내는 알림 — 이것이 프로젝트 재조회를 일으킨다.
  const membershipChanged = (op: 'created' | 'deleted') =>
    pushHeldEvents(page, resourceChangedFrame({ resource: 'project-member', op, projectKey: KEY }))
  const editor = page.locator('.ProseMirror')
  const unavailable = page.getByRole('heading', { name: '프로젝트를 불러올 수 없습니다' })
  const notice = page.getByTestId('project-access-lost-notice')

  await page.goto(`/projects/${KEY}/notes/${PAGE_ID}`)
  await expect(editor).toContainText('프로젝트 노트 본문입니다')

  // 못 보낸 글이 없으면 지금처럼 화면이 바뀐다.
  lost = true
  await membershipChanged('deleted')
  await expect(unavailable).toBeVisible()
  lost = false
  await membershipChanged('created')
  await expect(editor).toContainText('프로젝트 노트 본문입니다')

  // 연결이 끊긴 채 친 글은 서버로 가지 못한다. 그사이 프로젝트에서 빠진다.
  await socket.drop()
  await typeAtEnd(page, '프로젝트 노트 본문입니다', ' 아직 못 보낸 글')
  await changeCollabRole(collabNsOf(page), PAGE_ID, 'NONE')
  lost = true
  socket.restore()
  await membershipChanged('deleted')
  await expect(notice).toContainText('이 프로젝트를 더 볼 수 없습니다.')
  // 노트 쪽 「권한 없음」 종단이 온 뒤에도 글은 남는다.
  await expect(page.getByTestId('wiki-forbidden-notice')).toBeVisible({ timeout: 60_000 })
  await expect(editor).toContainText('아직 못 보낸 글')
  await expect(unavailable).toHaveCount(0)
  // 남은 글의 마지막 자리라 탭 닫기·새로고침도 막는다(막히면 dispatchEvent 가 false).
  const leaveAllowed = () => page.evaluate(() => window.dispatchEvent(new Event('beforeunload', { cancelable: true })))
  expect(await leaveAllowed()).toBe(false)
  // 다시 멤버가 돼도 닫힌 세션은 이어지지 않아 글이 아직 화면에만 있다.
  lost = false
  await membershipChanged('created')
  await expect(notice).toHaveCount(0)
  await expect(editor).toContainText('아직 못 보낸 글')
  expect(await leaveAllowed()).toBe(false)
})
