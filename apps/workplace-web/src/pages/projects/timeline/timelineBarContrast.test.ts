// 타임라인 막대 글자 대비(WP-2201) — 에픽 막대는 옅은 바탕(에픽 색 15%) 위에 진행률만큼 더 진한 채움(에픽 색 --epic-fill)을 깔고
// 그 위에 진한 글씨(foreground)를 쓴다. 안 채운 부분·채운 부분 모두 글자 대비 7:1(WCAG AAA)을 지키는지 브라우저 없이 계산한다.
// 색 값은 원본에서 읽는다 — 에픽 색은 Tailwind theme.css 의 --color-<hue>-<단계>(oklch), 앱 토큰은 index.css(cssContrast.THEMES),
// 채움 비율은 timeline-gantt.css 의 --epic-fill. 그래서 CSS 의 비율·색을 바꾸면 이 테스트가 따라간다(어긋날 수 없다).
// color-mix(in oklab, …) 는 OKLab 공간에서 섞으므로 여기서도 oklch → OKLab 으로 바꿔 섞은 뒤 sRGB 휘도를 잰다.
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

import { contrast, THEMES } from '@/lib/test/cssContrast'

type Lch = [number, number, number]
type Lab = [number, number, number]

/** 타임라인 막대 CSS 원문 — 채움 비율(--epic-fill)과 에픽 색 매핑(data-epic-color → --color-*)을 읽는다. */
const ganttCss = readFileSync(fileURLToPath(new URL('./timeline-gantt.css', import.meta.url)), 'utf8')

/** Tailwind v4 기본 색 팔레트(theme.css) — 에픽 색 변수 --color-<hue>-<단계> 의 oklch 원본. */
const twTheme = readFileSync(createRequire(import.meta.url).resolve('tailwindcss/theme.css'), 'utf8')

/** CSS 의 진행률 채움 비율(0~1) — `--epic-fill: 42%` 처럼 한 곳에 둔다. */
function epicFillRatio(): number {
  const m = /--epic-fill:\s*([\d.]+)%/.exec(ganttCss)
  if (!m) throw new Error('timeline-gantt.css 에 --epic-fill 이 없다')
  return Number(m[1]) / 100
}

/** CSS 의 안 채운 바탕 비율(0~1) — `--epic-base: 15%`. 막대 바탕 color-mix 가 이 변수를 쓴다. */
function epicBaseRatio(): number {
  const m = /--epic-base:\s*([\d.]+)%/.exec(ganttCss)
  if (!m) throw new Error('timeline-gantt.css 에 --epic-base 가 없다')
  return Number(m[1]) / 100
}

/** CSS 의 에픽 색 토큰 → Tailwind 색 변수 이름(예: BROWN → color-amber-700). 12색 규칙을 CSS 에서 그대로 읽는다. */
function epicColorVars(): Map<string, string> {
  const re = /\[data-epic-color='([A-Z]+)'\]:not\(\[data-epic-status\]\)\s*\{\s*--epic:\s*var\(--(color-[a-z]+-\d+)\)/g
  return new Map([...ganttCss.matchAll(re)].map((m) => [m[1], m[2]] as [string, string]))
}

/** Tailwind theme.css 의 `--color-x-500: oklch(63.7% 0.237 25.331)` → [L, C, h] (L 은 0~1). */
function twOklch(name: string): Lch {
  const m = new RegExp(`--${name}:\\s*oklch\\(([\\d.]+)%\\s+([\\d.]+)\\s+([\\d.]+)\\)`).exec(twTheme)
  if (!m) throw new Error(`tailwind theme.css 에 --${name} 없음`)
  return [Number(m[1]) / 100, Number(m[2]), Number(m[3])]
}

/** index.css 테마 블록의 불투명 oklch 토큰(L 은 0~1 숫자로 쓴다). */
function tokenOklch(body: string, name: string): Lch {
  const m = new RegExp(`(?:^|\\s)--${name}:\\s*oklch\\(([\\d.]+)\\s+([\\d.]+)\\s+([\\d.]+)\\)`, 'm').exec(body)
  if (!m) throw new Error(`--${name} 없음(불투명 oklch 여야 한다)`)
  return [Number(m[1]), Number(m[2]), Number(m[3])]
}

/** oklch → OKLab. */
const toLab = ([L, C, h]: Lch): Lab => [L, C * Math.cos((h * Math.PI) / 180), C * Math.sin((h * Math.PI) / 180)]

/** color-mix(in oklab, a p, b) — OKLab 성분을 비율로 섞는다. */
const mixLab = (a: Lab, b: Lab, p: number): Lab => [0, 1, 2].map((i) => a[i] * p + b[i] * (1 - p)) as Lab

/** OKLab → WCAG 상대 휘도(선형 sRGB, 색역 밖 성분은 브라우저처럼 0..1 로 자른다). */
function labLuminance([L, a, b]: Lab): number {
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3
  const clamp = (v: number) => Math.min(1, Math.max(0, v))
  const r = clamp(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s)
  const g = clamp(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s)
  const bl = clamp(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s)
  return 0.2126 * r + 0.7152 * g + 0.0722 * bl
}

/** 바탕(background) 위에 색을 p 만큼 섞은 막대 위 foreground 글자 대비. */
function textContrastOn(body: string, color: Lch, p: number): number {
  const bar = mixLab(toLab(color), toLab(tokenOklch(body, 'background')), p)
  return contrast(labLuminance(bar), labLuminance(toLab(tokenOklch(body, 'foreground'))))
}

/** 안 채운 부분의 에픽 색 비율 — CSS 의 --epic-base. */
const BASE_RATIO = epicBaseRatio()

describe('타임라인 막대 글자 대비 (WP-2201)', () => {
  it('CSS 가 12색 에픽 규칙과 채움 비율을 갖는다', () => {
    expect([...epicColorVars().keys()].sort()).toEqual(
      ['BLUE', 'BROWN', 'CYAN', 'GRAY', 'GREEN', 'INDIGO', 'ORANGE', 'PINK', 'PURPLE', 'RED', 'TEAL', 'YELLOW'],
    )
    expect(epicFillRatio()).toBeGreaterThan(BASE_RATIO)
  })

  describe.each(Object.entries(THEMES))('%s', (_theme, body) => {
    const fill = epicFillRatio()
    // 12색 에픽(진행 중) + 완료 에픽(success).
    const colors: [string, Lch][] = [
      ...[...epicColorVars()].map(([token, varName]) => [token, twOklch(varName)] as [string, Lch]),
      ['DONE(success)', tokenOklch(body, 'success')],
    ]
    it.each(colors)('%s — 안 채운 부분·채운 부분 모두 foreground 7:1', (_name, color) => {
      expect(textContrastOn(body, color, BASE_RATIO)).toBeGreaterThanOrEqual(7)
      expect(textContrastOn(body, color, fill)).toBeGreaterThanOrEqual(7)
    })

    // 펼친 이슈 막대(상태 색 15% 바탕 + 진한 글씨) — 할 일(muted-foreground)·진행(primary)·완료(success).
    it.each(['muted-foreground', 'primary', 'success'])('이슈 막대 %s 바탕 위 foreground 7:1', (token) => {
      expect(textContrastOn(body, tokenOklch(body, token), BASE_RATIO)).toBeGreaterThanOrEqual(7)
    })
  })
})
