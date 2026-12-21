// /settings/ai-status — AI 현황 개요 배선(@wiring, WP-1824).
// 지표·그래프·표의 값 계산과 모바일 배치는 src/pages/admin/aiStatus/*.test.tsx 가 지킨다.
// 여기선 사이드바 「AI 현황」 → 라우트 → 개요 API → 지표 카드가 이어지는지(@wiring)와
// 분절 단추·화면 탭의 최소 32×32 클릭 타겟을 브라우저로 실측하는지(@layout)를 본다(데스크톱 1024).
import type { Locator } from '@playwright/test'

import { createAiStatusOverview } from '../factories/aiStatus.factory'
import { createPageResponse, mockApi } from '../fixtures/api-mock'
import { expect, test } from '../fixtures/auth.fixture'
import { boxOf } from '../fixtures/layout'

test.use({ viewport: { width: 1024, height: 768 } })

test('사이드바 「AI 현황」 으로 들어가면 개요 API 값이 지표 카드에 그려진다', { tag: '@wiring' }, async ({ adminPage: page }) => {
  // 출발 화면(/settings/users)이 부르는 구성원 목록 — 빈 페이지면 충분하다.
  await mockApi(page, 'GET', '/api/v1/users', createPageResponse([]))
  await mockApi(page, 'GET', '/api/v1/roles', [])
  // 응답은 AiStatusOverview 타입을 적용한 팩토리로 만든다(apps/workplace-web/CLAUDE.md 「모킹 데이터는 타입 적용」)
  await mockApi(page, 'GET', '/api/v1/admin/ai-status/overview', createAiStatusOverview())

  await page.goto('/settings/users')
  await page.getByTestId('settings-sidebar').getByRole('link', { name: 'AI 현황' }).click()

  await expect(page).toHaveURL(/\/settings\/ai-status$/)
  await expect(page.getByRole('heading', { name: 'AI 현황' })).toBeVisible()
  await expect(page.getByTestId('card-runs')).toContainText('12')
  // 동시 처리 카드 — 제목과 「진행 중 / 한도」 값은 개요 API 의 slotUsage 에서 온다
  await expect(page.getByTestId('card-slot-usage')).toContainText('동시 처리')
  await expect(page.getByTestId('card-slot-usage')).toContainText('3 / 8건')
})

// 최소 클릭 타겟 실측(@layout, WP-3124) — 높이 기하는 jsdom 이 못 재는 영역이라 브라우저 박스로 잰다.
// 기간·단위 선택 단추 24px, 화면 탭 트리거 29px 가 최소 32×32 기준에 못 미쳐 찾은 결함이다.
test('기간·단위 선택 단추와 화면 탭이 최소 32×32 이다', { tag: '@layout' }, async ({ adminPage: page }) => {
  await mockApi(page, 'GET', '/api/v1/users', createPageResponse([]))
  await mockApi(page, 'GET', '/api/v1/roles', [])
  await mockApi(page, 'GET', '/api/v1/admin/ai-status/overview', createAiStatusOverview())

  await page.goto('/settings/ai-status')
  await expect(page.getByRole('heading', { name: 'AI 현황' })).toBeVisible()

  /**
   * 묶음 안 단추(또는 탭)들이 전부 최소 32×32 를 넘는지 — 묶음마다 개수가 달라 전수를 잰다.
   * 한 개도 없으면 건너뛰지 않게 개수부터 단언하고, 컨테이너 박스도 돌려줘 바깥 높이(36px) 단언에 쓴다.
   */
  const expectMinTarget = async (group: Locator, name: string, role: 'button' | 'tab') => {
    const box = await boxOf(group)
    const sizes = await Promise.all((await group.getByRole(role).all()).map(boxOf))
    expect(sizes.length, `${name} 개수`).toBeGreaterThan(0)
    const heights = sizes.map((s) => s.height)
    const widths = sizes.map((s) => s.width)
    expect(Math.min(...heights), `${name} 높이(${heights.join(', ')})`).toBeGreaterThanOrEqual(32)
    expect(Math.min(...widths), `${name} 폭(${widths.join(', ')})`).toBeGreaterThanOrEqual(32)
    return box
  }

  // 기간 선택 — 컨테이너(테두리 2px + 안쪽 2px + 단추 32px)는 설정 헤더 액션 단추와 같은 36px 이어야 한다
  const periodGroup = page.getByRole('group', { name: '기간' })
  await expect(periodGroup.getByRole('button')).toHaveCount(4)
  const periodBox = await expectMinTarget(periodGroup, '기간 단추', 'button')
  expect(Math.abs(periodBox.height - 36), `기간 컨테이너 높이 ${periodBox.height}`).toBeLessThanOrEqual(0.5)

  // 단위 선택(처리량 블록) — 차트 준비 단계 틱이 지난 뒤 나타난다
  const unitGroup = page.getByRole('group', { name: '단위' })
  await expect(unitGroup).toBeVisible()
  await expect(unitGroup.getByRole('button')).toHaveCount(2)
  await expectMinTarget(unitGroup, '단위 단추', 'button')

  // 화면 탭 — 바깥 탭 줄(h-9=36px)은 그대로 두고 안쪽만 32px 로 만든다
  const tabList = page.getByRole('tablist', { name: 'AI 현황 화면' })
  await expectMinTarget(tabList, '화면 탭', 'tab')

  // 탭 줄 바깥 높이 36px 불변(계획 글로벌 제약) — 트리거·패딩 변경이 바깥 높이를 건드리지 않는지 가드(WP-3124)
  const tabListBox = await boxOf(tabList)
  expect(Math.abs(tabListBox.height - 36), `탭 줄 높이 ${tabListBox.height}`).toBeLessThanOrEqual(0.5)

  // 활성 탭 밑줄(TabsTrigger 의 after)이 탭 줄 상자 안에 들어온다 — after:bottom-[-3px] 회귀 가드.
  // [-5px] 로 되돌리면 밑줄 하단이 상자 밖(38 > 36)으로 나가 overflow-x-auto TabsList 사용처에서 잘린다(SDD 최종 리뷰 Important).
  const underline = await tabList.evaluate((list) => {
    const trigger = list.querySelector('[role=tab][data-state="active"]') as HTMLElement
    const after = getComputedStyle(trigger, '::after')
    const border = parseFloat(getComputedStyle(trigger).borderBottomWidth)
    return {
      underlineBottomY: trigger.getBoundingClientRect().bottom - border - parseFloat(after.bottom),
      listBottom: list.getBoundingClientRect().bottom,
    }
  })
  expect(underline.underlineBottomY, `밑줄 하단 ${underline.underlineBottomY} vs 탭 줄 하단 ${underline.listBottom}`).toBeLessThanOrEqual(underline.listBottom + 0.5)
})
