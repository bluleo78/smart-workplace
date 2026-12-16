// LabeledSelect 의 optgroup 묶음 판정 테스트(WP-2918 리뷰 후속) — 머리 글자가 같아도 groupKey 가 다르면 다른 묶음이어야 한다.
import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'

import { LabeledSelect } from './LabeledSelect'

/** select 안 optgroup 마다 [머리 글자, 항목 글자들] — 묶이지 않은 항목은 머리 null 로 따로 센다. */
function groupsOf(select: HTMLElement): [string | null, string[]][] {
  return [...select.children].map((el) =>
    el.tagName === 'OPTGROUP'
      ? [(el as HTMLOptGroupElement).label, [...el.querySelectorAll('option')].map((o) => o.textContent ?? '')]
      : [null, [el.textContent ?? '']],
  )
}

// 지금 값은 목록의 첫 값으로 둔다 — 목록 밖 값이면 LabeledSelect 가 한 항목을 더해 묶음 판정과 섞인다.
function renderSelect(options: Parameters<typeof LabeledSelect>[0]['options']) {
  render(
    <LabeledSelect id="s" label="담당" value={options[0].value} options={options} fallbackLabel={undefined} disabled={false} onChange={() => {}} />,
  )
  return screen.getByLabelText('담당')
}

describe('LabeledSelect 묶음', () => {
  it('머리 글자가 같아도 groupKey 가 다르면 두 optgroup 으로 나눈다', () => {
    // 「그룹 없음」이라는 이름의 그룹(group-9)과 그룹 없는 AI(ungrouped) — 머리 글자는 둘 다 「AI · 그룹 없음」
    const select = renderSelect([
      { value: '', label: '없음' },
      { value: 'a', label: '이름그룹봇', group: 'AI · 그룹 없음', groupKey: 'group-9' },
      { value: 'b', label: '자유봇', group: 'AI · 그룹 없음', groupKey: 'ungrouped' },
    ])
    expect(groupsOf(select)).toEqual([
      [null, ['없음']],
      ['AI · 그룹 없음', ['이름그룹봇']],
      ['AI · 그룹 없음', ['자유봇']],
    ])
  })

  it('groupKey 가 없으면 group 글자로 묶는다(기존 사용처 불변)', () => {
    const select = renderSelect([
      { value: 'a', label: '가', group: '사람' },
      { value: 'b', label: '나', group: '사람' },
      { value: 'c', label: '다' },
    ])
    expect(groupsOf(select)).toEqual([
      ['사람', ['가', '나']],
      [null, ['다']],
    ])
  })
})
