import { describe, expect, test } from 'vitest'

import { cycleTriggerDisplay } from './cycleTriggerDisplay'

describe('cycleTriggerDisplay (WP-2835)', () => {
  test('붙은 사이클이 없으면 칩도 「외 N」도 없다', () => {
    expect(cycleTriggerDisplay([])).toEqual({ items: [], more: 0 })
  })

  test('한 개·두 개는 칩으로 전부 보인다', () => {
    expect(cycleTriggerDisplay([{ id: 1, name: 'EIS-14' }])).toEqual({
      items: [{ id: 1, name: 'EIS-14' }],
      more: 0,
    })
    const two = [
      { id: 1, name: 'EIS-14' },
      { id: 2, name: 'EIS-15' },
    ]
    expect(cycleTriggerDisplay(two)).toEqual({ items: two, more: 0 })
  })

  test('세 개부터는 첫 칩과 나머지 개수(외 N)', () => {
    expect(
      cycleTriggerDisplay([
        { id: 1, name: 'EIS-14' },
        { id: 2, name: 'EIS-15' },
        { id: 3, name: 'EIS-16' },
      ]),
    ).toEqual({ items: [{ id: 1, name: 'EIS-14' }], more: 2 })
  })
})
