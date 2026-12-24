// 지금 줄 고르기(WP-3232) — 경계·빈틈·시작이 같은 줄.
import { describe, expect, test } from 'vitest'

import type { Utterance } from '@/types/wikiRecording'

import { findCurrentLine, findFocusLine, focusAfterListening } from './currentLine'

const utt = (seq: number, startMs: number, endMs: number): Utterance => ({ seq, startMs, endMs, speakerNo: null, text: `줄 ${seq}` })

describe('findCurrentLine', () => {
  test('시작은 품고 끝은 품지 않으며, 줄 사이 빈틈에는 줄이 없다', () => {
    const lines = [utt(1, 0, 1000), utt(2, 2000, 3000)]
    expect([0, 999, 1000, 1999, 2000, 3000].map((ms) => findCurrentLine(lines, ms)?.seq)).toEqual([1, 1, undefined, undefined, 2, undefined])
    expect(findCurrentLine(lines, null)).toBeUndefined()
    expect(findCurrentLine([], 0)).toBeUndefined()
  })

  test('시작이 같은 줄은 지금 말하는 줄을 고른다', () => {
    const lines = [utt(1, 0, 500), utt(2, 1000, 2000), utt(3, 1000, 5000), utt(4, 6000, 7000)]
    expect(findCurrentLine(lines, 1500)?.seq).toBe(2)
    expect(findCurrentLine(lines, 3000)?.seq).toBe(3)
    expect(findCurrentLine(lines, 5500)).toBeUndefined()
  })

  test('길이 0 인 줄과 시작이 같아도 뒤의 긴 줄을 찾는다', () => {
    const lines = [utt(1, 1000, 1000), utt(2, 1000, 3000)]
    expect(findCurrentLine(lines, 1000)?.seq).toBe(1)
    expect(findCurrentLine(lines, 2000)?.seq).toBe(2)
  })
})

describe('focusAfterListening', () => {
  test('지정한 자리의 1초 안이면 지정한 자리, 벗어났으면 듣던 자리다(WP-3369)', () => {
    // 1000.9999… 는 1001ms 를 초로 바꿨다 되돌린 값이다 — 움직이지 않은 것으로 본다.
    for (const [target, at] of [[1001, 1.001 * 1000], [2000, 2050], [2000, 2999]]) expect(focusAfterListening(target, at)).toEqual({ ms: target, heard: false })
    for (const at of [1999, 3000, 300000]) expect(focusAfterListening(2000, at)).toEqual({ ms: at, heard: true })
  })
})

describe('findFocusLine', () => {
  const lines = [utt(1, 0, 2400), utt(2, 2500, 5000), utt(3, 8000, 9000)]
  const seqAt = (ms: number, hasMore = false) => findFocusLine(lines, { ms, heard: false }, hasMore).line?.seq

  test('정확히 그 시각에 시작하는 줄을 고른다', () => {
    expect(findFocusLine(lines, { ms: 8000, heard: false }, false)).toEqual({ line: lines[2], needMore: false })
    expect(seqAt(0)).toBe(1)
  })

  test('초로 내림한 시각은 그 1초 안에서 시작하는 첫 줄을 고른다', () => {
    expect(seqAt(2000)).toBe(2)
    const close = [utt(1, 0, 2100), utt(2, 2100, 2500), utt(3, 2600, 3000)]
    expect(findFocusLine(close, { ms: 2000, heard: false }, false).line?.seq).toBe(2)
    // 1초 뒤에 시작하는 줄은 고르지 않는다.
    expect(seqAt(1500)).toBe(1)
  })

  test('실제로 듣던 자리는 1초 안에 다음 줄이 시작해도 듣던 줄을 고른다(WP-3369)', () => {
    const heardAt = (ms: number) => findFocusLine(lines, { ms, heard: true }, false).line?.seq
    // 2300 은 첫 줄(0~2400) 안이고 둘째 줄이 200ms 뒤에 시작한다.
    expect([2300, 2500, 6000, 7500].map(heardAt)).toEqual([1, 2, 2, 2])
  })

  test('1초 안에 시작하는 줄이 없으면 품은 줄, 빈틈이면 바로 앞 줄이다', () => {
    expect(seqAt(4000)).toBe(2)
    expect(seqAt(6000)).toBe(2)
    expect(seqAt(20000)).toBe(3)
    expect(findFocusLine([utt(1, 5000, 6000)], { ms: 1000, heard: false }, false).line).toBeUndefined()
    expect(findFocusLine([], { ms: 1000, heard: false }, false)).toEqual({ line: undefined, needMore: false })
  })

  test('쪽 경계 — 1초 안의 줄이 뒤쪽에 있을 수 있으면 더 받는다', () => {
    // 받은 마지막 줄이 가리킨 자리를 품어도, 다음 쪽에서 그 초에 시작하는 줄이 있을 수 있다.
    const first = lines.slice(0, 1)
    expect(findFocusLine(first, { ms: 2000, heard: false }, true)).toEqual({ line: first[0], needMore: true })
    // 아직 모르는 동안 빈틈의 앞 줄로 넘겨짚지 않는다.
    expect(findFocusLine(lines, { ms: 20000, heard: false }, true)).toEqual({ line: undefined, needMore: true })
    expect(findFocusLine([], { ms: 1000, heard: false }, true).needMore).toBe(true)
    // 그 초에서 시작하는 줄을 찾았거나 이미 지나쳤으면 그만 받는다.
    expect(findFocusLine(lines, { ms: 8000, heard: false }, true).needMore).toBe(false)
    expect(findFocusLine(lines, { ms: 6000, heard: false }, true)).toEqual({ line: lines[1], needMore: false })
  })
})
