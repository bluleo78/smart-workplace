// 진입 파일에서 「정적 import」 로 닿는 소스·패키지 그래프를 뽑는 테스트 도우미(WP-2809).
//
// 왜: 웹 앱 진입 번들(main.tsx)이 노트 편집기 스택(@tiptap·prosemirror·yjs 등, 수백 KB)을 정적 import 사슬로 끌고 오면
//   첫 화면(로그인·홈)부터 그것을 내려받는다. 사슬은 한 줄짜리 import 하나로 끊기고 되살아나므로(예: 상수 하나를 무거운 모듈에서 가져옴)
//   사람이 눈으로 지키기 어렵다 — 그래서 import 그래프를 직접 걸어 금지 패키지가 닿는지, 닿으면 어떤 사슬인지 보여 준다.
// 어떻게: TypeScript 파서로 최상위 import/export 선언만 읽는다(주석·문자열 속 가짜 import 에 속지 않고 여러 줄 import 도 한 선언으로 본다).
//   번들러가 실제로 따라가는 것만 따라간다 — 문장 전체가 타입 전용인 `import type`·`export type … from`, 동적 import() 는 진입 번들에 정적으로 들어오지 않으므로 제외한다.
//   `import { type A } from './x'` 는 제외하지 않는다 — 앱 tsconfig 가 verbatimModuleSyntax 라 빌드 뒤에도 `import {} from './x'` 로 남아
//   번들러가 그 모듈을 끌어온다(`export { type C } from` 도 같다).
// 한계(거짓 통과 가능): 상대·`@/` specifier 는 `.ts`/`.tsx`(와 index.ts/index.tsx)만 해석한다 — `.js`·`.mts`·패키지 package.json subpath exports 는 따라가지 않는다.
//   `import.meta.glob` 은 추적하지 않는다. 워크스페이스·외부 패키지는 안쪽으로 들어가지 않고 이름만 기록하므로,
//   편집기 스택을 감싼 패키지는 호출 쪽이 그 패키지 이름을 금지 목록에 직접 넣어야 잡힌다.
// 위치: src/test/ — 테스트 전용이라 앱 번들에 섞이지 않는다(src/lib/ 에 두지 않는다).
import fs from 'node:fs'
import path from 'node:path'

import * as ts from 'typescript'

/** 탐색 결과 — 도달한 소스 파일·패키지 각각을 「진입부터 거기까지의 사슬」과 함께 담는다. */
export interface EntryGraph {
  /** 도달한 소스 파일(절대 경로) → 진입부터 그 파일까지의 사슬(srcRoot 의 부모 기준 상대 경로, 최단). */
  files: Map<string, string[]>
  /** import 된 패키지 specifier(예: `@tiptap/core`) → 그것을 처음 import 한 파일까지의 사슬(마지막 원소가 import 한 파일). */
  packages: Map<string, string[]>
}

/** 해석 시 시도할 확장자·인덱스 후보 — 정확한 파일명이 이미 .ts/.tsx 면 그대로도 시도한다. */
const RESOLVE_SUFFIXES = ['.ts', '.tsx', '/index.ts', '/index.tsx']

/**
 * 소스 파일 하나가 정적으로 가져오는 specifier 목록을 돌려준다.
 * 포함: 일반 import, 부수효과 import(`import 'x'`), `export … from`, `export * from`.
 * 제외: 문장 전체가 타입 전용인 `import type`·`export type … from`, 동적 `import()`.
 * 제외하지 않음: `import { type A } from 'x'`·`export { type C } from 'x'` — verbatimModuleSyntax 아래서는 빈 import/export 로 남아 모듈이 로드된다.
 */
function readStaticSpecifiers(fileName: string, text: string): string[] {
  const kind = fileName.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS
  const source = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, false, kind)
  const specifiers: string[] = []

  for (const statement of source.statements) {
    if (ts.isImportDeclaration(statement) && ts.isStringLiteral(statement.moduleSpecifier)) {
      const clause = statement.importClause
      // 부수효과 import 는 clause 가 없다 — 항상 따라간다.
      // `import type …` 만 뺀다 — 이름별 `type` 수식어만 있는 `import { type A }` 는 verbatimModuleSyntax 때문에 빌드 뒤에도 남는다.
      if (clause?.isTypeOnly) continue
      specifiers.push(statement.moduleSpecifier.text)
    } else if (ts.isExportDeclaration(statement) && statement.moduleSpecifier && ts.isStringLiteral(statement.moduleSpecifier)) {
      // `export type … from` 만 뺀다 — `export { type C } from` 는 verbatimModuleSyntax 때문에 빌드 뒤에도 남는다.
      if (statement.isTypeOnly) continue
      specifiers.push(statement.moduleSpecifier.text)
    }
  }
  return specifiers
}

/** 경로가 실제 파일인지(폴더 제외). */
function isFile(p: string): boolean {
  try {
    return fs.statSync(p).isFile()
  } catch {
    return false
  }
}

/**
 * 상대 경로·`@/`(= srcRoot) specifier 를 소스 파일로 해석한다. 해석 안 되면(css 등 비 TS 자산 포함) null.
 * 패키지 specifier(그 밖의 모든 것)는 여기서 다루지 않는다 — 호출 쪽이 이름만 기록한다.
 */
function resolveSource(specifier: string, fromFile: string, srcRoot: string): string | null {
  const base = specifier.startsWith('@/') ? path.join(srcRoot, specifier.slice(2)) : path.resolve(path.dirname(fromFile), specifier)
  if ((base.endsWith('.ts') || base.endsWith('.tsx')) && isFile(base)) return base
  for (const suffix of RESOLVE_SUFFIXES) {
    if (isFile(base + suffix)) return base + suffix
  }
  return null
}

/** 상대 경로·`@/` 로 시작하는 specifier 인지 — 아니면 패키지(또는 node: 내장). */
function isSourceSpecifier(specifier: string): boolean {
  return specifier.startsWith('.') || specifier.startsWith('@/')
}

/**
 * entryFile 에서 정적 import 로 닿는 모든 소스 파일·패키지를 너비 우선으로 모은다(순환은 방문 집합으로 끊는다).
 * 너비 우선이라 사슬은 진입에서 가장 짧은 길이며, 실패 메시지가 원인 파악에 가장 가까운 길을 보여 준다.
 * @param entryFile 진입 파일 절대 경로(예: <앱>/src/main.tsx)
 * @param srcRoot `@/` 가 가리키는 폴더 절대 경로(예: <앱>/src)
 */
export function collectStaticImports(entryFile: string, srcRoot: string): EntryGraph {
  const chainBase = path.dirname(srcRoot)
  const rel = (p: string) => path.relative(chainBase, p).split(path.sep).join('/')

  const files = new Map<string, string[]>()
  const packages = new Map<string, string[]>()
  files.set(entryFile, [rel(entryFile)])
  // 큐에 사슬을 함께 넣어 꺼낼 때 다시 찾지 않는다. `?raw` 같은 쿼리 붙은 자산은 resolveSource 가 null 이라 저절로 빠진다.
  const queue: Array<[string, string[]]> = [[entryFile, [rel(entryFile)]]]

  for (let i = 0; i < queue.length; i++) {
    const [file, chain] = queue[i]
    for (const specifier of readStaticSpecifiers(file, fs.readFileSync(file, 'utf8'))) {
      if (isSourceSpecifier(specifier)) {
        const target = resolveSource(specifier, file, srcRoot)
        if (target && !files.has(target)) {
          const targetChain = [...chain, rel(target)]
          files.set(target, targetChain)
          queue.push([target, targetChain])
        }
      } else if (!packages.has(specifier)) {
        packages.set(specifier, chain)
      }
    }
  }
  return { files, packages }
}
