// 통합 첨부 뷰어 영상·오디오(WP-281) — 데스크톱(chromium). 드라이브 묶음에서 실제 webm·mp3 를 열어 브라우저 기본 플레이어로 재생한다.
// 실제 미디어 디코드·재생·서명 재생 주소 Range(206) 받기(@platform, WP-1532), 영상 키보드 처리(@input), 플레이어 크기·안내 위치(@layout) — 모두 브라우저가 있어야 판정된다(WP-984).
// 닫을 때 미디어 정리·주소 발급 거절·미지원 판정·자동재생 거부 폴백·전체화면 Esc 가드·재생 불가 영상의 Space 는 src/components/viewer/ViewerBody.playback.test.tsx 로 옮겼다(WP-2433).
// 픽스처: e2e/fixtures/sample-10s.webm(VP8+Opus 160×120 10초)·sample-10s.mp3(10초). 재생 불가 = 쓰레기 바이트 .mov
// (실제 HEVC 는 macOS Chromium 이 하드웨어 디코더로 틀 수 있어 "재생 불가" 를 결정적으로 만들지 못한다).

import type { Locator, Page } from '@playwright/test'

import { audioFile, type DriveStubFile, isPlaybackPath, stubDriveFiles, videoFile } from '../../fixtures/drive-mock'
import { expect, test } from '../../fixtures/auth.fixture'
import { SAMPLE_WEBM } from '../../fixtures/samples'
import { gate } from '../../fixtures/wait'

const SPACE_ID = 1

const BROKEN: DriveStubFile = { id: 89, name: 'broken.mov', mimeType: 'video/quicktime', body: Buffer.from('not a movie at all — garbage bytes') }

/** 목록에서 파일명을 눌러 뷰어를 연다(직접 연 항목 = 자동재생 대상). */
async function openViewer(page: Page, name: string) {
  await page.goto(`/drive/spaces/${SPACE_ID}`)
  await page.getByRole('button', { name, exact: true }).click()
  await expect(page.getByTestId('preview-body')).toBeVisible()
}

/** 미디어 요소의 재생 상태 스냅숏. */
const state = (el: Locator) =>
  el.evaluate((m: HTMLMediaElement) => ({ paused: m.paused, time: m.currentTime, ready: m.readyState, src: m.src }))

/** 메타데이터를 받을 때까지 기다린다(위치 복원·자동재생 판정이 끝난 뒤를 보려고). */
async function waitReady(el: Locator) {
  await expect.poll(async () => (await state(el)).ready).toBeGreaterThanOrEqual(1)
}

/** 일시정지하고 지정 위치로 옮긴 뒤 seeked 를 기다린다. */
async function pauseAt(el: Locator, t: number) {
  await el.evaluate(
    (m: HTMLMediaElement, at) =>
      new Promise<void>((res) => {
        m.pause()
        m.addEventListener('seeked', () => res(), { once: true })
        m.currentTime = at
      }),
    t,
  )
}

test('직접 연 영상은 자동재생되고 확대 툴바가 없다', { tag: '@platform' }, async ({ authenticatedPage: page }) => {
  await stubDriveFiles(page, [videoFile(80, 'clip-a.webm'), videoFile(81, 'clip-b.webm')], { spaceId: SPACE_ID })
  await openViewer(page, 'clip-a.webm')
  const video = page.getByTestId('media-video')
  await expect(video).toHaveAttribute('playsinline', '')
  await expect.poll(async () => (await state(video)).paused).toBe(false)
  await expect.poll(async () => (await state(video)).time).toBeGreaterThan(0)
  // 영상·오디오는 확대 대상이 아니다(스펙 §4.1).
  await expect(page.getByTestId('viewer-zoom-bar')).toHaveCount(0)
})

test('넘기면 일시정지(위치 기억) — 넘겨 온 영상·되돌아온 영상은 자동재생하지 않는다', { tag: '@platform' }, async ({ authenticatedPage: page }) => {
  await stubDriveFiles(page, [videoFile(80, 'clip-a.webm'), videoFile(81, 'clip-b.webm')], { spaceId: SPACE_ID })
  await openViewer(page, 'clip-a.webm')
  const video = page.getByTestId('media-video')
  await expect.poll(async () => (await state(video)).paused).toBe(false)
  // 3초 지점에서 멈춰 둔다(재생 중 위치는 흘러가므로).
  await pauseAt(video, 3)
  await page.getByRole('button', { name: '다음 파일' }).click()
  await expect(page.getByTestId('preview-meta')).toContainText('2 / 2')
  // 넘겨 온 영상 — 자동재생은 마운트 직후 play() 로 걸리므로 메타데이터가 온 시점에 멈춰 있으면 걸리지 않은 것이다.
  await waitReady(video)
  expect(await state(video)).toMatchObject({ paused: true, time: 0 })
  // 뷰어 안 미디어는 하나뿐(이전 영상은 정리됨).
  await expect(page.locator('video, audio')).toHaveCount(1)
  await page.getByRole('button', { name: '이전 파일' }).click()
  await expect(page.getByTestId('preview-meta')).toContainText('1 / 2')
  await waitReady(video)
  // 되돌아온 영상 — 기억한 3초에서 정지 상태.
  await expect.poll(async () => (await state(video)).time).toBeCloseTo(3, 0)
  expect((await state(video)).paused).toBe(true)
})

test('큰 영상은 다 받기를 기다리지 않고 서명 재생 주소로 Range(206) 재생하고, 탐색해도 이어 재생된다', { tag: '@platform' }, async ({ authenticatedPage: page }) => {
  // WP-1532 — 600MB 로 보이는 영상(실제 본문은 10초 webm 78KB). 10MB 확인·받는 중 % 없이 곧바로 재생 주소를 <video src> 에 넣는다.
  // 목 서버는 범위 응답을 16KB 씩만 보내 영상을 여러 번에 나눠 받게 한다. 「다 받기 전에 재생이 시작되는지」는 시간(목 지연)이 아니라 사건으로 본다 —
  // 파일 절반 이후를 가리키는 Range 요청은 재생이 시작될 때까지 붙잡아 두므로, 부하로 재생 시작이 늦어져도 그 구간은 재생 시작 전에 받을 수 없다.
  const total = SAMPLE_WEBM.length
  // 목이 범위 응답을 한 번에 주는 크기 — 목 옵션과 아래 받은 바이트 상한 계산이 같은 값을 쓴다.
  const CHUNK = 16 * 1024
  await stubDriveFiles(
    page,
    [videoFile(80, 'big.webm', { sizeBytes: 600 * 1024 * 1024, rangeChunkBytes: CHUNK })],
    { spaceId: SPACE_ID },
  )
  // 뒤쪽 범위 붙잡기 — 나중에 건 route 가 먼저 받으므로 stubDriveFiles 의 목보다 앞서 본다. 붙잡을 요청이 아니면 fallback 으로 목에 넘긴다.
  const HOLD_FROM = Math.floor(total / 2)
  // 꼬리(1KB) 는 붙잡지 않는다 — 브라우저가 재생 전에 파일 끝의 Cues 를 따로 받으려 할 때 재생 시작이 막히는 교착을 피한다.
  // 픽스처 의존: sample-10s.webm 은 Cues 가 파일 끝에서 약 186바이트 앞(마지막 1KB 안)에 있어 이 값으로 덮인다. 픽스처를 다시 인코딩하거나 바꾸면 다시 확인한다.
  const TAIL_BYTES = 1024
  // 재생 시작을 확인할 때까지 뒤쪽 범위 요청을 붙잡는 게이트(공용 gate).
  const { p: released, release } = gate()
  // 붙잡은 요청의 시작 바이트 — 단언 실패 때 붙잡기가 일했는지 보려는 진단용.
  const held: number[] = []
  await page.route(
    (u) => isPlaybackPath(u.pathname, 80),
    async (route) => {
      // 목(fulfillRange)과 같은 방식으로 실제 시작 바이트를 구한다 — 접미 범위 bytes=-n 은 total-n 부터 준다.
      const m = /^bytes=(\d*)-(\d*)$/.exec((route.request().headers()['range'] ?? '').trim())
      const start = !m ? 0 : m[1] === '' ? Math.max(0, total - Number(m[2])) : Number(m[1])
      if (start >= HOLD_FROM && start < total - TAIL_BYTES) {
        held.push(start)
        await released
      }
      // 페이지가 닫혀 요청이 이미 끊긴 경우의 fallback 실패는 무시한다.
      await route.fallback().catch(() => {})
    },
  )
  try {
    const ranges: (string | undefined)[] = []
    const served: [number, number][] = []
    const statuses: number[] = []
    const contentCalls: string[] = []
    const issued: string[] = []
    page.on('request', (r) => {
      const u = new URL(r.url())
      if (isPlaybackPath(u.pathname, 80)) ranges.push(r.headers()['range'])
      if (u.pathname === '/api/v1/drive/files/80/content') contentCalls.push(r.url())
      if (u.pathname === '/api/v1/drive/files/80/playback-url') issued.push(r.method())
    })
    page.on('response', (r) => {
      if (!isPlaybackPath(new URL(r.url()).pathname, 80)) return
      statuses.push(r.status())
      const m = /bytes (\d+)-(\d+)\//.exec(r.headers()['content-range'] ?? '')
      if (m) served.push([Number(m[1]), Number(m[2])])
    })
    const coveredBytes = () => {
      const hit = new Set<number>()
      for (const [a, b] of served) for (let i = a; i <= b; i++) hit.add(i)
      return hit.size
    }
    await openViewer(page, 'big.webm')
    const video = page.getByTestId('media-video')
    await expect
      .poll(async () => (await state(video)).time, {
        message: '재생이 시작되지 않았다 — 붙잡은 범위가 브라우저가 재생 전에 필요로 하는 구간일 수 있다(픽스처에 맞춰 HOLD_FROM·TAIL_BYTES 를 확인).',
      })
      .toBeGreaterThan(0)
    // 재생이 시작된 순간 아직 전부 받지 않았다(재생이 다 받기를 기다리지 않는다). blob 경로 회귀는 아래 src 경로·contentCalls 0건 단언이 따로 잡는다.
    // 풀기 전에는 HOLD_FROM 미만에서 시작한 요청이 HOLD_FROM 을 넘어 최대 CHUNK 바이트까지만 주고, 그 너머는 꼬리(TAIL_BYTES)만 받을 수 있다.
    // 상한 = HOLD_FROM + CHUNK + TAIL_BYTES — HOLD_FROM 이 전체의 절반이고 CHUNK + TAIL_BYTES 가 이 픽스처의 절반보다 한참 작아 전체보다 낮다. 붙잡기가 조용히 풀려도 실패하고, 재생이 얼마나 늦게 시작됐든 결정적이다.
    expect(coveredBytes(), `held=${held}`).toBeLessThanOrEqual(HOLD_FROM + CHUNK + TAIL_BYTES)
    // 이제 붙잡은 요청을 풀어 나머지 단언(탐색 이어 재생 포함)이 뒤쪽 범위를 받게 한다.
    release()
    expect(isPlaybackPath(new URL((await state(video)).src).pathname, 80)).toBe(true)
    await expect(page.getByTestId('preview-size-confirm')).toHaveCount(0)
    await expect(page.getByRole('progressbar')).toHaveCount(0)
    // 브라우저가 범위 요청으로 받고 서버(목)가 206 으로 응답했다 — iOS Safari 는 영상에 206 을 요구한다.
    expect(ranges.every((r) => r?.startsWith('bytes='))).toBe(true)
    expect(statuses.length).toBeGreaterThan(1)
    expect(statuses.every((st) => st === 206)).toBe(true)
    // 탐색 — 뒤쪽(8초)으로 옮기면 그 구간을 범위 요청으로 받아 그 위치부터 이어 재생된다(같은 주소, 재발급 없음).
    await pauseAt(video, 8)
    await video.evaluate((m: HTMLMediaElement) => m.play())
    await expect.poll(async () => (await state(video)).time).toBeGreaterThan(8)
    expect(served.some(([a]) => a > total / 2)).toBe(true)
    // 원본 blob 은 받지 않고, 발급(=열람 감사)은 한 번만.
    expect(contentCalls).toHaveLength(0)
    expect(issued).toEqual(['POST'])
  } finally {
    // 실패해도 붙잡힌 요청이 매달리지 않게 한다.
    release()
  }
})

test('재생할 수 없는 영상의 미지원 안내는 본문 가운데에 놓인다', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
  // 미지원 판정·다시 받기(POST 2회)·다운로드·video 제거는 src/components/viewer/ViewerBody.playback.test.tsx 가 지킨다 — 여기서는 좌표만 잰다.
  await stubDriveFiles(page, [BROKEN], { spaceId: SPACE_ID })
  await openViewer(page, 'broken.mov')
  const notice = page.getByTestId('preview-unsupported')
  await expect(notice).toContainText('이 형식은 미리 볼 수 없습니다')
  // 안내는 본문 가운데(미디어 본문은 flex — m-auto 없으면 왼쪽 위에 붙는다).
  const n = (await notice.boundingBox())!
  const b = (await page.getByTestId('preview-body').boundingBox())!
  expect(Math.abs(n.x + n.width / 2 - (b.x + b.width / 2))).toBeLessThan(4)
  expect(n.y).toBeGreaterThan(b.y + 40)
})

test('오디오는 큰 아이콘·이름·기본 플레이어로 재생된다', { tag: '@platform' }, async ({ authenticatedPage: page }) => {
  await stubDriveFiles(page, [audioFile(82, 'voice.mp3')], { spaceId: SPACE_ID })
  await openViewer(page, 'voice.mp3')
  const view = page.getByTestId('media-audio-view')
  await expect(view).toContainText('voice.mp3')
  const audio = page.getByTestId('media-audio')
  await expect(audio).toHaveAttribute('controls', '')
  await expect(audio).toHaveAttribute('aria-label', 'voice.mp3')
  await expect.poll(async () => (await state(audio)).paused).toBe(false)
  await expect(page.getByTestId('viewer-zoom-bar')).toHaveCount(0)
})

test('영상 요소는 맞춤 상자와 같은 크기(변형 없음) — 기본 컨트롤이 영상 폭 전체에 걸친다', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
  await stubDriveFiles(page, [videoFile(80, 'clip-a.webm')], { spaceId: SPACE_ID })
  await openViewer(page, 'clip-a.webm')
  const video = page.getByTestId('media-video')
  await expect(video).toBeVisible()
  const m = await video.evaluate((v: HTMLVideoElement) => {
    const p = v.parentElement!
    const cs = getComputedStyle(p)
    const cw = p.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight)
    const ch = p.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom)
    const scale = Math.min(cw / v.videoWidth, ch / v.videoHeight)
    const r = v.getBoundingClientRect()
    return { w: r.width, h: r.height, ew: Math.floor(v.videoWidth * scale), eh: Math.floor(v.videoHeight * scale), tr: getComputedStyle(v).transform }
  })
  expect(m.tr).toBe('none')
  expect(Math.abs(m.w - m.ew)).toBeLessThanOrEqual(1)
  expect(Math.abs(m.h - m.eh)).toBeLessThanOrEqual(1)
})

test.describe('키보드(스펙 §5.3 #6·#7)', { tag: '@input' }, () => {
  test('←/→ 는 영상 포커스면 5초 탐색(한 번만), 그 밖이면 파일 넘김', async ({ authenticatedPage: page }) => {
    await stubDriveFiles(page, [videoFile(80, 'clip-a.webm'), videoFile(81, 'clip-b.webm')], { spaceId: SPACE_ID })
    await openViewer(page, 'clip-a.webm')
    const video = page.getByTestId('media-video')
    await waitReady(video)
    await pauseAt(video, 1)
    await video.focus()
    await page.keyboard.press('ArrowRight')
    // 네이티브 키 처리와 겹쳤다면 11초(끝)로 갔을 것 — 정확히 한 번 5초.
    await expect.poll(async () => (await state(video)).time).toBeCloseTo(6, 0)
    await page.keyboard.press('ArrowLeft')
    await expect.poll(async () => (await state(video)).time).toBeCloseTo(1, 0)
    await expect(page.getByTestId('preview-meta')).toContainText('1 / 2')
    // 포커스를 뷰어 본체로 — ←/→ 는 파일 넘김.
    await page.getByTestId('attachment-viewer').focus()
    await page.keyboard.press('ArrowRight')
    await expect(page.getByTestId('preview-meta')).toContainText('2 / 2')
  })

  test('Space 는 재생/정지 — 버튼에 포커스가 있으면 그 버튼을 누른다', async ({ authenticatedPage: page }) => {
    await stubDriveFiles(page, [videoFile(80, 'clip-a.webm'), videoFile(81, 'clip-b.webm')], { spaceId: SPACE_ID })
    await openViewer(page, 'clip-a.webm')
    const video = page.getByTestId('media-video')
    await expect.poll(async () => (await state(video)).paused).toBe(false)
    await page.getByTestId('attachment-viewer').focus()
    await page.keyboard.press(' ')
    await expect.poll(async () => (await state(video)).paused).toBe(true)
    await page.keyboard.press(' ')
    await expect.poll(async () => (await state(video)).paused).toBe(false)
    // 영상 자체에 포커스(클릭으로 들어간 흔한 경로) — 네이티브 Space 처리와 겹치면 두 번 뒤집혀 그대로 재생 중일 것.
    await video.focus()
    await page.keyboard.press(' ')
    await expect.poll(async () => (await state(video)).paused).toBe(true)
    // 다음 파일 버튼 위 Space = 버튼 활성화(넘김), 재생 전환이 아니다.
    await page.getByRole('button', { name: '다음 파일' }).focus()
    await page.keyboard.press(' ')
    await expect(page.getByTestId('preview-meta')).toContainText('2 / 2')
  })
})
