import { expect, test } from 'vitest'

import { clampUtf16 } from './clampUtf16'

test('상한 이하는 그대로, 넘으면 UTF-16 길이로 자른다', () => {
  expect(clampUtf16('가'.repeat(200), 200)).toBe('가'.repeat(200))
  expect(clampUtf16('가'.repeat(201), 200)).toBe('가'.repeat(200))
})

test('경계에 걸린 이모지는 반쪽을 남기지 않고 뺀다', () => {
  expect(clampUtf16(`${'가'.repeat(199)}😀`, 200)).toBe('가'.repeat(199))
  expect(clampUtf16(`${'가'.repeat(198)}😀끝`, 200)).toBe(`${'가'.repeat(198)}😀`)
})
