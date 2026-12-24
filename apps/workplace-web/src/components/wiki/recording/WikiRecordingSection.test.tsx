// 노트 녹음 칸 화면 테스트(WP-3232) — 상태 문구·권한 분기·재생(주소 만료 다시 받기 포함)·전문 이어 받기·화자 이름·삭제·openAt.
// <audio> 의 재생은 jsdom 이 못 하므로 play/pause 를 스파이로 막고 currentTime·src 대입으로 판정한다.
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { createRef } from 'react'
import { toast } from 'sonner'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import { wikiKeys } from '@/hooks/queries/wikiKeys'
import { createGate, expectBusyButton, expectReadyButton, pressEnterTwiceSameTick } from '@/test/dialogSubmit'
import { controlIntersection } from '@/test/kits/layout'
import { gate } from '@/test/loadErrorRetry'
import { server } from '@/test/msw/server'
import { settleAbsence } from '@/test/nextFrames'
import { renderScreen } from '@/test/renderScreen'
import type { Recording, Utterance } from '@/types/wikiRecording'

import { wikiMinutes, wikiRecording } from '../../../../e2e/factories/wiki.factory'
import { type RecordingSectionHandle, WikiRecordingSection } from './WikiRecordingSection'

// 이 브라우저의 올리기 진행 — 테스트가 값을 바꿔 끼운다(배열 참조는 테스트 안에서 고정).
let mockUploads: {
  pageId: number
  recordingId: number | null
  percent: number
}[] = []
vi.mock('@/lib/wikiRecordingUpload', async (orig) => ({
  ...(await orig<typeof import('@/lib/wikiRecordingUpload')>()),
  useRecordingUploads: () => mockUploads,
}))

const PAGE = 7
const API = '/api/v1/wiki'

const rec = (id: number, over: Partial<Recording> = {}): Recording => wikiRecording({ id, durationMs: 3490000, ...over })
const utt = (seq: number, startMs: number, speakerNo: number | null, text: string, endMs = startMs + 5000): Utterance => ({
  seq,
  startMs,
  endMs,
  speakerNo,
  text,
})

/** 목록 핸들러 — items 를 함수로 받아 쓰기 뒤 재조회에 바뀐 값을 줄 수 있게 한다. */
const listHandler = (items: () => Recording[]) =>
  http.get(`${API}/pages/${PAGE}/recordings`, () => HttpResponse.json({ usable: true, items: items() }))

function playbackHandler() {
  const calls: number[] = []
  const h = http.post(`${API}/recordings/:id/playback-url`, ({ params }) => {
    calls.push(Number(params.id))
    return HttpResponse.json({
      url: `/api/v1/public/wiki/recordings/play/token${calls.length}`,
      expiresAt: '2026-12-23T00:00:00Z',
    })
  })
  return { h, calls }
}

const row = (id: number) => within(screen.getByTestId(`recording-row-${id}`))
const findRow = async (id: number) => within(await screen.findByTestId(`recording-row-${id}`))
/** 줄의 재생 단추를 누르고 재생이 시작될 때까지 기다린다. */
async function playRow(user: ReturnType<typeof renderScreen>['user'], id: number) {
  await user.click(await (await findRow(id)).findByRole('button', { name: '재생' }))
  await soundOn(id)
}
/** 그 줄의 소리가 실제로 나기 시작할 때까지 기다린다 — 「일시 정지」는 주소를 받기 전부터 보여 그것만으로는 모자란다(WP-3369). */
async function soundOn(id: number) {
  await waitFor(() => {
    expect(row(id).getByRole('button', { name: '일시 정지' })).toBeInTheDocument()
    expect(audioEl().src).not.toBe('')
    expect(audioEl().paused).toBe(false)
  })
}
const audioEl = () => document.querySelector('audio') as HTMLAudioElement
/** 미디어 키처럼 단추를 거치지 않은 재생 — 요소가 스스로 돌고 브라우저처럼 play → playing 을 알린다(WP-3377). */
async function mediaPlay() {
  await mediaPlayWithoutSound()
  fireEvent.playing(audioEl())
}
/** 미디어 키 재생이 소리가 나기 전에 거절되는 경우 — play 만 오고 playing 은 오지 않는다. */
async function mediaPlayWithoutSound() {
  await audioEl().play()
  fireEvent.play(audioEl())
}
/** 미디어 키처럼 단추를 거치지 않은 정지. */
function mediaPause() {
  audioEl().pause()
  fireEvent.pause(audioEl())
}
const slider = (id: number) => row(id).getByRole('slider', { name: '재생 위치' })

beforeEach(() => {
  mockUploads = []
  // 녹음이 있으면 칸이 회의록 상태(WP-3234)를 묻는다 — 여기선 작업 없음. 판정은 MinutesButton.test.tsx.
  server.use(
    http.get(`${API}/pages/${PAGE}/minutes`, () => HttpResponse.json(wikiMinutes())),
  )
  // 진짜 요소처럼 paused 가 재생·정지를 따라간다 — 재생기가 pause 이벤트 때 정말 멈췄는지를 이 값으로 가른다(WP-3299).
  let paused = true
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(async () => {
    paused = false
  })
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {
    paused = true
  })
  vi.spyOn(HTMLMediaElement.prototype, 'paused', 'get').mockImplementation(() => paused)
})
afterEach(() => vi.restoreAllMocks())

describe('WikiRecordingSection', () => {
  test('녹음이 없으면 칸이 없다', async () => {
    renderScreen(<WikiRecordingSection pageId={PAGE} minutesBlocked={false} barSlot={null} canEdit />, {
      handlers: [listHandler(() => [])],
    })
    await waitFor(() => expect(document.querySelector('audio')).not.toBeNull())
    expect(screen.queryByRole('heading', { name: '녹음' })).toBeNull()
  })

  test('보기 권한에는 올리기·삭제가 없다', async () => {
    const { user } = renderScreen(<WikiRecordingSection pageId={PAGE} minutesBlocked={false} barSlot={null} canEdit={false} />, {
      handlers: [listHandler(() => [rec(1, { diarized: true }), rec(2, { status: 'FAILED', canRetry: true })])],
    })
    await screen.findByRole('heading', { name: '녹음' })
    await user.click(row(1).getByRole('button', { name: '녹음 메뉴' }))
    expect(await screen.findByRole('menuitem', { name: '소리 내려받기' })).toBeInTheDocument()
    for (const name of ['삭제', '시각 고치기', '화자 이름', '다시 변환']) expect(screen.queryByRole('menuitem', { name })).toBeNull()
    expect(screen.queryByRole('button', { name: /다시 시도/ })).toBeNull()
    expect(screen.getByText('변환 실패')).toBeInTheDocument()
  })

  test('상태마다 문구가 보인다', async () => {
    renderScreen(<WikiRecordingSection pageId={PAGE} minutesBlocked={false} barSlot={null} canEdit />, {
      handlers: [
        listHandler(() => [
          rec(1, { status: 'UPLOADING', utteranceCount: 0 }),
          rec(2, { status: 'CONVERTING', utteranceCount: 0 }),
          rec(3, { status: 'FAILED', canRetry: true, utteranceCount: 0 }),
          rec(4, { status: 'FAILED', canRetry: false, utteranceCount: 0 }),
          rec(5, { utteranceCount: 0 }),
          rec(6, { audioDeletedAt: '2026-12-01T00:00:00Z' }),
          rec(7),
        ]),
      ],
    })
    await screen.findByText('올리는 중')
    for (const text of ['변환 중', '변환 실패 · 다시 시도', '변환 실패', '음성 없음', '소리 보관 기간 만료'])
      expect(screen.getByText(text)).toBeInTheDocument()
    expect(row(4).queryByRole('button', { name: /다시 시도/ })).toBeNull()
    for (const id of [1, 2, 3]) {
      expect(row(id).queryByRole('button', { name: '재생' })).toBeNull()
      expect(row(id).queryByRole('button', { name: '전문' })).toBeNull()
    }
    expect(row(5).getByRole('button', { name: '재생' })).toBeInTheDocument()
    expect(row(5).queryByRole('button', { name: '전문' })).toBeNull()
    expect(row(7).getByRole('button', { name: '전문' })).toBeInTheDocument()
  })

  test('다시 시도를 누르면 retry 를 부른다', async () => {
    let retries = 0
    const { user } = renderScreen(<WikiRecordingSection pageId={PAGE} minutesBlocked={false} barSlot={null} canEdit />, {
      handlers: [
        listHandler(() => [rec(3, { status: 'FAILED', canRetry: true })]),
        http.post(`${API}/recordings/3/retry`, () => {
          retries++
          return new HttpResponse(null, { status: 204 })
        }),
      ],
    })
    await user.click(await screen.findByRole('button', { name: /다시 시도/ }))
    await waitFor(() => expect(retries).toBe(1))
  })

  test('··· 메뉴에 소리 삭제 예정일을 보인다', async () => {
    const { user } = renderScreen(<WikiRecordingSection pageId={PAGE} minutesBlocked={false} barSlot={null} canEdit />, {
      handlers: [listHandler(() => [rec(1, { audioExpiresAt: '2027-03-22T05:00:00Z' }), rec(2)])],
    })
    await screen.findByTestId('recording-row-1')
    await user.click(row(1).getByRole('button', { name: '녹음 메뉴' }))
    expect(await screen.findByText('3월 22일 소리 삭제')).toBeInTheDocument()
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByText('3월 22일 소리 삭제')).toBeNull())
    await user.click(row(2).getByRole('button', { name: '녹음 메뉴' }))
    await screen.findByRole('menuitem', { name: '삭제' })
    expect(screen.queryByText(/소리 삭제$/)).toBeNull()
  })

  test('소리가 지워진 줄은 재생이 없고 전문은 열린다', async () => {
    const { user } = renderScreen(<WikiRecordingSection pageId={PAGE} minutesBlocked={false} barSlot={null} canEdit />, {
      handlers: [
        listHandler(() => [rec(1, { audioDeletedAt: '2026-12-01T00:00:00Z' })]),
        http.get(`${API}/recordings/1/utterances`, () =>
          HttpResponse.json({
            items: [utt(1, 1122000, null, '배포는 금요일에 합니다')],
            next: null,
          }),
        ),
      ],
    })
    await screen.findByText('소리 보관 기간 만료')
    expect(row(1).queryByRole('button', { name: '재생' })).toBeNull()
    await user.click(row(1).getByRole('button', { name: '전문' }))
    expect(await screen.findByText('배포는 금요일에 합니다')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '18:42' })).toBeNull()
    expect(screen.getByText('18:42')).toBeInTheDocument()
    await user.click(row(1).getByRole('button', { name: '녹음 메뉴' }))
    await screen.findByRole('menuitem', { name: '삭제' })
    for (const name of ['소리 내려받기', '다시 변환']) expect(screen.queryByRole('menuitem', { name })).toBeNull()
  })

  test('시각을 누르면 그 자리부터 재생한다', async () => {
    const pb = playbackHandler()
    const { user } = renderScreen(<WikiRecordingSection pageId={PAGE} minutesBlocked={false} barSlot={null} canEdit />, {
      handlers: [
        listHandler(() => [rec(1)]),
        pb.h,
        http.get(`${API}/recordings/1/utterances`, () =>
          HttpResponse.json({
            items: [utt(1, 1122000, null, '안건 확인')],
            next: null,
          }),
        ),
      ],
    })
    await user.click(await (await findRow(1)).findByRole('button', { name: '전문' }))
    await user.click(await screen.findByRole('button', { name: '18:42' }))
    await waitFor(() => expect(audioEl().src).toContain('/play/token1'))
    expect(pb.calls).toEqual([1])
    expect(audioEl().currentTime).toBe(1122)
    expect(HTMLMediaElement.prototype.play).toHaveBeenCalled()
  })

  test('재생 주소가 만료되면 다시 받아 듣던 자리에서 잇는다', async () => {
    const pb = playbackHandler()
    const { user } = renderScreen(<WikiRecordingSection pageId={PAGE} minutesBlocked={false} barSlot={null} canEdit />, { handlers: [listHandler(() => [rec(1)]), pb.h] })
    await user.click(await (await findRow(1)).findByRole('button', { name: '재생' }))
    await waitFor(() => expect(audioEl().src).toContain('/play/token1'))
    audioEl().currentTime = 300
    fireEvent.error(audioEl())
    await waitFor(() => expect(pb.calls).toHaveLength(2))
    await waitFor(() => expect(audioEl().src).toContain('/play/token2'))
    expect(audioEl().currentTime).toBe(300)
    // 바로 또 실패하면 더 받지 않고 멈춘다.
    fireEvent.error(audioEl())
    await new Promise((r) => setTimeout(r, 100))
    expect(pb.calls).toHaveLength(2)
    expect(row(1).getByRole('button', { name: '재생' })).toBeInTheDocument()
  })

  test('소리가 이미 지워졌다는 409 면 목록을 다시 받는다', async () => {
    let lists = 0
    const { user } = renderScreen(<WikiRecordingSection pageId={PAGE} minutesBlocked={false} barSlot={null} canEdit />, {
      handlers: [
        http.get(`${API}/pages/${PAGE}/recordings`, () => {
          lists++
          return HttpResponse.json({ usable: true, items: [rec(1)] })
        }),
        http.post(`${API}/recordings/1/playback-url`, () =>
          HttpResponse.json(
            {
              message: '소리가 지워졌습니다',
              errors: { code: 'RECORDING_AUDIO_DELETED' },
            },
            { status: 409 },
          ),
        ),
      ],
    })
    await user.click(await (await findRow(1)).findByRole('button', { name: '재생' }))
    await waitFor(() => expect(lists).toBe(2))
    expect(audioEl().src).toBe('')
  })

  test('시각 고치기는 고른 시각을 ISO 로 PATCH 한다', async () => {
    const bodies: unknown[] = []
    const { user } = renderScreen(<WikiRecordingSection pageId={PAGE} minutesBlocked={false} barSlot={null} canEdit />, {
      handlers: [
        listHandler(() => [rec(1)]),
        http.patch(`${API}/recordings/1`, async ({ request }) => {
          bodies.push(await request.json())
          return HttpResponse.json(rec(1))
        }),
      ],
    })
    await screen.findByTestId('recording-row-1')
    await user.click(row(1).getByRole('button', { name: '녹음 메뉴' }))
    await user.click(await screen.findByRole('menuitem', { name: '시각 고치기' }))
    fireEvent.change(await screen.findByLabelText('녹음 시작 시각'), {
      target: { value: '2026-12-22T09:05' },
    })
    await user.click(screen.getByRole('button', { name: '저장' }))
    await waitFor(() => expect(bodies).toEqual([{ startedAt: new Date(2026, 11, 22, 9, 5).toISOString() }]))
  })

  // 시각 고치기 창의 Enter 제출(WP-3427) — 「저장」 단추와 같게 동작하는지, 보내지 말아야 할 때는 안 보내는지.
  describe('시각 고치기 Enter', () => {
    /** 창을 열고 값을 채운다 — PATCH 본문을 모으고, firstStatus 를 주면 첫 요청만 그 코드로 실패한다. */
    async function openTimeDialog(value: string, firstStatus?: number, gate?: Promise<void>) {
      const bodies: unknown[] = []
      const { user } = renderScreen(<WikiRecordingSection pageId={PAGE} minutesBlocked={false} barSlot={null} canEdit />, {
        handlers: [
          listHandler(() => [rec(1)]),
          http.patch(`${API}/recordings/1`, async ({ request }) => {
            bodies.push(await request.json())
            await gate
            if (firstStatus && bodies.length === 1) return HttpResponse.json({ message: '저장 실패' }, { status: firstStatus })
            return HttpResponse.json(rec(1))
          }),
        ],
      })
      await screen.findByTestId('recording-row-1')
      await user.click(row(1).getByRole('button', { name: '녹음 메뉴' }))
      await user.click(await screen.findByRole('menuitem', { name: '시각 고치기' }))
      const input = await screen.findByLabelText('녹음 시작 시각')
      fireEvent.change(input, { target: { value } })
      return { input, bodies, user }
    }
    const PAYLOAD = { startedAt: new Date(2026, 11, 22, 9, 5).toISOString() }

    test('Enter → 단추와 같은 값으로 한 번 PATCH 하고 닫는다', async () => {
      const { input, bodies } = await openTimeDialog('2026-12-22T09:05')
      fireEvent.keyDown(input, { key: 'Enter' })
      await waitFor(() => expect(screen.queryByLabelText('녹음 시작 시각')).toBeNull())
      expect(bodies).toEqual([PAYLOAD])
    })

    test('같은 틱 Enter 두 번 → 한 번만 보낸다', async () => {
      const { input, bodies } = await openTimeDialog('2026-12-22T09:05')
      pressEnterTwiceSameTick(input)
      await waitFor(() => expect(screen.queryByLabelText('녹음 시작 시각')).toBeNull())
      await settleAbsence(50)
      expect(bodies).toHaveLength(1)
    })

    test('빈 시각에서 Enter → 보내지 않는다', async () => {
      const { input, bodies } = await openTimeDialog('')
      fireEvent.keyDown(input, { key: 'Enter' })
      await settleAbsence(50)
      expect(bodies).toEqual([])
    })

    test('500 으로 실패하면 Enter 로 다시 보낸다', async () => {
      const { input, bodies } = await openTimeDialog('2026-12-22T09:05', 500)
      fireEvent.keyDown(input, { key: 'Enter' })
      await waitFor(() => expect(screen.getByRole('button', { name: '저장' })).toBeEnabled())
      await waitFor(() => expect(bodies).toHaveLength(1))
      await settleAbsence(50)
      fireEvent.keyDown(input, { key: 'Enter' })
      await waitFor(() => expect(bodies).toEqual([PAYLOAD, PAYLOAD]))
    })

    test('저장하는 동안 시각 칸을 잠그고 단추는 초점을 지킨다 — 실패하면 풀린다', async () => {
      const gate = createGate()
      const { input, user } = await openTimeDialog('2026-12-22T09:05', 500, gate.opened)
      const save = screen.getByRole('button', { name: '저장' })
      await user.click(save)
      expectBusyButton(save)
      expect(input).toHaveAttribute('readonly')
      gate.release()
      await waitFor(() => expectReadyButton(save))
      expect(save).toHaveFocus()
      expect(input).not.toHaveAttribute('readonly')
    })
  })

  test('음성 없음 줄에도 다시 변환이 있고, 올리는 중 줄에는 삭제가 없다', async () => {
    mockUploads = [{ pageId: PAGE, recordingId: 2, percent: 10 }]
    const { user } = renderScreen(<WikiRecordingSection pageId={PAGE} minutesBlocked={false} barSlot={null} canEdit />, {
      handlers: [listHandler(() => [rec(1, { utteranceCount: 0 }), rec(2, { status: 'UPLOADING', utteranceCount: 0 })])],
    })
    await screen.findByTestId('recording-row-1')
    await user.click(row(1).getByRole('button', { name: '녹음 메뉴' }))
    expect(await screen.findByRole('menuitem', { name: '다시 변환' })).toBeInTheDocument()
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('menuitem', { name: '다시 변환' })).toBeNull())
    // 올리는 중 줄은 편집 항목이 없어 메뉴 단추 자체가 없다(「올리기 취소」 가 대신한다).
    expect(row(2).queryByRole('button', { name: '녹음 메뉴' })).toBeNull()
    expect(row(2).getByRole('button', { name: '올리기 취소' })).toBeInTheDocument()
  })

  test('다른 녹음을 재생하면 앞의 것이 멈춘다', async () => {
    const pb = playbackHandler()
    const { user } = renderScreen(<WikiRecordingSection pageId={PAGE} minutesBlocked={false} barSlot={null} canEdit />, { handlers: [listHandler(() => [rec(1), rec(2)]), pb.h] })
    await user.click(await (await findRow(1)).findByRole('button', { name: '재생' }))
    await soundOn(1)
    await user.click(row(2).getByRole('button', { name: '재생' }))
    await soundOn(2)
    expect(row(1).getByRole('button', { name: '재생' })).toBeInTheDocument()
    expect(document.querySelectorAll('audio')).toHaveLength(1)
  })

  test('재생 중인 녹음을 다시 변환하면 재생이 멈춘다', async () => {
    const pb = playbackHandler()
    let status: Recording['status'] = 'READY'
    const { user } = renderScreen(<WikiRecordingSection pageId={PAGE} minutesBlocked={false} barSlot={null} canEdit />, {
      handlers: [
        listHandler(() => [rec(1, { status })]),
        pb.h,
        http.post(`${API}/recordings/1/retry`, () => {
          status = 'CONVERTING'
          return new HttpResponse(null, { status: 204 })
        }),
      ],
    })
    await user.click(await (await findRow(1)).findByRole('button', { name: '재생' }))
    await soundOn(1)
    const pause = vi.mocked(HTMLMediaElement.prototype.pause)
    pause.mockClear()
    await user.click(row(1).getByRole('button', { name: '녹음 메뉴' }))
    await user.click(await screen.findByRole('menuitem', { name: '다시 변환' }))
    await waitFor(() => expect(pause).toHaveBeenCalled())
    await waitFor(() => expect(row(1).queryByRole('button', { name: '일시 정지' })).toBeNull())
  })

  // 목록을 다시 받기 전에 멈춰야 한다 — 늦으면 줄이 먼저 바뀌어, 내가 한 일을 「지워진 녹음입니다」 로 알린다(WP-3377).
  test.each([
    { how: '지우면', menu: '삭제', after: () => [] },
    { how: '다시 변환하면', menu: '다시 변환', after: () => [rec(1, { status: 'CONVERTING' })] },
  ])('소리 주소를 받는 중인 녹음을 내가 $how 받기를 버리고 안내하지 않는다', async ({ menu, after }) => {
    const toastInfo = vi.spyOn(toast, 'info')
    const held = gate()
    const relist = gate()
    let done = false
    const pb = playbackHandler()
    const accept = () => {
      done = true
      return new HttpResponse(null, { status: 204 })
    }
    const { user, queryClient } = renderScreen(<WikiRecordingSection pageId={PAGE} minutesBlocked={false} barSlot={null} canEdit />, {
      handlers: [
        http.get(`${API}/pages/${PAGE}/recordings`, async () => {
          if (done) await relist.promise
        }),
        listHandler(() => (done ? after() : [rec(1)])),
        // 아무것도 돌려주지 않으면 msw 가 다음 핸들러(token 발급)로 넘긴다.
        http.post(`${API}/recordings/1/playback-url`, async () => {
          await held.promise
        }),
        pb.h,
        http.delete(`${API}/recordings/1`, accept),
        http.post(`${API}/recordings/1/retry`, accept),
      ],
    })
    await user.click(await (await findRow(1)).findByRole('button', { name: '재생' }))
    await row(1).findByRole('button', { name: '일시 정지' })
    await user.click(row(1).getByRole('button', { name: '녹음 메뉴' }))
    await user.click(await screen.findByRole('menuitem', { name: menu }))
    if (menu === '삭제') await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '삭제' }))
    // 새 목록이 아직 오지 않았는데도 이미 멈춰 있다.
    expect(await row(1).findByRole('button', { name: '재생' })).toBeInTheDocument()
    relist.release()
    held.release()
    await waitFor(() => expect(done && queryClient.isFetching() === 0).toBe(true))
    await settleAbsence()
    expect(toastInfo).not.toHaveBeenCalled()
    expect(HTMLMediaElement.prototype.play).not.toHaveBeenCalled()
  })

  test('녹음을 지우는 사이 다른 녹음을 틀었으면 그 재생은 이어진다', async () => {
    const removing = gate()
    let removed = false
    const { user, queryClient } = renderScreen(<WikiRecordingSection pageId={PAGE} minutesBlocked={false} barSlot={null} canEdit />, {
      handlers: [
        listHandler(() => (removed ? [rec(2)] : [rec(1), rec(2)])),
        playbackHandler().h,
        http.delete(`${API}/recordings/1`, async () => {
          await removing.promise
          removed = true
          return new HttpResponse(null, { status: 204 })
        }),
      ],
    })
    await playRow(user, 1)
    await user.click(row(1).getByRole('button', { name: '녹음 메뉴' }))
    await user.click(await screen.findByRole('menuitem', { name: '삭제' }))
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '삭제' }))
    await playRow(user, 2)
    removing.release()
    await waitFor(() => expect(screen.queryByTestId('recording-row-1')).toBeNull())
    await waitFor(() => expect(queryClient.isFetching()).toBe(0))
    expect(audioEl().paused).toBe(false)
    expect(row(2).getByRole('button', { name: '일시 정지' })).toBeInTheDocument()
  })

  test('화자 이름을 바꾸면 그 화자의 모든 줄이 바뀐다', async () => {
    let renamed = false
    const bodies: unknown[] = []
    const { user } = renderScreen(<WikiRecordingSection pageId={PAGE} minutesBlocked={false} barSlot={null} canEdit />, {
      handlers: [
        listHandler(() => [
          rec(1, {
            diarized: true,
            speakers: renamed ? [{ no: 1, name: '김민수', userId: null }] : [],
          }),
        ]),
        http.get(`${API}/recordings/1/utterances`, () =>
          HttpResponse.json({
            items: [utt(1, 0, 1, '하나'), utt(2, 6000, 1, '둘'), utt(3, 12000, 1, '셋')],
            next: null,
          }),
        ),
        http.put(`${API}/recordings/1/speakers/1`, async ({ request }) => {
          bodies.push(await request.json())
          renamed = true
          return HttpResponse.json(rec(1))
        }),
        http.get('/api/v1/members', () =>
          HttpResponse.json({
            content: [],
            totalElements: 0,
            totalPages: 0,
            number: 0,
            size: 20,
          }),
        ),
      ],
    })
    await user.click(await (await findRow(1)).findByRole('button', { name: '전문' }))
    await user.click((await screen.findAllByRole('button', { name: '화자 1' }))[0])
    const input = await screen.findByRole('textbox', { name: '화자 이름' })
    await user.clear(input)
    await user.type(input, '김민수')
    await user.click(screen.getByRole('button', { name: '저장' }))
    await waitFor(() => expect(bodies).toEqual([{ name: '김민수' }]))
    await waitFor(() => expect(screen.getAllByRole('button', { name: '김민수' })).toHaveLength(3))
  })

  test('구성원을 고르면 PUT 본문에 userId 가 실린다', async () => {
    const bodies: unknown[] = []
    const member = {
      userId: 42,
      username: 'minsu',
      name: '김민수',
      email: null,
      title: null,
      kind: 'HUMAN',
      active: true,
      membershipRole: null,
      membershipStatus: null,
    }
    const { user } = renderScreen(<WikiRecordingSection pageId={PAGE} minutesBlocked={false} barSlot={null} canEdit />, {
      handlers: [
        listHandler(() => [rec(1, { diarized: true })]),
        http.get(`${API}/recordings/1/utterances`, () => HttpResponse.json({ items: [utt(1, 0, 1, '하나')], next: null })),
        http.put(`${API}/recordings/1/speakers/1`, async ({ request }) => {
          bodies.push(await request.json())
          return HttpResponse.json(rec(1))
        }),
        http.get('/api/v1/members', () =>
          HttpResponse.json({
            content: [member],
            totalElements: 1,
            totalPages: 1,
            number: 0,
            size: 20,
          }),
        ),
      ],
    })
    await user.click(await (await findRow(1)).findByRole('button', { name: '전문' }))
    await user.click(await screen.findByRole('button', { name: '화자 1' }))
    await user.click(await screen.findByRole('button', { name: '구성원에서 고르기' }))
    await user.click(await screen.findByTestId('member-search-row-42'))
    expect(await screen.findByRole('textbox', { name: '화자 이름' })).toHaveValue('김민수')
    await user.click(screen.getByRole('button', { name: '저장' }))
    await waitFor(() => expect(bodies).toEqual([{ name: '김민수', userId: 42 }]))
  })

  test('이름 없는 화자는 화자 N 으로 보인다', async () => {
    const { user } = renderScreen(<WikiRecordingSection pageId={PAGE} minutesBlocked={false} barSlot={null} canEdit={false} />, {
      handlers: [
        listHandler(() => [rec(1, { diarized: true, speakers: [] })]),
        http.get(`${API}/recordings/1/utterances`, () =>
          HttpResponse.json({
            items: [utt(1, 0, 2, '안녕하세요')],
            next: null,
          }),
        ),
      ],
    })
    await user.click(await (await findRow(1)).findByRole('button', { name: '전문' }))
    expect(await screen.findByText('화자 2')).toBeInTheDocument()
  })

  test('diarized=false 면 화자 칸이 없다', async () => {
    const { user } = renderScreen(<WikiRecordingSection pageId={PAGE} minutesBlocked={false} barSlot={null} canEdit />, {
      handlers: [
        listHandler(() => [rec(1, { diarized: false })]),
        http.get(`${API}/recordings/1/utterances`, () =>
          HttpResponse.json({
            items: [utt(1, 0, 1, '안녕하세요')],
            next: null,
          }),
        ),
      ],
    })
    await user.click(await (await findRow(1)).findByRole('button', { name: '전문' }))
    await screen.findByText('안녕하세요')
    expect(screen.queryByText('화자 1')).toBeNull()
  })

  test('전문은 끝까지 스크롤하면 이어서 불러온다', async () => {
    const io = controlIntersection()
    const afters: (string | null)[] = []
    const { user } = renderScreen(<WikiRecordingSection pageId={PAGE} minutesBlocked={false} barSlot={null} canEdit />, {
      handlers: [
        listHandler(() => [rec(1)]),
        http.get(`${API}/recordings/1/utterances`, ({ request }) => {
          const after = new URL(request.url).searchParams.get('after')
          afters.push(after)
          return HttpResponse.json(
            after == null
              ? {
                  items: [utt(1, 0, null, '첫 줄'), utt(200, 6000, null, '둘째 줄')],
                  next: 200,
                }
              : { items: [utt(201, 12000, null, '셋째 줄')], next: null },
          )
        }),
      ],
    })
    await user.click(await (await findRow(1)).findByRole('button', { name: '전문' }))
    await screen.findByText('둘째 줄')
    await io.setUntil(() => expect(screen.getByText('셋째 줄')).toBeInTheDocument())
    expect(afters).toEqual([null, '200'])
    expect(screen.getByText('첫 줄')).toBeInTheDocument()
    // 마지막 쪽 뒤에도 잘못 지켜본다면 그 지켜보기가 붙을 틈을, 요청을 보낸다면 닿을 틈을 준 뒤에 센다(WP-3288).
    await settleAbsence(50)
    io.set(() => true)
    await settleAbsence(50)
    expect(afters).toHaveLength(2)
  })

  test('이 브라우저가 올리는 중이면 퍼센트를 보인다', async () => {
    mockUploads = [{ pageId: PAGE, recordingId: 5, percent: 42 }]
    renderScreen(<WikiRecordingSection pageId={PAGE} minutesBlocked={false} barSlot={null} canEdit />, {
      handlers: [listHandler(() => [rec(5, { status: 'UPLOADING' }), rec(6, { status: 'UPLOADING' })])],
    })
    expect(await (await findRow(5)).findByText('올리는 중 42%')).toBeInTheDocument()
    expect(row(6).getByText('올리는 중')).toBeInTheDocument()
    // 이 브라우저가 쥔 5번만 취소할 수 있다 — 다른 편집자가 올리는 6번에는 없다.
    expect(row(5).getByRole('button', { name: '올리기 취소' })).toBeInTheDocument()
    expect(row(6).queryByRole('button', { name: '올리기 취소' })).toBeNull()
  })

  test('삭제는 확인 뒤 DELETE 한다', async () => {
    let deletes = 0
    const { user } = renderScreen(<WikiRecordingSection pageId={PAGE} minutesBlocked={false} barSlot={null} canEdit />, {
      handlers: [
        listHandler(() => [rec(1)]),
        http.delete(`${API}/recordings/1`, () => {
          deletes++
          return new HttpResponse(null, { status: 204 })
        }),
      ],
    })
    await screen.findByTestId('recording-row-1')
    await user.click(row(1).getByRole('button', { name: '녹음 메뉴' }))
    await user.click(await screen.findByRole('menuitem', { name: '삭제' }))
    const dialog = await screen.findByRole('alertdialog')
    await user.click(within(dialog).getByRole('button', { name: '취소' }))
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
    expect(deletes).toBe(0)
    await user.click(row(1).getByRole('button', { name: '녹음 메뉴' }))
    await user.click(await screen.findByRole('menuitem', { name: '삭제' }))
    await user.click(
      within(await screen.findByRole('alertdialog')).getByRole('button', {
        name: '삭제',
      }),
    )
    await waitFor(() => expect(deletes).toBe(1))
  })

  describe('녹음 바꾸기', () => {
    /** 녹음 1을 재생해 300초 자리까지 듣는 화면을 만든다. 녹음 2의 주소 응답은 테스트가 정한다(token 핸들러보다 먼저 걸어 이긴다). */
    async function playFirst(second: () => Promise<Response> | Response) {
      const pb = playbackHandler()
      const view = renderScreen(<WikiRecordingSection pageId={PAGE} minutesBlocked={false} barSlot={null} canEdit />, {
        handlers: [listHandler(() => [rec(1), rec(2)]), http.post(`${API}/recordings/2/playback-url`, second), pb.h],
      })
      await playRow(view.user, 1)
      expect(audioEl().src).toContain('/play/token1')
      audioEl().currentTime = 300
      vi.mocked(HTMLMediaElement.prototype.pause).mockClear()
      return { pb, ...view }
    }
    const secondUrl = () => HttpResponse.json({ url: '/api/v1/public/wiki/recordings/play/second', expiresAt: '2026-12-23T00:00:00Z' })
    const secondFails = () => HttpResponse.json({}, { status: 500 })
    /** 녹음 2의 응답을 release() 를 부를 때까지 붙잡는다. */
    function heldSecond(response: () => Response = secondUrl) {
      const { promise, release } = gate()
      const respond = async () => {
        await promise
        return response()
      }
      return { respond, release }
    }

    test('다른 녹음의 주소를 받는 동안 앞 소리를 멈추고, 앞 소리의 위치를 새 막대에 쓰지 않는다', async () => {
      const held = heldSecond()
      const { user } = await playFirst(held.respond)
      await user.click(row(2).getByRole('button', { name: '재생' }))
      expect(HTMLMediaElement.prototype.pause).toHaveBeenCalled()
      fireEvent.timeUpdate(audioEl())
      expect(slider(2)).toHaveValue('0')
      fireEvent.playing(audioEl())
      // 받는 중이라 「일시 정지」이고, 앞 소리의 pause 이벤트가 늦게 와도 받는 중 표시는 남는다.
      expect(row(2).getByRole('button', { name: '일시 정지' })).toBeInTheDocument()
      fireEvent.pause(audioEl())
      expect(row(2).getByRole('button', { name: '일시 정지' })).toBeInTheDocument()
      // 받는 중에 옮긴 자리는 앞 녹음에 쓰지 않고, 주소가 오면 그 자리에서 시작한다.
      fireEvent.change(slider(2), { target: { value: '60000' } })
      expect(audioEl().currentTime).toBe(300)
      held.release()
      await waitFor(() => expect(audioEl().src).toContain('/play/second'))
      expect(audioEl().currentTime).toBe(60)
    })

    test('다른 녹음을 불러오지 못하면 멈춘 채로 두고, 앞 녹음을 다시 누르면 듣던 자리에서 잇는다', async () => {
      const toastError = vi.spyOn(toast, 'error')
      const { user, pb } = await playFirst(secondFails)
      await user.click(row(2).getByRole('button', { name: '재생' }))
      await waitFor(() => expect(toastError).toHaveBeenCalled())
      expect(HTMLMediaElement.prototype.pause).toHaveBeenCalled()
      for (const id of [1, 2]) expect(row(id).getByRole('button', { name: '재생' })).toBeInTheDocument()
      await user.click(row(1).getByRole('button', { name: '재생' }))
      await soundOn(1)
      expect(pb.calls).toEqual([1])
      expect(audioEl().currentTime).toBe(300)
    })

    test('불러오지 못한 녹음의 막대를 옮기면 앞 녹음의 자리는 그대로고, 다시 재생하면 옮긴 자리에서 시작한다', async () => {
      const toastError = vi.spyOn(toast, 'error')
      let fail = true
      const { user } = await playFirst(() => (fail ? secondFails() : secondUrl()))
      await user.click(row(2).getByRole('button', { name: '재생' }))
      await waitFor(() => expect(toastError).toHaveBeenCalled())
      fireEvent.change(slider(2), { target: { value: '60000' } })
      expect(slider(2)).toHaveValue('60000')
      expect(audioEl().currentTime).toBe(300)
      fail = false
      await user.click(row(2).getByRole('button', { name: '재생' }))
      await waitFor(() => expect(audioEl().src).toContain('/play/second'))
      expect(audioEl().currentTime).toBe(60)
    })

    test('주소를 받는 중에 올려 둔 녹음을 다시 재생하면 늦게 온 주소가 가로채지 않는다', async () => {
      const held = heldSecond()
      const { user, queryClient } = await playFirst(held.respond)
      await user.click(row(2).getByRole('button', { name: '재생' }))
      await user.click(row(1).getByRole('button', { name: '재생' }))
      held.release()
      // 늦게 온 응답까지 처리된 뒤(받는 중인 조회 없음)에 본다 — 시간으로 기다리면 느린 기계에서 거짓 통과한다.
      await waitFor(() => expect(queryClient.isFetching()).toBe(0))
      expect(audioEl().src).toContain('/play/token1')
      expect(row(1).getByRole('button', { name: '일시 정지' })).toBeInTheDocument()
      // 단추 밖에서 멈춰 본다 — 단추로 멈추면 버린 요청의 받는 중 표시가 남아 있어도 함께 풀려 드러나지 않는다.
      audioEl().pause()
      fireEvent.pause(audioEl())
      expect(row(1).getByRole('button', { name: '재생' })).toBeInTheDocument()
    })

    test('주소를 받아 튼 소리를 단추 밖에서 멈추면 재생 단추로 돌아온다', async () => {
      const { user } = await playFirst(secondUrl)
      await playRow(user, 2)
      // 미디어 키처럼 단추를 거치지 않은 정지 — 받는 중 표시가 남아 있으면 「일시 정지」로 굳는다.
      audioEl().pause()
      fireEvent.pause(audioEl())
      expect(row(2).getByRole('button', { name: '재생' })).toBeInTheDocument()
    })

    test('다른 녹음으로 바꾸는 중에 앞 녹음에서 오류가 나도 가로채지 않는다', async () => {
      const held = heldSecond()
      const { user, pb } = await playFirst(held.respond)
      await user.click(row(2).getByRole('button', { name: '재생' }))
      fireEvent.error(audioEl())
      held.release()
      // 앞 녹음을 다시 받기 시작했다면 그 요청이 녹음 2 의 응답을 버려 주소가 물리지 않는다.
      await waitFor(() => expect(audioEl().src).toContain('/play/second'))
      expect(pb.calls).toEqual([1])
    })

    test('소리 주소를 받는 동안 단추가 일시 정지이고, 누르면 요청을 버려 소리가 나지 않는다', async () => {
      const held = heldSecond()
      let asked = 0
      const { user, queryClient } = await playFirst(() => {
        asked++
        return held.respond()
      })
      const play = vi.mocked(HTMLMediaElement.prototype.play)
      play.mockClear()
      await user.click(row(2).getByRole('button', { name: '재생' }))
      await user.click(row(2).getByRole('button', { name: '일시 정지' }))
      expect(row(2).getByRole('button', { name: '재생' })).toBeInTheDocument()
      held.release()
      await waitFor(() => expect(queryClient.isFetching()).toBe(0))
      expect(audioEl().src).toContain('/play/token1')
      expect(play).not.toHaveBeenCalled()
      // 올려 둔 앞 녹음의 늦은 playing 은 화면의 녹음 2 에 섞지 않는다.
      fireEvent.playing(audioEl())
      expect(row(2).getByRole('button', { name: '재생' })).toBeInTheDocument()
      // 버린 요청이 받아 둔 주소는 캐시에 남아 다시 누르면 새로 받지 않고 바로 재생한다.
      await playRow(user, 2)
      expect(audioEl().src).toContain('/play/second')
      expect(asked).toBe(1)
    })

    test('받기를 멈춘 뒤 미디어 키로 앞 녹음을 다시 틀면 그 줄이 일시 정지로 바뀐다', async () => {
      const { user } = await playFirst(heldSecond().respond)
      await user.click(row(2).getByRole('button', { name: '재생' }))
      await user.click(row(2).getByRole('button', { name: '일시 정지' }))
      await mediaPlay()
      expect(row(1).getByRole('button', { name: '일시 정지' })).toBeInTheDocument()
      expect(slider(1)).toHaveValue('300000')
      expect(row(2).getByRole('button', { name: '재생' })).toBeInTheDocument()
    })

    test('주소를 받는 중에 미디어 키로 앞 녹음을 다시 틀었는데 받기가 실패해도 알리지 않고 앞 녹음이 이어진다', async () => {
      const toastError = vi.spyOn(toast, 'error')
      const held = heldSecond(secondFails)
      const { user, queryClient } = await playFirst(held.respond)
      await user.click(row(2).getByRole('button', { name: '재생' }))
      await mediaPlay()
      expect(row(1).getByRole('button', { name: '일시 정지' })).toBeInTheDocument()
      held.release()
      await waitFor(() => expect(queryClient.isFetching()).toBe(0))
      expect(toastError).not.toHaveBeenCalled()
      expect(row(1).getByRole('button', { name: '일시 정지' })).toBeInTheDocument()
      expect(row(2).getByRole('button', { name: '재생' })).toBeInTheDocument()
    })

    test('주소를 받는 중에 미디어 키로 앞 녹음을 다시 틀면 늦게 온 주소가 가로채지 않는다', async () => {
      const held = heldSecond()
      const { user, queryClient } = await playFirst(held.respond)
      await user.click(row(2).getByRole('button', { name: '재생' }))
      await mediaPlay()
      expect(row(1).getByRole('button', { name: '일시 정지' })).toBeInTheDocument()
      expect(row(2).getByRole('button', { name: '재생' })).toBeInTheDocument()
      held.release()
      await waitFor(() => expect(queryClient.isFetching()).toBe(0))
      expect(audioEl().src).toContain('/play/token1')
    })

    test('주소는 왔지만 소리가 아직 시작되지 않은 동안에도 일시 정지로 멈출 수 있다', async () => {
      const { user } = await playFirst(secondUrl)
      const starting = gate()
      vi.mocked(HTMLMediaElement.prototype.play).mockImplementationOnce(() => starting.promise)
      await user.click(row(2).getByRole('button', { name: '재생' }))
      await waitFor(() => expect(audioEl().src).toContain('/play/second'))
      vi.mocked(HTMLMediaElement.prototype.pause).mockClear()
      await user.click(row(2).getByRole('button', { name: '일시 정지' }))
      expect(HTMLMediaElement.prototype.pause).toHaveBeenCalled()
      starting.release()
      await settleAbsence(50)
      expect(row(2).getByRole('button', { name: '재생' })).toBeInTheDocument()
    })

    test('바꾸는 중에 소리가 깨진 앞 녹음도 다시 누르면 듣던 자리에서 잇는다', async () => {
      const { user, pb } = await playFirst(heldSecond().respond)
      await user.click(row(2).getByRole('button', { name: '재생' }))
      fireEvent.error(audioEl())
      await user.click(row(1).getByRole('button', { name: '재생' }))
      await waitFor(() => expect(audioEl().src).toContain('/play/token2'))
      expect(pb.calls).toEqual([1, 1])
      expect(audioEl().currentTime).toBe(300)
    })

    test('주소를 받는 중에 화면을 떠나면 늦게 온 주소로 재생하지 않는다', async () => {
      const held = heldSecond()
      const { user, unmount, queryClient } = await playFirst(held.respond)
      const audio = audioEl()
      await user.click(row(2).getByRole('button', { name: '재생' }))
      unmount()
      held.release()
      await waitFor(() => expect(queryClient.isFetching()).toBe(0))
      expect(audio.src).toContain('/play/token1')
    })

    test('주소를 받는 중에 화면을 떠나면 늦게 온 실패를 알리지 않는다', async () => {
      const toastError = vi.spyOn(toast, 'error')
      const held = heldSecond(secondFails)
      const { user, unmount, queryClient } = await playFirst(held.respond)
      await user.click(row(2).getByRole('button', { name: '재생' }))
      unmount()
      held.release()
      await waitFor(() => expect(queryClient.isFetching()).toBe(0))
      expect(toastError).not.toHaveBeenCalled()
    })

    /** 녹음 2의 막대를 60초로 골라 주소를 받는 중에서 시작한다. stop 이면 받기를 멈춘 뒤, 미디어 키로 앞 녹음을 튼다(WP-3377). */
    async function pulledAway(stop = false) {
      const held = heldSecond()
      const view = await playFirst(held.respond)
      fireEvent.change(slider(2), { target: { value: '60000' } })
      if (stop) await view.user.click(row(2).getByRole('button', { name: '일시 정지' }))
      await mediaPlay()
      expect(slider(2)).toHaveValue('60000')
      return { held, ...view }
    }

    test('주소를 받는 중에 미디어 키로 앞 녹음을 틀어도 고른 자리가 남아, 다시 누르면 거기서 시작한다', async () => {
      const { user, held } = await pulledAway()
      held.release()
      await playRow(user, 2)
      await waitFor(() => expect(audioEl().src).toContain('/play/second'))
      expect(audioEl().currentTime).toBe(60)
    })

    test('받기를 멈춘 뒤 미디어 키로 앞 녹음을 틀어도 고른 자리가 남는다', async () => {
      const { user, held } = await pulledAway(true)
      held.release()
      await playRow(user, 2)
      await waitFor(() => expect(audioEl().src).toContain('/play/second'))
      expect(audioEl().currentTime).toBe(60)
    })

    test('남은 자리가 있어도 막대로 다른 자리를 고르면 그 자리에서 시작하고, 남은 자리는 잊는다', async () => {
      const { user, held } = await pulledAway()
      held.release()
      fireEvent.change(slider(2), { target: { value: '120000' } })
      await waitFor(() => expect(audioEl().src).toContain('/play/second'))
      expect(audioEl().currentTime).toBe(120)
      await user.click(row(1).getByRole('button', { name: '재생' }))
      expect(slider(2)).toHaveValue('0')
    })

    test('화면이 다른 녹음일 때 깨진 앞 녹음을 미디어 키로 틀면 듣던 자리에서 새 주소로 잇는다', async () => {
      await playFirst(heldSecond().respond)
      fireEvent.change(slider(2), { target: { value: '60000' } })
      fireEvent.error(audioEl())
      await mediaPlayWithoutSound()
      await waitFor(() => expect(audioEl().src).toContain('/play/token2'))
      expect(audioEl().currentTime).toBe(300)
      expect(row(1).getByRole('button', { name: '일시 정지' })).toBeInTheDocument()
      expect(slider(2)).toHaveValue('60000')
    })

    test.each([
      { how: '다시 변환 중이 되면', after: () => [rec(1, { status: 'CONVERTING' })], notice: '녹음을 열 수 없습니다 · 변환 중' },
      { how: '지워지면', after: () => [], notice: '지워진 녹음입니다' },
    ])('소리 주소를 받는 중에 그 녹음이 $how 받기를 버리고 까닭을 알린다', async ({ after, notice }) => {
      const toastInfo = vi.spyOn(toast, 'info')
      const held = gate()
      let changed = false
      const pb = playbackHandler()
      const { user, queryClient } = renderScreen(<WikiRecordingSection pageId={PAGE} minutesBlocked={false} barSlot={null} canEdit />, {
        handlers: [
          listHandler(() => (changed ? after() : [rec(1)])),
          // 아무것도 돌려주지 않으면 msw 가 다음 핸들러(token 발급)로 넘긴다.
          http.post(`${API}/recordings/1/playback-url`, async () => {
            await held.promise
          }),
          pb.h,
        ],
      })
      await user.click(await (await findRow(1)).findByRole('button', { name: '재생' }))
      changed = true
      void queryClient.invalidateQueries()
      await waitFor(() => expect(toastInfo).toHaveBeenCalledWith(notice))
      expect(toastInfo).toHaveBeenCalledTimes(1)
      held.release()
      await waitFor(() => expect(queryClient.isFetching()).toBe(0))
      expect(HTMLMediaElement.prototype.play).not.toHaveBeenCalled()
    })
  })

  describe('소리 오류 뒤 다시 누르기', () => {
    /** 녹음 1을 재생해 300초 자리까지 듣는 화면을 만든다. fail(true) 인 동안 주소 발급이 500 이다. */
    async function playToError() {
      const pb = playbackHandler()
      let failing = false
      const view = renderScreen(<WikiRecordingSection pageId={PAGE} minutesBlocked={false} barSlot={null} canEdit />, {
        handlers: [
          listHandler(() => [rec(1)]),
          // 아무것도 돌려주지 않으면 msw 가 다음 핸들러(token 발급)로 넘긴다.
          http.post(`${API}/recordings/1/playback-url`, () => (failing ? HttpResponse.json({}, { status: 500 }) : undefined)),
          pb.h,
        ],
      })
      await playRow(view.user, 1)
      audioEl().currentTime = 300
      return { pb, fail: (v: boolean) => (failing = v), ...view }
    }

    test('주소 다시 받기까지 실패한 녹음을 다시 누르면 새 주소로 듣던 자리에서 잇는다', async () => {
      const toastError = vi.spyOn(toast, 'error')
      const { user, fail } = await playToError()
      fail(true)
      fireEvent.error(audioEl())
      await waitFor(() => expect(toastError).toHaveBeenCalled())
      expect(row(1).getByRole('button', { name: '재생' })).toBeInTheDocument()
      fail(false)
      await user.click(row(1).getByRole('button', { name: '재생' }))
      await waitFor(() => expect(audioEl().src).toContain('/play/token2'))
      expect(audioEl().currentTime).toBe(300)
    })

    /** 다음 주소 발급 한 번을 release() 까지 붙잡는다 — 아무것도 돌려주지 않아 token 핸들러가 잇는다. */
    function holdNextUrl() {
      const { promise, release } = gate()
      server.use(
        http.post(
          `${API}/recordings/1/playback-url`,
          async () => {
            await promise
          },
          { once: true },
        ),
      )
      return release
    }

    test('깨진 소리의 새 주소를 받는 동안 누르면 요청을 버리고, 다시 누르면 듣던 자리에서 잇는다', async () => {
      const { user, queryClient } = await playToError()
      const release = holdNextUrl()
      const play = vi.mocked(HTMLMediaElement.prototype.play)
      play.mockClear()
      fireEvent.error(audioEl())
      await user.click(await row(1).findByRole('button', { name: '일시 정지' }))
      expect(row(1).getByRole('button', { name: '재생' })).toBeInTheDocument()
      release()
      await waitFor(() => expect(queryClient.isFetching()).toBe(0))
      expect(audioEl().src).toContain('/play/token1')
      expect(play).not.toHaveBeenCalled()
      await user.click(row(1).getByRole('button', { name: '재생' }))
      await waitFor(() => expect(audioEl().src).toContain('/play/token2'))
      expect(audioEl().currentTime).toBe(300)
    })

    test('다시 받은 주소도 깨졌으면 다시 누를 때 새 주소를 받는다', async () => {
      const { user, pb, queryClient } = await playToError()
      fireEvent.error(audioEl())
      await waitFor(() => expect(audioEl().src).toContain('/play/token2'))
      fireEvent.error(audioEl())
      // 조회는 시작하는 즉시 셈에 들어가므로 바로 0 이면 더 받지 않은 것이다.
      expect(queryClient.isFetching()).toBe(0)
      expect(pb.calls).toHaveLength(2)
      await user.click(await (await findRow(1)).findByRole('button', { name: '재생' }))
      await waitFor(() => expect(audioEl().src).toContain('/play/token3'))
      expect(pb.calls).toHaveLength(3)
      expect(audioEl().currentTime).toBe(300)
    })

    test('멈췄다 다시 누르면 주소를 새로 받지 않는다', async () => {
      const { user, pb } = await playToError()
      await user.click(row(1).getByRole('button', { name: '일시 정지' }))
      await playRow(user, 1)
      expect(pb.calls).toEqual([1])
      expect(audioEl().currentTime).toBe(300)
    })

    /** 소리 오류를 내고 새 주소 tokenN 이 물려 재생이 시작될 때까지 기다린다. */
    async function errorToToken(n: number) {
      fireEvent.error(audioEl())
      await waitFor(() => expect(audioEl().src).toContain(`/play/token${n}`))
      await soundOn(1)
    }
    /** 재생이 시작돼 sec 초 자리까지 나아간 것처럼 이벤트를 낸다. */
    function playedTo(sec: number) {
      fireEvent.playing(audioEl())
      audioEl().currentTime = sec
      fireEvent.timeUpdate(audioEl())
    }

    test('재생 중에 깨지는 순간 브라우저가 이미 멈춘 것으로 알려도 새 주소로 잇는다', async () => {
      const { pb } = await playToError()
      // Chrome 은 네트워크 오류로 깨지면 error 를 처리하는 도중에 paused 를 true 로 바꾼다.
      audioEl().pause()
      await errorToToken(2)
      expect(audioEl().currentTime).toBe(300)
      expect(pb.calls).toHaveLength(2)
    })

    test('미디어 키처럼 단추 밖에서 멈춘 녹음도 소리 오류가 나면 저절로 재생하지 않는다', async () => {
      const { pb, queryClient } = await playToError()
      mediaPause()
      fireEvent.error(audioEl())
      expect(queryClient.isFetching()).toBe(0)
      expect(pb.calls).toHaveLength(1)
    })

    test('브라우저가 자동 재생을 막은 녹음은 소리 오류가 나도 다시 받지 않는다', async () => {
      const { pb, user, queryClient } = await playToError()
      vi.mocked(HTMLMediaElement.prototype.play).mockRejectedValueOnce(new DOMException('막힘', 'NotAllowedError'))
      fireEvent.error(audioEl())
      await waitFor(() => expect(audioEl().src).toContain('/play/token2'))
      await (await findRow(1)).findByRole('button', { name: '재생' })
      fireEvent.change(slider(1), { target: { value: '600000' } })
      fireEvent.error(audioEl())
      expect(queryClient.isFetching()).toBe(0)
      expect(pb.calls).toHaveLength(2)
      await user.click(row(1).getByRole('button', { name: '재생' }))
      await waitFor(() => expect(audioEl().src).toContain('/play/token3'))
    })

    test('미디어 키로 멈췄다가 미디어 키로 다시 튼 녹음은 깨지면 새 주소로 잇는다', async () => {
      const { pb } = await playToError()
      mediaPause()
      await mediaPlay()
      await errorToToken(2)
      expect(pb.calls).toHaveLength(2)
    })

    test('멈춘 녹음을 미디어 키로 틀었는데 소리가 나기 전에 거절되면 새 주소로 그 자리에서 잇는다', async () => {
      const { pb } = await playToError()
      mediaPause()
      await mediaPlayWithoutSound()
      await errorToToken(2)
      expect(audioEl().currentTime).toBe(300)
      expect(pb.calls).toHaveLength(2)
    })

    test('멈춰 둔 사이 깨진 녹음을 미디어 키로 틀면 새 주소로 그 자리에서 잇는다', async () => {
      const { pb } = await playToError()
      mediaPause()
      fireEvent.error(audioEl())
      await mediaPlayWithoutSound()
      await waitFor(() => expect(audioEl().src).toContain('/play/token2'))
      await soundOn(1)
      expect(audioEl().currentTime).toBe(300)
      expect(pb.calls).toHaveLength(2)
    })

    test('미디어 키로 튼 소리가 거듭 거절되면 한 번만 다시 받고 멈춘다', async () => {
      const { pb, queryClient } = await playToError()
      mediaPause()
      await mediaPlayWithoutSound()
      await errorToToken(2)
      fireEvent.error(audioEl())
      expect(queryClient.isFetching()).toBe(0)
      expect(pb.calls).toHaveLength(2)
      expect(row(1).getByRole('button', { name: '재생' })).toBeInTheDocument()
      // 요소도 멈춰 있어야 다음 미디어 키가 정지가 아니라 재생이 된다.
      expect(audioEl().paused).toBe(true)
    })

    test('깨진 소리를 다시 받는 중에 미디어 키로 틀어도 주소를 또 요청하지 않는다', async () => {
      const g = gate()
      let asked = 0
      const pb = playbackHandler()
      const { user } = renderScreen(<WikiRecordingSection pageId={PAGE} minutesBlocked={false} barSlot={null} canEdit />, {
        handlers: [
          listHandler(() => [rec(1)]),
          // 아무것도 돌려주지 않으면 msw 가 다음 핸들러(token 발급)로 넘긴다.
          http.post(`${API}/recordings/1/playback-url`, async () => {
            if (++asked > 1) await g.promise
          }),
          pb.h,
        ],
      })
      await playRow(user, 1)
      audioEl().currentTime = 300
      fireEvent.error(audioEl())
      mediaPause()
      await mediaPlayWithoutSound()
      await waitFor(() => expect(asked).toBe(2))
      g.release()
      await waitFor(() => expect(audioEl().src).toContain('/play/token2'))
      await soundOn(1)
      expect(asked).toBe(2)
    })

    test('깨진 녹음을 미디어 키로 튼 뒤 주소를 받는 중에 미디어 키로 멈추면 소리가 되살아나지 않는다', async () => {
      const { queryClient } = await playToError()
      const release = holdNextUrl()
      mediaPause()
      fireEvent.error(audioEl())
      await mediaPlayWithoutSound()
      await row(1).findByRole('button', { name: '일시 정지' })
      mediaPause()
      expect(row(1).getByRole('button', { name: '재생' })).toBeInTheDocument()
      const play = vi.mocked(HTMLMediaElement.prototype.play)
      play.mockClear()
      release()
      await waitFor(() => expect(queryClient.isFetching()).toBe(0))
      expect(play).not.toHaveBeenCalled()
    })

    test('재생 중에 깨져 브라우저가 멈춘 것은 다시 받기를 끊지 않는다', async () => {
      await playToError()
      const release = holdNextUrl()
      fireEvent.error(audioEl())
      mediaPause()
      release()
      await waitFor(() => expect(audioEl().src).toContain('/play/token2'))
      await soundOn(1)
    })

    test('이미 올려 둔 녹음을 다시 틀 때 브라우저가 막았으면 소리 오류가 나도 다시 받지 않는다', async () => {
      const { user, pb, queryClient } = await playToError()
      await user.click(row(1).getByRole('button', { name: '일시 정지' }))
      vi.mocked(HTMLMediaElement.prototype.play).mockRejectedValueOnce(new DOMException('막힘', 'NotAllowedError'))
      await user.click(row(1).getByRole('button', { name: '재생' }))
      await row(1).findByRole('button', { name: '재생' })
      fireEvent.error(audioEl())
      expect(queryClient.isFetching()).toBe(0)
      expect(pb.calls).toHaveLength(1)
    })

    test('일시 정지한 녹음은 소리 오류가 나도 저절로 재생하지 않고, 다시 누르면 새 주소로 그 자리에서 잇는다', async () => {
      const { user, pb, queryClient } = await playToError()
      await user.click(row(1).getByRole('button', { name: '일시 정지' }))
      fireEvent.change(slider(1), { target: { value: '600000' } })
      fireEvent.error(audioEl())
      expect(queryClient.isFetching()).toBe(0)
      expect(pb.calls).toEqual([1])
      expect(row(1).getByRole('button', { name: '재생' })).toBeInTheDocument()
      expect(slider(1)).toHaveValue('600000')
      await playRow(user, 1)
      expect(audioEl().src).toContain('/play/token2')
      expect(audioEl().currentTime).toBe(600)
    })

    test('새 주소를 물린 뒤 멈췄으면 그 소리가 깨져도 다시 받지 않는다', async () => {
      const { user, pb, queryClient } = await playToError()
      await errorToToken(2)
      await user.click(row(1).getByRole('button', { name: '일시 정지' }))
      fireEvent.error(audioEl())
      expect(queryClient.isFetching()).toBe(0)
      expect(pb.calls).toHaveLength(2)
    })

    test('같은 자리에서 거듭 깨지면 재생이 잠깐 시작됐어도 한 번만 다시 받고 멈춘다', async () => {
      const { pb, queryClient } = await playToError()
      await errorToToken(2)
      playedTo(302)
      fireEvent.error(audioEl())
      expect(queryClient.isFetching()).toBe(0)
      expect(pb.calls).toHaveLength(2)
      expect(row(1).getByRole('button', { name: '재생' })).toBeInTheDocument()
    })

    test('다시 받은 뒤 5초 넘게 들었으면 또 깨져도 다시 받는다', async () => {
      await playToError()
      await errorToToken(2)
      playedTo(306)
      await errorToToken(3)
      expect(audioEl().currentTime).toBe(306)
    })

    test('거듭 깨져 멈춘 뒤 막대를 옮기고 다시 누르면 옮긴 자리에서 한 번 더 다시 받는다', async () => {
      const { user } = await playToError()
      await errorToToken(2)
      fireEvent.error(audioEl())
      fireEvent.change(slider(1), { target: { value: '600000' } })
      await playRow(user, 1)
      // 앞 소리의 paused 가 false 로 남아 있어, 새 주소가 물렸는지는 src 로 기다린다.
      await waitFor(() => expect(audioEl().src).toContain('/play/token3'))
      expect(audioEl().currentTime).toBe(600)
      await errorToToken(4)
    })

    test('다시 받은 뒤 재생 중에 막대를 옮겼으면 깨졌을 때 다시 받는다', async () => {
      await playToError()
      await errorToToken(2)
      fireEvent.playing(audioEl())
      fireEvent.change(slider(1), { target: { value: '60000' } })
      await errorToToken(3)
      expect(audioEl().currentTime).toBe(60)
    })

    test('다시 받은 뒤 5초 넘게 들어 표시가 풀렸어도 일시 정지한 녹음은 다시 받지 않는다', async () => {
      const { user, pb, queryClient } = await playToError()
      await errorToToken(2)
      playedTo(306)
      await user.click(row(1).getByRole('button', { name: '일시 정지' }))
      fireEvent.error(audioEl())
      expect(queryClient.isFetching()).toBe(0)
      expect(pb.calls).toHaveLength(2)
    })

    /** 단추·막대를 거치지 않고(브라우저 미디어 컨트롤) sec 초 자리로 옮긴 것처럼 이벤트를 낸다. */
    function movedTo(sec: number) {
      audioEl().currentTime = sec
      fireEvent.seeking(audioEl())
      fireEvent.timeUpdate(audioEl())
    }

    test('다시 받은 뒤 미디어 컨트롤로 앞쪽으로 되돌려 5초 넘게 들었으면 또 깨져도 다시 받는다', async () => {
      await playToError()
      await errorToToken(2)
      fireEvent.playing(audioEl())
      movedTo(60)
      playedTo(63)
      playedTo(66)
      await errorToToken(3)
      expect(audioEl().currentTime).toBe(66)
    })

    test('다시 받은 뒤 자리를 옮긴 거리는 들은 시간으로 세지 않는다', async () => {
      const { pb, queryClient } = await playToError()
      await errorToToken(2)
      fireEvent.playing(audioEl())
      movedTo(60)
      playedTo(62)
      // 다시 받은 자리로 돌아오며 238초를 건너뛴다 — 실제로 들은 것은 2초뿐이다.
      movedTo(300)
      fireEvent.error(audioEl())
      expect(queryClient.isFetching()).toBe(0)
      expect(pb.calls).toHaveLength(2)
    })

    test('자리를 옮기는 중에 위치 알림이 먼저 와도 옮긴 거리를 들은 시간으로 세지 않는다', async () => {
      const { pb, queryClient } = await playToError()
      await errorToToken(2)
      playedTo(0)
      // 새 주소를 물린 브라우저가 듣던 자리로 옮기는 중 — seeking 이벤트보다 timeupdate 가 먼저 왔다.
      const seeking = vi.spyOn(HTMLMediaElement.prototype, 'seeking', 'get').mockReturnValue(true)
      audioEl().currentTime = 300
      fireEvent.timeUpdate(audioEl())
      seeking.mockReturnValue(false)
      fireEvent.timeUpdate(audioEl())
      fireEvent.error(audioEl())
      expect(queryClient.isFetching()).toBe(0)
      expect(pb.calls).toHaveLength(2)
    })

    test('다시 받은 뒤 위치가 0 으로 보이는 것만으로는 다시 받기를 또 허용하지 않는다', async () => {
      const { pb, queryClient } = await playToError()
      await errorToToken(2)
      playedTo(0)
      fireEvent.error(audioEl())
      expect(queryClient.isFetching()).toBe(0)
      expect(pb.calls).toHaveLength(2)
    })
  })

  describe('openAt', () => {
    /** 둘째 줄이 1122초 자리인 전문. */
    const twoLines = http.get(`${API}/recordings/1/utterances`, () =>
      HttpResponse.json({
        items: [utt(1, 0, null, '앞 줄', 1000000), utt(2, 1122000, null, '그 자리', 1130000)],
        next: null,
      }),
    )
    const expectHighlighted = async () => expect((await screen.findByText('그 자리')).closest('li')).toHaveAttribute('aria-current', 'true')
    function renderWithHandle(handlers: Parameters<typeof renderScreen>[1]) {
      const handle = createRef<RecordingSectionHandle>()
      const view = renderScreen(<WikiRecordingSection ref={handle} pageId={PAGE} minutesBlocked={false} barSlot={null} canEdit />, handlers)
      return { handle, ...view }
    }

    test('소리가 있으면 재생한다', async () => {
      const pb = playbackHandler()
      const { handle } = renderWithHandle({
        handlers: [listHandler(() => [rec(1)]), pb.h],
      })
      await screen.findByTestId('recording-row-1')
      handle.current?.openAt(1, 1122000)
      await waitFor(() => expect(audioEl().src).toContain('/play/token1'))
      expect(audioEl().currentTime).toBe(1122)
    })

    test('가리킨 자리의 주소를 받지 못한 뒤 재생을 누르면 그 자리부터 재생한다', async () => {
      const toastError = vi.spyOn(toast, 'error')
      const pb = playbackHandler()
      const { handle, user } = renderWithHandle({
        handlers: [listHandler(() => [rec(1)]), http.post(`${API}/recordings/1/playback-url`, () => HttpResponse.json({}, { status: 500 }), { once: true }), pb.h],
      })
      await screen.findByTestId('recording-row-1')
      handle.current?.openAt(1, 1122000)
      await waitFor(() => expect(toastError).toHaveBeenCalled())
      await user.click(row(1).getByRole('button', { name: '재생' }))
      await waitFor(() => expect(audioEl().src).toContain('/play/token1'))
      expect(audioEl().currentTime).toBe(1122)
    })

    test('소리가 없으면 전문의 그 자리를 연다', async () => {
      const { handle } = renderWithHandle({
        handlers: [
          listHandler(() => [rec(1, { audioDeletedAt: '2026-12-01T00:00:00Z' })]),
          twoLines,
        ],
      })
      await screen.findByTestId('recording-row-1')
      handle.current?.openAt(1, 1122000)
      await expectHighlighted()
    })

    test('재생한 녹음의 소리가 지워진 뒤 openAt 으로 열면 가리킨 줄을 강조한다', async () => {
      const pb = playbackHandler()
      let audioDeletedAt: string | null = null
      const { handle, user, queryClient } = renderWithHandle({
        handlers: [
          listHandler(() => [rec(1, { audioDeletedAt })]),
          pb.h,
          twoLines,
        ],
      })
      await playRow(user, 1)
      audioDeletedAt = '2026-12-01T00:00:00Z'
      await queryClient.invalidateQueries()
      await screen.findByText('소리 보관 기간 만료')
      handle.current?.openAt(1, 1122000)
      await expectHighlighted()
    })

    test('목록이 오기 전에 부르면 목록이 온 뒤 그 자리를 재생한다', async () => {
      const pb = playbackHandler()
      let release = () => {}
      const gate = new Promise<void>((resolve) => (release = resolve))
      let lists = 0
      const { handle } = renderWithHandle({
        handlers: [
          http.get(`${API}/pages/${PAGE}/recordings`, async () => {
            lists++
            await gate
            return HttpResponse.json({ usable: true, items: [rec(1)] })
          }),
          pb.h,
        ],
      })
      await waitFor(() => expect(lists).toBe(1))
      handle.current?.openAt(1, 1122000)
      expect(pb.calls).toEqual([])
      release()
      await waitFor(() => expect(audioEl().src).toContain('/play/token1'))
      expect(audioEl().currentTime).toBe(1122)
      expect(lists).toBe(1)
    })

    test('목록에 없는 녹음이면 다시 받아 열고, 그래도 없으면 아무것도 하지 않는다', async () => {
      const pb = playbackHandler()
      let items = [rec(1)]
      let lists = 0
      const { handle } = renderWithHandle({
        handlers: [
          listHandler(() => {
            lists++
            return items
          }),
          pb.h,
        ],
      })
      await screen.findByTestId('recording-row-1')
      handle.current?.openAt(2, 5000)
      await waitFor(() => expect(lists).toBe(2))
      // 다시 받은 응답이 처리될 틈을 준 뒤에도 아무 일이 없어야 한다.
      await new Promise((r) => setTimeout(r, 50))
      expect(pb.calls).toEqual([])
      expect(screen.queryByTestId(/^recording-transcript-/)).toBeNull()
      items = [rec(1), rec(3)]
      handle.current?.openAt(3, 7000)
      await waitFor(() => expect(audioEl().src).toContain('/play/token1'))
      expect(pb.calls).toEqual([3])
      expect(audioEl().currentTime).toBe(7)
    })

    test('목록을 다시 받지 못하면 알린다', async () => {
      let fail = false
      const { handle } = renderWithHandle({
        handlers: [
          http.get(`${API}/pages/${PAGE}/recordings`, () =>
            fail ? HttpResponse.json({}, { status: 500 }) : HttpResponse.json({ usable: true, items: [rec(1)] }),
          ),
        ],
      })
      await screen.findByTestId('recording-row-1')
      fail = true
      const toastError = vi.spyOn(toast, 'error')
      handle.current?.openAt(3, 7000)
      await waitFor(() => expect(toastError).toHaveBeenCalled())
    })

    test('목록을 기다리는 사이 사람이 다른 녹음을 재생하면 그 재생을 지킨다', async () => {
      const pb = playbackHandler()
      let release = () => {}
      const gate = new Promise<void>((resolve) => (release = resolve))
      let lists = 0
      const { handle, user } = renderWithHandle({
        handlers: [
          http.get(`${API}/pages/${PAGE}/recordings`, async () => {
            if (++lists > 1) await gate
            return HttpResponse.json({ usable: true, items: lists > 1 ? [rec(1), rec(2)] : [rec(1)] })
          }),
          pb.h,
        ],
      })
      await screen.findByTestId('recording-row-1')
      handle.current?.openAt(2, 5000)
      await user.click(row(1).getByRole('button', { name: '재생' }))
      release()
      await screen.findByTestId('recording-row-2')
      await waitFor(() => expect(audioEl().src).toContain('/play/token1'))
      expect(pb.calls).toEqual([1])
    })

    /** 녹음 1 을 듣다가 아직 목록에 없는 녹음 2 의 5초 자리를 근거로 연 상태 — releaseList() 가 녹음 2 가 담긴 목록을 돌려준다(WP-3377). */
    async function openWhileListening() {
      const pb = playbackHandler()
      const g = gate()
      let lists = 0
      const { handle, user, queryClient } = renderWithHandle({
        handlers: [
          http.get(`${API}/pages/${PAGE}/recordings`, async () => {
            if (++lists > 1) await g.wait
            return HttpResponse.json({ usable: true, items: lists > 1 ? [rec(1), rec(2)] : [rec(1)] })
          }),
          pb.h,
        ],
      })
      await playRow(user, 1)
      handle.current?.openAt(2, 5000)
      await waitFor(() => expect(lists).toBe(2))
      return { pb, queryClient, releaseList: g.release }
    }
    /** 근거로 연 녹음 2 가 마지막으로 물린 주소로 5초 자리에서 재생되는지 본다. */
    async function expectEvidencePlayed(calls: number[]) {
      await waitFor(() => {
        expect(calls.at(-1)).toBe(2)
        expect(audioEl().src).toContain(`/play/token${calls.length}`)
      })
      expect(audioEl().currentTime).toBe(5)
    }

    test('목록을 기다리는 사이 미디어 키로 멈추면 그 근거를 재생하지 않는다', async () => {
      const { pb, queryClient, releaseList } = await openWhileListening()
      mediaPause()
      releaseList()
      await screen.findByTestId('recording-row-2')
      await waitFor(() => expect(queryClient.isFetching()).toBe(0))
      await settleAbsence(50)
      expect(pb.calls).toEqual([1])
      expect(audioEl().src).toContain('/play/token1')
    })

    test('목록을 기다리는 사이 듣던 녹음이 끝까지 재생돼도 근거를 재생한다', async () => {
      const { pb, releaseList } = await openWhileListening()
      vi.spyOn(HTMLMediaElement.prototype, 'ended', 'get').mockReturnValue(true)
      mediaPause()
      fireEvent.ended(audioEl())
      releaseList()
      await expectEvidencePlayed(pb.calls)
    })

    test('목록을 기다리는 사이 듣던 소리가 깨져 브라우저가 멈춰도 근거를 재생한다', async () => {
      const { pb, releaseList } = await openWhileListening()
      fireEvent.error(audioEl())
      mediaPause()
      releaseList()
      await expectEvidencePlayed(pb.calls)
    })

    test('변환 중인 녹음을 열면 준비된 뒤에도 전문이 저절로 펼쳐지지 않는다', async () => {
      let status: Recording['status'] = 'CONVERTING'
      const { handle, queryClient } = renderWithHandle({ handlers: [listHandler(() => [rec(1, { status })])] })
      await screen.findByText('변환 중')
      const toastInfo = vi.spyOn(toast, 'info')
      handle.current?.openAt(1, 1000)
      // 다시 받은 목록도 변환 중이라 알리고 끝난 뒤에 준비가 된다.
      await waitFor(() => expect(toastInfo).toHaveBeenCalled())
      status = 'READY'
      await queryClient.invalidateQueries()
      await (await findRow(1)).findByRole('button', { name: '전문' })
      expect(screen.queryByTestId('recording-transcript-1')).toBeNull()
    })

    test('목록을 기다리는 사이 다른 녹음을 열면 앞 요청은 버린다', async () => {
      const pb = playbackHandler()
      let items = [rec(1)]
      const { handle } = renderWithHandle({ handlers: [listHandler(() => items), pb.h] })
      await screen.findByTestId('recording-row-1')
      items = [rec(1), rec(2)]
      handle.current?.openAt(2, 5000)
      handle.current?.openAt(1, 9000)
      await screen.findByTestId('recording-row-2')
      await waitFor(() => expect(audioEl().src).toContain('/play/token1'))
      expect(pb.calls).toEqual([1])
      expect(audioEl().currentTime).toBe(9)
    })

    // ── 자리 열기의 경계(WP-3234) ──
    const EXPIRED = { audioDeletedAt: '2026-12-01T00:00:00Z' }
    const line = async (text: string) => (await screen.findByText(text)).closest('li') as HTMLLIElement

    /** 첫 요청은 first, 그 뒤 요청은 later 를 주는 목록 — 캐시가 서버보다 늦은 상황을 만든다. hold 를 주면 그 뒤 요청의 응답을 풀릴 때까지 붙잡는다. */
    function changingList(first: Recording[], later: Recording[], hold?: Promise<void>) {
      const count = { lists: 0 }
      const h = http.get(`${API}/pages/${PAGE}/recordings`, async () => {
        const items = ++count.lists > 1 ? later : first
        if (items === later) await hold
        return HttpResponse.json({ usable: true, items })
      })
      return { h, count }
    }

    /** 소리가 지워졌다는 409 응답. */
    const deletedAudio = () =>
      HttpResponse.json({ message: '소리가 지워졌습니다', errors: { code: 'RECORDING_AUDIO_DELETED' } }, { status: 409 })

    /** 두 쪽짜리 전문 — 둘째 쪽 응답은 second 로 갈아 끼운다. */
    function pagedUtterances(second: () => Response) {
      const afters: (string | null)[] = []
      const h = http.get(`${API}/recordings/1/utterances`, ({ request }) => {
        const after = new URL(request.url).searchParams.get('after')
        afters.push(after)
        return after == null ? HttpResponse.json({ items: [utt(1, 0, null, '첫 줄'), utt(200, 6000, null, '200번째 줄')], next: 200 }) : second()
      })
      return { h, afters }
    }

    test('변환 중인 녹음을 가리켜도 방금 누른 다른 녹음의 재생은 이어진다', async () => {
      let release = () => {}
      const gate = new Promise<void>((resolve) => (release = resolve))
      const toastInfo = vi.spyOn(toast, 'info')
      const { handle, user } = renderWithHandle({
        handlers: [
          listHandler(() => [rec(1), rec(2, { status: 'CONVERTING' })]),
          http.post(`${API}/recordings/1/playback-url`, async () => {
            await gate
            return HttpResponse.json({ url: '/api/v1/public/wiki/recordings/play/late', expiresAt: '2026-12-23T00:00:00Z' })
          }),
        ],
      })
      await user.click(await (await findRow(1)).findByRole('button', { name: '재생' }))
      handle.current?.openAt(2, 5000)
      await waitFor(() => expect(toastInfo).toHaveBeenCalled())
      release()
      await waitFor(() => expect(audioEl().src).toContain('/play/late'))
      await soundOn(1)
    })

    test('목록이 변환 중이어도 서버에서 끝났으면 다시 받아 재생한다', async () => {
      const pb = playbackHandler()
      const list = changingList([rec(1, { status: 'CONVERTING' })], [rec(1)])
      const toastInfo = vi.spyOn(toast, 'info')
      const { handle } = renderWithHandle({ handlers: [list.h, pb.h] })
      await screen.findByText('변환 중')
      handle.current?.openAt(1, 7000)
      await waitFor(() => expect(audioEl().src).toContain('/play/token1'))
      expect(audioEl().currentTime).toBe(7)
      expect(list.count.lists).toBe(2)
      expect(toastInfo).not.toHaveBeenCalled()
    })

    test('다시 받아도 변환 중이면 알린다', async () => {
      const list = changingList([rec(1, { status: 'CONVERTING' })], [rec(1, { status: 'CONVERTING' })])
      const toastInfo = vi.spyOn(toast, 'info')
      const { handle } = renderWithHandle({ handlers: [list.h] })
      await screen.findByText('변환 중')
      handle.current?.openAt(1, 1000)
      await waitFor(() => expect(toastInfo).toHaveBeenCalledWith('녹음을 열 수 없습니다 · 변환 중'))
      expect(list.count.lists).toBe(2)
    })

    test('다시 받아도 목록에 없으면 지워진 녹음이라고 알린다', async () => {
      const toastInfo = vi.spyOn(toast, 'info')
      const { handle } = renderWithHandle({ handlers: [listHandler(() => [rec(1)])] })
      await screen.findByTestId('recording-row-1')
      handle.current?.openAt(2, 1000)
      await waitFor(() => expect(toastInfo).toHaveBeenCalledWith('지워진 녹음입니다'))
    })

    test('소리가 막 지워진 녹음이면 전문의 그 자리를 연다', async () => {
      const list = changingList([rec(1)], [rec(1, EXPIRED)])
      const { handle } = renderWithHandle({
        handlers: [
          list.h,
          http.post(`${API}/recordings/1/playback-url`, deletedAudio),
          http.get(`${API}/recordings/1/utterances`, () =>
            HttpResponse.json({ items: [utt(1, 0, null, '앞 줄'), utt(2, 1122000, null, '그 자리')], next: null }),
          ),
        ],
      })
      await screen.findByTestId('recording-row-1')
      handle.current?.openAt(1, 1122000)
      expect(await line('그 자리')).toHaveAttribute('aria-current', 'true')
    })

    /** 풀어 줄 때까지 응답을 붙드는 문. */
    function gate() {
      let release = () => {}
      const wait = new Promise<void>((resolve) => (release = resolve))
      return { wait, release: () => release() }
    }
    const settle = () => new Promise((r) => setTimeout(r, 50))
    const playUrl = () => HttpResponse.json({ url: '/api/v1/public/wiki/recordings/play/late', expiresAt: '2026-12-23T00:00:00Z' })
    const utterancesOf = (id: number, text: string) =>
      http.get(`${API}/recordings/${id}/utterances`, () => HttpResponse.json({ items: [utt(1, 1000, null, text)], next: null }))

    test('주소를 기다리는 사이 나중 openAt 이 전문을 열면 앞 녹음은 재생되지 않는다', async () => {
      const g = gate()
      let asked = 0
      const { handle } = renderWithHandle({
        handlers: [
          listHandler(() => [rec(1), rec(2, EXPIRED)]),
          http.post(`${API}/recordings/1/playback-url`, async () => {
            asked++
            await g.wait
            return playUrl()
          }),
          utterancesOf(2, '둘째 녹음 줄'),
        ],
      })
      await screen.findByTestId('recording-row-1')
      handle.current?.openAt(1, 1000)
      await waitFor(() => expect(asked).toBe(1))
      handle.current?.openAt(2, 1000)
      expect(await line('둘째 녹음 줄')).toHaveAttribute('aria-current', 'true')
      g.release()
      await settle()
      expect(audioEl().src).toBe('')
      expect(HTMLMediaElement.prototype.play).not.toHaveBeenCalled()
    })

    test('나중 openAt 이 전문을 연 뒤 앞 녹음이 409 로 돌아와도 강조를 뺏지 않는다', async () => {
      const g = gate()
      let asked = 0
      const list = changingList([rec(1), rec(2, EXPIRED)], [rec(1, EXPIRED), rec(2, EXPIRED)])
      const { handle } = renderWithHandle({
        handlers: [
          list.h,
          http.post(`${API}/recordings/1/playback-url`, async () => {
            asked++
            await g.wait
            return deletedAudio()
          }),
          utterancesOf(1, '첫 녹음 줄'),
          utterancesOf(2, '둘째 녹음 줄'),
        ],
      })
      await screen.findByTestId('recording-row-1')
      handle.current?.openAt(1, 1000)
      await waitFor(() => expect(asked).toBe(1))
      handle.current?.openAt(2, 1000)
      expect(await line('둘째 녹음 줄')).toHaveAttribute('aria-current', 'true')
      g.release()
      await settle()
      expect(screen.queryByTestId('recording-transcript-1')).toBeNull()
      expect(await line('둘째 녹음 줄')).toHaveAttribute('aria-current', 'true')
    })

    test('전문을 여는 openAt 은 소리가 나는 재생을 멈추지 않고, 기다리던 요청은 버린다', async () => {
      const g = gate()
      const { handle, user } = renderWithHandle({
        handlers: [
          listHandler(() => [rec(1), rec(2, EXPIRED), rec(3)]),
          http.post(`${API}/recordings/1/playback-url`, async () => {
            await g.wait
            return playUrl()
          }),
          http.post(`${API}/recordings/3/playback-url`, playUrl),
          utterancesOf(2, '둘째 녹음 줄'),
        ],
      })
      await user.click(await (await findRow(3)).findByRole('button', { name: '재생' }))
      await soundOn(3)
      const pause = vi.mocked(HTMLMediaElement.prototype.pause)
      const play = vi.mocked(HTMLMediaElement.prototype.play)
      pause.mockClear()
      play.mockClear()
      handle.current?.openAt(2, 1000)
      expect(await line('둘째 녹음 줄')).toHaveAttribute('aria-current', 'true')
      expect(row(3).getByRole('button', { name: '일시 정지' })).toBeInTheDocument()
      expect(pause).not.toHaveBeenCalled()
      // 다른 녹음의 주소를 받기 시작하면 앞 소리를 멈춘다(WP-3267) — 그 요청을 버리면 멈춘 앞 녹음으로 돌아간다.
      handle.current?.openAt(1, 1000)
      expect(pause).toHaveBeenCalled()
      handle.current?.openAt(2, 1000)
      g.release()
      await settle()
      expect(play).not.toHaveBeenCalled()
      for (const id of [1, 3]) expect(row(id).getByRole('button', { name: '재생' })).toBeInTheDocument()
    })

    test('사람이 누른 재생의 주소를 받는 중에 소리 없는 녹음을 열어도 그 재생은 이어진다', async () => {
      const g = gate()
      const { handle, user } = renderWithHandle({
        handlers: [
          listHandler(() => [rec(1), rec(2, EXPIRED)]),
          http.post(`${API}/recordings/1/playback-url`, async () => {
            await g.wait
            return playUrl()
          }),
          utterancesOf(2, '둘째 녹음 줄'),
        ],
      })
      await user.click(await (await findRow(1)).findByRole('button', { name: '재생' }))
      handle.current?.openAt(2, 1000)
      expect(await line('둘째 녹음 줄')).toHaveAttribute('aria-current', 'true')
      g.release()
      await waitFor(() => expect(audioEl().src).toContain('/play/late'))
      await soundOn(1)
      expect(await line('둘째 녹음 줄')).toHaveAttribute('aria-current', 'true')
    })

    test('앞 근거를 기다리다 사람이 다른 녹음을 눌렀으면, 소리 없는 녹음을 열어도 사람의 재생을 지킨다', async () => {
      const g = gate()
      const { handle, user } = renderWithHandle({
        handlers: [
          listHandler(() => [rec(1), rec(2, EXPIRED), rec(3)]),
          http.post(`${API}/recordings/1/playback-url`, playUrl),
          http.post(`${API}/recordings/3/playback-url`, async () => {
            await g.wait
            return playUrl()
          }),
          utterancesOf(2, '둘째 녹음 줄'),
        ],
      })
      await screen.findByTestId('recording-row-1')
      handle.current?.openAt(1, 1000)
      await user.click(row(3).getByRole('button', { name: '재생' }))
      handle.current?.openAt(2, 1000)
      expect(await line('둘째 녹음 줄')).toHaveAttribute('aria-current', 'true')
      g.release()
      await soundOn(3)
    })

    test('사람이 막대로 낸 재생이 409 로 돌아와도, 그 사이 연 근거의 강조를 뺏지 않는다', async () => {
      const g = gate()
      let asked = 0
      const list = changingList([rec(1), rec(2, EXPIRED)], [rec(1, EXPIRED), rec(2, EXPIRED)])
      const { handle } = renderWithHandle({
        handlers: [
          list.h,
          http.post(`${API}/recordings/1/playback-url`, async () => {
            asked++
            await g.wait
            return deletedAudio()
          }),
          utterancesOf(1, '첫 녹음 줄'),
          utterancesOf(2, '둘째 녹음 줄'),
        ],
      })
      await screen.findByTestId('recording-row-1')
      fireEvent.change(slider(1), { target: { value: '1000' } })
      await waitFor(() => expect(asked).toBe(1))
      handle.current?.openAt(2, 1000)
      expect(await line('둘째 녹음 줄')).toHaveAttribute('aria-current', 'true')
      g.release()
      await waitFor(() => expect(row(1).getByText('소리 보관 기간 만료')).toBeInTheDocument())
      await settle()
      expect(screen.queryByTestId('recording-transcript-1')).toBeNull()
      expect(await line('둘째 녹음 줄')).toHaveAttribute('aria-current', 'true')
    })

    test('근거를 연 뒤 듣던 녹음의 소리가 지워져 다시 받기가 409 여도 강조를 뺏지 않는다', async () => {
      let asked = 0
      const list = changingList([rec(1), rec(2, EXPIRED)], [rec(1, EXPIRED), rec(2, EXPIRED)])
      const { handle } = renderWithHandle({
        handlers: [
          list.h,
          http.post(`${API}/recordings/1/playback-url`, () => (++asked === 1 ? playUrl() : deletedAudio())),
          utterancesOf(1, '첫 녹음 줄'),
          utterancesOf(2, '둘째 녹음 줄'),
        ],
      })
      await screen.findByTestId('recording-row-1')
      fireEvent.change(slider(1), { target: { value: '1000' } })
      await soundOn(1)
      handle.current?.openAt(2, 1000)
      expect(await line('둘째 녹음 줄')).toHaveAttribute('aria-current', 'true')
      fireEvent.error(audioEl())
      await waitFor(() => expect(row(1).getByText('소리 보관 기간 만료')).toBeInTheDocument())
      await settle()
      expect(asked).toBe(2)
      expect(screen.queryByTestId('recording-transcript-1')).toBeNull()
    })

    test('409 뒤 목록을 받는 사이 다른 근거가 전문을 열었으면 강조를 뺏지 않는다', async () => {
      const url = gate()
      const lists = gate()
      let asked = 0
      const list = changingList([rec(1)], [rec(1, EXPIRED), rec(3, EXPIRED)], lists.wait)
      const { handle } = renderWithHandle({
        handlers: [
          list.h,
          http.post(`${API}/recordings/1/playback-url`, async () => {
            asked++
            await url.wait
            return deletedAudio()
          }),
          utterancesOf(1, '첫 녹음 줄'),
          utterancesOf(3, '셋째 녹음 줄'),
        ],
      })
      await screen.findByTestId('recording-row-1')
      fireEvent.change(slider(1), { target: { value: '1000' } })
      await waitFor(() => expect(asked).toBe(1))
      handle.current?.openAt(3, 1000)
      await waitFor(() => expect(list.count.lists).toBe(2))
      url.release()
      await settle()
      lists.release()
      expect(await line('셋째 녹음 줄')).toHaveAttribute('aria-current', 'true')
      await settle()
      // 앞 녹음의 전문이 먼저 펼쳐질 수는 있어도 강조는 나중에 연 근거에 남는다.
      expect(await line('셋째 녹음 줄')).toHaveAttribute('aria-current', 'true')
      expect(document.querySelectorAll('[aria-current="true"]')).toHaveLength(1)
    })

    test('목록을 받는 사이 듣던 소리가 깨져 주소를 다시 받아도 그 근거는 열린다', async () => {
      const g = gate()
      const list = changingList([rec(1)], [rec(1), rec(3, EXPIRED)], g.wait)
      const { handle, user } = renderWithHandle({
        handlers: [
          list.h,
          http.post(`${API}/recordings/1/playback-url`, playUrl),
          utterancesOf(3, '셋째 녹음 줄'),
        ],
      })
      await user.click(await (await findRow(1)).findByRole('button', { name: '재생' }))
      await soundOn(1)
      handle.current?.openAt(3, 1000)
      await waitFor(() => expect(list.count.lists).toBe(2))
      fireEvent.error(audioEl())
      // 앞 소리의 paused 가 false 로 남아 있어, 다시 받은 재생은 play 가 두 번 불린 것으로 가린다.
      await waitFor(() => expect(HTMLMediaElement.prototype.play).toHaveBeenCalledTimes(2))
      g.release()
      expect(await line('셋째 녹음 줄')).toHaveAttribute('aria-current', 'true')
    })

    test('근거로 튼 소리가 깨져 주소를 다시 받는 중에 소리 없는 녹음을 열면 그 소리를 다시 내지 않는다', async () => {
      const g = gate()
      let asked = 0
      const { handle } = renderWithHandle({
        handlers: [
          listHandler(() => [rec(1), rec(2, EXPIRED)]),
          http.post(`${API}/recordings/1/playback-url`, async () => {
            if (++asked > 1) await g.wait
            return playUrl()
          }),
          utterancesOf(2, '둘째 녹음 줄'),
        ],
      })
      await screen.findByTestId('recording-row-1')
      handle.current?.openAt(1, 1000)
      await soundOn(1)
      const play = vi.mocked(HTMLMediaElement.prototype.play)
      play.mockClear()
      fireEvent.error(audioEl())
      await waitFor(() => expect(asked).toBe(2))
      handle.current?.openAt(2, 1000)
      expect(await line('둘째 녹음 줄')).toHaveAttribute('aria-current', 'true')
      g.release()
      await settle()
      expect(play).not.toHaveBeenCalled()
      expect(row(1).getByRole('button', { name: '재생' })).toBeInTheDocument()
    })

    /**
     * 근거로 녹음 1 을 튼 뒤 소리 없는 녹음 2 를 연 상태 — 나고 있던 소리는 그대로다. breakThenOpenExpired 는 그 소리를 깨뜨리고
     * 새 주소를 받는 중에 녹음 2 를 또 연 뒤 주소를 돌려준다(그때부터의 play 호출을 세는 mock 을 넘긴다).
     */
    async function playEvidenceThenOpenExpired() {
      const g = gate()
      let asked = 0
      const { handle } = renderWithHandle({
        handlers: [
          listHandler(() => [rec(1), rec(2, EXPIRED)]),
          http.post(`${API}/recordings/1/playback-url`, async () => {
            if (++asked > 1) await g.wait
            return playUrl()
          }),
          utterancesOf(2, '둘째 녹음 줄'),
        ],
      })
      await screen.findByTestId('recording-row-1')
      handle.current?.openAt(1, 1000)
      await soundOn(1)
      handle.current?.openAt(2, 1000)
      expect(await line('둘째 녹음 줄')).toHaveAttribute('aria-current', 'true')
      async function breakThenOpenExpired() {
        const play = vi.mocked(HTMLMediaElement.prototype.play)
        play.mockClear()
        fireEvent.error(audioEl())
        await waitFor(() => expect(asked).toBe(2))
        handle.current?.openAt(2, 1000)
        g.release()
        return play
      }
      return { breakThenOpenExpired }
    }

    test('소리 없는 녹음을 연 뒤에 근거로 튼 소리가 깨져도, 소리 없는 녹음을 또 열면 그 소리를 다시 내지 않는다', async () => {
      const { breakThenOpenExpired } = await playEvidenceThenOpenExpired()
      const play = await breakThenOpenExpired()
      await settle()
      expect(play).not.toHaveBeenCalled()
      expect(row(1).getByRole('button', { name: '재생' })).toBeInTheDocument()
    })

    test('근거로 튼 녹음을 사람이 미디어 키로 멈췄다 다시 틀었으면, 깨져 주소를 다시 받는 중에 소리 없는 녹음을 열어도 이어진다', async () => {
      const { breakThenOpenExpired } = await playEvidenceThenOpenExpired()
      mediaPause()
      await mediaPlay()
      const play = await breakThenOpenExpired()
      await waitFor(() => expect(play).toHaveBeenCalledTimes(1))
      await soundOn(1)
    })

    test('근거를 버리고 되돌아온 녹음을 사람이 미디어 키로 다시 틀었으면, 깨져 주소를 다시 받는 중에 소리 없는 녹음을 열어도 이어진다', async () => {
      const first = gate()
      const again = gate()
      let asked = 0
      const { handle, user } = renderWithHandle({
        handlers: [
          listHandler(() => [rec(1), rec(2, EXPIRED), rec(3)]),
          http.post(`${API}/recordings/1/playback-url`, async () => {
            await first.wait
            return playUrl()
          }),
          http.post(`${API}/recordings/3/playback-url`, async () => {
            if (++asked > 1) await again.wait
            return playUrl()
          }),
          utterancesOf(2, '둘째 녹음 줄'),
        ],
      })
      await playRow(user, 3)
      handle.current?.openAt(1, 1000)
      handle.current?.openAt(2, 1000)
      expect(await line('둘째 녹음 줄')).toHaveAttribute('aria-current', 'true')
      await mediaPlay()
      const play = vi.mocked(HTMLMediaElement.prototype.play)
      play.mockClear()
      fireEvent.error(audioEl())
      await waitFor(() => expect(asked).toBe(2))
      handle.current?.openAt(2, 1000)
      again.release()
      await waitFor(() => expect(play).toHaveBeenCalledTimes(1))
      await soundOn(3)
      first.release()
      await settle()
    })

    test('409 뒤 목록을 받는 사이 사람이 다른 녹음을 재생하면 전문을 펼치지 않는다', async () => {
      const g = gate()
      let lists = 0
      const { handle, user } = renderWithHandle({
        handlers: [
          http.get(`${API}/pages/${PAGE}/recordings`, async () => {
            if (++lists === 1) return HttpResponse.json({ usable: true, items: [rec(1), rec(2)] })
            await g.wait
            return HttpResponse.json({ usable: true, items: [rec(1, EXPIRED), rec(2)] })
          }),
          http.post(`${API}/recordings/1/playback-url`, deletedAudio),
          http.post(`${API}/recordings/2/playback-url`, playUrl),
        ],
      })
      await screen.findByTestId('recording-row-1')
      handle.current?.openAt(1, 1000)
      await waitFor(() => expect(lists).toBe(2))
      await user.click(row(2).getByRole('button', { name: '재생' }))
      g.release()
      await screen.findByText('소리 보관 기간 만료')
      await settle()
      expect(screen.queryByTestId('recording-transcript-1')).toBeNull()
    })

    test('409 뒤 전문이 없는 녹음이면 열 수 없다고 알린다', async () => {
      const list = changingList([rec(1)], [rec(1, { ...EXPIRED, utteranceCount: 0 })])
      const toastInfo = vi.spyOn(toast, 'info')
      const { handle } = renderWithHandle({ handlers: [list.h, http.post(`${API}/recordings/1/playback-url`, deletedAudio)] })
      await screen.findByTestId('recording-row-1')
      handle.current?.openAt(1, 1000)
      await waitFor(() => expect(toastInfo).toHaveBeenCalledWith('녹음을 열 수 없습니다 · 소리 보관 기간 만료'))
      expect(screen.queryByTestId('recording-transcript-1')).toBeNull()
    })

    test('409 뒤 목록을 다시 받지 못하면 알린다', async () => {
      let lists = 0
      const toastError = vi.spyOn(toast, 'error')
      const { handle } = renderWithHandle({
        handlers: [
          http.get(`${API}/pages/${PAGE}/recordings`, () =>
            ++lists > 1 ? HttpResponse.json({}, { status: 500 }) : HttpResponse.json({ usable: true, items: [rec(1)] }),
          ),
          http.post(`${API}/recordings/1/playback-url`, deletedAudio),
        ],
      })
      await screen.findByTestId('recording-row-1')
      handle.current?.openAt(1, 1000)
      await waitFor(() => expect(toastError).toHaveBeenCalled())
    })

    test('칸이 사라진 뒤 목록 응답이 와도 알리지 않는다', async () => {
      const g = gate()
      let lists = 0
      const toastInfo = vi.spyOn(toast, 'info')
      const { handle, unmount } = renderWithHandle({
        handlers: [
          http.get(`${API}/pages/${PAGE}/recordings`, async () => {
            if (++lists > 1) await g.wait
            return HttpResponse.json({ usable: true, items: [rec(1)] })
          }),
        ],
      })
      await screen.findByTestId('recording-row-1')
      handle.current?.openAt(2, 1000)
      await waitFor(() => expect(lists).toBe(2))
      unmount()
      g.release()
      await settle()
      expect(toastInfo).not.toHaveBeenCalled()
    })

    test('칸이 사라진 뒤 재생 주소 응답이 와도 재생하거나 알리지 않는다', async () => {
      const g = gate()
      let asked = 0
      const toastError = vi.spyOn(toast, 'error')
      const { handle, unmount } = renderWithHandle({
        handlers: [
          listHandler(() => [rec(1)]),
          http.post(`${API}/recordings/1/playback-url`, async () => {
            asked++
            await g.wait
            return playUrl()
          }),
        ],
      })
      await screen.findByTestId('recording-row-1')
      handle.current?.openAt(1, 1000)
      await waitFor(() => expect(asked).toBe(1))
      unmount()
      g.release()
      await settle()
      expect(HTMLMediaElement.prototype.play).not.toHaveBeenCalled()
      expect(toastError).not.toHaveBeenCalled()
    })

    test('자리를 지정하지 않은 재생이 지워진 것을 알면 전문을 펼치지 않는다', async () => {
      const list = changingList([rec(1)], [rec(1, EXPIRED)])
      const { user } = renderWithHandle({ handlers: [list.h, http.post(`${API}/recordings/1/playback-url`, deletedAudio)] })
      await user.click(await (await findRow(1)).findByRole('button', { name: '재생' }))
      await screen.findByText('소리 보관 기간 만료')
      expect(screen.queryByTestId('recording-transcript-1')).toBeNull()
    })

    test('쥐고 있던 주소가 거절돼 다시 받다 지워진 것을 알아도 그 자리를 연다', async () => {
      let calls = 0
      const list = changingList([rec(1)], [rec(1, EXPIRED)])
      const { handle } = renderWithHandle({
        handlers: [
          list.h,
          http.post(`${API}/recordings/1/playback-url`, () =>
            ++calls > 1
              ? deletedAudio()
              : HttpResponse.json({ url: '/api/v1/public/wiki/recordings/play/old', expiresAt: '2026-12-23T00:00:00Z' }),
          ),
          http.get(`${API}/recordings/1/utterances`, () => HttpResponse.json({ items: [utt(1, 7000, null, '그 자리')], next: null })),
        ],
      })
      await screen.findByTestId('recording-row-1')
      handle.current?.openAt(1, 7000)
      await waitFor(() => expect(audioEl().src).toContain('/play/old'))
      fireEvent.error(audioEl())
      expect(await line('그 자리')).toHaveAttribute('aria-current', 'true')
    })

    test('주소를 받는 중에 목록이 먼저 만료로 바뀌어도 가리킨 자리의 전문을 열고 늦게 온 주소로 재생하지 않는다', async () => {
      const g = gate()
      const list = changingList([rec(1)], [rec(1, EXPIRED)])
      const { handle, queryClient } = renderWithHandle({
        handlers: [
          list.h,
          http.post(`${API}/recordings/1/playback-url`, async () => {
            await g.wait
            return playUrl()
          }),
          utterancesOf(1, '그 자리'),
        ],
      })
      await screen.findByTestId('recording-row-1')
      handle.current?.openAt(1, 1000)
      await row(1).findByRole('button', { name: '일시 정지' })
      void queryClient.invalidateQueries({ queryKey: wikiKeys.recordings(PAGE) })
      expect(await line('그 자리')).toHaveAttribute('aria-current', 'true')
      g.release()
      await waitFor(() => expect(queryClient.isFetching()).toBe(0))
      expect(HTMLMediaElement.prototype.play).not.toHaveBeenCalled()
    })

    test('주소를 받는 중에 목록이 만료로 바뀌어도, 그 사이 연 다른 근거의 강조를 뺏지 않는다', async () => {
      const g = gate()
      const list = changingList([rec(1), rec(2, EXPIRED)], [rec(1, EXPIRED), rec(2, EXPIRED)])
      const { handle, queryClient } = renderWithHandle({
        handlers: [
          list.h,
          http.post(`${API}/recordings/1/playback-url`, async () => {
            await g.wait
            return deletedAudio()
          }),
          utterancesOf(1, '첫 녹음 줄'),
          utterancesOf(2, '둘째 녹음 줄'),
        ],
      })
      await screen.findByTestId('recording-row-1')
      fireEvent.change(slider(1), { target: { value: '1000' } })
      handle.current?.openAt(2, 1000)
      expect(await line('둘째 녹음 줄')).toHaveAttribute('aria-current', 'true')
      void queryClient.invalidateQueries({ queryKey: wikiKeys.recordings(PAGE) })
      await waitFor(() => expect(row(1).getByText('소리 보관 기간 만료')).toBeInTheDocument())
      g.release()
      await waitFor(() => expect(queryClient.isFetching()).toBe(0))
      await settle()
      expect(screen.queryByTestId('recording-transcript-1')).toBeNull()
    })

    test('근거로 튼 소리가 깨져 다시 받는 중에 미디어 키로 틀어도, 지워진 것을 알면 그 자리를 연다', async () => {
      const g = gate()
      let asked = 0
      const list = changingList([rec(1)], [rec(1, EXPIRED)])
      const { handle } = renderWithHandle({
        handlers: [
          list.h,
          http.post(`${API}/recordings/1/playback-url`, async () => {
            if (++asked === 1) return playUrl()
            await g.wait
            return deletedAudio()
          }),
          utterancesOf(1, '그 자리'),
        ],
      })
      await screen.findByTestId('recording-row-1')
      handle.current?.openAt(1, 1000)
      await soundOn(1)
      fireEvent.error(audioEl())
      await waitFor(() => expect(asked).toBe(2))
      mediaPause()
      await mediaPlayWithoutSound()
      g.release()
      expect(await line('그 자리')).toHaveAttribute('aria-current', 'true')
    })

    test('깨진 녹음을 미디어 키로 틀었는데 주소도 받지 못하면 소리 요소도 멈춰, 다시 틀면 또 받는다', async () => {
      let asked = 0
      renderWithHandle({
        handlers: [
          listHandler(() => [rec(1)]),
          http.post(`${API}/recordings/1/playback-url`, () =>
            ++asked === 2 ? HttpResponse.json({ message: '없음' }, { status: 404 }) : playUrl(),
          ),
        ],
      })
      fireEvent.change(await screen.findByRole('slider', { name: '재생 위치' }), { target: { value: '1000' } })
      await soundOn(1)
      mediaPause()
      fireEvent.error(audioEl())
      const toastError = vi.spyOn(toast, 'error')
      await mediaPlayWithoutSound()
      await waitFor(() => expect(toastError).toHaveBeenCalled())
      expect(audioEl().paused).toBe(true)
      await mediaPlayWithoutSound()
      await waitFor(() => expect(asked).toBe(3))
      await soundOn(1)
    })

    test('가리킨 자리부터 듣던 중 소리가 지워지면 처음 자리가 아니라 듣던 자리의 줄을 강조한다', async () => {
      let calls = 0
      const list = changingList([rec(1)], [rec(1, EXPIRED)])
      const { handle } = renderWithHandle({
        handlers: [
          list.h,
          http.post(`${API}/recordings/1/playback-url`, () => (++calls > 1 ? deletedAudio() : playUrl())),
          http.get(`${API}/recordings/1/utterances`, () =>
            HttpResponse.json({ items: [utt(1, 1000, null, '처음 누른 줄'), utt(2, 300000, null, '듣던 줄'), utt(3, 305100, null, '곧 시작할 줄')], next: null }),
          ),
        ],
      })
      await screen.findByTestId('recording-row-1')
      handle.current?.openAt(1, 1000)
      await waitFor(() => expect(audioEl().src).toContain('/play/late'))
      // 듣던 줄이 끝나 갈 때다 — 1초 안에 시작할 다음 줄을 고르면 안 된다.
      audioEl().currentTime = 304.5
      fireEvent.timeUpdate(audioEl())
      fireEvent.error(audioEl())
      expect(await line('듣던 줄')).toHaveAttribute('aria-current', 'true')
      expect(await line('처음 누른 줄')).not.toHaveAttribute('aria-current')
    })

    // 2.4초에 시작하는 줄의 칩은 2초를 가리킨다. 1.001초는 초로 바꿨다 되돌리면 1000.999… 가 되는 값이다.
    test.each([
      ['가리킨 줄이 시작되기 전에 지워지면', 2000, 2.05, 2400],
      ['움직이지 않은 채 지워지면', 1001, 1.001, 1001],
    ])('%s 가리킨 줄을 강조한다', async (_name, atMs, brokeAtSec, lineMs) => {
      let calls = 0
      const list = changingList([rec(1)], [rec(1, EXPIRED)])
      const { handle } = renderWithHandle({
        handlers: [
          list.h,
          http.post(`${API}/recordings/1/playback-url`, () => (++calls > 1 ? deletedAudio() : playUrl())),
          http.get(`${API}/recordings/1/utterances`, () =>
            HttpResponse.json({ items: [utt(1, 0, null, '앞 줄', lineMs), utt(2, lineMs, null, '가리킨 줄')], next: null }),
          ),
        ],
      })
      await screen.findByTestId('recording-row-1')
      handle.current?.openAt(1, atMs)
      await waitFor(() => expect(audioEl().src).toContain('/play/late'))
      audioEl().currentTime = brokeAtSec
      fireEvent.error(audioEl())
      expect(await line('가리킨 줄')).toHaveAttribute('aria-current', 'true')
    })

    test('다시 받는 중에 막대를 옮긴 뒤 소리가 지워진 것을 알면 옮긴 자리의 줄을 강조한다', async () => {
      const g = gate()
      let asked = 0
      const list = changingList([rec(1)], [rec(1, EXPIRED)])
      const { handle } = renderWithHandle({
        handlers: [
          list.h,
          http.post(`${API}/recordings/1/playback-url`, async () => {
            if (++asked === 1) return playUrl()
            await g.wait
            return deletedAudio()
          }),
          http.get(`${API}/recordings/1/utterances`, () =>
            HttpResponse.json({ items: [utt(1, 1000, null, '처음 누른 줄'), utt(2, 300000, null, '듣던 줄'), utt(3, 600000, null, '옮긴 줄')], next: null }),
          ),
        ],
      })
      await screen.findByTestId('recording-row-1')
      handle.current?.openAt(1, 1000)
      await waitFor(() => expect(audioEl().src).toContain('/play/late'))
      audioEl().currentTime = 300
      fireEvent.error(audioEl())
      await waitFor(() => expect(asked).toBe(2))
      fireEvent.change(slider(1), { target: { value: '600000' } })
      g.release()
      expect(await line('옮긴 줄')).toHaveAttribute('aria-current', 'true')
    })

    test('주소를 물려 곧 소리가 날 때 소리 없는 녹음을 열어도 그 줄은 일시 정지로 남는다', async () => {
      // 요소는 돌기 시작했지만(paused=false) 소리는 아직 나지 않은 상태 — play() 가 끝나지 않게 둔다.
      const play = vi.mocked(HTMLMediaElement.prototype.play)
      const run = play.getMockImplementation()!
      play.mockImplementation(function (this: HTMLMediaElement) {
        void run.call(this)
        return new Promise<void>(() => {})
      })
      const { handle } = renderWithHandle({
        handlers: [listHandler(() => [rec(1), rec(2, EXPIRED)]), http.post(`${API}/recordings/1/playback-url`, playUrl), utterancesOf(2, '둘째 녹음 줄')],
      })
      await screen.findByTestId('recording-row-1')
      handle.current?.openAt(1, 1000)
      await waitFor(() => expect(audioEl().src).toContain('/play/late'))
      handle.current?.openAt(2, 1000)
      expect(await line('둘째 녹음 줄')).toHaveAttribute('aria-current', 'true')
      expect(row(1).getByRole('button', { name: '일시 정지' })).toBeInTheDocument()
    })

    test('초로 내림한 시각이 줄 시작보다 앞서도 그 줄을 강조한다', async () => {
      const { handle } = renderWithHandle({
        handlers: [
          listHandler(() => [rec(1, EXPIRED)]),
          http.get(`${API}/recordings/1/utterances`, () =>
            HttpResponse.json({ items: [utt(1, 0, null, '앞 줄', 2400), utt(2, 2500, null, '인용한 줄', 5000)], next: null }),
          ),
        ],
      })
      await screen.findByTestId('recording-row-1')
      handle.current?.openAt(1, 2000)
      expect(await line('인용한 줄')).toHaveAttribute('aria-current', 'true')
      expect(await line('앞 줄')).not.toHaveAttribute('aria-current')
    })

    test.each([409, 500])('다른 녹음의 주소 요청이 %i 로 실패하면 앞 소리도 멈춰 있고 두 줄 모두 재생 단추다', async (status) => {
      const toastError = vi.spyOn(toast, 'error')
      let asked = 0
      const { user } = renderWithHandle({
        handlers: [
          listHandler(() => [rec(1), rec(2)]),
          http.post(`${API}/recordings/1/playback-url`, playUrl),
          http.post(`${API}/recordings/2/playback-url`, () => {
            asked++
            return status === 409 ? deletedAudio() : HttpResponse.json({}, { status })
          }),
        ],
      })
      await user.click(await (await findRow(1)).findByRole('button', { name: '재생' }))
      await soundOn(1)
      vi.mocked(HTMLMediaElement.prototype.pause).mockClear()
      await user.click(row(2).getByRole('button', { name: '재생' }))
      await waitFor(() => expect(asked).toBe(1))
      await settle()
      if (status === 500) expect(toastError).toHaveBeenCalled()
      expect(HTMLMediaElement.prototype.pause).toHaveBeenCalled()
      for (const id of [1, 2]) expect(row(id).getByRole('button', { name: '재생' })).toBeInTheDocument()
    })

    test('200줄 뒤를 가리키면 이어 받아 강조한다', async () => {
      const u = pagedUtterances(() => HttpResponse.json({ items: [utt(201, 900000, null, '뒤쪽 줄')], next: null }))
      const { handle } = renderWithHandle({ handlers: [listHandler(() => [rec(1, EXPIRED)]), u.h] })
      await screen.findByTestId('recording-row-1')
      handle.current?.openAt(1, 900000)
      expect(await line('뒤쪽 줄')).toHaveAttribute('aria-current', 'true')
      expect(u.afters).toEqual([null, '200'])
    })

    test('이어 받기가 실패하면 다시 요청하지 않는다', async () => {
      const u = pagedUtterances(() => HttpResponse.json({}, { status: 500 }))
      const { handle } = renderWithHandle({ handlers: [listHandler(() => [rec(1, EXPIRED)]), u.h] })
      await screen.findByTestId('recording-row-1')
      handle.current?.openAt(1, 900000)
      await screen.findByRole('button', { name: '불러오지 못했습니다 — 다시 시도' })
      await new Promise((r) => setTimeout(r, 100))
      expect(u.afters).toEqual([null, '200'])
    })

    test('재생을 따라갈 때 scrollIntoView 를 부르지 않는다', async () => {
      const pb = playbackHandler()
      const intoView = vi.spyOn(Element.prototype, 'scrollIntoView')
      const { handle, user } = renderWithHandle({
        handlers: [
          listHandler(() => [rec(1)]),
          pb.h,
          http.get(`${API}/recordings/1/utterances`, () =>
            HttpResponse.json({ items: [utt(1, 0, null, '앞 줄'), utt(2, 60000, null, '아래 줄')], next: null }),
          ),
        ],
      })
      await user.click(await (await findRow(1)).findByRole('button', { name: '전문' }))
      await screen.findByText('아래 줄')
      // jsdom 은 배치가 없다 — 강조한 줄이 전문 칸 아래로 벗어난 모양을 흉내 낸다.
      const box = screen.getByTestId('recording-transcript-1')
      Object.defineProperty(box, 'scrollTop', { value: 0, writable: true })
      vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
        return (this.getAttribute('aria-current') ? { top: 300, bottom: 320 } : { top: 0, bottom: 100 }) as DOMRect
      })
      handle.current?.openAt(1, 60000)
      await waitFor(() => expect(box.scrollTop).toBe(220))
      expect(await line('아래 줄')).toHaveAttribute('aria-current', 'true')
      expect(intoView).not.toHaveBeenCalled()
    })

    test('같은 자리를 다시 열면 다시 그 줄로 가고, 전문을 접으면 가리킨 자리를 잊는다', async () => {
      const intoView = vi.spyOn(Element.prototype, 'scrollIntoView')
      const { handle, user } = renderWithHandle({
        handlers: [
          listHandler(() => [rec(1, EXPIRED)]),
          http.get(`${API}/recordings/1/utterances`, () => HttpResponse.json({ items: [utt(1, 7000, null, '그 자리')], next: null })),
        ],
      })
      await screen.findByTestId('recording-row-1')
      handle.current?.openAt(1, 7000)
      expect(await line('그 자리')).toHaveAttribute('aria-current', 'true')
      await waitFor(() => expect(intoView).toHaveBeenCalledTimes(1))
      expect(intoView).toHaveBeenLastCalledWith({ block: 'nearest' })
      handle.current?.openAt(1, 7000)
      await waitFor(() => expect(intoView).toHaveBeenCalledTimes(2))
      await user.click(row(1).getByRole('button', { name: '전문' }))
      await user.click(row(1).getByRole('button', { name: '전문' }))
      expect(await line('그 자리')).not.toHaveAttribute('aria-current')
    })
  })
})
