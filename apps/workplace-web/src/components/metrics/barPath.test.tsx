// barPath — Recharts <Rectangle> 이 그리는 막대 path 와 같은 d 를 만드는지 실제 마크업과 맞대어 본다(WP-2808).
// 공용 막대 차트가 <Rectangle> 대신 직접 path 를 그리므로, 여기서 어긋나면 막대 모양(둥근 위 끝·반올림)이 바뀐 것이다.
import { renderToStaticMarkup } from 'react-dom/server'
import { Rectangle } from 'recharts'
import { describe, expect, it } from 'vitest'

import { barPath, type BarRadius, roundCoord } from './barPath'

/** 실제 <Rectangle>(애니메이션 끔) 마크업에서 d 를 읽는다 */
function rechartsD(x: number, y: number, width: number, height: number, radius: BarRadius): string | null {
  const html = renderToStaticMarkup(
    <svg>
      <Rectangle x={x} y={y} width={width} height={height} radius={radius} />
    </svg>,
  )
  // XML 파서는 속성 값의 줄바꿈을 공백으로 바꾸므로(브라우저 setAttribute 는 그대로 둔다) 마크업에서 직접 읽는다
  return /\sd="([^"]*)"/.exec(html)?.[1] ?? null
}

const cases: [number, number, number, number][] = [
  [44.184, 128.54193333333333, 33, 13.458066666666667],
  [127.864, 127.93, 33, 14.07],
  [41.132, 167.29999999999998, 9, 2.7000000000000455],
  [10, 20, 1.5, 0.75],
  [0.1 + 0.2, 99.99995, 41.83999999, 120.123456789],
  [5, 50, 30, -12.5],
]

describe('barPath — Recharts Rectangle 과 같은 d', () => {
  it.each(cases)('반지름 0 (x=%s y=%s w=%s h=%s)', (x, y, w, h) => {
    expect(barPath(x, y, w, h, 0)).toBe(rechartsD(x, y, w, h, 0))
  })

  it.each(cases)('위 끝 둥글게 [4,4,0,0] (x=%s y=%s w=%s h=%s) — 작은 막대는 반지름이 반폭·반높이로 잘린다', (x, y, w, h) => {
    expect(barPath(x, y, w, h, [4, 4, 0, 0])).toBe(rechartsD(x, y, w, h, [4, 4, 0, 0]))
  })

  it('숫자 반지름·네 모서리 배열도 같다', () => {
    expect(barPath(3, 4, 40, 50, 6)).toBe(rechartsD(3, 4, 40, 50, 6))
    expect(barPath(3, 4, 40, 50, [1, 2, 3, 4])).toBe(rechartsD(3, 4, 40, 50, [1, 2, 3, 4]))
  })

  it('roundCoord 는 소수 4자리로 반올림하고 -0 을 0 으로 만든다', () => {
    expect(roundCoord(1.234567)).toBe(1.2346)
    expect(Object.is(roundCoord(-0.00001), 0)).toBe(true)
  })
})
