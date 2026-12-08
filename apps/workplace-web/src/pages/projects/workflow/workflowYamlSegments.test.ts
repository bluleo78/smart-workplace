import { expect, it } from 'vitest'

import { splitUnderlineSegments } from './workflowYamlSegments'

/** 문제가 없으면 전체가 한 구간이다 */
it('splitUnderlineSegments_noProblems_oneSegment', () => {
  expect(splitUnderlineSegments(['a', 'b', 'c'], new Map())).toEqual([{ start: 1, lines: ['a', 'b', 'c'] }])
})

/** 첫 줄·마지막 줄·가운데 연속 2줄 문제 — 구간 줄 수 합이 전체와 같고 문제 줄만 severity 를 가진다 */
it('splitUnderlineSegments_problemLines_isolated', () => {
  const lines = ['a', 'b', 'c', 'd', 'e', 'f']
  const segments = splitUnderlineSegments(lines, new Map([[1, 'ERROR'], [3, 'WARNING'], [4, 'ERROR'], [6, 'WARNING']] as const))
  expect(segments).toEqual([
    { start: 1, lines: ['a'], severity: 'ERROR' },
    { start: 2, lines: ['b'] },
    { start: 3, lines: ['c'], severity: 'WARNING' },
    { start: 4, lines: ['d'], severity: 'ERROR' },
    { start: 5, lines: ['e'] },
    { start: 6, lines: ['f'], severity: 'WARNING' },
  ])
  expect(segments.reduce((sum, s) => sum + s.lines.length, 0)).toBe(lines.length)
})

/** 빈 입력 한 줄도 구간 하나다 */
it('splitUnderlineSegments_emptyLine', () => {
  expect(splitUnderlineSegments([''], new Map())).toEqual([{ start: 1, lines: [''] }])
})
