// 다이얼로그 폭 클래스 회귀 테스트(WP-3311).
// 왜: DialogContent 의 기본값은 'max-w-[calc(100%-2rem)] … sm:max-w-lg' 이다. 접두사 없는 max-w-* 를 주면
// tailwind-merge 가 휴대폰 좌우 여백 값만 덮어 버리고, 데스크톱에서는 남은 sm:max-w-lg 에 져서 지정한 폭도
// 적용되지 않는다. 폭을 바꾸려면 sm:max-w-* 를 줘야 한다.
// AlertDialogContent 도 접두사 없는 max-w-* 가 휴대폰 여백을 덮으므로 함께 본다. 다만 데스크톱 기본값이
// data-[size=default]:sm:max-w-lg 라 sm:max-w-* 로도 폭이 바뀌지 않는다 — 폭을 바꾸려면 size 나 같은 접두사를 쓴다.
// 한계: className 속성 안에 적힌 문자열만 본다. 상수·props·훅으로 넘긴 클래스와, 삼항의 한 갈래에만 sm:max-w-* 가 있는 창은 놓친다.
// 두 값을 함께 준 창(max-w-[calc(100%-1rem)] sm:max-w-5xl 등)은 일부러 정한 여백으로 보고 통과시킨다 — 그 값이 맞는지는 보지 않는다.
// 스캔은 src 아래 .tsx 를 재귀로 보되 테스트 파일은 제외한다(공용 이름 변경·삭제 확인 창이 있는 components/ui 도 본다).
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import ts from 'typescript'
import { describe, expect, it } from 'vitest'

const srcDir = fileURLToPath(new URL('..', import.meta.url))
const DIALOG_TAGS = new Set(['DialogContent', 'AlertDialogContent'])

/** 노드 안의 모든 문자열 조각(문자열·템플릿 리터럴)을 모은다 — cn(...)·삼항 안쪽까지 내려간다. */
function stringParts(node: ts.Node): string[] {
  if (ts.isStringLiteral(node) || ts.isTemplateLiteralToken(node)) return [node.text]
  return node.getChildren().flatMap(stringParts)
}

/** 접두사 없는 max-w-* 만 주고 sm:max-w-* 는 없는 다이얼로그를 '<파일>:<줄>' 로 돌려준다. */
function dialogWidthOffenders(source: string, fileName: string): string[] {
  // 걸릴 수 없는 파일은 파싱하지 않는다 — 화면 소스 대부분이 여기서 끝난다.
  if (!source.includes('DialogContent') || !source.includes('max-w-')) return []
  const file = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
  const offenders: string[] = []
  const visit = (node: ts.Node) => {
    if ((ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) && DIALOG_TAGS.has(node.tagName.getText(file))) {
      const tokens = node.attributes.properties
        .filter((p) => ts.isJsxAttribute(p) && p.name.getText(file) === 'className')
        .flatMap(stringParts)
        .flatMap((s) => s.split(/\s+/))
      if (tokens.some((t) => t.startsWith('max-w-')) && !tokens.some((t) => t.startsWith('sm:max-w-'))) {
        offenders.push(`${fileName}:${file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1}`)
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(file)
  return offenders
}

/** 검사할 화면 소스(src 기준 경로) — 테스트 파일은 뺀다. */
const sourceFiles = readdirSync(srcDir, { recursive: true, encoding: 'utf8' }).filter((rel) => rel.endsWith('.tsx') && !rel.endsWith('.test.tsx'))

describe('다이얼로그 폭 클래스(WP-3311)', () => {
  it('접두사 없는 max-w 만 준 창을 찾아낸다 — 여러 줄·cn·삼항·AlertDialog 포함', () => {
    expect(dialogWidthOffenders('<DialogContent className="max-w-2xl" />', 'a.tsx')).toEqual(['a.tsx:1'])
    expect(dialogWidthOffenders("<DialogContent\n  className={cn('grid', wide ? 'max-w-xl' : 'p-4')}\n/>", 'b.tsx')).toEqual(['b.tsx:1'])
    expect(dialogWidthOffenders('<AlertDialogContent className="max-w-md">x</AlertDialogContent>', 'c.tsx')).toEqual(['c.tsx:1'])
  })
  it('sm: 폭을 준 창과 폭을 주지 않은 창은 걸리지 않는다', () => {
    expect(dialogWidthOffenders('<DialogContent className="sm:max-w-2xl" />', 'a.tsx')).toEqual([])
    expect(dialogWidthOffenders('<DialogContent className="max-w-[calc(100%-1rem)] sm:max-w-5xl" />', 'b.tsx')).toEqual([])
    expect(dialogWidthOffenders('<DialogContent data-testid="x"><p className="max-w-md" /></DialogContent>', 'c.tsx')).toEqual([])
  })
  it('화면 소스에 그런 창이 없다', () => {
    // 빈 스캔이 그냥 통과하지 않게 파일 수 하한을 둔다.
    expect(sourceFiles.length).toBeGreaterThan(500)
    expect(sourceFiles.flatMap((rel) => dialogWidthOffenders(readFileSync(join(srcDir, rel), 'utf8'), rel))).toEqual([])
  })
})
