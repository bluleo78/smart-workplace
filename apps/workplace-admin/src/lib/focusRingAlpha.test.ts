/**
 * 포커스 링 색에 알파를 얹지 않도록 고정한다(WP-3186·WP-3205).
 *
 * 링에 알파를 얹으면 배경과 섞여 대비가 2:1 대로 떨어져 WCAG SC 1.4.11(3:1)에 미달한다.
 * 그래서 src 아래 소스에 ring-ring·ring-sidebar-ring 의 알파 표기(/<숫자>·/[...]·/(--변수))와
 * 포커스 링 destructive 색의 알파, 입력 오류(aria-invalid) 링의 알파(aria-invalid:ring-*\/NN·aria-[invalid=true] 변형 포함)가
 * 다시 들어오면 실패시킨다. aria-* 변형은 focus-visible 링 색을 덮어 오류 칸의 초점 표시가 오류 링 하나뿐이라 알파를 얹을 수 없다(WP-3237).
 */
import { describe, expect, it } from 'vitest'

/** 이 테스트가 쓰는 node 내장 모듈의 최소 모양 — 앱 tsconfig 는 브라우저용(vite/client)이라 node 타입을 들이지 않는다(outlineRingAlpha.test 와 같은 방식). */
type NodeFs = {
  readFileSync(path: string, encoding: 'utf8'): string
  readdirSync(path: string, options: { recursive: true; encoding: 'utf8' }): string[]
}
type NodePath = { join(...parts: string[]): string }
type NodeUrl = { fileURLToPath(url: URL | string): string }

/** node 내장 모듈을 타입 없이 불러온다(변수 이름으로 넘겨 tsc 가 node 타입을 찾지 않게). */
async function nodeBuiltin<T>(name: string): Promise<T> {
  return (await import(/* @vite-ignore */ name)) as T
}

const { readdirSync, readFileSync } = await nodeBuiltin<NodeFs>('node:fs')
const { join } = await nodeBuiltin<NodePath>('node:path')
const { fileURLToPath } = await nodeBuiltin<NodeUrl>('node:url')

const SRC_DIR = fileURLToPath(new URL('..', import.meta.url))
const SELF = fileURLToPath(import.meta.url)
// 금지 패턴 — 이 파일 자신도 문자열을 담을 수 있으므로 스캔에서 뺀다.
const FORBIDDEN = [
  /ring-(?:ring|sidebar-ring)\/(?:\d|\[|\()/,
  /focus(?:-visible|-within)?:ring-destructive\//,
  // 오류(aria-invalid) 링 — aria-invalid:·aria-[invalid=true]: 변형 뒤(사이에 focus-visible:·dark: 같은 변형이 겹쳐도) 어떤 색 토큰이든 알파(/숫자·/[...]·/(--변수)) 금지(WP-3237)
  /aria-(?:invalid|\[invalid[^\]]*\]):(?:[\w-]+:)*ring-[\w-]+\/(?:\d|\[|\()/,
]

/** src 아래 .ts·.tsx·.css 파일 경로를 모은다(자기 파일·테스트 파일 제외 — 테스트는 금지 문자열을 예시로 담을 수 있다). */
const sourceFiles = (): string[] =>
  readdirSync(SRC_DIR, { recursive: true, encoding: 'utf8' })
    .filter((rel) => /\.(ts|tsx|css)$/.test(rel))
    .map((rel) => join(SRC_DIR, rel))
    .filter((p) => p !== SELF && !/\.test\.(ts|tsx)$/.test(p))

// 소스는 한 번만 읽어 스캔 테스트들이 나눠 쓴다. file 은 src 기준 경로.
const sources = sourceFiles().map((path) => ({ file: path.slice(SRC_DIR.length), text: readFileSync(path, 'utf8') }))

/** 규칙을 어긴 줄을 「파일:줄」로 모은다. */
const offendingLines = (isBad: (line: string) => boolean): string[] =>
  sources.flatMap(({ file, text }) => text.split('\n').flatMap((line, i) => (isBad(line) ? [`${file}:${i + 1}`] : [])))

describe('포커스 링 색(WP-3205)', () => {
  it('포커스 링 색에 알파를 얹지 않는다(WP-3205)', () => {
    // 빈 스캔이 그냥 통과하지 않게 파일 수 하한을 둔다(WP-3186).
    expect(sources.length).toBeGreaterThan(50)
    expect(offendingLines((line) => FORBIDDEN.some((re) => re.test(line)))).toEqual([])
  })

  it('초점 링은 focus: 가 아니라 focus-visible: 로 그린다(WP-3227)', () => {
    expect(offendingLines((line) => /(?<![\w-])focus:ring(?!\w)/.test(line))).toEqual([])
  })

  it('닫기 단추(Dialog)의 링은 키보드 초점에만 그린다(WP-3227)', () => {
    const source = sources.find(({ file }) => file === 'components/ui/dialog.tsx')?.text
    expect(source).toContain('focus-visible:ring-2')
    expect(source).toContain('focus-visible:ring-ring')
    expect(source).toContain('focus-visible:ring-offset-2')
  })
})
