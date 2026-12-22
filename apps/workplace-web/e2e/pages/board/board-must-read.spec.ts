// 필독·읽음 현황의 기하(WP-3167) — 1440 은 현황이 오른쪽 열, 390 은 본문 아래(댓글 앞). 목록·글·쓰기·만들기가 가로로 넘치지 않는다.
import type { Page } from '@playwright/test'

import {
  createBoardComment,
  createBoardDetail,
  createBoardPostDetail,
  createBoardPostRow,
  createPersonRef,
  createPostPage,
  createReadStatus,
} from '../../../src/test/kits/board/factories'
import { kstDateKey } from '../../../src/lib/formatters'
import { mockApi } from '../../fixtures/api-mock'
import { expect, test } from '../../fixtures/auth.fixture'
import { expectBodyNoHorizontalOverflow, expectNoHorizontalOverflow } from '../../fixtures/mobile.fixture'
import { LONG_TITLE, stubBoard } from './board-mocks'

const FEATURES = { mustReadEnabled: true, readStatusEnabled: true, pinEnabled: true }
const LONG_DEPARTMENT = '글로벌 사업 전략 및 디지털 전환 추진 본부 산하 플랫폼 운영팀'
const year = kstDateKey(new Date()).slice(0, 4)

/** 필독·고정 글이 있는 게시판. */
async function stubMustRead(page: Page) {
  await stubBoard(page, { canEdit: true })
  const author = createPersonRef({ name: '김경영' })
  const rows = [
    createBoardPostRow({ title: LONG_TITLE, author, mustRead: true, pinned: true, readCount: 41, targetCount: 58, hasAttachment: true, commentCount: 3 }),
    createBoardPostRow({ id: 102, postNo: 127, title: '사내 보안 점검 — 18시 이후 VPN 접속 제한', author, mustRead: true, pinned: true, readCount: 55, targetCount: 58 }),
    createBoardPostRow({ id: 103, postNo: 126, title: '신규 입사자 소개', author, commentCount: 7 }),
  ]
  await mockApi(page, 'GET', '/api/v1/boards/1', createBoardDetail({ canManage: true, ...FEATURES }))
  await mockApi(page, 'GET', '/api/v1/boards/1/posts', createPostPage(rows))
  await mockApi(page, 'GET', '/api/v1/board-posts/must-read', createPostPage(rows.slice(0, 2)))
  await mockApi(
    page,
    'GET',
    '/api/v1/board-posts/101',
    createBoardPostDetail({
      title: LONG_TITLE,
      author,
      canEdit: true,
      body: '올해 연말 정산은 1월 6일부터 1월 16일까지 진행합니다. 홈택스 간소화 자료를 내려받아 제출해 주세요.',
      mustRead: true,
      pinned: true,
      mustReadUntil: `${year}-12-31`,
      pinnedUntil: `${year}-12-31`,
      canConfirm: true,
      canViewReadStatus: true,
    }),
  )
  await mockApi(page, 'GET', '/api/v1/board-posts/101/comments', [createBoardComment()])
  await mockApi(
    page,
    'GET',
    '/api/v1/board-posts/101/read-status',
    createReadStatus({
      total: 58,
      readCount: 41,
      unread: [
        createPersonRef({ userId: 3, name: '박개발', department: LONG_DEPARTMENT }),
        createPersonRef({ userId: 4, name: '이디자인', department: '디자인팀' }),
        createPersonRef({ userId: 5, name: '최신입', department: null }),
      ],
    }),
  )
}

const SCREENS = [
  { name: 'list', path: '/board/1', ready: (page: Page) => page.getByRole('link', { name: LONG_TITLE }) },
  { name: 'post', path: '/board/posts/101', ready: (page: Page) => page.getByTestId('read-status-count') },
  { name: 'write', path: '/board/1/write', ready: (page: Page) => page.getByRole('checkbox', { name: '필독' }) },
  { name: 'create', path: '/board/new', ready: (page: Page) => page.getByRole('checkbox', { name: '필독 지정' }) },
  { name: 'must-read', path: '/board/must-read', ready: (page: Page) => page.getByRole('link', { name: LONG_TITLE }) },
]

for (const width of [1440, 390]) {
  test.describe(`${width} 폭 필독`, () => {
    test.use({ viewport: { width, height: width === 390 ? 844 : 900 }, ...(width === 390 ? { hasTouch: true, isMobile: true } : {}) })

    test('목록·글·쓰기·만들기·필독 화면이 가로로 넘치지 않는다', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
      await stubMustRead(page)
      for (const screen of SCREENS) {
        await page.goto(screen.path)
        await expect(screen.ready(page)).toBeVisible()
        if (screen.name === 'write') {
          await page.getByRole('checkbox', { name: '필독' }).click()
          await page.getByRole('checkbox', { name: '상단 고정' }).click()
        }
        await expectNoHorizontalOverflow(page)
        await expectBodyNoHorizontalOverflow(page)
        await page.screenshot({ path: `test-results/tc/board/must-read-${screen.name}-${width}.png` })
      }
    })

    test('읽음 현황은 넓으면 본문 오른쪽 열, 좁으면 본문 아래·댓글 앞이다', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
      await stubMustRead(page)
      await page.goto('/board/posts/101')
      await expect(page.getByTestId('read-status-count')).toBeVisible()
      const article = await page.getByRole('article').first().boundingBox()
      const aside = await page.getByTestId('board-post-aside').boundingBox()
      const confirm = await page.getByRole('button', { name: '확인', exact: true }).boundingBox()
      const comment = await page.getByText('확인했습니다', { exact: true }).boundingBox() // 팩토리의 댓글 본문
      if (!article || !aside || !confirm || !comment) throw new Error('영역을 재지 못했습니다')
      if (width === 1440) {
        expect(aside.x).toBeGreaterThanOrEqual(article.x + article.width)
        expect(Math.abs(aside.y - article.y)).toBeLessThan(4)
        // 긴 현황 카드가 본문과 댓글 사이를 벌리지 않는다.
        expect(comment.y - (confirm.y + confirm.height)).toBeLessThan(120)
      } else {
        expect(aside.y).toBeGreaterThanOrEqual(confirm.y + confirm.height)
        expect(comment.y).toBeGreaterThanOrEqual(aside.y + aside.height)
        await page.getByTestId('board-post-aside').scrollIntoViewIfNeeded()
        await page.screenshot({ path: 'test-results/tc/board/must-read-post-status-390.png' })
      }
    })
  })
}
