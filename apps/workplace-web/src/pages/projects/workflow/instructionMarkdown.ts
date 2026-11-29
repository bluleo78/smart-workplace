// 노드 지시 마크다운 스키마·왕복·변경 판정(WP-2177).
// 지시는 AI 가 원문 그대로 읽는 글이라, 노트 스키마(html:true)를 그대로 쓰면 코드 밖 꺾쇠 태그(<answer>)·HTML 주석이 저장 때 지워지고
// 꺾쇠 자리 표시(<노드 이름>)는 &lt; 로 바뀌며 문단 안 줄바꿈은 공백으로 합쳐진다. 그래서 편집칸과 변경 판정이 같은 「지시용」 확장 목록을 쓴다.
import { wikiSchemaExtensions } from '@smart-workplace/wiki-editor-schema'
import { createDocument, Editor, Extension, type Extensions } from '@tiptap/core'
import type { Node as PMNode } from '@tiptap/pm/model'
import { Plugin } from '@tiptap/pm/state'
import { Markdown } from 'tiptap-markdown'

/** tiptap-markdown 노드 직렬화기 모양(hardBreak 바꿔 끼우기에 쓰는 부분). */
type NodeSerializer = (state: { inTable?: boolean; write(s: string): void }, node: PMNode, parent: PMNode, index: number) => void

/** 표 셀 노드 이름 — 셀 안에서는 문단 하나·줄바꿈 없음만 GFM 표로 쓸 수 있다. */
const CELL_TYPES = new Set(['tableCell', 'tableHeader'])

/**
 * 글자로 쓰면 다시 열 때 다른 것으로 읽히는 꺾쇠·앰퍼샌드 — 멘션 토큰(<@id>)·자동 링크(<https://…>·<a@b.c>, 공백 없이 닫는 > 까지일 때만 — <Format: JSON> 같은 보통 글은 그대로)·문자 참조(&lt; &#60;).
 * 이 앞에 백슬래시를 넣어 글자 그대로 남긴다(CommonMark: ASCII 구두점 앞 백슬래시는 글자).
 */
const LITERAL_DANGER = /<(?=@|[A-Za-z][A-Za-z0-9+.-]{1,31}:[^\s<>]*>|[^\s<>@]+@[^\s<>@]+>)|&(?=#?[A-Za-z0-9]+;)/g

/** 셀·제목 안에서 줄바꿈을 지운다 — 표 한 칸·제목 한 줄은 줄 하나로만 쓸 수 있다. 줄바꿈은 공백으로 바꾼다. */
function flattenInline(block: PMNode, schema: PMNode['type']['schema']): PMNode[] {
  const out: PMNode[] = []
  block.forEach((child) => {
    if (child.type.name === 'hardBreak') out.push(schema.text(' '))
    else if (child.isInline) out.push(child)
  })
  return out
}

/**
 * 셀·제목 구조 지킴이 — GFM 표·ATX 제목으로 쓸 수 없는 모양이 문서에 생기지 않게 한다(리뷰 ①~④·⑦).
 * 셀 안 Enter(문단 쪼개기·목록)·Shift+Enter, 표 안 표 넣기, 붙여넣기가 만드는 여러 블록·줄바꿈 셀을 한 문단으로 합치고,
 * 제목 안 줄바꿈은 공백으로 바꾼다. 안 합치면 노트 직렬화기가 표 전체를 <table> HTML 로 쓰거나 `[hardBreak]` 글자를 남긴다.
 * 키로 막을 수 있는 건 막고(Enter·Shift+Enter), 붙여넣기처럼 막을 수 없는 건 이 정리가 맡는다.
 */
const InstructionStructureGuard = Extension.create({
  name: 'instructionStructureGuard',
  priority: 1000,
  addKeyboardShortcuts() {
    const inCell = () => {
      const { $from } = this.editor.state.selection
      for (let d = $from.depth; d > 0; d--) if (CELL_TYPES.has($from.node(d).type.name)) return true
      return false
    }
    const inHeading = () => this.editor.state.selection.$from.parent.type.name === 'heading'
    return {
      // 셀 안 Enter 는 다음 칸으로 — 칸 안에서 문단이 쪼개지면 표 전체가 HTML 로 저장된다.
      Enter: () => (inCell() ? (this.editor.commands.goToNextCell() || true) : false),
      'Shift-Enter': () => inCell() || inHeading(),
    }
  },
  addProseMirrorPlugins() {
    return [
      new Plugin({
        appendTransaction: (trs, _old, state) => {
          if (!trs.some((t) => t.docChanged)) return null
          const { schema } = state
          const paragraph = schema.nodes.paragraph
          const fixes: { from: number; to: number; replacement: PMNode }[] = []
          state.doc.descendants((node, pos) => {
            if (CELL_TYPES.has(node.type.name)) {
              const single = node.childCount === 1 && node.child(0).type === paragraph
              let hasBreak = false
              if (single) node.child(0).forEach((c) => (hasBreak ||= c.type.name === 'hardBreak'))
              if (!single || hasBreak) {
                // 블록 사이는 공백 하나로 이어 한 문단으로 만든다(안쪽 표는 셀 글자만 남는다).
                const inline: PMNode[] = []
                node.descendants((n) => {
                  if (n.isTextblock) {
                    if (inline.length) inline.push(schema.text(' '))
                    inline.push(...flattenInline(n, schema))
                  }
                })
                fixes.push({ from: pos + 1, to: pos + node.nodeSize - 1, replacement: paragraph.create(null, inline) })
              }
              return false
            }
            if (node.type.name === 'heading') {
              let hasBreak = false
              node.forEach((c) => (hasBreak ||= c.type.name === 'hardBreak'))
              if (hasBreak) fixes.push({ from: pos + 1, to: pos + node.nodeSize - 1, replacement: node.type.create(node.attrs, flattenInline(node, schema)) })
              return false
            }
            return true
          })
          if (!fixes.length) return null
          const tr = state.tr
          // 뒤에서부터 바꿔 앞 위치가 밀리지 않게 한다. 셀은 안쪽 내용만, 제목은 통째로 바꾼다.
          for (const fx of fixes.reverse()) {
            if (fx.replacement.type === paragraph) tr.replaceWith(fx.from, fx.to, fx.replacement)
            else tr.replaceWith(fx.from - 1, fx.to + 1, fx.replacement)
          }
          return tr
        },
      }),
    ]
  },
})

/** 줄 첫머리가 블록으로 읽히는 표시 — 문단을 끊거나(목록·제목·인용·구분선) 앞 문단을 제목으로 만든다(setext 밑줄). */
const BLOCK_START: RegExp[] = [
  /^(\s*)([-+*])(?=[ \t]|$)/, // 글머리 목록
  /^(\s*\d{1,9})([.)])(?=[ \t]|$)/, // 번호 목록 — 숫자 뒤 구분 글자를 이스케이프한다
  /^(\s*)(#)(?=#{0,5}(?:[ \t]|$))/, // ATX 제목
  /^(\s*)(>)/, // 인용
  /^(\s*)([-=_*])(?=[-=_* \t]*$)/, // setext 밑줄(=== ·---)·구분선(--- ·- - -)
]

/** 표 구분줄 — 칸마다 :?-+:? 를 파이프로 나눈 줄. */
const TABLE_DELIMITER = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/

/**
 * 줄 첫머리가 블록 표시면 첫 표시 글자 앞에 백슬래시를 넣은 첫머리(head)와 나머지(rest)로 나눈다. 아니면 null.
 * CommonMark 는 ASCII 구두점 앞 백슬래시를 글자 그대로로 읽으므로 다시 열어도 같은 글이다.
 */
function escapeLineStart(s: string): { head: string; rest: string } | null {
  // 표 구분줄 모양(| --- | :-: |) — 앞 줄을 표 머리로 만든다. 파이프를 모두 이스케이프해 구분줄이 아니게 한다(글자는 -·:·| 뿐이라 통째로 쓴다).
  if (s.includes('|') && TABLE_DELIMITER.test(s)) return { head: s.trimStart().replaceAll('|', '\\|'), rest: '' }
  for (const re of BLOCK_START) {
    const m = re.exec(s)
    // 앞 공백은 문단 이어지는 줄에서 어차피 지워지므로 쓰지 않는다 — 다시 열고 저장해도 같은 글(멱등)이 되게.
    if (m) return { head: `${m[1].trimStart()}\\${m[2]}`, rest: s.slice(m[0].length) }
  }
  return null
}

/**
 * 문단 안 줄바꿈(hardBreak)을 백슬래시 없이 줄바꿈 하나로 쓴다.
 * 지시용 파서는 breaks:true 라 줄바꿈 하나가 다시 hardBreak 로 읽힌다 — 원문 'a\nb' 가 'a\\\nb'(백슬래시) 로 바뀌지 않고 그대로 남는다.
 * 표 셀·제목 안 줄바꿈은 줄 하나로 쓸 수 없어 tiptap-markdown 기본 처리를 그대로 쓴다.
 * Markdown 확장(priority 50)·WikiMarkdownSerializer(49)가 직렬화기를 만든 뒤 돌도록 priority 를 더 낮게 둔다.
 * 줄바꿈 뒤 줄이 블록 표시(setext 밑줄·목록·제목·인용)로 시작하면 다시 읽을 때 제목·목록·인용이 되므로,
 * 그 줄의 첫 표시 글자를 백슬래시로 이스케이프한다(escapeLineStart). 기본 형식(백슬래시+개행)으로는 막지 못한다 —
 * 목록·제목·인용은 백슬래시 줄바꿈 뒤에서도 문단을 끊고, setext 밑줄도 앞 문단을 제목으로 만든다.
 */
const InstructionLineBreaks = Extension.create({
  name: 'instructionLineBreaks',
  priority: 48,
  onBeforeCreate() {
    const serializer = (this.editor.storage as { markdown: { serializer: object } }).markdown.serializer
    // tiptap-markdown MarkdownSerializer 의 nodes 는 부를 때마다 확장 목록에서 다시 만드는 getter 다 — 인스턴스에 덮어 hardBreak 만 바꾼다.
    const base = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(serializer), 'nodes')?.get
    if (!base) throw new Error('tiptap-markdown 직렬화기 구조가 바뀌었다 — instructionMarkdown.ts 를 확인')
    Object.defineProperty(serializer, 'nodes', {
      configurable: true,
      get() {
        const nodes = base.call(serializer) as Record<string, NodeSerializer>
        const fallback = nodes.hardBreak
        const hardBreak: NodeSerializer = (state, node, parent, index) => {
          if (state.inTable || parent.type.name !== 'paragraph') return fallback(state, node, parent, index)
          // 기본 처리와 같게 뒤에 글이 있을 때만 쓴다(문단 끝 줄바꿈은 버린다).
          for (let i = index + 1; i < parent.childCount; i++) {
            if (parent.child(i).type !== node.type) {
              state.write('\n')
              return
            }
          }
        }
        const baseText = nodes.text
        // 줄바꿈 바로 뒤 글(서식 없는 글자)만 본다 — 서식 글은 줄 첫머리가 **·` 같은 표시라 블록으로 읽히지 않는다.
        const text: NodeSerializer = (state, node, parent, index) => {
          const prev = index > 0 ? parent.child(index - 1) : null
          const escaped =
            !state.inTable && parent.type.name === 'paragraph' && prev?.type.name === 'hardBreak' && node.marks.length === 0
              ? escapeLineStart(node.text ?? '')
              : null
          const literal = parent.type.name !== 'codeBlock' && !node.marks.some((m) => m.type.name === 'code')
          // 글자로 친 <@x>·<url>·&lt; 는 앞에 백슬래시를 넣어 다시 열어도 글자로 남게 한다(멘션·링크·문자 참조로 읽히지 않게).
          const writeRest = (s: string) => {
            if (!literal) return baseText(state, node.type.schema.text(s), parent, index)
            let last = 0
            for (const m of s.matchAll(LITERAL_DANGER)) {
              if (m.index > last) baseText(state, node.type.schema.text(s.slice(last, m.index)), parent, index)
              state.write('\\' + m[0])
              last = m.index + m[0].length
            }
            if (last < s.length) baseText(state, node.type.schema.text(s.slice(last)), parent, index)
          }
          if (!escaped) return node.text ? writeRest(node.text) : baseText(state, node, parent, index)
          // 이스케이프한 첫머리는 그대로 쓰고(기본 직렬화기가 백슬래시를 다시 이스케이프하지 않게) 나머지는 기본 처리로 쓴다.
          state.write(escaped.head)
          if (escaped.rest) writeRest(escaped.rest)
        }
        return { ...nodes, hardBreak, text }
      },
    })
  },
})

/**
 * 지시 편집칸·변경 판정이 쓰는 확장 목록 — 노트 스키마에서 마크다운 확장만 바꾼다.
 * - html:false: 코드 밖 꺾쇠 태그·주석을 HTML 로 해석해 지우지 않고 글자로 둔다(텍스트 직렬화기도 이때는 &lt; 로 바꾸지 않는다).
 * - breaks:true: 문단 안 줄바꿈을 공백으로 합치지 않고 줄로 둔다(InstructionLineBreaks 와 짝).
 * - transformPastedText: 노트와 같게 붙여 넣은 마크다운(## 제목·표)을 서식으로 바꾼다.
 * 멘션 토큰(<@id>)은 html 옵션과 무관한 자체 규칙이라 그대로 읽힌다.
 * 한계: GFM 으로 못 쓰는 표(셀 안 목록 등)·겹친 서식 일부는 노트 직렬화기가 HTML 로 쓰는데, 이 편집칸은 다시 열 때 그 HTML 을 글자로 보인다(글자는 남는다).
 */
export function instructionSchemaExtensions(): Extensions {
  let replaced = false
  const list = wikiSchemaExtensions().map((ext) => {
    if (ext.name !== 'markdown') return ext
    replaced = true
    return Markdown.configure({ html: false, breaks: true, transformPastedText: true })
  })
  if (!replaced) throw new Error('노트 스키마에 markdown 확장이 없다 — instructionMarkdown.ts 를 확인')
  return [...list, InstructionLineBreaks, InstructionStructureGuard]
}

// 헤드리스 변환기 — 노트의 markdownToDoc(html:true 싱글턴)과 설정이 달라 따로 둔다. 하나를 재사용한다.
let converter: Editor | null = null
function getConverter(): Editor {
  converter ??= new Editor({ extensions: instructionSchemaExtensions() })
  return converter
}

/**
 * 지시 마크다운 → 문서. 노트 markdownToDoc 과 같게 화면에 보내지 않고 상태만 계산한다(WP-1284 — 숨은 화면의 DOM 정리 타이머가
 * 테스트 환경이 내려간 뒤 터지지 않게).
 */
export function instructionToDoc(md: string): PMNode {
  const ed = getConverter()
  const storage = ed.storage as { markdown: { parser: { parse(content: string): string } } }
  const doc = createDocument(storage.markdown.parser.parse(md), ed.schema, {}, { errorOnInvalidContent: ed.options.enableContentCheck })
  return ed.state.apply(ed.state.tr.replaceWith(0, ed.state.doc.content.size, doc)).doc
}

/** 문서 → 지시 마크다운(편집칸 getMarkdown 과 같은 직렬화기). */
export function instructionToMarkdown(doc: PMNode): string {
  const storage = getConverter().storage as { markdown: { serializer: { serialize(d: PMNode): string } } }
  return storage.markdown.serializer.serialize(doc)
}

/**
 * 노드 지시 마크다운을 지시용 스키마로 한 번 왕복시켜 표기를 하나로 맞춘다.
 * 에디터가 열고 닫는 것만으로 표 구분줄·목록 기호 같은 표기가 바뀌므로, 변경 판정 전에 양쪽을 같은 모양으로 만든다.
 * 끝 개행은 지워 빈 글·공백만 있는 글도 같게 본다. DOM 전역이 필요하다(브라우저·jsdom).
 */
export function normalizeInstruction(md: string): string {
  const hit = normalizeCache.get(md)
  if (hit !== undefined) return hit
  const result = normalizeUncached(md)
  if (normalizeCache.size >= 32) normalizeCache.delete(normalizeCache.keys().next().value as string)
  normalizeCache.set(md, result)
  return result
}

/** 정규화 결과 캐시 — Esc·취소·저장마다 같은 글을 여러 번 왕복(최대 16회)하지 않게. 글자 수가 큰 지시도 있어 개수를 제한한다. */
const normalizeCache = new Map<string, string>()

function normalizeUncached(md: string): string {
  // 한 번 왕복으로 표기가 다 맞춰지지 않는 글이 있다(목록 사이 빈 줄 — 두 번째 왕복에서 빈 줄이 더 붙는다).
  // 그러면 「연 글」과 「편집칸이 한 번 다시 쓴 글」이 다르게 보여 안 고친 저장이 변경이 되므로, 더 바뀌지 않을 때까지(최대 몇 번) 돌린다.
  let out = md.replace(/\s+$/, '')
  for (let i = 0; i < 16; i++) {
    const next = instructionToMarkdown(instructionToDoc(out)).replace(/\s+$/, '')
    if (next === out) break
    out = next
  }
  return out
}

/**
 * 연 시점의 글과 지금 글이 뜻이 달라졌는지 판정한다. 표기만 다른 것은 변경으로 보지 않는다.
 */
export function isInstructionChanged(opened: string, current: string): boolean {
  return normalizeInstruction(opened) !== normalizeInstruction(current)
}
