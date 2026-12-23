// 노트 회의 녹음(WP-3234) E2E — 근거 시각을 눌렀을 때 실제 소리가 그 자리에서 나는지(@platform), 좁은 화면의 녹음 줄 배치(@layout).
// 칩 그리기·openAt 의 갈래·근거 주소는 vitest(wikiRecordingChips·WikiRecordingSection·WikiRecordingOpenPage)가 지킨다.
import type { Page } from '@playwright/test'

import type { Recording } from '../../../src/types/wikiRecording'
import { wikiMinutes, wikiPageDetail, wikiPageSummary, wikiRecording, wikiSpace } from '../../factories/wiki.factory'
import { mockApi } from '../../fixtures/api-mock'
import { expect, test } from '../../fixtures/auth.fixture'
import { fulfillRange } from '../../fixtures/drive-mock'
import { SAMPLE_MP3 } from '../../fixtures/samples'
import { mockWikiPageEditor, openWikiEditor } from '../../fixtures/wiki-mock'

const SPACE_ID = 1
const PAGE_ID = 320
const PLAY_PATH = '/api/v1/public/wiki/recordings/play/token1'
const BODY = '배포일을 정했다 [▶ 00:02](/wiki/recordings/7?t=2)'

/** 준비된 녹음 한 건 — 길이는 실제 소리(10초)에 맞춘다. */
const recording = (over: Partial<Recording> = {}): Recording =>
  wikiRecording({ startedAt: '2026-12-22T05:00:00Z', durationMs: 10000, utteranceCount: 1, ...over })

/** 노트 하나(본문에 근거 링크)와 녹음·전문·재생 주소를 모킹하고 연다. 소리는 봉인 주소에서 Range 로 내준다(탐색에 필요하다). */
async function openNote(page: Page, items: Recording[]) {
  await mockApi(page, 'GET', '/api/v1/wiki/spaces', [wikiSpace({ id: SPACE_ID, type: 'TEAM', name: '팀 위키', role: 'OWNER' })])
  await mockApi(page, 'GET', `/api/v1/wiki/spaces/${SPACE_ID}/pages`, [wikiPageSummary({ id: PAGE_ID, title: '주간 회의' })])
  await mockApi(page, 'GET', `/api/v1/wiki/spaces/${SPACE_ID}/members`, [])
  await mockApi(page, 'GET', `/api/v1/wiki/pages/${PAGE_ID}`, wikiPageDetail({ id: PAGE_ID, spaceId: SPACE_ID, title: '주간 회의', body: BODY }))
  await mockApi(page, 'GET', `/api/v1/wiki/pages/${PAGE_ID}/summary`, {
    summary: null,
    status: 'TOO_SHORT',
    summaryVersion: null,
    pageVersion: 1,
    summarizedAt: null,
  })
  await mockApi(page, 'GET', `/api/v1/wiki/pages/${PAGE_ID}/recordings`, { usable: true, items })
  await mockApi(page, 'GET', `/api/v1/wiki/pages/${PAGE_ID}/minutes`, wikiMinutes({ skippedRecordings: items.filter((r) => r.status !== 'READY').length }))
  await mockApi(page, 'GET', '/api/v1/wiki/recordings/7/utterances', {
    items: [{ seq: 1, startMs: 6000, endMs: 9000, speakerNo: null, text: '배포는 금요일입니다' }],
    next: null,
  })
  await mockApi(page, 'POST', '/api/v1/wiki/recordings/7/playback-url', { url: PLAY_PATH, expiresAt: '2026-12-23T23:00:00Z' })
  await page.route(
    (u) => u.pathname === PLAY_PATH,
    (route) => fulfillRange(route, SAMPLE_MP3, 'audio/mpeg'),
  )
  await mockWikiPageEditor(page, { spaceId: SPACE_ID, pageId: PAGE_ID, title: '주간 회의', body: BODY })
  await openWikiEditor(page, { spaceId: SPACE_ID, pageId: PAGE_ID })
}

/** 숨은 <audio> 의 지금 재생 위치(초) — 멈춰 있으면 -1. */
const playingAt = (page: Page) => page.locator('audio').evaluate((a: HTMLAudioElement) => (a.paused ? -1 : a.currentTime))

test('시각을 누르면 실제 소리가 그 자리에서 재생된다', { tag: '@platform' }, async ({ authenticatedPage: page }) => {
  await openNote(page, [recording()])

  // 전문 시각(0:06) — 처음부터 틀어서는 4초 안에 닿을 수 없는 자리다.
  await page.getByRole('button', { name: '전문' }).click()
  await page.getByRole('button', { name: '0:06' }).click()
  await expect.poll(() => playingAt(page), { timeout: 4000 }).toBeGreaterThanOrEqual(6)
  const fromTranscript = await playingAt(page)
  await expect.poll(() => playingAt(page)).toBeGreaterThan(fromTranscript)

  // 본문 칩(00:02) — 뒤로 옮겨 가 거기서부터 다시 늘어난다.
  await page.getByTestId('wiki-recording-chip').click()
  await expect.poll(async () => {
    const at = await playingAt(page)
    return at >= 2 && at < 6
  }).toBe(true)
  const fromChip = await playingAt(page)
  await expect.poll(() => playingAt(page)).toBeGreaterThan(fromChip)
})

test('390px 에서 녹음 줄이 두 줄이고 넘치지 않는다', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  // 변환 중인 녹음을 함께 둬 머리에 「제외」 문구까지 있는 가장 긴 모양을 잰다.
  await openNote(page, [recording(), recording({ id: 8, status: 'CONVERTING', utteranceCount: 0, durationMs: null })])

  const section = page.getByTestId('wiki-recordings')
  const row = page.getByTestId('recording-row-7')
  const playBox = (await row.getByRole('button', { name: '재생' }).boundingBox())!
  const barBox = (await row.getByRole('slider', { name: '재생 위치' }).boundingBox())!
  expect(barBox.y).toBeGreaterThanOrEqual(playBox.y + playBox.height)

  for (const box of [section, row]) {
    expect(await box.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
  }
  await expect(section.getByText('변환 중인 녹음 1개 제외')).toBeVisible()
  const sectionBox = (await section.boundingBox())!
  const minutesBox = (await section.getByRole('button', { name: /회의록 작성/ }).boundingBox())!
  expect(minutesBox.x).toBeGreaterThanOrEqual(sectionBox.x)
  expect(minutesBox.x + minutesBox.width).toBeLessThanOrEqual(sectionBox.x + sectionBox.width)
  expect(sectionBox.x + sectionBox.width).toBeLessThanOrEqual(390)
})
