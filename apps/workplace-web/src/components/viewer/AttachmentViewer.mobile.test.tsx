// 통합 첨부 뷰어 모바일 배치(WP-278) 중 브라우저 없이 판정되는 배선 — E2E(attachment-viewer-mobile.spec)에서 옮겼다(WP-2432).
// 공유 시트 Esc 초점 복귀·요약 시트 초점/inert/저장 불변·탭 → 바 inert 토글·받는 중 → 공유·모바일 터치의 확대 툴바 부재.
// 영상 재생 3초 뒤 바 자동 숨김·재생 못 하는 영상의 무대 규칙은 attachment-viewer-media-mobile.spec 에서 옮겼다(WP-2419).
// 기하(폭·겹침·넘침)·실제 제스처 거리와, inert 를 넘는 Tab 이동(요약 시트가 열린 동안 Tab 이 덮인 액션 바로 새지 않음)은 jsdom 이 못 재므로 E2E 에 남는다.
import { act, createEvent, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { useState } from 'react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import { createFile } from '../../../e2e/factories/drive.factory'
import { solidPng } from '../../../e2e/fixtures/png'
import { renderScreen } from '../../test/renderScreen'
import { mockViewport } from '../../test/viewport'
import { AttachmentViewer } from './AttachmentViewer'
import { driveFileItem } from './viewerItems'

// 모바일 배치 + 터치 — matchMedia 결과가 파일 안에서 캐시되므로 파일 맨 위에서 한 번만 건다.
mockViewport()

const PANEL_KEY = 'attachment-viewer:summary-panel'

/** 드라이브 파일 → 뷰어 항목. */
const md = (id: number, name = `메모${id}.md`) => driveFileItem(createFile({ id, fileId: id + 1000, name, mimeType: 'text/markdown', sizeBytes: 12 }))
const img = (id: number, name = `사진${id}.png`) => driveFileItem(createFile({ id, fileId: id + 1000, name, mimeType: 'image/png', sizeBytes: 100 }))

/** 파일 하나의 콘텐츠·요약·참조된 곳 응답 — 요약은 기본 DONE(✨ 보임). contentGate 를 주면 그게 풀릴 때까지 blob 도착을 붙잡는다. */
function fileHandlers(id: number, body: string | Uint8Array, mime: string, contentGate?: Promise<void>) {
  return [
    http.get(`*/api/v1/drive/files/${id}/content`, async () => {
      if (contentGate) await contentGate
      return new HttpResponse(body, { headers: { 'Content-Type': mime } })
    }),
    http.get(`*/api/v1/drive/files/${id}/summary`, () => HttpResponse.json({ summary: '핵심 요약입니다.', status: 'DONE' })),
    http.get(`*/api/v1/drive/files/${id}/backlinks`, () => HttpResponse.json([])),
  ]
}

/** 호출부(useHistoryParam)처럼 index 를 들고 있는 껍데기 — ‹ › 로 넘기면 index 가 바뀐다. */
function Harness({ items }: { items: ReturnType<typeof md>[] }) {
  const [index, setIndex] = useState(0)
  return <AttachmentViewer items={items} index={index} onIndexChange={setIndex} onClose={() => {}} />
}

/** Web Share 를 흉내 낸다 — jsdom 에는 share·canShare 가 없다. 호출된 파일을 모은다. */
function stubWebShare() {
  const shared: File[] = []
  Object.defineProperty(navigator, 'canShare', { configurable: true, value: (d?: { files?: File[] }) => !!d?.files?.length })
  Object.defineProperty(navigator, 'share', {
    configurable: true,
    value: async (d: { files: File[] }) => {
      shared.push(...d.files)
    },
  })
  return shared
}

beforeEach(() => {
  localStorage.clear()
})
afterEach(() => {
  Reflect.deleteProperty(navigator, 'canShare')
  Reflect.deleteProperty(navigator, 'share')
})

describe('모바일 ⬆︎ 공유 시트', () => {
  test('키보드로 열고 Esc 로 닫으면 초점이 ⬆︎ 단추로 돌아온다(WP-1804)', async () => {
    const { user } = renderScreen(<Harness items={[md(74)]} />, { handlers: fileHandlers(74, '# 제목\n\n본문', 'text/markdown') })
    const share = await screen.findByTestId('mobile-share-button')
    share.focus()
    await user.keyboard('{Enter}')
    expect(await screen.findByTestId('share-sheet')).toBeInTheDocument()
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByTestId('share-sheet')).toBeNull())
    expect(share).toHaveFocus()
  })
})

describe('모바일 Office 편집 칸(WP-3355)', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  test('편집 주소가 있는 항목만 「편집」 칸이 있고, 넘기면 그 칸이 비고 칸 수는 그대로다', async () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null)
    const url = 'https://sp/x?action=edit'
    const { user } = renderScreen(<Harness items={[{ ...md(74), officeEditUrl: url }, md(75)]} />, {
      handlers: [...fileHandlers(74, '본문', 'text/markdown'), ...fileHandlers(75, '본문', 'text/markdown')],
    })
    const slot = await screen.findByTestId('viewer-slot-edit')
    expect(slot).toHaveAccessibleName('Office에서 편집')
    expect(slot).toHaveTextContent('편집')
    await user.click(slot)
    expect(open).toHaveBeenCalledWith(url, '_blank', 'noopener')

    await user.click(screen.getByLabelText('다음 파일'))
    await waitFor(() => expect(screen.queryByTestId('viewer-slot-edit')).toBeNull())
    const slots = [...screen.getByTestId('viewer-action-bar').querySelectorAll('[data-slot-id]')]
    expect(slots).toHaveLength(4)
    expect(slots[2]).toHaveAttribute('data-state', 'empty')
  })
})

describe('모바일 AI 요약 시트', () => {
  test('열면 초점이 시트로 가고 아래 액션 바는 inert, 닫으면 ✨ 칸으로 돌아온다 — 저장된 데스크톱 패널 상태는 그대로', async () => {
    // 데스크톱 마지막 상태 = 펼침(모바일에서 열고 닫아도 이 값을 덮지 않는다).
    localStorage.setItem(PANEL_KEY, '1')
    const { user } = renderScreen(<Harness items={[md(80, 'plan.md')]} />, { handlers: fileHandlers(80, '# 제목\n\n본문', 'text/markdown') })
    const slot = await screen.findByTestId('viewer-slot-summary')
    const bar = screen.getByTestId('viewer-action-bar')
    // 모바일은 저장된 패널 상태와 무관하게 닫힌 채 연다(판정 R10).
    expect(screen.queryByTestId('viewer-summary-sheet')).toBeNull()
    await user.click(slot)
    const sheet = await screen.findByTestId('viewer-summary-sheet')
    await waitFor(() => expect(sheet).toHaveFocus())
    expect(bar).toHaveAttribute('inert', '')
    await user.click(within(sheet).getByRole('button', { name: '요약 닫기' }))
    await waitFor(() => expect(screen.queryByTestId('viewer-summary-sheet')).toBeNull())
    expect(bar).not.toHaveAttribute('inert')
    expect(screen.getByTestId('viewer-slot-summary')).toHaveFocus()
    expect(localStorage.getItem(PANEL_KEY)).toBe('1')
  })
})

describe('탭 → 바 토글', () => {
  /** 무대 가운데를 짧게 탭한다 — 움직임 없이 touchstart → touchend(터치 이벤트는 jsdom 이 지원). */
  function tapStage() {
    const stage = screen.getByTestId('viewer-stage')
    const pt = { clientX: 195, clientY: 400 }
    act(() => {
      fireEvent.touchStart(stage, { touches: [pt], changedTouches: [pt] })
      fireEvent.touchEnd(stage, { touches: [], changedTouches: [pt] })
    })
  }

  test('탭하면 상·하단 바와 ‹ › 가 숨고(inert) 다시 탭하면 돌아온다', async () => {
    renderScreen(<Harness items={[md(70), md(71)]} />, { handlers: [...fileHandlers(70, '본문', 'text/markdown'), ...fileHandlers(71, '본문', 'text/markdown')] })
    const top = await screen.findByTestId('viewer-top-bar')
    const next = screen.getByLabelText('다음 파일')
    tapStage()
    // 단일 탭은 두 번 탭과 구분하려고 300ms 뒤에 토글된다.
    await waitFor(() => expect(top).toHaveAttribute('inert', ''))
    expect(screen.getByTestId('viewer-action-bar')).toHaveAttribute('inert', '')
    // ‹ › 도 바와 함께 숨는다(inert — 접근성 트리·탭 순서에서 빠짐).
    expect(next).toHaveAttribute('inert', '')
    tapStage()
    await waitFor(() => expect(top).not.toHaveAttribute('inert'))
    expect(screen.getByTestId('viewer-action-bar')).not.toHaveAttribute('inert')
    expect(next).not.toHaveAttribute('inert')
  })
})

describe('터치 제스처 배선', () => {
  /** 한 손가락 끌기 — touchstart → touchmove → touchend(터치 이벤트는 jsdom 이 지원). 끝 시각(ms)을 주면 그 사이를 누른 시간으로 본다. */
  function drag(from: Element, to: { x: number; y: number }, from0 = { x: 195, y: 400 }, durationMs?: number) {
    const a = { clientX: from0.x, clientY: from0.y }
    const b = { clientX: to.x, clientY: to.y }
    act(() => {
      const start = createEvent.touchStart(from, { touches: [a], changedTouches: [a] })
      const end = createEvent.touchEnd(from, { touches: [], changedTouches: [b] })
      // 누른 시간을 정하려면 이벤트 시각을 덮는다 — isTapDuration 이 시작·끝 timeStamp 차를 본다.
      if (durationMs != null) {
        Object.defineProperty(start, 'timeStamp', { value: 0 })
        Object.defineProperty(end, 'timeStamp', { value: durationMs })
      }
      fireEvent(from, start)
      fireEvent.touchMove(from, { touches: [b], changedTouches: [b] })
      fireEvent(from, end)
    })
  }
  const meta = () => screen.getByTestId('preview-meta')

  test('본문 안 버튼(다시 시도) 위에서 시작한 스와이프는 넘기지 않는다 — 같은 끌기도 버튼 밖이면 넘긴다', async () => {
    renderScreen(<Harness items={[md(70), md(71)]} />, {
      handlers: [
        http.get('*/api/v1/drive/files/70/content', () => new HttpResponse(null, { status: 500 })),
        ...fileHandlers(70, '', 'text/markdown').slice(1),
        ...fileHandlers(71, '본문', 'text/markdown'),
      ],
    })
    const retry = await screen.findByRole('button', { name: '다시 시도' })
    drag(retry, { x: -5, y: 400 })
    expect(meta()).toHaveTextContent('1 / 2')
    // 대조 — 버튼이 아닌 무대 위에서 같은 끌기는 다음 파일(제스처 배선이 살아 있다는 확인).
    drag(screen.getByTestId('viewer-stage'), { x: -5, y: 400 })
    await waitFor(() => expect(meta()).toHaveTextContent('2 / 2'))
  })

  test('짧고 느린 끌기는 제자리 — 끌 때는 무대가 따라 움직이고, 떼면 원위치(transform 없음)·파일 그대로', async () => {
    renderScreen(<Harness items={[md(70), md(71)]} />, { handlers: [...fileHandlers(70, '본문', 'text/markdown'), ...fileHandlers(71, '본문', 'text/markdown')] })
    const stage = await screen.findByTestId('viewer-stage')
    await screen.findByTestId('viewer-action-bar')
    // jsdom 은 레이아웃이 없어 폭이 0 이다 — 넘김 판정(폭 25%)이 의미를 갖도록 시작 때 읽는 폭만 준다.
    Object.defineProperty(stage, 'clientWidth', { configurable: true, value: 390 })
    const a = { clientX: 195, clientY: 400 }
    const b = { clientX: 135, clientY: 400 }
    // 시각을 벌려 느리게 — 속도는 최근 100ms 표본만 본다(60px < 폭 25% 이고 플링 아님).
    const at = (ev: Event, ms: number) => Object.defineProperty(ev, 'timeStamp', { value: ms })
    const start = createEvent.touchStart(stage, { touches: [a], changedTouches: [a] })
    const move = createEvent.touchMove(stage, { touches: [b], changedTouches: [b] })
    const end = createEvent.touchEnd(stage, { touches: [], changedTouches: [b] })
    at(start, 0)
    at(move, 300)
    at(end, 600)
    act(() => {
      fireEvent(stage, start)
      fireEvent(stage, move)
    })
    // 손을 떼기 전 무대가 손가락을 따라 움직여 있어야 한다 — 아니면 "원위치" 확인이 아무것도 안 한 경우에도 통과한다.
    expect(stage.style.transform).toContain('translate3d')
    act(() => {
      fireEvent(stage, end)
    })
    expect(stage.style.transform).toBe('')
    expect(screen.getByTestId('preview-meta')).toHaveTextContent('1 / 2')
  })

  test('브라우저 자체 확대 중(visualViewport.scale > 1)에는 한 손가락 끌기가 넘김이 아니라 페이지 팬 — 배율이 1 로 돌아오면 다시 넘김', async () => {
    // jsdom 에는 visualViewport 가 없다 — 판정 입력인 scale 만 흉내 낸다.
    let scale = 2
    Object.defineProperty(window, 'visualViewport', { configurable: true, value: { get scale() { return scale } } })
    try {
      renderScreen(<Harness items={[md(72), md(73)]} />, { handlers: [...fileHandlers(72, '본문', 'text/markdown'), ...fileHandlers(73, '본문', 'text/markdown')] })
      const stage = await screen.findByTestId('viewer-stage')
      await screen.findByTestId('viewer-action-bar')
      drag(stage, { x: -5, y: 400 })
      // 넘김으로 잠기지 않았다 — 무대가 손가락을 따라 움직이지 않았고 파일도 그대로.
      expect(stage.style.transform).toBe('')
      expect(meta()).toHaveTextContent('1 / 2')
      scale = 1
      drag(stage, { x: -5, y: 400 })
      await waitFor(() => expect(meta()).toHaveTextContent('2 / 2'))
    } finally {
      Reflect.deleteProperty(window, 'visualViewport')
    }
  })

  test('길게 누르기(500ms 이상)는 탭이 아니다 — 바를 숨기지 않는다', async () => {
    renderScreen(<Harness items={[md(70)]} />, { handlers: fileHandlers(70, '본문', 'text/markdown') })
    const top = await screen.findByTestId('viewer-top-bar')
    // 로딩이 끝난 뒤 타이머만 가짜로 — 탭 판정 지연(300ms)을 실제로 기다리지 않고 앞으로 보낸다.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      drag(screen.getByTestId('viewer-stage'), { x: 195, y: 400 }, { x: 195, y: 400 }, 600)
      // 탭이었다면 판정 지연(300ms) 뒤 바가 숨는다 — 부재 확인이라 그 시간을 넘겨 흘린다.
      act(() => {
        vi.advanceTimersByTime(450)
      })
      expect(top).not.toHaveAttribute('inert')
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('공유·확대 툴바', () => {
  test('blob 이 오기 전엔 "받는 중" 비활성, 오면 공유 시트에 그 파일을 넘긴다', async () => {
    const shared = stubWebShare()
    const png = solidPng(800, 600)
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    const { user } = renderScreen(<Harness items={[img(70, 'site.png')]} />, { handlers: fileHandlers(70, new Uint8Array(png), 'image/png', gate) })
    const share = await screen.findByTestId('viewer-slot-share')
    expect(share).toBeDisabled()
    expect(share).toHaveAccessibleName('공유 (받는 중)')
    // 받는 중은 돌아가는 아이콘 + "받는 중" 글자 — "공유할 수 없음"(흐린 공유 아이콘)과 눈으로 구분된다.
    expect(within(share).getByTestId('viewer-slot-share-spinner')).toBeInTheDocument()
    expect(share).toHaveTextContent('받는 중')
    release()
    await waitFor(() => expect(share).toBeEnabled())
    expect(within(share).queryByTestId('viewer-slot-share-spinner')).toBeNull()
    expect(share).toHaveTextContent('공유')
    expect(share).not.toHaveTextContent('받는 중')
    await user.click(share)
    await waitFor(() => expect(shared).toHaveLength(1))
    // 크기는 보지 않는다 — jsdom 의 바이너리 응답 변환이 바이트 수를 바꿔(2785 → 4027) 하네스 산물이 된다. 실제 바이트 수는 E2E 가 본다.
    expect([shared[0].name, shared[0].type]).toEqual(['site.png', 'image/png'])
  })

  test('blob 을 받지 않는 형식(미지원 zip)은 받는 중이 아니라 "공유할 수 없음"', async () => {
    stubWebShare()
    const zip = driveFileItem(createFile({ id: 79, fileId: 1079, name: 'pack.zip', mimeType: 'application/zip', sizeBytes: 2 }))
    renderScreen(<Harness items={[zip]} />, { handlers: fileHandlers(79, 'PK', 'application/zip') })
    expect(await screen.findByTestId('preview-unsupported')).toBeInTheDocument()
    const share = screen.getByTestId('viewer-slot-share')
    await waitFor(() => expect(share).toHaveAccessibleName('공유할 수 없음'))
    expect(share).toBeDisabled()
    expect(share).toHaveTextContent('공유')
    expect(screen.queryByTestId('viewer-slot-share-spinner')).toBeNull()
  })

  test('플랫폼이 파일 공유를 못 받으면(canShare 거짓) 공유 칸은 비활성이 아니라 빈칸 — 버튼 없이 자리만 남는다', async () => {
    // 파일 하나라도 canShare 가 거짓이면 공유할 수 없다 — 이 스텁은 모든 호출에 false.
    Object.defineProperty(navigator, 'canShare', { configurable: true, value: () => false })
    Object.defineProperty(navigator, 'share', { configurable: true, value: async () => {} })
    renderScreen(<Harness items={[img(70, 'site.png')]} />, { handlers: fileHandlers(70, new Uint8Array(solidPng(800, 600)), 'image/png') })
    expect(await screen.findByRole('img', { name: 'site.png' })).toBeInTheDocument()
    const bar = screen.getByTestId('viewer-action-bar')
    const slot = bar.querySelector('[data-slot-id="share"]')
    expect(slot).toHaveAttribute('data-state', 'empty')
    expect(screen.queryByTestId('viewer-slot-share')).toBeNull()
    // 자리는 남는다 — 4칸 배치가 흐트러지지 않게.
    expect([...bar.querySelectorAll('[data-slot-id]')].map((e) => e.getAttribute('data-slot-id'))).toEqual(['save', 'share', 'drive', 'summary'])
  })

  test('모바일 배치 + 터치에서는 플로팅 확대 툴바가 없다(확대는 핀치·두 번 탭)', async () => {
    renderScreen(<Harness items={[img(70)]} />, { handlers: fileHandlers(70, new Uint8Array(solidPng(800, 600)), 'image/png') })
    expect(await screen.findByRole('img', { name: '사진70.png' })).toBeInTheDocument()
    expect(screen.queryByTestId('viewer-zoom-bar')).toBeNull()
    expect(screen.queryByRole('button', { name: '확대' })).toBeNull()
  })
})

describe('영상 — E2E 에서 옮김 e2e/pages/mobile/attachment-viewer-media-mobile.spec.ts', () => {
  /** 서명 재생 주소 발급 — 실제 디코드는 하지 않으므로 주소 값은 아무거나. */
  const playbackUrl = (id: number, mimeType: string) => {
    let issued = 0
    return [
      http.post(`*/api/v1/drive/files/${id}/playback-url`, () =>
        HttpResponse.json({ url: `/api/v1/public/drive/playback/${id}-${++issued}`, expiresAt: '2026-11-12T10:00:00Z', mimeType }),
      ),
      http.get(`*/api/v1/drive/files/${id}/summary`, () => HttpResponse.json({ summary: '요약', status: 'DONE' })),
      http.get(`*/api/v1/drive/files/${id}/backlinks`, () => HttpResponse.json([])),
    ]
  }
  const video = (id: number, name: string, mimeType = 'video/mp4') => driveFileItem(createFile({ id, fileId: id + 1000, name, mimeType, sizeBytes: 100 }))

  afterEach(() => {
    vi.useRealTimers()
    // play() 스파이가 이 파일 뒤 테스트로 새지 않게 되돌린다(vitest 설정에 restoreMocks 없음).
    vi.restoreAllMocks()
  })

  test('재생이 시작되고 3초 뒤 바가 자동으로 숨고, 일시정지하면 돌아온다', async () => {
    // jsdom 에는 미디어 재생이 없다 — 자동재생 시도(play())가 거부 없이 지나가게만 한다.
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined)
    renderScreen(<Harness items={[video(80, 'clip.mp4')]} />, { handlers: playbackUrl(80, 'video/mp4') })
    const top = await screen.findByTestId('viewer-top-bar')
    const player = await screen.findByTestId('media-video')
    // 주소가 들어가 재생 리스너가 붙은 뒤에 재생 이벤트를 보낸다.
    await waitFor(() => expect(player.getAttribute('src')).toBeTruthy())
    // 재생 이벤트 이후의 3초(AUTO_HIDE_BARS_MS)만 가짜 타이머로 앞으로 보낸다.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    act(() => {
      player.dispatchEvent(new Event('play'))
    })
    // 재생 직후엔 보인다 — 3초가 되기 전엔 숨기지 않는다.
    act(() => {
      vi.advanceTimersByTime(2900)
    })
    expect(top).not.toHaveAttribute('inert')
    act(() => {
      vi.advanceTimersByTime(200)
    })
    expect(top).toHaveAttribute('inert', '')
    expect(screen.getByTestId('viewer-action-bar')).toHaveAttribute('inert', '')
    // 재생 중에만 숨는다 — 일시정지하면 바가 돌아온다.
    act(() => {
      player.dispatchEvent(new Event('pause'))
    })
    expect(top).not.toHaveAttribute('inert')
  })

  test('재생할 수 없는 영상(코덱 미지원)은 미디어로 다루지 않는다 — 무대가 문서 규칙(manipulation)', async () => {
    renderScreen(<Harness items={[video(89, 'broken.mov', 'video/quicktime')]} />, { handlers: playbackUrl(89, 'video/quicktime') })
    // 처음엔 미디어 무대 — 영상 요소가 오류를 내면 한 번 주소를 다시 받고, 또 오류면 미지원 화면.
    const first = await screen.findByTestId('media-video')
    expect(screen.getByTestId('viewer-stage')).not.toHaveAttribute('data-viewer-stage', 'manipulation')
    act(() => {
      first.dispatchEvent(new Event('error'))
    })
    await waitFor(() => expect(screen.getByTestId('media-video').getAttribute('src')).toMatch(/89-2$/))
    act(() => {
      screen.getByTestId('media-video').dispatchEvent(new Event('error'))
    })
    expect(await screen.findByTestId('preview-unsupported')).toBeInTheDocument()
    expect(screen.getByTestId('viewer-stage')).toHaveAttribute('data-viewer-stage', 'manipulation')
  })
})
