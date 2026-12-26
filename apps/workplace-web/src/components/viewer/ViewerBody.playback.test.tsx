// ViewerBody 영상·오디오 바로 재생(WP-1532) — 드라이브 파일은 서명 재생 주소를 미디어 요소에 바로 넣고(blob 받기·받는 중 %·10MB 확인 없음),
// 드라이브 파일이 아닌 첨부는 지금처럼 blob 으로 받는다. 실제 디코드·Range 재생은 E2E(attachment-viewer-media.spec)가 본다.
// 닫을 때 미디어 정리·자동재생 거부 폴백·전체화면 Esc 가드·재생 불가 영상의 Space 는 브라우저 없이 판정되므로 E2E 에서 옮겼다(WP-2433) —
// 자동재생 거부는 play() 를 거부로 바꾸고, 전체화면은 fullscreenElement·exitFullscreen 을 가짜로 덮고 performance 시계를 가짜로 둔다.
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { renderWithProviders } from '../../test/renderWithProviders'
import { AttachmentViewer } from './AttachmentViewer'
import type { MediaSession } from './MediaPlayer'
import type { ViewerItem } from './types'

const api = vi.hoisted(() => ({
  fetchBlobByPath: vi.fn(),
  fetchConvertedPreview: vi.fn(),
  issuePlaybackUrl: vi.fn(),
}))
vi.mock('../../api/drive', () => ({ driveApi: api }))

const download = vi.hoisted(() => vi.fn())
vi.mock('./downloadViewerItem', () => ({ downloadViewerItem: download }))

import { ViewerBody } from './ViewerBody'

const SIGNED = '/api/v1/public/drive/playback/abc'
const SIGNED_2 = '/api/v1/public/drive/playback/xyz'
/** 서명 재생 주소 발급 응답(mp4) — 다른 형식은 {...playbackReply, mimeType} 로 덮는다. */
const playbackReply = { url: SIGNED, expiresAt: '2026-11-12T10:00:00Z', mimeType: 'video/mp4' }

/** 드라이브 화면의 500MB 영상 — 10MB 를 훌쩍 넘지만 확인 없이 바로 재생해야 한다. */
const driveVideo = (over: Partial<ViewerItem> = {}): ViewerItem => ({
  key: 'drive:70',
  name: '발표.mp4',
  mimeType: 'video/mp4',
  sizeBytes: 500 * 1024 * 1024,
  contentPath: '/drive/files/70/content',
  downloadPath: '/drive/files/70/download',
  playback: { driveFileId: 70, versionFileId: 700 },
  ...over,
})

/** 이슈 첨부 영상 — 재생 주소 대상이 아니므로 blob 으로 받는다. */
const issueVideo = (over: Partial<ViewerItem> = {}): ViewerItem => ({
  key: 'file:5',
  name: 'clip.webm',
  mimeType: 'video/webm',
  sizeBytes: 2 * 1024 * 1024,
  contentPath: '/projects/WP/issues/1/attachments/5/content',
  downloadPath: '/projects/WP/issues/1/attachments/5/content',
  ...over,
})

function renderBody(item: ViewerItem, onSource = vi.fn()) {
  renderWithProviders(<ViewerBody item={item} zoom={1} onPage={() => {}} onSource={onSource} />)
  return onSource
}

beforeEach(() => {
  api.fetchBlobByPath.mockReset()
  api.issuePlaybackUrl.mockReset()
  download.mockReset()
  // jsdom 은 미디어 재생을 구현하지 않는다 — 플레이어 정리(pause·load)가 콘솔 오류를 내지 않게 빈 구현으로.
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {})
  vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {})
})

afterEach(() => vi.restoreAllMocks())

describe('드라이브 영상·오디오 — 서명 재생 주소로 바로 재생', () => {
  it('10MB 확인·받는 중 % 없이 재생 주소를 영상 src 로 넣고 원본 blob 은 받지 않는다', async () => {
    api.issuePlaybackUrl.mockResolvedValue({ url: SIGNED, expiresAt: '2026-11-12T10:00:00Z', mimeType: 'video/mp4' })
    renderBody(driveVideo())
    const video = await screen.findByTestId('media-video')
    await waitFor(() => expect((video as HTMLVideoElement).getAttribute('src')).toBe(SIGNED))
    expect(api.issuePlaybackUrl).toHaveBeenCalledTimes(1)
    expect(api.issuePlaybackUrl).toHaveBeenCalledWith(70)
    expect(api.fetchBlobByPath).not.toHaveBeenCalled()
    expect(screen.queryByTestId('preview-size-confirm')).toBeNull()
    expect(screen.queryByTestId('media-progress')).toBeNull()
    expect(screen.getByTestId('media-status-live')).toHaveTextContent('발표.mp4 재생 준비됨')
  })

  it('주소를 받는 동안은 % 없는 로딩이고 진행 막대·확인 화면이 없다', async () => {
    api.issuePlaybackUrl.mockReturnValue(new Promise(() => {}))
    renderBody(driveVideo())
    expect(await screen.findByTestId('preview-loading')).toBeInTheDocument()
    expect(screen.queryByTestId('media-progress')).toBeNull()
    expect(screen.queryByTestId('media-progress-label')).toBeNull()
    expect(screen.queryByTestId('preview-size-confirm')).toBeNull()
  })

  it('오디오도 재생 주소를 audio src 로 넣는다', async () => {
    api.issuePlaybackUrl.mockResolvedValue({ url: SIGNED, expiresAt: '2026-11-12T10:00:00Z', mimeType: 'audio/mpeg' })
    renderBody(driveVideo({ name: '녹음.mp3', mimeType: 'audio/mpeg' }))
    const audio = await screen.findByTestId('media-audio')
    await waitFor(() => expect(audio.getAttribute('src')).toBe(SIGNED))
    expect(api.fetchBlobByPath).not.toHaveBeenCalled()
  })

  it('blob 을 받지 않으므로 모바일 공유 대상이 아니라고 알린다(fetches 거짓)', async () => {
    api.issuePlaybackUrl.mockResolvedValue({ url: SIGNED, expiresAt: '2026-11-12T10:00:00Z', mimeType: 'video/mp4' })
    const onSource = renderBody(driveVideo())
    await screen.findByTestId('media-video')
    expect(onSource).toHaveBeenLastCalledWith({ blob: null, fetches: false, unplayable: false })
  })

  it('주소 발급 실패면 오류 화면 — 다시 시도는 다시 발급하고, 다운로드는 감사 경로로 받는다', async () => {
    api.issuePlaybackUrl.mockRejectedValueOnce(new Error('404'))
    api.issuePlaybackUrl.mockResolvedValue({ url: SIGNED, expiresAt: '2026-11-12T10:00:00Z', mimeType: 'video/mp4' })
    renderBody(driveVideo())
    const err = await screen.findByTestId('preview-error')
    expect(err).toHaveTextContent('미리보기를 불러오지 못했습니다.')
    expect(screen.queryByTestId('media-video')).toBeNull()
    const user = userEvent.setup()
    await user.click(within(err).getByRole('button', { name: '다운로드' }))
    expect(download).toHaveBeenCalledWith(expect.objectContaining({ downloadPath: '/drive/files/70/download' }), null)
    await user.click(within(err).getByRole('button', { name: '다시 시도' }))
    const video = await screen.findByTestId('media-video')
    await waitFor(() => expect(video.getAttribute('src')).toBe(SIGNED))
    expect(api.issuePlaybackUrl).toHaveBeenCalledTimes(2)
  })

  it('미디어 오류면 주소를 한 번 다시 받아 이어 재생한다(만료·새 버전 등)', async () => {
    api.issuePlaybackUrl
      .mockResolvedValueOnce({ url: SIGNED, expiresAt: '2026-11-12T10:00:00Z', mimeType: 'video/mp4' })
      .mockResolvedValueOnce({ url: SIGNED_2, expiresAt: '2026-11-12T14:00:00Z', mimeType: 'video/mp4' })
    renderBody(driveVideo())
    const video = await screen.findByTestId('media-video')
    await waitFor(() => expect(video.getAttribute('src')).toBe(SIGNED))
    video.dispatchEvent(new Event('error'))
    await waitFor(() => expect(screen.getByTestId('media-video').getAttribute('src')).toBe(SIGNED_2))
    expect(api.issuePlaybackUrl).toHaveBeenCalledTimes(2)
    expect(screen.queryByTestId('preview-unsupported')).toBeNull()
  })

  it('다시 받은 주소로도 오류면(코덱 미지원) 미지원 화면과 다운로드 — 더 다시 받지 않는다', async () => {
    api.issuePlaybackUrl
      .mockResolvedValueOnce({ url: SIGNED, expiresAt: '2026-11-12T10:00:00Z', mimeType: 'video/quicktime' })
      .mockResolvedValueOnce({ url: SIGNED_2, expiresAt: '2026-11-12T14:00:00Z', mimeType: 'video/quicktime' })
    renderBody(driveVideo({ name: 'hevc.mov', mimeType: 'video/quicktime' }))
    const first = await screen.findByTestId('media-video')
    await waitFor(() => expect(first.getAttribute('src')).toBe(SIGNED))
    first.dispatchEvent(new Event('error'))
    await waitFor(() => expect(screen.getByTestId('media-video').getAttribute('src')).toBe(SIGNED_2))
    screen.getByTestId('media-video').dispatchEvent(new Event('error'))
    const notice = await screen.findByTestId('preview-unsupported')
    expect(notice).toHaveTextContent('이 형식은 미리 볼 수 없습니다')
    expect(within(notice).getByRole('button', { name: '다운로드' })).toBeInTheDocument()
    expect(screen.queryByTestId('media-video')).toBeNull()
    expect(api.issuePlaybackUrl).toHaveBeenCalledTimes(2)
  })

  it('새 버전(versionFileId 변경)이면 이전 버전 주소를 쓰지 않고 새로 발급한다', async () => {
    api.issuePlaybackUrl
      .mockResolvedValueOnce({ url: SIGNED, expiresAt: '2026-11-12T10:00:00Z', mimeType: 'video/mp4' })
      .mockResolvedValueOnce({ url: SIGNED_2, expiresAt: '2026-11-12T14:00:00Z', mimeType: 'video/mp4' })
    const { rerender } = renderWithProviders(<ViewerBody item={driveVideo()} zoom={1} onPage={() => {}} />)
    await waitFor(() => expect(screen.getByTestId('media-video').getAttribute('src')).toBe(SIGNED))
    rerender(<ViewerBody item={driveVideo({ playback: { driveFileId: 70, versionFileId: 701 } })} zoom={1} onPage={() => {}} />)
    await waitFor(() => expect(screen.getByTestId('media-video').getAttribute('src')).toBe(SIGNED_2))
    expect(api.issuePlaybackUrl).toHaveBeenCalledTimes(2)
  })

  it('서버가 발급하지 않는 형식(avi)은 재생 주소를 묻지 않고 blob 으로 받는다', () => {
    api.fetchBlobByPath.mockReturnValue(new Promise(() => {}))
    renderBody(driveVideo({ name: 'old.avi', mimeType: 'video/x-msvideo', sizeBytes: 2 * 1024 * 1024 }))
    expect(api.issuePlaybackUrl).not.toHaveBeenCalled()
    expect(api.fetchBlobByPath).toHaveBeenCalled()
  })

  it('휴지통 등으로 쓸 수 없는 항목은 주소를 발급하지 않는다', () => {
    renderBody(driveVideo({ unavailable: true }))
    expect(screen.getByTestId('preview-unavailable')).toBeInTheDocument()
    expect(api.issuePlaybackUrl).not.toHaveBeenCalled()
  })
})

describe('드라이브 파일이 아닌 영상 — 지금처럼 blob 으로 받는다', () => {
  it('재생 주소를 발급하지 않고 원본 blob 을 받아 받는 중 % 를 보인다', async () => {
    api.fetchBlobByPath.mockReturnValue(new Promise(() => {}))
    renderBody(issueVideo())
    expect(await screen.findByTestId('media-progress-label')).toHaveTextContent('영상 받는 중… 0%')
    expect(api.fetchBlobByPath).toHaveBeenCalledWith('/projects/WP/issues/1/attachments/5/content', expect.anything())
    expect(api.issuePlaybackUrl).not.toHaveBeenCalled()
  })

  it('10MB 를 넘으면 여전히 먼저 확인을 받는다', () => {
    renderBody(issueVideo({ sizeBytes: 50 * 1024 * 1024 }))
    expect(screen.getByTestId('preview-size-confirm')).toBeInTheDocument()
    expect(api.fetchBlobByPath).not.toHaveBeenCalled()
  })

  it('드라이브 파일이라도 영상·오디오가 아니면 재생 주소를 쓰지 않는다', async () => {
    api.fetchBlobByPath.mockResolvedValue(new Blob(['hello'], { type: 'text/plain' }))
    renderBody(driveVideo({ name: 'a.txt', mimeType: 'text/plain', sizeBytes: 5 }))
    expect(await screen.findByText('hello')).toBeInTheDocument()
    expect(api.issuePlaybackUrl).not.toHaveBeenCalled()
  })
})

/** 직접 연 항목처럼 자동재생하는 재생 세션 — 재생 위치는 기억하지 않는다. */
const autoplaySession: MediaSession = { autoplay: () => true, position: () => undefined, savePosition: () => {}, onPlaying: () => {} }

describe('닫을 때 미디어 정리·자동재생 거부 폴백', () => {
  const denyAutoplay = () => vi.spyOn(HTMLMediaElement.prototype, 'play').mockRejectedValue(new DOMException('blocked', 'NotAllowedError'))

  /** 자동재생이 거부되는 브라우저에서 ViewerBody 를 띄운다(재생 주소는 mp4 기본) — play() 스파이를 돌려준다. */
  function renderDenied(item: ViewerItem, media: MediaSession = autoplaySession, reply = playbackReply) {
    api.issuePlaybackUrl.mockResolvedValue(reply)
    const play = denyAutoplay()
    renderWithProviders(<ViewerBody item={item} zoom={1} onPage={() => {}} media={media} />)
    return play
  }

  /** 뷰어를 호출부처럼 열림 상태로 들고 있다가 닫기 단추(onClose)로 내린다. */
  function ViewerHost() {
    const [open, setOpen] = useState(true)
    return open ? <AttachmentViewer items={[driveVideo()]} index={0} onIndexChange={() => {}} onClose={() => setOpen(false)} /> : null
  }

  it('뷰어의 닫기 단추를 누르면 영상을 멈추고 src 를 떼어 load() 로 디코더·버퍼를 놓고 요소가 사라진다', async () => {
    api.issuePlaybackUrl.mockResolvedValue(playbackReply)
    renderWithProviders(<ViewerHost />)
    const video = await screen.findByTestId('media-video')
    await waitFor(() => expect(video.getAttribute('src')).toBe(SIGNED))
    // beforeEach 가 pause·load 를 빈 구현으로 덮었다 — 정리 호출만 센다.
    const pause = vi.mocked(HTMLMediaElement.prototype.pause)
    const load = vi.mocked(HTMLMediaElement.prototype.load)
    pause.mockClear()
    load.mockClear()
    fireEvent.click(screen.getByRole('button', { name: '닫기' }))
    await waitFor(() => expect(document.querySelectorAll('video, audio')).toHaveLength(0))
    expect(pause).toHaveBeenCalled()
    expect(load).toHaveBeenCalled()
    expect(video.hasAttribute('src')).toBe(false)
  })

  it('영상 자동재생이 거부되면 가운데 재생 버튼으로 폴백하고, 누르면 다시 재생해 버튼이 사라진다', async () => {
    const play = renderDenied(driveVideo({ name: 'clip-a.webm' }))
    const fallback = await screen.findByTestId('media-play-fallback')
    expect(fallback).toHaveAccessibleName('clip-a.webm 재생')
    expect(screen.getByTestId('media-blocked-live')).toHaveTextContent('자동 재생이 막혀 있습니다 — 재생을 눌러 주세요')
    expect((screen.getByTestId('media-video') as HTMLVideoElement).paused).toBe(true)
    // 사용자가 누르면(제스처) 다시 play() — 이번엔 허용, 재생이 시작되면(play 이벤트) 버튼은 사라진다.
    play.mockImplementation(function (this: HTMLMediaElement) {
      this.dispatchEvent(new Event('play'))
      return Promise.resolve()
    })
    const calls = play.mock.calls.length
    fireEvent.click(fallback)
    await waitFor(() => expect(screen.queryByTestId('media-play-fallback')).toBeNull())
    expect(play.mock.calls.length).toBe(calls + 1)
    expect(screen.getByTestId('media-blocked-live')).toBeEmptyDOMElement()
  })

  it('자동재생 거부 폴백은 직접 연 항목만 — 자동재생 대상이 아니면 play() 도 폴백도 없다', async () => {
    const play = renderDenied(driveVideo(), { ...autoplaySession, autoplay: () => false })
    const video = await screen.findByTestId('media-video')
    await waitFor(() => expect(video.getAttribute('src')).toBe(SIGNED))
    expect(play).not.toHaveBeenCalled()
    expect(screen.queryByTestId('media-play-fallback')).toBeNull()
  })

  it('오디오 자동재생이 거부되면 버튼을 겹쳐 더하지 않고 짧은 안내만 — 플레이어 아래에 놓인다', async () => {
    renderDenied(driveVideo({ name: 'voice.mp3', mimeType: 'audio/mpeg' }), autoplaySession, { ...playbackReply, mimeType: 'audio/mpeg' })
    const hint = await screen.findByTestId('media-blocked-hint')
    await waitFor(() => expect(hint).toHaveTextContent('자동 재생이 막혀 있습니다 — 재생을 눌러 주세요'))
    expect(hint).toHaveAttribute('aria-live', 'polite')
    expect(screen.queryByTestId('media-play-fallback')).toBeNull()
    // 안내는 플레이어 아래 — jsdom 은 좌표를 못 재므로 DOM 순서로 본다(E2E 의 y 좌표 비교보다 약하다).
    const audio = screen.getByTestId('media-audio')
    expect(audio.compareDocumentPosition(hint) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })
})

// 뷰어 키보드·전체화면 규칙(AttachmentViewer) — ViewerBody 가 이 파일의 api 목으로 재생 주소를 받으므로 같은 하네스로 뷰어 전체를 띄운다.
describe('뷰어 전체화면 Esc 가드·재생 불가 영상의 Space', () => {
  const second = driveVideo({ key: 'drive:71', name: 'clip-b.webm', playback: { driveFileId: 71, versionFileId: 710 } })

  /** 뷰어를 띄우고 영상이 src 를 받을 때까지 기다린다. 포커스는 열릴 때 대화상자 자신에 있다. */
  async function openViewer(items = [driveVideo({ name: 'clip-a.webm' }), second]) {
    const onClose = vi.fn()
    const onIndexChange = vi.fn()
    renderWithProviders(<AttachmentViewer items={items} index={0} onIndexChange={onIndexChange} onClose={onClose} />)
    const video = (await screen.findByTestId('media-video')) as HTMLVideoElement
    await waitFor(() => expect(video.getAttribute('src')).toBe(SIGNED))
    // jsdom 은 재생 위치를 갖지 않는다 — 읽고 쓸 수 있는 값으로 대신한다(탐색은 currentTime 대입으로 일어난다).
    Object.defineProperty(video, 'currentTime', { configurable: true, writable: true, value: 1 })
    await waitFor(() => expect(screen.getByTestId('attachment-viewer')).toHaveFocus())
    return { video, onClose, onIndexChange }
  }

  /** 전체화면 흉내 — 해제(exitFullscreen)는 실제 브라우저처럼 fullscreenchange 를 쏜다. */
  function fakeFullscreen(video: HTMLVideoElement) {
    let fs: Element | null = video
    Object.defineProperty(document, 'fullscreenElement', { configurable: true, get: () => fs })
    const exit = vi.fn(() => {
      fs = null
      document.dispatchEvent(new Event('fullscreenchange'))
      return Promise.resolve()
    })
    document.exitFullscreen = exit
    document.dispatchEvent(new Event('fullscreenchange'))
    return {
      exit,
      /** 네이티브 해제 버튼 — Esc 없이 풀린다. */
      leaveWithoutEsc: () => {
        fs = null
        document.dispatchEvent(new Event('fullscreenchange'))
      },
    }
  }

  beforeEach(() => {
    api.issuePlaybackUrl.mockResolvedValue(playbackReply)
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined)
  })
  afterEach(() => {
    vi.useRealTimers()
    delete (document as { fullscreenElement?: unknown }).fullscreenElement
    delete (document as { exitFullscreen?: unknown }).exitFullscreen
  })

  it('전체화면 중 Esc 는 전체화면만 풀고 뷰어는 닫지 않는다 — 전체화면 중 ←/→ 는 탐색, 가드 시간이 지나면 닫는다', async () => {
    // 가드(500ms)를 벽시계와 무관하게 보려고 이 테스트만 performance 시계를 가짜로 — 타이머는 진짜라 대기 도우미는 그대로 돈다.
    vi.useFakeTimers({ toFake: ['performance'] })
    const user = userEvent.setup()
    const { video, onClose, onIndexChange } = await openViewer()
    const fs = fakeFullscreen(video)
    // 포커스가 영상 밖(뷰어 본체)이어도 전체화면 중이면 파일 넘김이 아니라 5초 탐색.
    await user.keyboard('{ArrowRight}')
    expect(video.currentTime).toBe(6)
    expect(onIndexChange).not.toHaveBeenCalled()
    await user.keyboard('{Escape}')
    expect(fs.exit).toHaveBeenCalledTimes(1)
    expect(document.fullscreenElement).toBeNull()
    expect(onClose).not.toHaveBeenCalled()
    // 해제 직후(가드 시간 안) 한 번 더 온 Esc 도 닫지 않는다 — 브라우저가 해제에 쓴 Esc 가 늦게 오는 경우.
    await user.keyboard('{Escape}')
    expect(onClose).not.toHaveBeenCalled()
    // 가드 시간이 지난 Esc 는 평소처럼 닫는다.
    act(() => vi.advanceTimersByTime(600))
    await user.keyboard('{Escape}')
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('전체화면이 아니면 ←/→ 는 파일 넘김, Esc 는 곧바로 뷰어를 닫는다(전체화면 규칙의 대조)', async () => {
    const user = userEvent.setup()
    const { video, onClose, onIndexChange } = await openViewer()
    await user.keyboard('{ArrowRight}')
    expect(onIndexChange).toHaveBeenCalledWith(1)
    expect(video.currentTime).toBe(1)
    await user.keyboard('{Escape}')
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('네이티브 버튼으로 전체화면을 풀었으면 바로 누른 Esc 는 뷰어를 닫는다(가드는 Esc 해제에만)', async () => {
    const user = userEvent.setup()
    const { video, onClose } = await openViewer()
    const fs = fakeFullscreen(video)
    fs.leaveWithoutEsc()
    await user.keyboard('{Escape}')
    expect(fs.exit).not.toHaveBeenCalled()
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('재생할 수 없는 영상에서는 Space 를 가로채지 않는다 — 재생 가능한 영상의 Space 는 가로챈다(양성 대조)', async () => {
    api.issuePlaybackUrl
      .mockResolvedValueOnce({ ...playbackReply, mimeType: 'video/quicktime' })
      .mockResolvedValueOnce({ url: SIGNED_2, expiresAt: '2026-11-12T14:00:00Z', mimeType: 'video/quicktime' })
    await openViewer([driveVideo({ name: 'hevc.mov', mimeType: 'video/quicktime' })])
    const viewer = screen.getByTestId('attachment-viewer')
    /** 뷰어 본체에서 Space keydown 을 보내고 막혔는지 돌려준다. */
    const spacePrevented = () => {
      const e = new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true })
      viewer.dispatchEvent(e)
      return e.defaultPrevented
    }
    // 재생 가능할 때 — 재생/정지로 다뤄 기본 동작(스크롤)을 막는다.
    expect(spacePrevented()).toBe(true)
    // 코덱 오류가 두 번(첫 주소 + 다시 받은 주소) 나면 미지원 화면 — 미디어가 아니므로 Space 는 브라우저 몫.
    screen.getByTestId('media-video').dispatchEvent(new Event('error'))
    await waitFor(() => expect(screen.getByTestId('media-video').getAttribute('src')).toBe(SIGNED_2))
    screen.getByTestId('media-video').dispatchEvent(new Event('error'))
    await screen.findByTestId('preview-unsupported')
    expect(spacePrevented()).toBe(false)
  })
})

describe('같은 파일의 원본이 바뀌어 다시 받을 때(WP-3355 리뷰 후속)', () => {
  const at = (v: number, over: Partial<ViewerItem> = {}) => issueVideo({ contentPath: `/c?v=${v}`, ...over })
  const body = (item: ViewerItem) => <ViewerBody item={item} zoom={1} onPage={() => {}} media={autoplaySession} />

  beforeEach(() => {
    let made = 0
    vi.spyOn(URL, 'createObjectURL').mockImplementation(() => `blob:${++made}`)
    api.fetchBlobByPath.mockImplementation(async (path: string) => new Blob([path]))
  })

  it.each([
    { name: '멈춰 둔 영상은 새 내용으로 바뀌어도 저절로 재생되지 않는다', paused: true, plays: 1 },
    { name: '재생 중이던 영상은 새 내용으로 이어 재생한다', paused: false, plays: 2 },
  ])('$name', async ({ paused, plays }) => {
    const play = vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined)
    vi.spyOn(HTMLMediaElement.prototype, 'paused', 'get').mockReturnValue(paused)
    const { rerender } = renderWithProviders(body(at(1)))
    const video = await screen.findByTestId('media-video')
    expect(video).toHaveAttribute('src', 'blob:1')
    expect(play).toHaveBeenCalledTimes(1)

    rerender(body(at(2)))
    // 받는 동안에도 보던 영상이 그대로다.
    expect(screen.getByTestId('media-video')).toHaveAttribute('src', 'blob:1')
    await waitFor(() => expect(screen.getByTestId('media-video')).toHaveAttribute('src', 'blob:2'))
    expect(play).toHaveBeenCalledTimes(plays)
  })

  it('그리지 못한 이미지도 새 내용이 오면 다시 그린다', async () => {
    const png = (v: number) => at(v, { name: '사진.png', mimeType: 'image/png' })
    const { rerender } = renderWithProviders(body(png(1)))
    fireEvent.error(await screen.findByRole('img', { name: '사진.png' }))
    expect(screen.getByTestId('preview-unsupported')).toBeInTheDocument()

    rerender(body(png(2)))
    expect(await screen.findByRole('img', { name: '사진.png' })).toHaveAttribute('src', 'blob:2')
    expect(screen.queryByTestId('preview-unsupported')).toBeNull()
  })

  it('바뀐 내용으로 물러난 주소는 풀고, 보이는 주소는 풀지 않는다', async () => {
    const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
    const png = (v: number) => at(v, { name: '사진.png', mimeType: 'image/png' })
    const { rerender, unmount } = renderWithProviders(body(png(1)))
    await screen.findByRole('img', { name: '사진.png' })
    rerender(body(png(2)))
    expect(revoke).not.toHaveBeenCalled()
    await waitFor(() => expect(screen.getByRole('img', { name: '사진.png' })).toHaveAttribute('src', 'blob:2'))
    // 주소 풀기는 화면이 바뀐 뒤에 도는 passive effect 라 src 만 보고 바로 확인하면 앞선다 (WP-3653)
    await waitFor(() => expect(revoke.mock.calls).toEqual([['blob:1']]))
    unmount()
    expect(revoke.mock.calls).toEqual([['blob:1'], ['blob:2']])
  })

  it('새 내용을 받는 동안과 실패했을 때 옛 원본을 공유·저장용으로 넘기지 않는다', async () => {
    const onSource = vi.fn()
    const png = (v: number) => at(v, { name: '사진.png', mimeType: 'image/png' })
    const view = (item: ViewerItem) => <ViewerBody item={item} zoom={1} onPage={() => {}} onSource={onSource} />
    const { rerender } = renderWithProviders(view(png(1)))
    await screen.findByRole('img', { name: '사진.png' })
    expect(onSource).toHaveBeenLastCalledWith({ blob: expect.any(Blob), fetches: true, unplayable: false })
    let fail: (reason: Error) => void = () => {}
    api.fetchBlobByPath.mockImplementation(() => new Promise((_resolve, reject) => (fail = reject)))
    rerender(view(png(2)))
    expect(onSource).toHaveBeenLastCalledWith({ blob: null, fetches: true, unplayable: false })
    await act(async () => fail(new Error('500')))
    expect(onSource).toHaveBeenLastCalledWith({ blob: null, fetches: false, unplayable: false })
    expect(screen.getByRole('img', { name: '사진.png' })).toHaveAttribute('src', 'blob:1')
  })

  it('처음부터 그릴 수 없던 파일은 돌아와 다시 받기에 실패해도 오류 화면과 다시 시도가 남는다', async () => {
    const png = (v: number) => at(v, { name: '사진.png', mimeType: 'image/png' })
    api.fetchBlobByPath.mockReset()
    api.fetchBlobByPath.mockResolvedValueOnce(new Blob([])).mockRejectedValue(new Error('500'))
    const { rerender } = renderWithProviders(body(png(1)))
    await screen.findByTestId('preview-error')
    // 두 번째 실패의 갱신과 effect(복귀 처리 갱신)까지 끝내야 focus 가 다시 받는다 (WP-3653)
    await act(async () => rerender(body(png(2))))
    expect(api.fetchBlobByPath).toHaveBeenCalledTimes(2)
    fireEvent.focus(window)
    await waitFor(() => expect(api.fetchBlobByPath).toHaveBeenCalledTimes(3))
    expect(await screen.findByTestId('preview-error')).toBeInTheDocument()
    expect(screen.queryByTestId('preview-loading')).toBeNull()
  })

  it('다시 시도는 누르자마자 받는 중 화면으로 바뀐다', async () => {
    // 0 바이트는 그릴 수 없어 오류 화면이 된다.
    api.fetchBlobByPath.mockResolvedValueOnce(new Blob([])).mockReturnValue(new Promise(() => {}))
    renderWithProviders(body(at(1, { name: '사진.png', mimeType: 'image/png' })))
    fireEvent.click(within(await screen.findByTestId('preview-error')).getByRole('button', { name: '다시 시도' }))
    expect(screen.queryByTestId('preview-error')).toBeNull()
    expect(screen.getByTestId('preview-loading')).toBeInTheDocument()
  })

  it('10MB 를 새로 넘기면 옛 내용 대신 먼저 묻고, 받기로 하면 옛 내용 없이 새 내용을 보인다', async () => {
    const png = (v: number, sizeBytes: number) => at(v, { name: '사진.png', mimeType: 'image/png', sizeBytes })
    const { rerender } = renderWithProviders(body(png(1, 1024)))
    await screen.findByRole('img', { name: '사진.png' })
    rerender(body(png(2, 20 * 1024 * 1024)))
    const ask = await screen.findByTestId('preview-size-confirm')
    expect(screen.queryByRole('img', { name: '사진.png' })).toBeNull()
    fireEvent.click(within(ask).getByRole('button', { name: '미리보기' }))
    expect(screen.queryByRole('img', { name: '사진.png' })).toBeNull()
    expect(screen.getByTestId('preview-loading')).toBeInTheDocument()
    await waitFor(() => expect(screen.getByRole('img', { name: '사진.png' })).toHaveAttribute('src', 'blob:2'))
  })
})
