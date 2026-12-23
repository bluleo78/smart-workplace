// 노트 녹음 칸 화면 테스트(WP-3232) — 상태 문구·권한 분기·재생(주소 만료 다시 받기 포함)·전문 이어 받기·화자 이름·삭제·openAt.
// <audio> 의 재생은 jsdom 이 못 하므로 play/pause 를 스파이로 막고 currentTime·src 대입으로 판정한다.
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { createRef } from 'react'
import { toast } from 'sonner'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import { controlIntersection } from '@/test/kits/layout'
import { gate } from '@/test/loadErrorRetry'
import { renderScreen } from '@/test/renderScreen'
import type { Recording, Utterance } from '@/types/wikiRecording'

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

const rec = (id: number, over: Partial<Recording> = {}): Recording => ({
  id,
  startedAt: new Date(2026, 11, 22, 14, 0).toISOString(),
  startedAtConfirmed: false,
  durationMs: 3490000,
  status: 'READY',
  failedStage: null,
  errorCode: null,
  diarized: false,
  speakers: [],
  audioDeletedAt: null,
  audioExpiresAt: null,
  canRetry: false,
  utteranceCount: 3,
  ...over,
})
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
  await (await findRow(id)).findByRole('button', { name: '일시 정지' })
}
const audioEl = () => document.querySelector('audio') as HTMLAudioElement

beforeEach(() => {
  mockUploads = []
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined)
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {})
})
afterEach(() => vi.restoreAllMocks())

describe('WikiRecordingSection', () => {
  test('녹음이 없으면 칸이 없다', async () => {
    renderScreen(<WikiRecordingSection pageId={PAGE} canEdit />, {
      handlers: [listHandler(() => [])],
    })
    await waitFor(() => expect(document.querySelector('audio')).not.toBeNull())
    expect(screen.queryByRole('heading', { name: '녹음' })).toBeNull()
  })

  test('보기 권한에는 올리기·삭제가 없다', async () => {
    const { user } = renderScreen(<WikiRecordingSection pageId={PAGE} canEdit={false} />, {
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
    renderScreen(<WikiRecordingSection pageId={PAGE} canEdit />, {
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
    const { user } = renderScreen(<WikiRecordingSection pageId={PAGE} canEdit />, {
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
    const { user } = renderScreen(<WikiRecordingSection pageId={PAGE} canEdit />, {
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
    const { user } = renderScreen(<WikiRecordingSection pageId={PAGE} canEdit />, {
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
    const { user } = renderScreen(<WikiRecordingSection pageId={PAGE} canEdit />, {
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
    const { user } = renderScreen(<WikiRecordingSection pageId={PAGE} canEdit />, { handlers: [listHandler(() => [rec(1)]), pb.h] })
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
    const { user } = renderScreen(<WikiRecordingSection pageId={PAGE} canEdit />, {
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
    const { user } = renderScreen(<WikiRecordingSection pageId={PAGE} canEdit />, {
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

  test('음성 없음 줄에도 다시 변환이 있고, 올리는 중 줄에는 삭제가 없다', async () => {
    mockUploads = [{ pageId: PAGE, recordingId: 2, percent: 10 }]
    const { user } = renderScreen(<WikiRecordingSection pageId={PAGE} canEdit />, {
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
    const { user } = renderScreen(<WikiRecordingSection pageId={PAGE} canEdit />, { handlers: [listHandler(() => [rec(1), rec(2)]), pb.h] })
    await user.click(await (await findRow(1)).findByRole('button', { name: '재생' }))
    await (await findRow(1)).findByRole('button', { name: '일시 정지' })
    await user.click(row(2).getByRole('button', { name: '재생' }))
    await (await findRow(2)).findByRole('button', { name: '일시 정지' })
    expect(row(1).getByRole('button', { name: '재생' })).toBeInTheDocument()
    expect(document.querySelectorAll('audio')).toHaveLength(1)
  })

  test('재생 중인 녹음을 다시 변환하면 재생이 멈춘다', async () => {
    const pb = playbackHandler()
    let status: Recording['status'] = 'READY'
    const { user } = renderScreen(<WikiRecordingSection pageId={PAGE} canEdit />, {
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
    await (await findRow(1)).findByRole('button', { name: '일시 정지' })
    const pause = vi.mocked(HTMLMediaElement.prototype.pause)
    pause.mockClear()
    await user.click(row(1).getByRole('button', { name: '녹음 메뉴' }))
    await user.click(await screen.findByRole('menuitem', { name: '다시 변환' }))
    await waitFor(() => expect(pause).toHaveBeenCalled())
    await waitFor(() => expect(row(1).queryByRole('button', { name: '일시 정지' })).toBeNull())
  })

  test('화자 이름을 바꾸면 그 화자의 모든 줄이 바뀐다', async () => {
    let renamed = false
    const bodies: unknown[] = []
    const { user } = renderScreen(<WikiRecordingSection pageId={PAGE} canEdit />, {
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
    const { user } = renderScreen(<WikiRecordingSection pageId={PAGE} canEdit />, {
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
    const { user } = renderScreen(<WikiRecordingSection pageId={PAGE} canEdit={false} />, {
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
    const { user } = renderScreen(<WikiRecordingSection pageId={PAGE} canEdit />, {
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
    const { user } = renderScreen(<WikiRecordingSection pageId={PAGE} canEdit />, {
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
    await waitFor(() => io.set(() => true))
    await screen.findByText('셋째 줄')
    expect(afters).toEqual([null, '200'])
    expect(screen.getByText('첫 줄')).toBeInTheDocument()
    io.set(() => true)
    await new Promise((r) => setTimeout(r, 50))
    expect(afters).toHaveLength(2)
  })

  test('이 브라우저가 올리는 중이면 퍼센트를 보인다', async () => {
    mockUploads = [{ pageId: PAGE, recordingId: 5, percent: 42 }]
    renderScreen(<WikiRecordingSection pageId={PAGE} canEdit />, {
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
    const { user } = renderScreen(<WikiRecordingSection pageId={PAGE} canEdit />, {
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
      const view = renderScreen(<WikiRecordingSection pageId={PAGE} canEdit />, {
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
    function heldSecond() {
      const { promise, release } = gate()
      const respond = async () => {
        await promise
        return secondUrl()
      }
      return { respond, release }
    }
    const slider = (id: number) => row(id).getByRole('slider', { name: '재생 위치' })

    test('다른 녹음의 주소를 받는 동안 앞 소리를 멈추고, 앞 소리의 위치를 새 막대에 쓰지 않는다', async () => {
      const held = heldSecond()
      const { user } = await playFirst(held.respond)
      await user.click(row(2).getByRole('button', { name: '재생' }))
      expect(HTMLMediaElement.prototype.pause).toHaveBeenCalled()
      fireEvent.timeUpdate(audioEl())
      expect(slider(2)).toHaveValue('0')
      fireEvent.playing(audioEl())
      expect(row(2).getByRole('button', { name: '재생' })).toBeInTheDocument()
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
      await (await findRow(1)).findByRole('button', { name: '일시 정지' })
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
  })

  describe('소리 오류 뒤 다시 누르기', () => {
    /** 녹음 1을 재생해 300초 자리까지 듣는 화면을 만든다. fail(true) 인 동안 주소 발급이 500 이다. */
    async function playToError() {
      const pb = playbackHandler()
      let failing = false
      const view = renderScreen(<WikiRecordingSection pageId={PAGE} canEdit />, {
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
      const view = renderScreen(<WikiRecordingSection ref={handle} pageId={PAGE} canEdit />, handlers)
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

    test('변환 중인 녹음을 열면 준비된 뒤에도 전문이 저절로 펼쳐지지 않는다', async () => {
      let status: Recording['status'] = 'CONVERTING'
      const { handle, queryClient } = renderWithHandle({ handlers: [listHandler(() => [rec(1, { status })])] })
      await screen.findByText('변환 중')
      handle.current?.openAt(1, 1000)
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
  })
})
