import { describe, expect, it } from 'vitest'

import { KEY_COL_MIN_REM, keyColumnRem } from './aiTaskKeyColumn'

/** 키 「PROJ-12」 하나를 만드는 행. */
const row = (projectKey: string, number: number) => ({ projectKey, number })

describe('keyColumnRem', () => {
  it('빈 목록은 기본 폭 — -Infinity·NaN 이 되지 않는다', () => {
    expect(keyColumnRem([])).toBe(KEY_COL_MIN_REM)
    expect(KEY_COL_MIN_REM).toBe(4.5)
  })

  it('7자 이하 키는 기본 폭(72px)을 유지한다', () => {
    expect(keyColumnRem([row('WP', 3679)])).toBe(4.5)
  })

  it('긴 키는 글자 수만큼 넓힌다', () => {
    expect(keyColumnRem([row('PERF', 1495)])).toBeCloseTo(4.685)
    expect(keyColumnRem([row('PLATFORM', 1440)])).toBeCloseTo(6.545)
  })

  it('여러 행이면 가장 긴 키에 맞춘다', () => {
    expect(keyColumnRem([row('WP', 1), row('PERFORMANC', 12345)])).toBeCloseTo(7.94)
  })
})
