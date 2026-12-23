// 지금 줄 고르기(WP-3232) — 경계·빈틈·시작이 같은 줄.
import { describe, expect, test } from 'vitest'

import type { Utterance } from '@/types/wikiRecording'

import { findCurrentLine } from './currentLine'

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
