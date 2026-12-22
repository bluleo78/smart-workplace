import { describe, expect, it } from 'vitest'

// 전역 기본 포커스 윤곽 색에 알파(outline-ring/50 등)가 붙으면 대비가 3:1(SC 1.4.11) 아래로 떨어진다(WP-3182).
// index.css 의 base 레이어가 알파 없는 outline-ring 을 쓰는지, src 아래 어디에도 윤곽 알파 표기가 다시 들어오지 않는지 고정한다.

/** 이 테스트가 쓰는 node 내장 모듈의 최소 모양 — 앱 tsconfig 는 브라우저용(vite/client)이라 node 타입을 들이지 않는다(sonnerVersion.test 와 같은 방식). */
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

// 금지 패턴 — outline-ring·outline-sidebar-ring 뒤의 /<숫자>·/[...]·/(--변수). 이 파일 자신도 문자열을 담으므로 스캔에서 뺀다.
const FORBIDDEN = /outline-(sidebar-)?ring\/[[(\d]/

describe('admin 전역 포커스 윤곽 색', () => {
  it('src 아래 어디에도 outline-ring 알파 표기가 없다', async () => {
    const fs = await nodeBuiltin<NodeFs>('node:fs')
    const { join } = await nodeBuiltin<NodePath>('node:path')
    const { fileURLToPath } = await nodeBuiltin<NodeUrl>('node:url')
    const srcDir = fileURLToPath(new URL('..', import.meta.url))
    const self = fileURLToPath(import.meta.url)
    const offenders = fs
      .readdirSync(srcDir, { recursive: true, encoding: 'utf8' })
      .filter((rel) => /\.(ts|tsx|css)$/.test(rel))
      .filter((rel) => join(srcDir, rel) !== self)
      .filter((rel) => FORBIDDEN.test(fs.readFileSync(join(srcDir, rel), 'utf8')))
    expect(offenders).toEqual([])
  })

  it('base 레이어가 알파 없는 outline-ring 을 적용한다', async () => {
    const fs = await nodeBuiltin<NodeFs>('node:fs')
    const { fileURLToPath } = await nodeBuiltin<NodeUrl>('node:url')
    const css = fs.readFileSync(fileURLToPath(new URL('../index.css', import.meta.url)), 'utf8')
    expect(css).toContain('@apply border-border outline-ring;')
  })
})
