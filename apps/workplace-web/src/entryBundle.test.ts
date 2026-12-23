// 진입 번들 지킴 테스트(WP-2809) — 웹 앱 진입(main.tsx)의 정적 import 그래프가 노트 편집기 스택을 끌지 않는지 본다.
//
// 왜: 노트 편집기(@tiptap·prosemirror·yjs 등)는 노트 화면에서만 필요한데, 진입 경로 어딘가가 편집기와 엮인 모듈에서 상수 하나만
//   가져와도 번들러는 편집기 전체를 진입 청크에 넣는다(실제로 useWikiStream → wikiHtmlDocument 사슬이 그랬다). 사슬은 한 줄 import 로
//   되살아나므로, 어떤 경로로 닿는지를 메시지로 보여 주는 테스트로 지킨다. 편집기는 React.lazy·동적 import() 뒤에서만 불러와야 한다.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { afterAll, describe, expect, it } from 'vitest'

import { collectStaticImports } from '@/test/entryGraph'

/** 진입 번들에 들어오면 안 되는 노트 편집기 스택 패키지 — 접두사 일치(`@tiptap/…`·`prosemirror-…` 등 이름이 이 글자로 시작하는 것). */
// tiptap-markdown(→ markdown-it)·@hocuspocus/provider(→ yjs·y-protocols)·tippy.js(편집기 제안 팝업)도 편집기 스택이다 —
// 탐색기는 패키지 안쪽을 보지 않으므로 그것들을 감싸는 패키지도 이름으로 막는다.
const FORBIDDEN_PREFIXES = [
  '@tiptap/',
  'tiptap-markdown',
  'prosemirror-',
  'y-prosemirror',
  'y-protocols',
  'markdown-it',
  'yjs/',
  '@hocuspocus/provider',
  'tippy.js',
]

/**
 * 정확히 일치할 때만 금지하는 specifier.
 * - `yjs`: 하위 경로는 접두사 목록의 `yjs/` 가 막는다(`yjs-fake` 같은 다른 패키지는 허용).
 * - `@smart-workplace/wiki-editor-schema`: 루트가 tiptap·markdown-it 을 다시 내보내 편집기 스택을 통째로 끌어온다.
 *   서브패스 `/collab-protocol`(import 없음)·`/schema-fingerprint`(타입 import 만)는 가벼워 진입이 쓰므로 허용한다.
 * - `@smart-workplace/wiki-editor-schema/merge`: blockMerge 가 markdown-it 을 import 한다.
 * 워크스페이스 패키지는 탐색기가 안쪽으로 들어가지 않으므로 이름으로 막아야 한다.
 */
const FORBIDDEN_EXACT = ['yjs', '@smart-workplace/wiki-editor-schema', '@smart-workplace/wiki-editor-schema/merge']

/** 금지 패키지인지 — 정확 일치 목록, 그다음 접두사 목록으로 본다. */
function isForbidden(specifier: string): boolean {
  if (FORBIDDEN_EXACT.includes(specifier)) return true
  return FORBIDDEN_PREFIXES.some((prefix) => specifier.startsWith(prefix))
}

const SRC_ROOT = path.resolve(__dirname)

describe('진입 번들', () => {
  it('진입 번들(main.tsx 정적 import)은 노트 편집기 스택을 끌지 않는다', () => {
    const graph = collectStaticImports(path.join(SRC_ROOT, 'main.tsx'), SRC_ROOT)

    // 탐색이 헛돌면(예: 해석 실패로 main.tsx 만 보고 끝) 빈 위반이 통과해 버린다 — 충분히 넓게 걸었는지 먼저 확인한다.
    expect(graph.files.size).toBeGreaterThan(50)

    // 금지 패키지마다 「패키지 ← import 한 파일 ← … ← 진입」 사슬을 만든다 — 실패 메시지가 곧 원인 경로다.
    const violations = [...graph.packages]
      .filter(([specifier]) => isForbidden(specifier))
      .map(([specifier, chain]) => [specifier, ...[...chain].reverse()].join(' ← '))
    expect(violations).toEqual([])
  })

  // WP-3174: 앱 링크 칩은 캘린더·AI 채팅처럼 편집기 없는 화면에도 실린다 — 그 정적 그래프가 편집기 스택에 닿지 않게 지킨다.
  it.each(['components/ai/MarkdownMessage.tsx', 'components/LinkedText.tsx'])('%s 의 정적 import 는 편집기 스택을 끌지 않는다', (entry) => {
    const graph = collectStaticImports(path.join(SRC_ROOT, entry), SRC_ROOT)

    // 칩 표시부까지 실제로 걸었는지 먼저 확인한다 — 해석 실패로 빈 위반이 통과하지 않게.
    expect([...graph.files.keys()]).toContain(path.join(SRC_ROOT, 'components/links/AppLinkChipLabel.tsx'))

    const violations = [...graph.packages]
      .filter(([specifier]) => isForbidden(specifier))
      .map(([specifier, chain]) => [specifier, ...[...chain].reverse()].join(' ← '))
    expect(violations).toEqual([])
  })

  describe('금지 판정(isForbidden)', () => {
    it('정확 일치·접두사·yjs 하위 경로는 금지하고, 편집기 래퍼 패키지의 가벼운 서브패스는 허용한다', () => {
      // 정확 일치: 래퍼 루트와 /merge 는 금지, 서브패스 /collab-protocol·/schema-fingerprint 와 이름이 비슷한 다른 패키지는 허용
      expect(isForbidden('@smart-workplace/wiki-editor-schema')).toBe(true)
      expect(isForbidden('@smart-workplace/wiki-editor-schema/merge')).toBe(true)
      expect(isForbidden('@smart-workplace/wiki-editor-schema/collab-protocol')).toBe(false)
      expect(isForbidden('@smart-workplace/wiki-editor-schema/schema-fingerprint')).toBe(false)
      expect(isForbidden('@smart-workplace/other')).toBe(false)
      // 접두사·yjs
      expect(isForbidden('@tiptap/core')).toBe(true)
      expect(isForbidden('prosemirror-view')).toBe(true)
      expect(isForbidden('tiptap-markdown')).toBe(true)
      expect(isForbidden('@hocuspocus/provider')).toBe(true)
      expect(isForbidden('tippy.js')).toBe(true)
      expect(isForbidden('yjs')).toBe(true)
      expect(isForbidden('yjs/dist/x')).toBe(true)
      expect(isForbidden('yjs-fake')).toBe(false)
      expect(isForbidden('react')).toBe(false)
    })
  })

  describe('탐색기(collectStaticImports)', () => {
    const tmpRoots: string[] = []
    afterAll(() => {
      for (const dir of tmpRoots) fs.rmSync(dir, { recursive: true, force: true })
    })

    /** 임시 src 폴더에 파일들을 쓰고 srcRoot 를 돌려준다(키는 srcRoot 기준 상대 경로). */
    function makeSrc(files: Record<string, string>): string {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-graph-'))
      tmpRoots.push(root)
      const src = path.join(root, 'src')
      for (const [name, content] of Object.entries(files)) {
        const file = path.join(src, name)
        fs.mkdirSync(path.dirname(file), { recursive: true })
        fs.writeFileSync(file, content)
      }
      return src
    }

    it('import type·동적 import·주석을 따라가지 않고 여러 줄·re-export·부수효과·타입 named import 를 따라간다', () => {
      const src = makeSrc({
        'main.ts': [
          "import type { T } from './onlyType'",
          "import { type A, type B } from './onlyTypeNamed'",
          "export { type C } from './onlyTypeReexport'",
          "export type { E } from './typeExport'",
          "import('./dynamic')",
          "// import './lineComment'",
          "/* import './blockComment'",
          "   import { x } from './blockComment2' */",
          "const s = \"import './inString'\"",
          'import {',
          '  multi,',
          "} from './multiLine'",
          "export { r } from './reexport'",
          "export * from './star'",
          "import './sideEffect'",
          "import { type D, mixed } from './mixed'",
          "import { a } from '@/alias'",
          "import x from 'plain-pkg'",
          "import sheet from './style.css?raw'",
          "import './style.css'",
          "import type { P } from 'type-only-pkg'",
          "import('dyn-pkg')",
          "export * from 'star-pkg'",
        ].join('\n'),
        'multiLine.ts': "export const multi = 1\n",
        'reexport.ts': "export const r = 1\n",
        'star.ts': "import './cycleA'\nexport const s = 1\n",
        'cycleA.ts': "import './cycleB'\n",
        'cycleB.ts': "import './cycleA'\nimport 'cycle-pkg'\n",
        'sideEffect.ts': '',
        'mixed.ts': '',
        'alias/index.tsx': "export const a = 1\n",
        'style.css': 'body{}',
        'onlyType.ts': '',
        'onlyTypeNamed.ts': '',
        'onlyTypeReexport.ts': '',
        'typeExport.ts': '',
        'dynamic.ts': '',
        'lineComment.ts': '',
        'blockComment.ts': '',
        'blockComment2.ts': '',
        'inString.ts': '',
      })
      const graph = collectStaticImports(path.join(src, 'main.ts'), src)
      const reached = [...graph.files.keys()].map((f) => path.relative(src, f).split(path.sep).join('/')).sort()

      // 따라간 것: 여러 줄·re-export(이름·별표)·부수효과·섞인 import({ type D, mixed })·@/ 별칭(index.tsx)·순환 속 파일,
      // 그리고 이름이 전부 type 인 named import·export(verbatimModuleSyntax 때문에 빌드 뒤에도 남는다).
      // 따라가지 않은 것: `import type`·`export type … from`(onlyType·typeExport)·동적 import·주석·문자열.
      expect(reached).toEqual(
        [
          'alias/index.tsx',
          'cycleA.ts',
          'cycleB.ts',
          'main.ts',
          'mixed.ts',
          'multiLine.ts',
          'onlyTypeNamed.ts',
          'onlyTypeReexport.ts',
          'reexport.ts',
          'sideEffect.ts',
          'star.ts',
        ].sort(),
      )
      // 패키지는 이름만 기록 — type import·동적 import 의 패키지는 빠지고, 순환 끝의 패키지는 잡힌다.
      expect([...graph.packages.keys()].sort()).toEqual(['cycle-pkg', 'plain-pkg', 'star-pkg'])
    })

    it('사슬은 진입부터 그 파일까지의 상대 경로 목록이다', () => {
      const src = makeSrc({
        'main.ts': "import './a'\n",
        'a.ts': "import './b'\n",
        'b.ts': "import 'deep-pkg'\n",
      })
      const graph = collectStaticImports(path.join(src, 'main.ts'), src)
      expect(graph.packages.get('deep-pkg')).toEqual(['src/main.ts', 'src/a.ts', 'src/b.ts'])
    })
  })
})
