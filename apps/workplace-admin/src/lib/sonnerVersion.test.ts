import { describe, expect, it } from 'vitest'

/**
 * sonner 최소 버전 가드 (WP-2908, WP-2895).
 *
 * sonner 2.0.7 의 Toaster 는 토스트 구독 effect 의 deps 가 [toasts] 라서,
 * 효과 단계에서 띄운 토스트가 구독을 갈아끼우는 틈에 유실된다.
 * 2.0.8 이 deps 를 [] 로 고쳤으므로 그 아래로 내려가지 않게 막는다.
 * package.json 지정자 문자열이 아니라 실제 설치본의 version 을 읽는다.
 */

/** 이 테스트가 쓰는 node 내장 모듈의 최소 모양 — 앱 tsconfig 는 브라우저용(vite/client)이라 node 타입을 전역으로 들이지 않으려고 여기서만 적는다. */
type NodeFs = { readFileSync(path: string, encoding: 'utf8'): string }
type NodePath = { dirname(path: string): string; join(...parts: string[]): string }
type NodeModule = { createRequire(from: string): { resolve(id: string): string } }

/** node 내장 모듈을 타입 없이 불러온다(변수 이름으로 넘겨 tsc 가 node 타입을 찾지 않게). */
async function nodeBuiltin<T>(name: string): Promise<T> {
  return (await import(/* @vite-ignore */ name)) as T
}

/**
 * 'a.b.c' 버전이 최소 버전(min) 이상인지 숫자로 비교한다.
 * 사전 배포(2.0.8-beta.1 등)는 semver 상 같은 번호의 정식판보다 낮으므로, 번호가 min 과 같으면 미달로 본다.
 */
function atLeast(version: string, min: [number, number, number]): boolean {
  const [base, pre] = version.split('-')
  const cur = base.split('.').map(Number)
  for (let i = 0; i < 3; i++) {
    if (cur[i] !== min[i]) return cur[i] > min[i]
  }
  return pre === undefined
}

/** 설치된 sonner 의 package.json 을 읽는다. exports 로 막혀 있어 진입 파일에서 위로 올라가며 찾는다. */
async function installedSonnerVersion(): Promise<string> {
  const fs = await nodeBuiltin<NodeFs>('node:fs')
  const path = await nodeBuiltin<NodePath>('node:path')
  const { createRequire } = await nodeBuiltin<NodeModule>('node:module')
  let dir = path.dirname(createRequire(import.meta.url).resolve('sonner'))
  for (;;) {
    try {
      const pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'))
      if (pkg.name === 'sonner') return pkg.version as string
    } catch {
      // 이 디렉터리엔 package.json 이 없다 — 위로 계속 올라간다.
    }
    const parent = path.dirname(dir)
    if (parent === dir) throw new Error('sonner package.json 을 찾지 못했다')
    dir = parent
  }
}

describe('sonner 설치 버전', () => {
  it('2.0.8 이상이다 (토스트 구독 유실 수정 포함)', async () => {
    expect(atLeast(await installedSonnerVersion(), [2, 0, 8])).toBe(true)
  })

  it('버전 비교 — 사전 배포는 같은 번호의 정식판보다 낮다', () => {
    expect(atLeast('2.0.8', [2, 0, 8])).toBe(true)
    expect(atLeast('2.0.10', [2, 0, 8])).toBe(true)
    expect(atLeast('2.1.0', [2, 0, 8])).toBe(true)
    expect(atLeast('2.0.7', [2, 0, 8])).toBe(false)
    expect(atLeast('2.0.8-beta.1', [2, 0, 8])).toBe(false)
    expect(atLeast('2.0.9-beta.1', [2, 0, 8])).toBe(true)
  })
})
