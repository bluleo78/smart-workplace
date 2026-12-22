// 참석자 빈 시간 줄(WP-3171) — 접힌 요약·펼침 막대·추천 칩·조회 실패 복구·조회 파라미터를 renderScreen + MSW 로 본다.
import { act, fireEvent, screen, within } from '@testing-library/react'
import { delay, http, HttpResponse } from 'msw'
import { useState } from 'react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'

import { renderScreen } from '@/test/renderScreen'

import { AttendeeFreeBusy } from './AttendeeFreeBusy'

const API = '/api/v1'
const PEOPLE = [
  { userId: 2, name: '이서연' },
  { userId: 3, name: '박민수' },
]

/** 로컬 시각 → ISO(서버 응답 모양) */
const iso = (d: number, h: number, m = 0) => new Date(2026, 5, d, h, m).toISOString()

// 지금은 2026-06-10(수) 08:00 로컬로 고정 — 고른 날(6/11 목)이 미래라 지난 시각 제외에 걸리지 않는다. Date 만 가짜로 둔다.
beforeEach(() => vi.useFakeTimers({ toFake: ['Date'], now: new Date(2026, 5, 10, 8, 0) }))
afterEach(() => vi.useRealTimers())

/** 6/11 10:00–11:00 이서연 바쁨 한 건 + 요청 URL 수집 */
function freeBusyHandlers(urls: URL[] = []) {
  return [
    http.get(`${API}/calendar/free-busy`, ({ request }) => {
      urls.push(new URL(request.url))
      return HttpResponse.json({
        users: [{ userId: 2, username: 'seoyeon', name: '이서연', busy: [{ start: iso(11, 10), end: iso(11, 11), kind: 'BUSY' }] }],
      })
    }),
    http.get(`${API}/calendar/company-holidays`, () => HttpResponse.json([])),
    http.get(`${API}/calendar/holidays`, () => HttpResponse.json([])),
  ]
}

function show(people = PEOPLE, extra: Partial<Parameters<typeof AttendeeFreeBusy>[0]> = {}, handlers = freeBusyHandlers()) {
  const onPick = vi.fn<(s: string, e: string) => void>()
  const view = renderScreen(
    <AttendeeFreeBusy people={people} start="2026-06-11T10:00" end="2026-06-11T11:00" onPick={onPick} {...extra} />,
    { handlers },
  )
  return { ...view, onPick }
}

test('참석자가 없으면 줄이 없다', () => {
  const { container } = show([])
  expect(container.querySelector('[data-testid^="calendar-freebusy"]')).toBeNull()
})

test('접힌 요약 — 바쁜 사람이 있으면 이름과 인원', async () => {
  show()
  const toggle = await screen.findByTestId('calendar-freebusy-toggle')
  expect(toggle).toHaveTextContent('참석자 빈 시간 · 이서연 바쁨 · 1/2명 가능')
  expect(toggle).toHaveAttribute('aria-expanded', 'false')
  expect(screen.queryByTestId('calendar-freebusy-panel')).toBeNull()
})

test('펼치기로 열고 접기로 닫는다', async () => {
  const { user } = show()
  await user.click(await screen.findByTestId('calendar-freebusy-toggle'))
  expect(screen.getByTestId('calendar-freebusy-panel')).toBeInTheDocument()
  expect(screen.getByTestId('calendar-freebusy-toggle')).toHaveTextContent('접기')
  await user.click(screen.getByTestId('calendar-freebusy-toggle'))
  expect(screen.queryByTestId('calendar-freebusy-panel')).toBeNull()
})

test('추천 칩을 누르면 길이를 유지해 시작·종료를 바꾼다', async () => {
  const { user, onPick } = show()
  await user.click(await screen.findByTestId('calendar-freebusy-toggle'))
  // 6/11 은 10–11 시가 바쁘니 이른 순 첫 추천은 09:00(길이 1시간)
  await user.click(screen.getByRole('button', { name: '6월 11일 (목) 09:00' }))
  expect(onPick).toHaveBeenCalledWith('2026-06-11T09:00', '2026-06-11T10:00')
})

test('30분보다 짧은 일정(15분)은 추천 칩·칸을 눌러도 길이 15분을 유지한다', async () => {
  const { user, onPick } = show(PEOPLE, { start: '2026-06-11T10:00', end: '2026-06-11T10:15' })
  await user.click(await screen.findByTestId('calendar-freebusy-toggle'))
  // 길이가 15분이라 9:00 칩은 9:15 까지(30분으로 늘지 않는다)
  await user.click(screen.getByRole('button', { name: '6월 11일 (목) 09:00' }))
  expect(onPick).toHaveBeenLastCalledWith('2026-06-11T09:00', '2026-06-11T09:15')
  await user.click(screen.getByRole('button', { name: '11:00 시작으로' }))
  expect(onPick).toHaveBeenLastCalledWith('2026-06-11T11:00', '2026-06-11T11:15')
})

test('모두 가능 칸을 누르면 시작이 그 칸으로', async () => {
  const { user, onPick } = show()
  await user.click(await screen.findByTestId('calendar-freebusy-toggle'))
  // 11:00 부터 1시간이 모두 비므로 눌린다
  await user.click(screen.getByRole('button', { name: '11:00 시작으로' }))
  expect(onPick).toHaveBeenCalledWith('2026-06-11T11:00', '2026-06-11T12:00')
  // 바쁜 10:00 칸은 버튼이 아니다
  expect(screen.queryByRole('button', { name: '10:00 시작으로' })).toBeNull()
})

test('칸 자체는 비어도 지금 길이로 바쁜 시간과 겹치면 비활성', async () => {
  const { user, onPick } = show()
  await user.click(await screen.findByTestId('calendar-freebusy-toggle'))
  // 09:30 + 1시간 = 10:30 → 이서연의 10:00 일정과 겹친다
  const cell = screen.getByRole('button', { name: '09:30 시작으로' })
  expect(cell).toBeDisabled()
  await user.click(cell)
  expect(onPick).not.toHaveBeenCalled()
  // 17:30 + 1시간 은 18시를 넘는다
  expect(screen.getByRole('button', { name: '17:30 시작으로' })).toBeDisabled()
  expect(screen.getByRole('button', { name: '17:00 시작으로' })).toBeEnabled()
})

test('지난 시각 칸은 비활성', async () => {
  vi.setSystemTime(new Date(2026, 5, 11, 11, 15))
  const { user } = show()
  await user.click(await screen.findByTestId('calendar-freebusy-toggle'))
  expect(await screen.findByRole('button', { name: '11:00 시작으로' })).toBeDisabled()
  expect(screen.getByRole('button', { name: '11:30 시작으로' })).toBeEnabled()
})

test('사람 행에 9–18 시 바쁨 구간이 글로 있다', async () => {
  const { user } = show()
  await user.click(await screen.findByTestId('calendar-freebusy-toggle'))
  expect(screen.getByTestId('calendar-freebusy-person-2')).toHaveTextContent('이서연: 10:00 – 11:00 바쁨')
  expect(screen.getByTestId('calendar-freebusy-person-3')).toHaveTextContent('박민수: 일정 없음')
})

test('길이가 9시간을 넘으면 추천 칩이 없다', async () => {
  const { user } = show(PEOPLE, { end: '2026-06-11T20:00' })
  await user.click(await screen.findByTestId('calendar-freebusy-toggle'))
  expect(screen.queryByTestId('calendar-freebusy-suggestions')).toBeNull()
})

test('조회 실패면 안내와 다시 시도, 다시 시도 성공 시 요약 복귀', async () => {
  let failing = true
  const handlers = [
    http.get(`${API}/calendar/free-busy`, () => {
      // 훅이 한 번 다시 시도하므로(retry: 1) 「다시 시도」 단추를 누를 때까지 계속 실패시킨다
      return failing ? HttpResponse.json({ message: '오류' }, { status: 500 }) : HttpResponse.json({ users: [] })
    }),
    http.get(`${API}/calendar/company-holidays`, () => HttpResponse.json([])),
    http.get(`${API}/calendar/holidays`, () => HttpResponse.json([])),
  ]
  const { user } = show(PEOPLE, {}, handlers)
  expect(await screen.findByText('빈 시간을 불러오지 못했습니다')).toBeInTheDocument()
  expect(screen.queryByTestId('calendar-freebusy-toggle')).toBeNull()
  failing = false
  await user.click(screen.getByRole('button', { name: '다시 시도' }))
  expect(await screen.findByTestId('calendar-freebusy-toggle')).toHaveTextContent('참석자 빈 시간 · 모두 가능')
})

test('편집 중 일정은 excludeEventId 로 뺀다·날짜를 바꾸면 그날로 다시 조회', async () => {
  const urls: URL[] = []
  function Harness() {
    const [day, setDay] = useState(11)
    return (
      <>
        <button onClick={() => setDay(12)}>다음날</button>
        <AttendeeFreeBusy
          people={PEOPLE}
          start={`2026-06-${day}T10:00`}
          end={`2026-06-${day}T11:00`}
          excludeEventId={77}
          onPick={() => {}}
        />
      </>
    )
  }
  const { user } = renderScreen(<Harness />, { handlers: freeBusyHandlers(urls) })
  await screen.findByTestId('calendar-freebusy-toggle')
  expect(urls[0].searchParams.get('excludeEventId')).toBe('77')
  expect(urls[0].searchParams.get('userIds')).toBe('2,3')
  expect(urls[0].searchParams.get('from')).toBe(new Date(2026, 5, 11).toISOString())
  await user.click(screen.getByText('다음날'))
  await vi.waitFor(() => expect(urls).toHaveLength(2))
  expect(urls[1].searchParams.get('from')).toBe(new Date(2026, 5, 12).toISOString())
  expect(await screen.findByTestId('calendar-freebusy-toggle')).toHaveTextContent('모두 가능')
})

test('선택한 시간 범위와 겹치는 칸에 선택 표시가 붙는다', async () => {
  const { user } = show()
  await user.click(await screen.findByTestId('calendar-freebusy-toggle'))
  const panel = screen.getByTestId('calendar-freebusy-panel')
  // 10:00–11:00 → 30분 칸 2개 × (사람 2행 + 모두 가능 행) = 6칸, 그 밖의 칸엔 표시가 없다
  expect(panel.querySelectorAll('[data-selected="true"]')).toHaveLength(6)
  // 선택 범위 밖의 09:30 칸에는 표시가 없다
  expect(screen.getByRole('button', { name: '09:30 시작으로' })).not.toHaveAttribute('data-selected')
})

test('다른 날 칩을 눌러도 펼침이 유지되고 새 응답이 오면 요약이 돌아온다', async () => {
  const handlers = [
    http.get(`${API}/calendar/free-busy`, async ({ request }) => {
      const from = new URL(request.url).searchParams.get('from')
      // 6/11 은 이서연이 종일 바쁨 → 추천은 6/12 로 넘어간다. 6/12 응답은 늦게 줘 불러오는 중 모습을 본다.
      if (from === new Date(2026, 5, 12).toISOString()) await delay(150)
      return HttpResponse.json({
        users: [{ userId: 2, username: 'seoyeon', name: '이서연', busy: [{ start: iso(11, 9), end: iso(11, 18), kind: 'BUSY' }] }],
      })
    }),
    http.get(`${API}/calendar/company-holidays`, () => HttpResponse.json([])),
    http.get(`${API}/calendar/holidays`, () => HttpResponse.json([])),
  ]
  function Harness() {
    const [range, setRange] = useState({ start: '2026-06-11T10:00', end: '2026-06-11T11:00' })
    return (
      <AttendeeFreeBusy
        people={PEOPLE}
        {...range}
        onPick={(start, end) => {
          picks.push(start)
          setRange({ start, end })
        }}
      />
    )
  }
  // 고른 시작 시각 기록 — 불러오는 중 옛 칩 누름이 무시되는지 본다
  const picks: string[] = []
  const { user } = renderScreen(<Harness />, { handlers })
  await user.click(await screen.findByTestId('calendar-freebusy-toggle'))
  await user.click(screen.getByRole('button', { name: '6월 12일 (금) 09:00' }))
  // 새 날 응답을 기다리는 동안 — 펼침 유지, 패널은 흐려진 채 남고 요약은 불러오는 중
  expect(screen.getByTestId('calendar-freebusy-toggle')).toHaveAttribute('aria-expanded', 'true')
  expect(screen.getByTestId('calendar-freebusy-toggle')).toHaveTextContent('불러오는 중…')
  expect(screen.getByTestId('calendar-freebusy-panel')).toHaveAttribute('aria-busy', 'true')
  // 불러오는 중엔 키보드(Enter → click)로 옛 칩을 눌러도 시간이 바뀌지 않는다
  const staleChip = within(screen.getByTestId('calendar-freebusy-suggestions')).getAllByRole('button')[0]
  fireEvent.click(staleChip)
  expect(picks).toHaveLength(1)
  // 응답이 오면 요약이 돌아오고 여전히 펼쳐져 있다
  await vi.waitFor(() => expect(screen.getByTestId('calendar-freebusy-toggle')).toHaveTextContent('모두 가능'))
  expect(screen.getByTestId('calendar-freebusy-toggle')).toHaveAttribute('aria-expanded', 'true')
  expect(screen.getByTestId('calendar-freebusy-panel')).toHaveAttribute('aria-busy', 'false')
})

test('시작이 비어 있어도 깨지지 않고 조회하지 않는다', () => {
  const urls: URL[] = []
  const { container } = show(PEOPLE, { start: '' }, freeBusyHandlers(urls))
  expect(container.querySelector('[data-testid^="calendar-freebusy"]')).toBeNull()
  expect(urls).toHaveLength(0)
})

test('끝이 시작과 같거나 앞서면 요약 줄을 숨기고 조회하지 않는다', () => {
  const urls: URL[] = []
  const { container } = show(PEOPLE, { end: '2026-06-11T10:00' }, freeBusyHandlers(urls))
  expect(container.querySelector('[data-testid^="calendar-freebusy"]')).toBeNull()
  expect(urls).toHaveLength(0)
})

test('31명이면 30명씩 두 번 나눠 조회하고 요약이 그려진다', async () => {
  const urls: URL[] = []
  const many = Array.from({ length: 31 }, (_, i) => ({ userId: i + 2, name: `사람${i + 2}` }))
  const handlers = [
    http.get(`${API}/calendar/free-busy`, ({ request }) => {
      const u = new URL(request.url)
      urls.push(u)
      const ids = u.searchParams.get('userIds')!.split(',').map(Number)
      return HttpResponse.json({ users: ids.map((id) => ({ userId: id, username: `u${id}`, name: `사람${id}`, busy: [] })) })
    }),
    http.get(`${API}/calendar/company-holidays`, () => HttpResponse.json([])),
    http.get(`${API}/calendar/holidays`, () => HttpResponse.json([])),
  ]
  show(many, {}, handlers)
  expect(await screen.findByTestId('calendar-freebusy-toggle')).toHaveTextContent('모두 가능')
  expect(urls).toHaveLength(2)
  expect(urls.map((u) => u.searchParams.get('userIds')!.split(',').length).sort()).toEqual([1, 30])
})

test('여러 날 일정은 조회 끝이 일정 끝까지 늘고 31일에서 멈춘다', async () => {
  const urls: URL[] = []
  show(PEOPLE, { end: '2026-06-20T11:00' }, freeBusyHandlers(urls))
  await screen.findByTestId('calendar-freebusy-toggle')
  expect(urls[0].searchParams.get('to')).toBe(new Date(2026, 5, 20, 11).toISOString())
  const far: URL[] = []
  show(PEOPLE, { end: '2026-09-30T11:00' }, freeBusyHandlers(far))
  await vi.waitFor(() => expect(far).toHaveLength(1))
  expect(far[0].searchParams.get('to')).toBe(new Date(2026, 6, 12).toISOString())
})

/** 내(userId 1) 바쁨만 담은 응답 핸들러 — selfBusy 가 없으면 응답에 내가 없다 */
function selfHandlers(selfBusy: { start: string; end: string; kind: 'BUSY' | 'TENTATIVE' }[] | null, urls: URL[] = []) {
  return [
    http.get(`${API}/calendar/free-busy`, ({ request }) => {
      urls.push(new URL(request.url))
      return HttpResponse.json({
        users: selfBusy ? [{ userId: 1, username: 'me', name: '나', busy: selfBusy }] : [],
      })
    }),
    http.get(`${API}/calendar/company-holidays`, () => HttpResponse.json([])),
    http.get(`${API}/calendar/holidays`, () => HttpResponse.json([])),
  ]
}

test('내가 바쁜 시각은 추천 칩·모두 가능 칸에서 빠지고 요약은 남만 센다', async () => {
  const urls: URL[] = []
  const { user } = show(PEOPLE, { selfId: 1, start: '2026-06-11T13:00', end: '2026-06-11T14:00' }, selfHandlers([{ start: iso(11, 10), end: iso(11, 11), kind: 'BUSY' }], urls))
  const toggle = await screen.findByTestId('calendar-freebusy-toggle')
  // 요약·행에는 나가 없다 — 남 둘은 모두 가능
  expect(toggle).toHaveTextContent('참석자 빈 시간 · 모두 가능')
  // 나도 같은 요청에 실려 조회된다
  expect(urls[0].searchParams.get('userIds')).toBe('2,3,1')
  await user.click(toggle)
  expect(screen.queryByTestId('calendar-freebusy-person-1')).toBeNull()
  // 내가 바쁜 10:00 칸은 누를 수 없다(버튼이 아니다), 앞뒤 비는 칸은 눌린다
  expect(screen.queryByRole('button', { name: '10:00 시작으로' })).toBeNull()
  expect(screen.queryByRole('button', { name: '10:30 시작으로' })).toBeNull()
  expect(screen.getByRole('button', { name: '11:00 시작으로' })).toBeEnabled()
  // 09:30 + 1시간은 내 10시 일정과 겹쳐 비활성
  expect(screen.getByRole('button', { name: '09:30 시작으로' })).toBeDisabled()
  // 추천 칩에 10:00 은 없고 09:00 은 있다
  expect(screen.queryByRole('button', { name: '6월 11일 (목) 10:00' })).toBeNull()
  expect(screen.getByRole('button', { name: '6월 11일 (목) 09:00' })).toBeInTheDocument()
})

test('내가 미정(TENTATIVE)인 시각도 가능 판정에서 빠진다', async () => {
  const { user } = show(PEOPLE, { selfId: 1, start: '2026-06-11T13:00', end: '2026-06-11T14:00' }, selfHandlers([{ start: iso(11, 10), end: iso(11, 11), kind: 'TENTATIVE' }]))
  await user.click(await screen.findByTestId('calendar-freebusy-toggle'))
  expect(screen.queryByRole('button', { name: '10:00 시작으로' })).toBeNull()
  expect(screen.queryByRole('button', { name: '6월 11일 (목) 10:00' })).toBeNull()
})

test('내 조회 결과가 응답에 없으면 바쁨 없음으로 보고 깨지지 않는다', async () => {
  const { user } = show(PEOPLE, { selfId: 1 }, selfHandlers(null))
  const toggle = await screen.findByTestId('calendar-freebusy-toggle')
  expect(toggle).toHaveTextContent('참석자 빈 시간 · 모두 가능')
  await user.click(toggle)
  expect(screen.getByRole('button', { name: '11:00 시작으로' })).toBeEnabled()
})

test('31일 넘는 일정은 요약 끝에 「 · 앞 31일만 확인」이 붙고 창 밖 바쁨은 보지 않는다', async () => {
  // 6/11 10:00 ~ 7/21 10:00(40일) — 바쁨은 조회 창(7/12) 밖인 7/15 한 건뿐
  const handlers = [
    http.get(`${API}/calendar/free-busy`, () =>
      HttpResponse.json({
        users: [{ userId: 2, username: 'seoyeon', name: '이서연', busy: [{ start: new Date(2026, 6, 15, 10).toISOString(), end: new Date(2026, 6, 15, 11).toISOString(), kind: 'BUSY' }] }],
      }),
    ),
    http.get(`${API}/calendar/company-holidays`, () => HttpResponse.json([])),
    http.get(`${API}/calendar/holidays`, () => HttpResponse.json([])),
  ]
  show(PEOPLE, { end: '2026-07-21T10:00' }, handlers)
  expect(await screen.findByTestId('calendar-freebusy-toggle')).toHaveTextContent('참석자 빈 시간 · 모두 가능 · 앞 31일만 확인')
})

test('패널을 연 채 시간이 지나 지난 칩을 누르면 시간을 바꾸지 않는다', async () => {
  const { user, onPick } = show()
  await user.click(await screen.findByTestId('calendar-freebusy-toggle'))
  const chip = screen.getByRole('button', { name: '6월 11일 (목) 09:00' })
  const cell = screen.getByRole('button', { name: '11:00 시작으로' })
  // 렌더 뒤 시각이 6/11 09:30 으로 흘렀다 — 칩(09:00)은 지난 시각, 칸(11:00)은 아직 유효
  vi.setSystemTime(new Date(2026, 5, 11, 9, 30))
  await user.click(chip)
  expect(onPick).not.toHaveBeenCalled()
  await user.click(cell)
  expect(onPick).toHaveBeenCalledWith('2026-06-11T11:00', '2026-06-11T12:00')
})

test('패널을 펼친 채 1분 타이머가 돌면 지난 칩이 사라지고 칸이 비활성이 된다', async () => {
  const spy = vi.spyOn(globalThis, 'setInterval')
  const { user } = show()
  await user.click(await screen.findByTestId('calendar-freebusy-toggle'))
  expect(screen.getByRole('button', { name: '6월 11일 (목) 09:00' })).toBeInTheDocument()
  expect(screen.getByRole('button', { name: '09:00 시작으로' })).toBeEnabled()
  // 펼침이 건 1분 주기 타이머를 꺼내 시각이 흐른 뒤의 한 번을 직접 일으킨다
  const tick = spy.mock.calls.find((c) => c[1] === 60_000)?.[0] as () => void
  expect(tick).toBeTypeOf('function')
  vi.setSystemTime(new Date(2026, 5, 11, 9, 30))
  act(() => tick())
  expect(screen.queryByRole('button', { name: '6월 11일 (목) 09:00' })).toBeNull()
  expect(screen.getByRole('button', { name: '09:00 시작으로' })).toBeDisabled()
  spy.mockRestore()
})

/** 6/11 10:00–11:00 이서연 바쁨 한 건 응답 — 아래 두 테스트가 같이 쓴다 */
const seoyeonBusy = () =>
  HttpResponse.json({ users: [{ userId: 2, username: 'seoyeon', name: '이서연', busy: [{ start: iso(11, 10), end: iso(11, 11), kind: 'BUSY' }] }] })

test('공휴일·회사 휴무일 조회가 끝나기 전엔 추천 칩을 그리지 않고, 끝나면 쉬는 날을 뺀 칩이 나온다', async () => {
  // 회사 휴무일 응답을 붙잡아 두어 「바쁨은 왔지만 쉬는 날은 아직」인 순간을 만든다(WP-3171 리뷰 후속)
  let release!: () => void
  const gate = new Promise<void>((r) => {
    release = r
  })
  const handlers = [
    http.get(`${API}/calendar/free-busy`, seoyeonBusy),
    http.get(`${API}/calendar/company-holidays`, async () => {
      await gate
      return HttpResponse.json([{ id: 1, date: '2026-06-11', name: '창립일' }])
    }),
    http.get(`${API}/calendar/holidays`, () => HttpResponse.json([])),
  ]
  const { user } = show(PEOPLE, {}, handlers)
  await user.click(await screen.findByTestId('calendar-freebusy-toggle'))
  expect(screen.getByTestId('calendar-freebusy-panel')).toBeInTheDocument()
  expect(screen.queryByTestId('calendar-freebusy-suggestions')).toBeNull()
  release()
  const chips = await screen.findByTestId('calendar-freebusy-suggestions')
  // 6/11 은 회사 휴무일이라 그날 칩은 없고 다음 평일 칩이 나온다
  expect(within(chips).queryByRole('button', { name: /6월 11일/ })).toBeNull()
  expect(within(chips).getAllByRole('button').length).toBeGreaterThan(0)
})

test('이미 보이던 바쁨은 다시 받기가 실패해도 오류 줄로 바뀌지 않는다', async () => {
  let failing = false
  let failures = 0
  const handlers = [
    http.get(`${API}/calendar/free-busy`, () => {
      if (!failing) return seoyeonBusy()
      failures += 1
      return HttpResponse.json({ message: '오류' }, { status: 500 })
    }),
    http.get(`${API}/calendar/company-holidays`, () => HttpResponse.json([])),
    http.get(`${API}/calendar/holidays`, () => HttpResponse.json([])),
  ]
  const { queryClient } = show(PEOPLE, {}, handlers)
  expect(await screen.findByTestId('calendar-freebusy-toggle')).toHaveTextContent('이서연 바쁨 · 1/2명 가능')
  // 다른 사람의 일정 변경으로 무효화돼 다시 받다 실패한 상황 — 훅의 한 번 다시 시도(retry: 1)까지 두 번 실패한 뒤를 본다
  failing = true
  await act(() => queryClient.refetchQueries())
  expect(failures).toBe(2)
  expect(screen.queryByText('빈 시간을 불러오지 못했습니다')).toBeNull()
  expect(screen.getByTestId('calendar-freebusy-toggle')).toHaveTextContent('이서연 바쁨 · 1/2명 가능')
})
