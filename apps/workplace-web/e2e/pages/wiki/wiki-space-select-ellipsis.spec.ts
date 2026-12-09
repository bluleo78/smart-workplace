// 공용 Select 값 칸 말줄임 — 노트 사이드바의 「노트 스페이스」 선택 상자로 판정한다(WP-2575).
// 무엇을: 긴 값은 값 칸 안에서 말줄임표(…)로 잘리고 상자 밖으로 새지 않으며, 짧은 값은 잘리지 않고,
//         자리표시 span 처럼 .truncate 직접 자식이 없는 요소 값도 flex 로 바뀌지 않고 block 을 유지한다(WP-2579).
// 왜: 값 칸의 line-clamp-1 이 flex 와 충돌해 text-overflow 가 먹지 않아 긴 값이 말줄임표 없이 잘렸다.
//     jsdom 은 폭·잘림(scrollWidth/clientWidth)을 못 재므로 브라우저 기하(@layout)로만 판정한다.
import type { Locator, Page } from '@playwright/test'

import { expect, test } from '../../fixtures/auth.fixture'
import { mockNoteInTeamSpace } from '../../fixtures/wiki-mock'
import { measureBox } from '../../fixtures/wait'

test.use({ viewport: { width: 1440, height: 900 } })

const TEAM_SPACE_ID = 7

/**
 * 노트 화면을 열고 사이드바 선택 상자(트리거)와 값 칸을 돌려준다.
 * 스페이스 목록에는 개인 스페이스(1)와 이름이 spaceName 인 팀 스페이스(TEAM_SPACE_ID)가 있다.
 * openSpaceId 는 주소로 여는 스페이스 — 생략하면 그 팀 스페이스, 목록에 없는 값이면 자리표시 문구 상태가 된다.
 */
async function openSidebarSelect(page: Page, spaceName: string, openSpaceId = TEAM_SPACE_ID) {
  await mockNoteInTeamSpace(page, { spaceId: TEAM_SPACE_ID, name: spaceName })
  // 실제로 여는 스페이스의 트리·멤버 조회를 빈 목록으로 막는다 — 공유 모킹은 개인 스페이스 것만 깔아 스텁 없는 호출이 새 나가지 않게.
  const stubbed = [`/api/v1/wiki/spaces/${openSpaceId}/pages`, `/api/v1/wiki/spaces/${openSpaceId}/members`]
  await page.route(
    (u) => stubbed.includes(u.pathname),
    (r) => (r.request().method() === 'GET' ? r.fulfill({ status: 200, contentType: 'application/json', body: '[]' }) : r.fallback()),
  )
  await page.goto(`/wiki/spaces/${openSpaceId}`)
  const trigger = page.getByRole('combobox', { name: '노트 스페이스' })
  await expect(trigger).toBeVisible()
  const value = trigger.locator('[data-slot=select-value]')
  return { trigger, value }
}

/** 값 칸이 잘렸는지·칸 안에 드는지 재는 값 — 레이아웃이 자리 잡을 때까지 expect.poll 이 다시 잰다. */
async function metrics(value: Locator) {
  return value.evaluate((el) => {
    const cs = getComputedStyle(el)
    return { textOverflow: cs.textOverflow, display: cs.display, scrollWidth: el.scrollWidth, clientWidth: el.clientWidth }
  })
}

test.describe('공용 Select 값 칸 말줄임 (WP-2575)', () => {
  test('긴 스페이스 이름은 말줄임표로 잘리고 칸 안에 든다', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
    const { trigger, value } = await openSidebarSelect(page, '아주아주긴스페이스이름-' + '반복'.repeat(20))

    await expect.poll(async () => (await metrics(value)).textOverflow).toBe('ellipsis')
    const m = await metrics(value)
    // 이름이 값 칸보다 길어 실제로 잘렸다(말줄임표가 보이는 상태).
    expect(m.scrollWidth).toBeGreaterThan(m.clientWidth)
    // 값 칸은 block — flex(truncate 가 먹지 않아 …이 안 그려진다)로 회귀하면 잡는다.
    expect(m.display).toBe('block')
    // 값 칸이 오른쪽 화살표(svg) 앞에서 끝난다 — 트리거 오른쪽 끝과 비교하면 칸이 화살표를 덮어도 통과해 실패할 수 없다.
    const [v, arrow] = await Promise.all([measureBox(value), measureBox(trigger.locator(':scope > svg'))])
    expect(v.x + v.width).toBeLessThanOrEqual(arrow.x)
  })

  test('짧은 스페이스 이름은 잘리지 않는다', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
    const { value } = await openSidebarSelect(page, '개발')

    await expect(value).toHaveText('개발')
    await expect.poll(async () => {
      const m = await metrics(value)
      return m.scrollWidth <= m.clientWidth
    }).toBe(true)
  })

  test('자리표시 span 값은 flex 로 바뀌지 않고 block 이다(WP-2579)', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
    // 목록에 없는 스페이스 id → 자리표시 문구를 span 으로 감싸 보인다(data-testid=wiki-space-select-placeholder).
    const { value } = await openSidebarSelect(page, '개발', 9999)

    await expect(value.getByTestId('wiki-space-select-placeholder')).toBeVisible()
    await expect.poll(async () => (await metrics(value)).display).toBe('block')
  })
})
