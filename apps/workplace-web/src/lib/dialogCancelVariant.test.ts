// 다이얼로그 「취소」·「닫기」 모양 회귀 테스트(WP-3312).
// 왜: 창마다 아래 버튼 줄의 취소가 ghost·기본 등으로 제각각이었다. 규칙은 variant="outline" 이다
// (docs/design-system/04-components.md 「모달(다이얼로그) 규칙」). AlertDialogCancel 은 기본값이 outline 이라 variant 를 비워도 된다.
// 대상: 다이얼로그 태그 아래의 Button·AlertDialogCancel 중 글이 '취소'·'닫기' 뿐인 것. size="icon*"(X 단추)는 뺀다.
// 창 태그가 다른 파일에 있는 것은 RENDERED_IN_DIALOG 에 직접 적는다.
// 한계: 글은 자식에 적힌 문자열·삼항·&&·중첩 요소만 본다. {label} 처럼 값을 알 수 없는 자식이 섞인 버튼은 지나친다.
// Button 이 아닌 태그(<button>·DialogClose 단독)와, 다른 파일의 창에 들어가는데 목록에 없는 컴포넌트도 보지 않는다.
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import ts from 'typescript'
import { describe, expect, it } from 'vitest'

const srcDir = fileURLToPath(new URL('..', import.meta.url))
const DIALOG_TAGS = new Set(['DialogContent', 'DialogFooter', 'AlertDialogContent', 'AlertDialogFooter'])
const BUTTON_TAGS = new Set(['Button', 'AlertDialogCancel'])
const CANCEL_LABELS = new Set(['취소', '닫기'])
/** 창 태그는 부르는 쪽에 있고 본문만 따로 둔 파일 — 파일 안의 모든 버튼을 창 안으로 본다. */
const RENDERED_IN_DIALOG = new Set(['components/wiki/WikiStyleTextForm.tsx', 'components/calendar/AttendeeSection.tsx'])
/** 값을 알 수 없는 글 — 하나라도 섞이면 '취소·닫기 뿐' 이라고 말할 수 없다. */
const UNKNOWN = '?'

/** 버튼 자식에서 화면에 보일 수 있는 글을 모은다. 속성과 삼항의 조건식은 글이 아니라 보지 않는다. */
function labelsOf(node: ts.Node): string[] {
  if (ts.isJsxText(node)) return [node.text]
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return [node.text]
  if (ts.isJsxElement(node) || ts.isJsxFragment(node)) return node.children.flatMap(labelsOf)
  // 자식 없는 요소는 아이콘·스피너다.
  if (ts.isJsxSelfClosingElement(node)) return []
  if (ts.isJsxExpression(node)) return node.expression ? labelsOf(node.expression) : []
  if (ts.isParenthesizedExpression(node)) return labelsOf(node.expression)
  if (ts.isConditionalExpression(node)) return [...labelsOf(node.whenTrue), ...labelsOf(node.whenFalse)]
  if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken) return labelsOf(node.right)
  if (node.kind === ts.SyntaxKind.NullKeyword || node.kind === ts.SyntaxKind.FalseKeyword) return []
  return [UNKNOWN]
}

/** variant 값이 어느 갈래든 outline 인가. */
function isOutline(node: ts.Node): boolean {
  if (ts.isStringLiteral(node)) return node.text === 'outline'
  if (ts.isJsxExpression(node)) return node.expression !== undefined && isOutline(node.expression)
  if (ts.isConditionalExpression(node)) return isOutline(node.whenTrue) && isOutline(node.whenFalse)
  return false
}

/** outline 이 아닌 다이얼로그 취소·닫기 버튼을 '<파일>:<줄>' 로 돌려준다. */
function cancelOffenders(source: string, fileName: string): string[] {
  // 걸릴 수 없는 파일은 파싱하지 않는다.
  if (!source.includes('취소') && !source.includes('닫기')) return []
  if (!source.includes('DialogContent') && !source.includes('DialogFooter') && !RENDERED_IN_DIALOG.has(fileName)) return []
  const file = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, false, ts.ScriptKind.TSX)
  const offenders: string[] = []
  const visit = (node: ts.Node, inDialog: boolean) => {
    let inside = inDialog
    if (ts.isJsxElement(node)) {
      const opening = node.openingElement
      const tag = opening.tagName.getText(file)
      if (DIALOG_TAGS.has(tag)) inside = true
      if (inDialog && BUTTON_TAGS.has(tag)) {
        const attrs = opening.attributes.properties.filter(ts.isJsxAttribute)
        const attr = (name: string) => attrs.find((a) => a.name.getText(file) === name)?.initializer
        const labels = labelsOf(node)
          .map((text) => text.trim())
          .filter(Boolean)
        const isCancel = labels.length > 0 && labels.every((text) => CANCEL_LABELS.has(text))
        const isIcon = attr('size')?.getText(file).includes('icon') ?? false
        const variant = attr('variant')
        const ok = variant ? isOutline(variant) : tag === 'AlertDialogCancel'
        if (isCancel && !isIcon && !ok) {
          offenders.push(`${fileName}:${file.getLineAndCharacterOfPosition(opening.getStart(file)).line + 1}`)
        }
      }
    }
    ts.forEachChild(node, (child) => visit(child, inside))
  }
  visit(file, RENDERED_IN_DIALOG.has(fileName))
  return offenders
}

const sourceFiles = readdirSync(srcDir, { recursive: true, encoding: 'utf8' }).filter(
  (rel) => rel.endsWith('.tsx') && !rel.includes('.test.'),
)

/** 합성 소스를 창 안에 넣어 검사한다. */
const inDialog = (body: string) => cancelOffenders(`<DialogFooter>${body}</DialogFooter>`, 'a.tsx')

describe('다이얼로그 취소·닫기 모양(WP-3312)', () => {
  it('outline 이 아닌 취소·닫기를 찾아낸다 — 삼항·아이콘·asChild·AlertDialog 포함', () => {
    expect(inDialog('<Button variant="ghost">취소</Button>')).toEqual(['a.tsx:1'])
    expect(inDialog('<Button>닫기</Button>')).toEqual(['a.tsx:1'])
    expect(inDialog("<Button variant=\"ghost\">{mode === 'edit' ? '취소' : '닫기'}</Button>")).toEqual(['a.tsx:1'])
    expect(inDialog('<Button variant="ghost"><X />\n  취소\n</Button>')).toEqual(['a.tsx:1'])
    expect(inDialog('<Button asChild variant="link"><Link to="/">취소</Link></Button>')).toEqual(['a.tsx:1'])
    expect(inDialog('<Button variant={x ? "outline" : "ghost"}>취소</Button>')).toEqual(['a.tsx:1'])
    expect(
      cancelOffenders('<AlertDialogContent><AlertDialogCancel variant="ghost">취소</AlertDialogCancel></AlertDialogContent>', 'b.tsx'),
    ).toEqual(['b.tsx:1'])
  })
  it('outline·아이콘 단추·창 밖·다른 글은 걸리지 않는다', () => {
    expect(inDialog('<Button variant="outline">취소</Button>')).toEqual([])
    expect(inDialog("<Button variant={'outline'}>닫기</Button>")).toEqual([])
    expect(inDialog('<AlertDialogCancel>취소</AlertDialogCancel>')).toEqual([])
    expect(inDialog('<Button variant="ghost" size="icon-sm">닫기</Button>')).toEqual([])
    expect(inDialog('<Button variant="ghost">올리기 취소</Button>')).toEqual([])
    expect(inDialog("<Button>{done ? '저장' : '취소'}</Button>")).toEqual([])
    expect(cancelOffenders('<div><Button variant="ghost">취소</Button></div>', 'c.tsx')).toEqual([])
  })
  it('다이얼로그 안 취소·닫기는 outline 이다', () => {
    // 빈 스캔이 그냥 통과하지 않게 파일 수 하한과 명시 목록의 실재를 확인한다.
    expect(sourceFiles.length).toBeGreaterThan(500)
    expect(sourceFiles).toEqual(expect.arrayContaining([...RENDERED_IN_DIALOG]))
    expect(sourceFiles.flatMap((rel) => cancelOffenders(readFileSync(join(srcDir, rel), 'utf8'), rel))).toEqual([])
    // 소스 천여 개를 읽고 파싱한다 — 다른 테스트와 함께 돌아 느린 기계에서는 기본 5초를 넘긴다(6.7초까지 쟀다, WP-3531).
  }, 60_000)
})
