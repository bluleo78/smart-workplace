/**
 * admin 오류 링 색 대비(WP-3237 리뷰 후속).
 *
 * 오류(aria-invalid) 칸의 초점 표시는 알파 없는 --destructive 원색 링 하나뿐이다. admin 의 --destructive 는
 * web 과 값이 달라(라이트 oklch(0.577 …)) web 의 focusRingTokens 검사로는 지켜지지 않으므로, admin index.css 의
 * 라이트·다크·브랜드(ocean·sunset) 6조합에서 본문 배경·카드 위 대비가 WCAG SC 1.4.11 의 3:1 이상인지 여기서 따로 본다.
 */
import { describe, expect, it } from 'vitest'

/** 이 테스트가 쓰는 node 내장 모듈의 최소 모양 — 앱 tsconfig 는 브라우저용이라 node 타입을 들이지 않는다(focusRingAlpha.test 와 같은 방식). */
type NodeFs = { readFileSync(path: string, encoding: 'utf8'): string }
type NodeUrl = { fileURLToPath(url: URL | string): string }

/** node 내장 모듈을 타입 없이 불러온다(변수 이름으로 넘겨 tsc 가 node 타입을 찾지 않게). */
async function nodeBuiltin<T>(name: string): Promise<T> {
  return (await import(/* @vite-ignore */ name)) as T
}

const { readFileSync } = await nodeBuiltin<NodeFs>('node:fs')
const { fileURLToPath } = await nodeBuiltin<NodeUrl>('node:url')
const css = readFileSync(fileURLToPath(new URL('../index.css', import.meta.url)), 'utf8')

/** 선택자 블록 본문을 찾는다(없으면 실패 — 빈 검사가 그냥 통과하지 않게). */
function block(re: RegExp): string {
  const m = re.exec(css)
  if (!m) throw new Error(`블록을 찾지 못함: ${re}`)
  return m[1]
}

const light = block(/^:root \{([\s\S]*?)^\}/m)
const dark = block(/^\.dark \{([\s\S]*?)^\}/m)
// 브랜드 블록은 일부 토큰만 덮으므로 앞에 붙여 첫 일치를 쓰고, 나머지는 기본 값으로 떨어지게 한다.
const THEMES: Record<string, string> = {
  light,
  dark,
  'ocean-light': block(/^\.theme-ocean \{([\s\S]*?)^\}/m) + light,
  'ocean-dark': block(/^\.theme-ocean\.dark, \.dark \.theme-ocean \{([\s\S]*?)^\}/m) + dark,
  'sunset-light': block(/^\.theme-sunset \{([\s\S]*?)^\}/m) + light,
  'sunset-dark': block(/^\.theme-sunset\.dark, \.dark \.theme-sunset \{([\s\S]*?)^\}/m) + dark,
}

/** 블록 안 토큰의 oklch(L C h [/ a%]) — 투명도가 없으면 1. */
function oklchOf(body: string, name: string): { lch: [number, number, number]; alpha: number } {
  const m = new RegExp(`(?:^|\\s)--${name}:\\s*oklch\\(([\\d.]+)\\s+([\\d.]+)\\s+([\\d.]+)(?:\\s*/\\s*([\\d.]+)%)?\\)`, 'm').exec(body)
  if (!m) throw new Error(`--${name} 없음`)
  return { lch: [Number(m[1]), Number(m[2]), Number(m[3])], alpha: m[4] == null ? 1 : Number(m[4]) / 100 }
}

/** oklch → 감마 인코딩 sRGB(0..1, 색역 밖은 자름) — web cssContrast 와 같은 OKLab 표준 행렬. */
function srgbOf([L, C, h]: [number, number, number]): number[] {
  const a = C * Math.cos((h * Math.PI) / 180)
  const b = C * Math.sin((h * Math.PI) / 180)
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3
  const lin = [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ].map((v) => Math.min(1, Math.max(0, v)))
  return lin.map((v) => (v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055))
}

/** 감마 인코딩 sRGB → WCAG 상대 휘도. */
const luminanceOf = (rgb: number[]) => {
  const [r, g, b] = rgb.map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

/** 토큰을 아래에서 위로 겹친(첫 층 투명도 무시) 색의 상대 휘도 — 다크 카드(바탕 위 흰 3%) 같은 반투명 층을 브라우저처럼 합성한다. */
function stackedLuminance(body: string, names: string[]): number {
  const [bottom, ...rest] = names.map((n) => oklchOf(body, n))
  let rgb = srgbOf(bottom.lch)
  for (const top of rest) rgb = rgb.map((u, i) => srgbOf(top.lch)[i] * top.alpha + u * (1 - top.alpha))
  return luminanceOf(rgb)
}

const contrast = (x: number, y: number) => (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05)

describe.each(Object.entries(THEMES))('admin 오류 링 대비(%s)', (_theme, body) => {
  const destructive = stackedLuminance(body, ['destructive'])

  it('--destructive 원색(오류 링)이 본문 배경 위에서 ≥3:1', () => {
    expect(contrast(destructive, stackedLuminance(body, ['background']))).toBeGreaterThanOrEqual(3)
  })
  it('--destructive 원색(오류 링)이 카드 위에서 ≥3:1', () => {
    expect(contrast(destructive, stackedLuminance(body, ['background', 'card']))).toBeGreaterThanOrEqual(3)
  })
})
