// 채널 「파일」 서랍을 여는 E2E 공용 도우미 — 좁은 드라이브 목록(WP-3508)과 도움말·AI 옆 배치(WP-3538) 스펙이 함께 쓴다.
// 드라이브 목록 목은 스펙마다 내용이 달라 여기 두지 않는다 — 호출부가 먼저 깔고 연다.
import { expect, type Page } from '@playwright/test'

import { createChannel } from '../factories/messaging.factory'
import { mockApi } from './api-mock'
import { expectRightEdge } from './help-bundle-mock'
import { settleTopCenter } from '../pages/layout/settle-top-center'

const channel = createChannel({ id: 48, name: '파일서랍', role: 'OWNER', member: true })

/** 채널·메시지·연동 파일 공간(spaceId)을 모킹하고 그 채널 주소를 돌려준다. */
export async function mockFilesChannel(page: Page, spaceId: number) {
  const base = `/api/v1/messaging/channels/${channel.id}`
  await mockApi(page, 'GET', '/api/v1/messaging/channels', [channel])
  await mockApi(page, 'GET', base, channel)
  await mockApi(page, 'GET', `${base}/messages`, { items: [], nextCursor: null, hasMore: false })
  await mockApi(page, 'POST', `${base}/drive-space`, { spaceId, archived: false })
  return `/chat/channels/${channel.id}`
}

/** 창 오른쪽 끝이 닿아야 하는 곳 — 열린 도움말·AI 도킹 칸의 왼쪽 끝, 없으면 화면 오른쪽 끝. */
function dockLeft(page: Page) {
  return page.evaluate(() => {
    const lefts = ['help-panel', 'ai-side-panel', 'right-dock-stacked']
      .map((id) => document.querySelector(`[data-testid="${id}"]`)?.getBoundingClientRect())
      .filter((r) => r != null && r.width > 0)
      .map((r) => r!.left)
    return Math.min(window.innerWidth, ...lefts)
  })
}

/**
 * 채널 헤더의 「파일」로 서랍을 열고, 미끄러져 들어오는 동작이 끝날 때까지 기다린다. 제목 자리가 모자라면 「파일」은 ⋯ 안에 있다(WP-3657).
 * — 좌표는 서랍의 오른쪽 끝이 제자리(화면 끝 또는 도킹 칸 왼쪽 끝)에 닿은 뒤에 재야 한다.
 */
export async function openChannelFiles(page: Page) {
  // 패널을 막 연 뒤에는 접힘이 늦게 바뀐다 — 머리 줄 배치가 멈춘 뒤에 어느 쪽인지 보고 누른다.
  await settleTopCenter(page)
  const header = page.getByTestId('channel-header')
  const files = header.getByTestId('channel-files-button')
  const more = header.getByTestId('mobile-header-more')
  await expect(more.or(files).filter({ visible: true })).toHaveCount(1)
  if (await more.isVisible()) await more.click()
  await files.click()
  const drawer = page.getByTestId('drive-space-drawer')
  await expectRightEdge(drawer, () => dockLeft(page))
  return drawer
}
