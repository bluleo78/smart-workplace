/**
 * 막대 한 조각의 SVG path 문자열 (WP-2808). Recharts 3 의 `<Rectangle>` 이 그리는 d 와 글자 하나까지 같게 만든다.
 *
 * 왜 따로 두나: 공용 막대 차트는 막대마다 `<Rectangle>` 을 썼는데, 그 컴포넌트는 막대마다 훅 여러 개·
 * getTotalLength 측정 effect(→ 막대마다 setState 로 한 번 더 렌더)·svgPropertiesAndEvents 속성 거르기를 돈다.
 * 애니메이션을 끈 막대에는 쓰이지 않는 일이라, 같은 path 를 직접 그려 막대당 렌더 비용을 줄인다.
 * 숫자 반올림(소수 4자리)·공백·줄바꿈까지 recharts/es6/shape/Rectangle.js getRectanglePath(3.8) 를 그대로 옮겼다 —
 * 같은 출력은 barPath.test.tsx 가 실제 `<Rectangle>` 마크업과 비교해 지킨다(Recharts 를 올리면 그 테스트가 먼저 알린다).
 */

/** Recharts util/round 와 같은 반올림(소수 4자리, -0 은 0) */
export function roundCoord(num: number): number {
  const rounded = Math.round(num * 10000) / 10000
  return Object.is(rounded, -0) ? 0 : rounded
}

/** 막대 반지름 — 숫자 하나(네 모서리 같게) 또는 [왼위, 오른위, 오른아래, 왼아래] */
export type BarRadius = number | [number, number, number, number]

/** Recharts getRectanglePath 와 같은 d 문자열 */
export function barPath(x: number, y: number, width: number, height: number, radius: BarRadius): string {
  const r = roundCoord
  const roundedWidth = r(width)
  const roundedHeight = r(height)
  const maxRadius = Math.min(Math.abs(roundedWidth) / 2, Math.abs(roundedHeight) / 2)
  const ySign = roundedHeight >= 0 ? 1 : -1
  const xSign = roundedWidth >= 0 ? 1 : -1
  const clockWise = (roundedHeight >= 0 && roundedWidth >= 0) || (roundedHeight < 0 && roundedWidth < 0) ? 1 : 0
  if (maxRadius > 0 && Array.isArray(radius)) {
    // 모서리마다 반지름을 막대 반폭·반높이로 자른다
    const nr = radius.map((v) => (v > maxRadius ? maxRadius : v))
    let path = `M${r(x)},${r(y + ySign * nr[0])}`
    if (nr[0] > 0) path += `A ${r(nr[0])},${r(nr[0])},0,0,${clockWise},${r(x + xSign * nr[0])},${r(y)}`
    path += `L ${r(x + width - xSign * nr[1])},${r(y)}`
    if (nr[1] > 0) path += `A ${r(nr[1])},${r(nr[1])},0,0,${clockWise},\n        ${r(x + width)},${r(y + ySign * nr[1])}`
    path += `L ${r(x + width)},${r(y + height - ySign * nr[2])}`
    if (nr[2] > 0) path += `A ${r(nr[2])},${r(nr[2])},0,0,${clockWise},\n        ${r(x + width - xSign * nr[2])},${r(y + height)}`
    path += `L ${r(x + xSign * nr[3])},${r(y + height)}`
    if (nr[3] > 0) path += `A ${r(nr[3])},${r(nr[3])},0,0,${clockWise},\n        ${r(x)},${r(y + height - ySign * nr[3])}`
    return path + 'Z'
  }
  if (maxRadius > 0 && typeof radius === 'number' && radius > 0) {
    const n = Math.min(maxRadius, radius)
    return (
      `M ${r(x)},${r(y + ySign * n)}\n            A ${r(n)},${r(n)},0,0,${clockWise},${r(x + xSign * n)},${r(y)}\n            L ${r(x + width - xSign * n)},${r(y)}` +
      `\n            A ${r(n)},${r(n)},0,0,${clockWise},${r(x + width)},${r(y + ySign * n)}\n            L ${r(x + width)},${r(y + height - ySign * n)}` +
      `\n            A ${r(n)},${r(n)},0,0,${clockWise},${r(x + width - xSign * n)},${r(y + height)}\n            L ${r(x + xSign * n)},${r(y + height)}` +
      `\n            A ${r(n)},${r(n)},0,0,${clockWise},${r(x)},${r(y + height - ySign * n)} Z`
    )
  }
  return `M ${r(x)},${r(y)} h ${r(width)} v ${r(height)} h ${r(-width)} Z`
}
