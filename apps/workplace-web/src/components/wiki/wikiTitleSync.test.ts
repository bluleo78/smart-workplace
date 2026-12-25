import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { httpError } from '@/test/httpError'

import {
  createTitleSaver,
  ECHO_WINDOW_MS,
  initTitleSync,
  needsTitleSave,
  PAGE_ACCESS_CHANGING_CODE,
  TITLE_RETRY_MAX_ATTEMPTS,
  type TitleSyncAction,
  titleSyncReducer,
  type TitleSyncState,
} from './wikiTitleSync'

/** 액션을 순서대로 적용한 최종 상태. */
const run = (remote: string, ...actions: TitleSyncAction[]): TitleSyncState =>
  actions.reduce(titleSyncReducer, initTitleSync(remote))

// 노트 제목 동기화(WP-287) — 내 입력은 보존하고, 다른 사람의 제목은 입력 중이 아닐 때만 반영한다.
describe('titleSyncReducer', () => {
  it('입력 중이 아니면 원격 제목을 바로 반영한다', () => {
    expect(run('회의록', { type: 'remote', title: '주간 회의록', now: 0 }).local).toBe('주간 회의록')
  })

  it('개행이 든 원격 제목은 한 줄로 보이고, 열기만 해서는 저장 대상이 아니다(WP-315)', () => {
    // API·MCP 가 개행을 넣어 저장한 제목 — 처음 열 때와 원격 반영 때 모두 한 줄로 맞춘다.
    const opened = initTitleSync('첫 줄\r\n둘째 줄')
    expect(opened.local).toBe('첫 줄 둘째 줄')
    expect(needsTitleSave(opened, opened.local)).toBe(false)
    const synced = titleSyncReducer(opened, { type: 'remote', title: '바뀐\n제목', now: 0 })
    expect(synced.local).toBe('바뀐 제목')
    expect(needsTitleSave(synced, synced.local)).toBe(false)
  })

  it('입력 포커스 중엔 원격 제목이 내 입력을 덮지 않고, blur 때 반영한다', () => {
    const typing = run('회의록', { type: 'focus' }, { type: 'remote', title: '남이 바꾼 제목', now: 0 })
    expect(typing.local).toBe('회의록')
    expect(titleSyncReducer(typing, { type: 'blur' }).local).toBe('남이 바꾼 제목')
  })

  it('보내기 전(디바운스 대기) 이거나 응답을 기다리는 동안엔 blur 해도 내 입력을 유지한다', () => {
    const s = run(
      '회의록',
      { type: 'focus' },
      { type: 'change', title: '회의록 2' },
      { type: 'blur' },
      { type: 'remote', title: '다른 제목', now: 0 },
    )
    expect(s.local).toBe('회의록 2')
    const sending = titleSyncReducer(s, { type: 'sent', title: '회의록 2', now: 0 })
    expect(titleSyncReducer(sending, { type: 'remote', title: '다른 제목', now: 0 }).local).toBe('회의록 2')
  })

  it('저장이 끝나면(포커스 밖) 서버가 가진 제목으로 맞춘다', () => {
    const s = run(
      '회의록',
      { type: 'focus' },
      { type: 'change', title: '새 제목' },
      { type: 'sent', title: '새 제목', now: 0 },
      { type: 'blur' },
      { type: 'remote', title: '새 제목', now: 0 },
      { type: 'settled' },
    )
    expect(s.local).toBe('새 제목')
    expect(s.pending).toBe(0)
  })

  it('내 예전 저장의 늦은 메아리(self-echo)는 마지막에 보낸 제목을 되돌리지 않는다', () => {
    // "abc" 를 보내고 이어서 "abcd" 를 보냈는데, "abc" 의 SSE 가 "abcd" 응답보다 늦게 도착한 경우.
    const s = run(
      '',
      { type: 'focus' },
      { type: 'change', title: 'abc' },
      { type: 'sent', title: 'abc', now: 0 },
      { type: 'change', title: 'abcd' },
      { type: 'sent', title: 'abcd', now: 0 },
      { type: 'settled' },
      { type: 'remote', title: 'abcd', now: 0 },
      { type: 'settled' },
      { type: 'blur' },
      { type: 'remote', title: 'abc', now: 0 },
    )
    expect(s.local).toBe('abcd')
  })

  it('내가 보낸 적 없는 제목이 오면 진짜 원격 변경으로 보고 반영하며 보낸 기록을 비운다', () => {
    const s = run(
      '',
      { type: 'change', title: 'abc' },
      { type: 'sent', title: 'abc', now: 0 },
      { type: 'remote', title: 'abc', now: 0 },
      { type: 'settled' },
      { type: 'remote', title: '남의 제목', now: 0 },
    )
    expect(s.local).toBe('남의 제목')
    expect(s.sent).toEqual([])
    // 기록을 비웠으니 나중에 누군가 "abc" 로 되돌려도 그대로 반영한다.
    expect(titleSyncReducer(s, { type: 'remote', title: 'abc', now: 0 }).local).toBe('abc')
  })

  it('메아리 창이 지난 뒤 남이 내 옛 제목으로 되돌리면 진짜 원격 변경으로 반영한다', () => {
    const s = run(
      '',
      { type: 'change', title: 'abc' },
      { type: 'sent', title: 'abc', now: 0 },
      { type: 'change', title: 'abcd' },
      { type: 'sent', title: 'abcd', now: 100 },
      { type: 'settled' },
      { type: 'settled' },
      { type: 'remote', title: 'abcd', now: 200 },
      { type: 'remote', title: 'abc', now: 200 + ECHO_WINDOW_MS + 1 },
    )
    expect(s.local).toBe('abc')
  })

  it('저장이 실패하면 입력을 되돌리지 않고 다음 입력까지 내 제목을 유지한다', () => {
    const s = run(
      '회의록',
      { type: 'change', title: '바꾼 제목' },
      { type: 'sent', title: '바꾼 제목', now: 0 },
      { type: 'failed' },
      { type: 'remote', title: '회의록', now: 0 },
    )
    expect(s.local).toBe('바꾼 제목')
    expect(s.pending).toBe(0)
  })

  it('보낸 기록은 최근 것만 유지한다(무한 증가 방지)', () => {
    let s = initTitleSync('')
    for (let i = 0; i < 30; i++) s = titleSyncReducer(s, { type: 'sent', title: `t${i}`, now: 0 })
    expect(s.sent.length).toBeLessThanOrEqual(10)
    expect(s.sent[s.sent.length - 1].title).toBe('t29')
  })
})

describe('titleSyncReducer — 실패·되돌림', () => {
  it('다시 보내도 소용없는 실패(abandoned)면 내 입력을 포기하고 원격 제목을 다시 따른다', () => {
    const s = run(
      '회의록',
      { type: 'change', title: '새 제목' },
      { type: 'sent', title: '새 제목', now: 0 },
      { type: 'abandoned' },
    )
    expect(s.dirty).toBe(false)
    expect(s.local).toBe('회의록')
    expect(titleSyncReducer(s, { type: 'remote', title: '남이 바꾼 제목', now: 1 }).local).toBe('남이 바꾼 제목')
  })

  it('실패 뒤 원격 제목으로 되돌리면 보낼 것이 없어 원격 제목을 다시 따른다', () => {
    const s = run(
      '회의록',
      { type: 'focus' },
      { type: 'change', title: '새 제목' },
      { type: 'sent', title: '새 제목', now: 0 },
      { type: 'failed' },
      { type: 'change', title: '회의록' },
      { type: 'blur' },
    )
    expect(s.dirty).toBe(false)
    expect(needsTitleSave(s, '회의록')).toBe(false)
    expect(titleSyncReducer(s, { type: 'remote', title: '남이 바꾼 제목', now: 1 }).local).toBe('남이 바꾼 제목')
  })

  it('saveError 는 실패 문구를 담고 change 는 지운다', () => {
    const failed = run('회의록', { type: 'focus' }, { type: 'change', title: 'a'.repeat(300) }, { type: 'saveError', message: '최대 255까지 입력할 수 있습니다' })
    expect(failed.saveError).toBe('최대 255까지 입력할 수 있습니다')
    expect(titleSyncReducer(failed, { type: 'change', title: '짧은 제목' }).saveError).toBeNull()
  })

  it('settled(성공) 는 saveError 를 지운다', () => {
    const failed = run('회의록', { type: 'saveError', message: '실패' })
    expect(titleSyncReducer(failed, { type: 'settled' }).saveError).toBeNull()
  })

  it('abandoned 로 입력이 원격 제목으로 되돌면 saveError 가 지워지고, 포커스 중이면 남는다', () => {
    const blurred = run('회의록', { type: 'saveError', message: '실패' }, { type: 'abandoned' })
    expect(blurred.saveError).toBeNull()
    expect(blurred.local).toBe('회의록')
    const focused = run('회의록', { type: 'focus' }, { type: 'change', title: 'x'.repeat(300) }, { type: 'saveError', message: '실패' }, { type: 'abandoned' })
    expect(focused.saveError).toBe('실패')
  })

  it('포커스 중 실패한 뒤 blur 로 입력이 원격 제목으로 되돌면 saveError 가 지워진다', () => {
    // 400 포기(abandoned)는 포커스 중이라 실패한 제목과 표시를 남긴다 — blur 로 그 제목이 사라지면 표시도 사라져야 한다(WP-2951).
    const s = run(
      '회의록',
      { type: 'focus' },
      { type: 'change', title: 'x'.repeat(300) },
      { type: 'saveError', message: '실패' },
      { type: 'abandoned' },
      { type: 'blur' },
    )
    expect(s.local).toBe('회의록')
    expect(s.saveError).toBeNull()
  })

  it('다른 사람 제목이 와 실패한 제목이 입력에서 밀려나면 saveError 가 지워진다', () => {
    // 흐름: B 저장 성공 → 300자 A 입력·blur → 400 포기(보낸 기록 메아리로 A 가 입력에 남음·표시 유지) → 남이 제목 C 로 변경.
    // C 가 오면 settle 이 A 를 밀어내고(local === remote) — 「실패한 제목이 사라졌으면 표시도 지우고」 규칙이 적용된다(WP-2951).
    const abandoned = run(
      '회의록',
      { type: 'focus' },
      { type: 'change', title: '남이 본 내 제목' },
      { type: 'sent', title: '남이 본 내 제목', now: 0 },
      { type: 'settled' },
      { type: 'remote', title: '남이 본 내 제목', now: 1 },
      { type: 'change', title: 'x'.repeat(300) },
      { type: 'sent', title: 'x'.repeat(300), now: 2 },
      { type: 'blur' },
      { type: 'saveError', message: '실패' },
      { type: 'abandoned' },
    )
    // 밀려나기 전: 실패한 제목 A 가 입력에 남으니 표시도 남는다.
    expect(abandoned.local).toBe('x'.repeat(300))
    expect(abandoned.saveError).toBe('실패')
    const s = titleSyncReducer(abandoned, { type: 'remote', title: '남이 바꾼 제목', now: 3 })
    expect(s.local).toBe('남이 바꾼 제목')
    expect(s.saveError).toBeNull()
  })

  it('failed(재시도 중) 는 saveError 를 유지한다', () => {
    const s = run('회의록', { type: 'focus' }, { type: 'saveError', message: '실패' }, { type: 'failed' })
    expect(s.saveError).toBe('실패')
  })
})

// 제목 저장 스케줄러 — 일시 실패는 같은 제목을 간격을 두고 다시 보내고, 토스트는 연속 실패에 한 번만.
describe('createTitleSaver', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  /** 늦게 성공하는 요청 지연(ms) — 오래된 성공 응답이 최신 실패 뒤에 도착하는 겹친 in-flight 를 만들기 위해(WP-2951). */
  const SLOW_OK_MS = 1500
  /** 늦게 실패하는 요청 지연(ms) — 오래된 실패 응답의 도착 시각을 만들기 위해(WP-2951). */
  const SLOW_FAIL_MS = 5000

  /** send 결과를 호출마다 정해 주는 가짜 저장 — setup·setupSynced 가 함께 쓴다. */
  function fakeSend(results: ('ok' | 'fail' | 'slow-fail' | 'slow-ok' | 'forbidden' | 'access-changing')[], sent: string[]) {
    return (title: string): Promise<unknown> => {
      sent.push(title)
      const r = results.shift() ?? 'ok'
      if (r === 'ok') return Promise.resolve()
      if (r === 'slow-ok') return new Promise((resolve) => setTimeout(resolve, SLOW_OK_MS))
      if (r === 'slow-fail') return new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), SLOW_FAIL_MS))
      if (r === 'access-changing') return Promise.reject(httpError(409, { errors: { code: PAGE_ACCESS_CHANGING_CODE } }))
      return Promise.reject(r === 'forbidden' ? { response: { status: 403 } } : new Error('network'))
    }
  }

  /** send 결과를 호출마다 정해 주는 가짜 저장 + 리듀서 연결 기록. */
  function setup(results: Parameters<typeof fakeSend>[0]) {
    const sent: string[] = []
    const events: string[] = []
    const errors: unknown[] = []
    const saver = createTitleSaver({
      debounceMs: 400,
      send: fakeSend(results, sent),
      onSent: (t) => events.push(`sent:${t}`),
      onSettled: () => events.push('settled'),
      onFailed: () => events.push('failed'),
      onAbandoned: () => events.push('abandoned'),
      onError: (e) => errors.push(e),
    })
    return { saver, sent, events, errors }
  }

  /**
   * 리듀서에 실제로 디스패치하는 harness — WikiEditor 처럼 saver 콜백이 제목 아래 실패 표시(saveError)까지
   * 이어지는 것을 함께 본다(WP-2951). stale 인자도 WikiEditor 와 같은 규칙으로 쓴다: 알림은 오래된 실패도 받고,
   * 표시(saveError)는 현재 시도의 실패만 세운다.
   */
  function setupSynced(results: Parameters<typeof fakeSend>[0]) {
    let state = initTitleSync('회의록')
    const errors: unknown[] = []
    const sent: string[] = []
    const dispatch = (a: TitleSyncAction) => {
      state = titleSyncReducer(state, a)
    }
    const saver = createTitleSaver({
      debounceMs: 400,
      send: fakeSend(results, sent),
      onSent: (t) => dispatch({ type: 'sent', title: t, now: Date.now() }),
      onSettled: (stale) => dispatch({ type: 'settled', stale }),
      onFailed: () => dispatch({ type: 'failed' }),
      onAbandoned: () => dispatch({ type: 'abandoned' }),
      onError: (e, stale) => {
        errors.push(e)
        if (!stale) dispatch({ type: 'saveError', message: '실패' })
      },
    })
    return { saver, errors, sent, dispatch, state: () => state }
  }

  it('디바운스 뒤 보낸다', async () => {
    const { saver, sent } = setup([])
    saver.schedule('가')
    await vi.advanceTimersByTimeAsync(399)
    expect(sent).toEqual([])
    await vi.advanceTimersByTimeAsync(1)
    expect(sent).toEqual(['가'])
  })

  it('일시 실패하면 같은 제목을 1s·2s 간격으로 다시 보내 저장하고, 토스트는 한 번만', async () => {
    const { saver, sent, events, errors } = setup(['fail', 'fail', 'ok'])
    saver.schedule('제목')
    await vi.advanceTimersByTimeAsync(400)
    expect(sent).toEqual(['제목'])
    await vi.advanceTimersByTimeAsync(999)
    expect(sent).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(sent).toEqual(['제목', '제목'])
    await vi.advanceTimersByTimeAsync(2000)
    expect(sent).toEqual(['제목', '제목', '제목'])
    expect(events).toEqual(['sent:제목', 'failed', 'sent:제목', 'failed', 'sent:제목', 'settled'])
    expect(errors).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(sent).toHaveLength(3)
  })

  it('권한이 바뀌는 중이라 거절된 409 는 제목을 포기하지 않고 다시 보낸다(WP-3498)', async () => {
    const { saver, sent, events } = setup(['access-changing', 'ok'])
    saver.schedule('제목')
    await vi.advanceTimersByTimeAsync(1400)
    expect(sent).toEqual(['제목', '제목'])
    expect(events).toEqual(['sent:제목', 'failed', 'sent:제목', 'settled'])
  })

  it('새 입력 뒤 실패는 다시 알리고, 그 제목의 자동 재시도는 다시 알리지 않는다', async () => {
    // send 가 항상 실패하는 deps 로 만든 뒤: schedule('A') → flush → onError 1회,
    // 같은 A 로 재시도 2번 → onError 는 여전히 1회. 이어서 schedule('B') → flush → onError 2회.
    const { saver, errors } = setup(Array(20).fill('fail'))
    saver.schedule('A')
    saver.flush()
    await vi.advanceTimersByTimeAsync(0)
    expect(errors).toHaveLength(1)
    // 같은 제목 A 로 1s·2s 백오프 재시도가 두 번 더 돈다.
    await vi.advanceTimersByTimeAsync(3000)
    expect(errors).toHaveLength(1)
    // 새 입력 B 는 새 시도 — 그 실패부터 다시 알린다.
    saver.schedule('B')
    saver.flush()
    await vi.advanceTimersByTimeAsync(0)
    expect(errors).toHaveLength(2)
  })

  it('성공 뒤 다시 실패하면 다시 알린다', async () => {
    // fail → ok → fail: 첫 실패로 게이트가 닫힌 뒤, 겹쳐 보낸 같은 제목의 성공이 게이트를 다시 열어야
    // 이어지는 재시도 실패가 다시 울린다. 성공 리셋이 없으면 첫 실패의 게이트가 그대로 남아 셋째는 조용해진다.
    const { saver, errors } = setup(['fail', 'ok', 'fail'])
    saver.schedule('제목')
    saver.flush()
    // 인플라이트 중 같은 제목을 한 번 더 보낸다 — 응답 대기 중엔 needsTitleSave 가 참이라 실제로도 이어진다.
    saver.schedule('제목')
    saver.flush()
    // 실패1(게이트 닫힘·재시도 예약) → 성공2(게이트 리셋) 순으로 처리된다.
    await vi.advanceTimersByTimeAsync(0)
    expect(errors).toHaveLength(1)
    // 1s 뒤 재시도3 이 실패한다 — 성공이 게이트를 열었으므로 다시 알려야 한다.
    await vi.advanceTimersByTimeAsync(1000)
    expect(errors).toHaveLength(2)
  })

  it('인플라이트 옛 제목의 실패가 새 입력의 게이트를 소비하지 않는다 — 이어지는 새 시도의 실패도 다시 알린다(WP-2951)', async () => {
    // 흐름: A 인플라이트 중 schedule('B') 가 게이트를 연다 → A 가 먼저 실패해도 그 실패는 게이트를 닫지 않아야
    // 이어지는 B 자체의 실패가 다시 알린다. 예전엔 A 의 실패가 게이트를 먹어 B 는 조용히 실패했다(스펙 목표 1 위반).
    const { saver, errors } = setup(['slow-fail', 'slow-fail'])
    saver.schedule('A')
    saver.flush() // 디바운스 없이 바로 보내 A 를 인플라이트 로 만든다
    saver.schedule('B') // 새 입력 — 게이트 리셋 + 디바운스 예약(A 는 여전히 대기 중)
    await vi.advanceTimersByTimeAsync(400) // B 전송
    await vi.advanceTimersByTimeAsync(4600) // t=5000: 옛 제목 A 의 실패 도착
    expect(errors).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(400) // t=5400: 새 시도 B 의 실패 — 게이트가 남아 있으면 여기서 놓친다
    expect(errors).toHaveLength(2)
  })

  it('오래된 요청의 늦은 성공도 최신 실패의 표시(saveError)를 지우지 않는다(WP-2951)', async () => {
    // A·B 가 겹쳐 인플라이트 인 상태에서 B(400·영구) 실패로 표시가 선 뒤, 느린 A 의 성공 응답이 뒤에 도착해도
    // 입력에 남은 실패한 제목 B 아래 안내가 사라지지 않아야 한다(스펙 목표 2).
    const { saver, dispatch, state } = setupSynced(['slow-ok', 'forbidden'])
    dispatch({ type: 'focus' })
    dispatch({ type: 'change', title: 'A' })
    saver.schedule('A')
    saver.flush() // A 인플라이트(1.5s 뒤 성공)
    dispatch({ type: 'change', title: 'B' })
    saver.schedule('B')
    await vi.advanceTimersByTimeAsync(400) // B 전송 → 403 포기 → 표시
    expect(state().saveError).toBe('실패')
    await vi.advanceTimersByTimeAsync(2000) // 늦은 A 성공 도착
    expect(state().saveError).toBe('실패') // 오래된 완료가 최신 실패 표시를 지우면 안 된다
  })

  it('오래된 요청의 늦은 실패도 최신 실패의 표시(saveError)를 지우지 않는다(WP-2951)', async () => {
    // 같은 겹친 in-flight 에서 오래된 A 가 실패로 끝나는 쪽 — 성공·실패 어느 쪽이든 오래된 완료는 표시를 지우지 않는다.
    const { saver, errors, dispatch, state } = setupSynced(['slow-fail', 'forbidden'])
    dispatch({ type: 'focus' })
    dispatch({ type: 'change', title: 'A' })
    saver.schedule('A')
    saver.flush() // A 인플라이트(5s 뒤 실패)
    dispatch({ type: 'change', title: 'B' })
    saver.schedule('B')
    await vi.advanceTimersByTimeAsync(400) // B 전송 → 403 포기 → 표시
    expect(state().saveError).toBe('실패')
    await vi.advanceTimersByTimeAsync(6000) // 늦은 A 실패 도착
    expect(errors).toHaveLength(1) // 게이트는 B 가 이미 소비 — 오래된 실패는 알림만 더하지 않는다
    expect(state().saveError).toBe('실패')
  })

  it('재시도는 상한(30s 간격·횟수)이 있고, 멈춘 뒤에도 blur·언마운트(flush) 때 다시 보낸다', async () => {
    const { saver, sent } = setup(Array(20).fill('fail'))
    saver.schedule('제목')
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    expect(sent).toHaveLength(1 + TITLE_RETRY_MAX_ATTEMPTS)
    saver.flush()
    await vi.advanceTimersByTimeAsync(0)
    expect(sent).toHaveLength(2 + TITLE_RETRY_MAX_ATTEMPTS)
  })

  it('재시도 대기 중 blur(flush)하면 바로 보낸다', async () => {
    const { saver, sent } = setup(['fail', 'ok'])
    saver.schedule('제목')
    await vi.advanceTimersByTimeAsync(400)
    saver.flush()
    await vi.advanceTimersByTimeAsync(0)
    expect(sent).toEqual(['제목', '제목'])
  })

  it('새 입력이 있으면 옛 제목은 다시 보내지 않고 그 요청만 끝난 것으로 친다', async () => {
    const { saver, sent, events } = setup(['slow-fail', 'ok'])
    saver.schedule('옛 제목')
    await vi.advanceTimersByTimeAsync(400)
    saver.schedule('새 제목') // 옛 제목 응답 전 새 입력 — 새 제목이 먼저 저장되고 옛 제목은 늦게 실패한다
    await vi.advanceTimersByTimeAsync(400)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(sent).toEqual(['옛 제목', '새 제목'])
    expect(events).toEqual(['sent:옛 제목', 'sent:새 제목', 'settled', 'settled'])
  })

  it('권한 없음 같은 4xx 는 다시 보내지 않고 포기한다', async () => {
    const { saver, sent, events } = setup(['forbidden'])
    saver.schedule('제목')
    await vi.advanceTimersByTimeAsync(60_000)
    expect(sent).toEqual(['제목'])
    expect(events).toEqual(['sent:제목', 'abandoned'])
  })

  it('cancel(원격 제목으로 되돌림)하면 대기 중 재시도를 버린다', async () => {
    const { saver, sent } = setup(['fail'])
    saver.schedule('제목')
    await vi.advanceTimersByTimeAsync(400)
    saver.cancel()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(sent).toEqual(['제목'])
  })

  it('언마운트(dispose)는 대기 중 제목을 보내고 그 뒤 실패는 재시도하지 않는다', async () => {
    const { saver, sent } = setup(['fail'])
    saver.schedule('제목')
    saver.dispose()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(sent).toEqual(['제목'])
  })
})
