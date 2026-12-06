import type { Page } from '@playwright/test'

import { expect, test } from '../../fixtures/auth.fixture'
import { pauseClockAhead } from '../../fixtures/clock'
import { connectCollabPeer, leaveAllCollabPeers, presenceShot, typeAtEnd } from '../../fixtures/collab'
import { expectTheme, textContrast, withTheme } from '../../fixtures/contrast'
import { LAYOUT_BODY as BODY, LAYOUT_PEERS as PEERS, tagsDisjoint } from '../../fixtures/presence'
import { stableBox } from '../../fixtures/wait'
import { mockWikiPageEditor, openWikiEditor } from '../../fixtures/wiki-mock'

// 다수 접속자(8명)·긴 이름·실제 같은 노트로 헤더·팝오버·이름표가 넘치거나 겹치지 않고, 라이트·다크 대비를 지키는지(WP-173 시각 검증).
// PRESENCE_SHOTS 를 주면 스크린샷을 남긴다(presenceShot).

const SPACE_ID = 1
const presence = (p: Page) => p.getByTestId('wiki-presence')

test.afterEach(() => leaveAllCollabPeers())

/** 띄운 페이지의 테마만 바꾼다 — next-themes 가 받는 storage 이벤트로 접속 상태를 유지한 채 전환한다. */
async function switchTheme(page: Page, theme: 'light' | 'dark') {
  await page.evaluate((t) => {
    window.localStorage.setItem('theme', t)
    window.dispatchEvent(new StorageEvent('storage', { key: 'theme', newValue: t }))
  }, theme)
}

// light·dark 를 두 테스트로 나눠 에디터 로드·피어 8명 접속·이름표 쌓기를 두 번 하던 것을 한 테스트로 합친다 — 접속 상태는 그대로 두고 테마만 바꿔 다시 잰다.
// next-themes 는 다른 탭의 storage 이벤트로 테마를 바꾸므로 같은 이벤트를 보내 전환한다. 시계는 멈춘 채 runFor 로만 흘려 이름표 3초 창이 지나지 않는다.
test('8명·긴 이름 — 헤더·팝오버·이름표가 넘치거나 겹치지 않고 라이트·다크 대비를 지킨다', { tag: '@layout' }, async ({
  authenticatedPage: a,
  newAuthedPage,
  collabNs,
}) => {
  await withTheme(a, 'light')
  await a.setViewportSize({ width: 1024, height: 800 })
  const opts = { spaceId: SPACE_ID, pageId: 90, title: '10월 1주차 스프린트 리뷰 및 다음 사이클 우선순위 논의', body: BODY }
  await mockWikiPageEditor(a, opts)
  const b = await newAuthedPage({ user: { id: 2, name: '김철수철수 (모바일앱개발팀)' } })
  await mockWikiPageEditor(b, { ...opts, seed: false })
  await a.clock.install()
  // a·b 모두 새 문서 첫 로드라 openWikiEditor 로 연다 — 부하 속 첫 로드를 공용 한도로 기다리고 그만큼 테스트 제한을 늘리며,
  // 멈추면 기다린 상세 요청을 밝힌다(WP-1950).
  await openWikiEditor(a, { spaceId: SPACE_ID, pageId: 90 })
  await expectTheme(a, 'light')
  await expect(a.getByTestId('wiki-sync-status')).toHaveAttribute('data-status', 'live')
  // 접속자가 붙기 전에 A 의 시계를 멈춘다 — 이름표가 켜진 채(3초가 지나지 않은 채) 배치·대비를 잰다. 수신 메시지 처리는 타이머와 무관하다.
  await pauseClockAhead(a, 50)
  await openWikiEditor(b, { spaceId: SPACE_ID, pageId: 90 })
  const peers = []
  for (const u of PEERS) peers.push(await connectCollabPeer(collabNs, 90, u))
  // 블록 3 = 마지막 일반 문단(0 제목·1 번호 목록·2 제목) — 가까운 자리에 커서 둘 + ✦ 하나로 이름표 쌓기를 강제한다.
  peers[0].setCursor(3, 6)
  peers[1].setCursor(3, 9)
  peers[2].setAiMarker(3, 7)
  await typeAtEnd(b, '대기 중인 PR 을 매일 아침 점검한다.', ' 확인')
  await expect(a.locator('.wiki-presence-cursor')).toHaveCount(3)
  // 멈춘 시계는 requestAnimationFrame 도 멈춘다 — 이름표 배치(scheduleFitTags)가 돌도록 타이머·프레임을 100ms 만큼 흘린다(3초 이름표 창보다 훨씬 짧아 이름표는 켜진 채).
  await a.clock.runFor(100)

  /** 지금 테마의 넘침·겹침·대비를 잰다 — 1024 에서 재고 1440 스크린샷까지 남긴다(폭을 1024 로 되돌리는 것은 호출하는 바깥 코드). */
  const measure = async (theme: 'light' | 'dark') => {
    await expectTheme(a, theme)
    await expect.soft(presence(a).locator('[data-testid^="wiki-presence-avatar-"]')).toHaveCount(3)
    await expect.soft(presence(a).getByTestId('wiki-presence-more')).toHaveText('+5')
    const header = a.getByTestId('wiki-page-header')
    expect.soft(await header.evaluate((el) => el.scrollWidth <= el.clientWidth), `${theme} 헤더 넘침`).toBe(true)
    // 가운데 고정 AI 런처(#830)와 겹치지 않는다.
    const launcher = await stableBox(a.getByTestId('chat-launcher'))
    expect.soft((await stableBox(presence(a))).x, `${theme} 런처와 겹침`).toBeGreaterThanOrEqual(launcher.x + launcher.width)

    const tags = await tagsDisjoint(a)
    expect.soft(tags.count).toBeGreaterThanOrEqual(3)
    expect.soft(tags.disjoint, `${theme} 이름표 겹침`).toBe(true)

    for (const loc of [
      presence(a).locator('[data-slot="avatar-fallback"]').first(),
      presence(a).getByTestId('wiki-presence-more'),
      a.locator('.wiki-presence-cursor[data-label-visible] .wiki-presence-cursor__tag').first(),
      a.locator('.wiki-ai-marker__tag').first(),
    ])
      expect.soft(await textContrast(loc), `${theme} 대비`).toBeGreaterThanOrEqual(4.5)
    await presenceShot(a, `desktop-1024-${theme}`)
    await a.setViewportSize({ width: 1440, height: 900 })
    // 폭이 바뀐 뒤 다시 배치하는 프레임도 흘린다.
    await a.clock.runFor(100)
    await presenceShot(a, `desktop-1440-${theme}`)
  }

  await measure('light')
  await a.setViewportSize({ width: 1024, height: 800 })
  // 같은 접속 상태에서 테마만 다크로 — next-themes 가 받는 storage 이벤트로 바꾸고, 바뀐 뒤 배치 프레임을 흘린다.
  await switchTheme(a, 'dark')
  await expectTheme(a, 'dark')
  await a.clock.runFor(100)
  await measure('dark')

  // 참석자 팝오버 — 라이트·다크 둘 다 연다(테마별 판정, WP-2419 리뷰). 시계를 풀어 실제 시간으로 연 뒤, 테마를 바꿔 한 번 더 연다.
  await a.clock.resume()
  const checkPopover = async (theme: 'light' | 'dark') => {
    await expectTheme(a, theme)
    await presence(a).click()
    const pop = a.getByTestId('wiki-presence-popover')
    await expect(pop.locator('li')).toHaveCount(8)
    const longName = pop.getByTestId('wiki-presence-row-5').getByTestId('wiki-presence-name')
    await expect(longName).toHaveAttribute('title', PEERS[2].name)
    expect(await longName.evaluate((el) => el.scrollWidth > el.clientWidth), `${theme} 긴 이름 말줄임`).toBe(true)
    const pb = await stableBox(pop)
    // 팝오버는 지금 뷰포트 안에 있어야 한다 — measure 가 1440 으로 넓힌 채 열므로 지금 폭과 비교해 폭이 바뀌어도 판정이 어긋나지 않게 한다(WP-2419 리뷰 후속).
    expect(pb.x + pb.width, `${theme} 팝오버가 화면 안`).toBeLessThanOrEqual(a.viewportSize()!.width)
    await presenceShot(a, `popover-${theme}`)
    await a.keyboard.press('Escape')
    await expect(pop).toHaveCount(0)
  }
  await checkPopover('dark')
  await switchTheme(a, 'light')
  await checkPopover('light')
})
