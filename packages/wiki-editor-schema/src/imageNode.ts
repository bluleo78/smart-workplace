import Image from '@tiptap/extension-image'
import type { Node as PMNode } from '@tiptap/pm/model'
import type MarkdownIt from 'markdown-it'

import { escapeHtmlAttr, sanitizeImageWidth } from './htmlSanitize'
import { escapeTablePipes, type TableAwareState } from './tablePipe'

/** 폭 고르기 막대의 % 프리셋(WP-2524). 폭 값 자체는 IMAGE_WIDTH_MIN~MAX 정수면 모두 허용한다(sanitizeImageWidth). */
export const IMAGE_WIDTH_PRESETS = [33, 50, 75, 100] as const

// 규칙을 이미 단 markdown-it 인스턴스 — tiptap-markdown 은 parse() 마다 setup 을 다시 부르므로 한 번만 감싼다(cjkEmphasis.ts 와 같은 방식).
const imageBlockApplied = new WeakSet<MarkdownIt>()

/** 줄 전체가 `<img …>` 태그 하나뿐인 줄 — 앞뒤 공백만 허용. */
const LONE_IMG_LINE = /^\s*<img\s[^<>]*>\s*$/i
/** `<img` 바로 뒤가 공백인 태그 시작 — 속성 읽기는 이 뒤부터 한다. */
const IMG_OPEN = /<img(?=\s)/i
/**
 * img 태그 안의 조각 하나 — 속성 `이름[=값]`(값은 큰따옴표·작은따옴표·따옴표 없음, parseHTML 이 받는 형식과 같게)이거나,
 * 속성으로 읽을 수 없는 조각(따옴표 없는 값 속 `'`, 홀로 있는 `/` 등)은 다음 공백까지 건너뛴다(이때 1번 그룹이 비어 있다).
 * sticky(y) 라 직전 조각이 끝난 자리에서 이어 읽는다 — 따옴표 값 안의 글자는 이름으로 읽히지 않는다.
 */
const IMG_TOKEN = /(?:\s+([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'<>=`]+)))?|\s*\S+)/iy

/**
 * img 태그에서 width 속성(이름 대소문자 무시)의 값을 돌려준다. 없으면 null.
 * 왜: 정규식으로 태그 전체에서 `\swidth=` 를 찾으면 alt="set width=big" 같은 값 속 글자를 속성으로 오인해 % 폭 줄 판정이 빗나갔다(WP-2562).
 * 어떻게: 태그 이름 뒤부터 조각을 앞에서 차례로 읽어 값은 통째로 건너뛴다(DOMParser 없이 — collab 서버는 DOM 이 없다).
 * 읽을 수 없는 조각도 건너뛰고 이어 읽어 뒤의 정상 width 를 놓치지 않는다.
 * 폭이 여러 번이면 HTML 처럼 첫 속성이 이긴다. 모듈 상수 정규식의 lastIndex 를 쓰므로 재진입하지 않는다.
 */
function imgWidthAttr(tag: string): string | null {
  const open = IMG_OPEN.exec(tag)
  if (!open) return null
  let pos = open.index + open[0].length
  while (pos < tag.length) {
    IMG_TOKEN.lastIndex = pos
    const m = IMG_TOKEN.exec(tag)
    if (!m) break
    if (m[1]?.toLowerCase() === 'width') return m[2] ?? m[3] ?? m[4] ?? ''
    pos = IMG_TOKEN.lastIndex
  }
  return null
}

/** 이 PR 이 쓰는 형식(`<img … width="N%">` 단독 줄, N 은 sanitizeImageWidth 가 받는 값)인지. 폭 없는 옛 `<img>` 줄은 해당하지 않는다. */
function isLonePercentWidthImg(line: string): boolean {
  if (!LONE_IMG_LINE.test(line)) return false
  const width = imgWidthAttr(line)
  return width !== null && sanitizeImageWidth(width) !== null
}

/** HTML 속성값의 줄바꿈(\r\n·\n·\r)을 공백 하나로 — 표 행은 한 줄이라 줄바꿈이 있으면 행이 끊긴다. */
function singleLine(value: string): string {
  return value.replace(/\r\n|\n|\r/g, ' ')
}

/**
 * 줄에 홀로 있는 `<img …>` 를 html_block 이 아닌 문단(인라인 html)으로 읽게 한다(WP-2524).
 * 왜: CommonMark html_block type 7 은 빈 줄까지 이어져, 폭 준 사진만 있는 목록 항목의 다음 줄(하위 목록)을 삼켜 저장 때 지웠다.
 * 어떻게: html_block 규칙을 감싸 첫 줄이 「% width 를 가진 img 태그 하나뿐」이면 false 를 돌려 문단 규칙이 받게 한다.
 * 그 밖의 img 줄(폭 없음·무효 폭)과 다른 HTML 블록(<div> 등)은 원래 규칙 그대로라 옛 노트의 해석이 바뀌지 않는다.
 * % 폭 img 줄은 이 기능이 만든 형식뿐이라 옛 노트(폭 없음)는 이 좁힘만으로 이미 이전과 같게 읽힌다.
 * 다음 줄이 HTML(<span>캡션</span> 등)이어도 문단으로 읽어, 그 뒤의 하위 목록이 html_block 에 삼켜지지 않게 한다.
 * 웹 편집기·collab 서버는 같은 확장(WikiImageSchema)의 이 setup 을 거치므로 모두에 적용된다.
 */
export function applyLoneImgAsInline(md: MarkdownIt): MarkdownIt {
  if (imageBlockApplied.has(md)) return md
  imageBlockApplied.add(md)
  const rules = (md.block.ruler as unknown as { __rules__: { name: string; fn: (...a: unknown[]) => boolean; alt: string[] }[] }).__rules__
  const rule = rules.find((r) => r.name === 'html_block')
  if (!rule) return md
  const original = rule.fn
  md.block.ruler.at(
    'html_block',
    (state, startLine, endLine, silent) => {
      // `<` 로 시작하는 줄만 검사한다 — 대부분의 줄은 문자열을 만들지 않고 바로 원래 규칙으로 넘긴다.
      const start = state.bMarks[startLine] + state.tShift[startLine]
      if (state.src.charCodeAt(start) === 0x3c) {
        const first = state.src.slice(start, state.eMarks[startLine])
        if (isLonePercentWidthImg(first)) return false
      }
      return original(state, startLine, endLine, silent) as boolean
    },
    { alt: rule.alt },
  )
  return md
}

/**
 * 노트 이미지 스키마(NodeView 없음) — 웹은 이걸 extend 해 NodeView 만 얹는다.
 * 노드 이름 'image' 유지(tiptap-markdown 내장 직렬화기 사용), inline:true(블록이면 문단 병합).
 * alt 는 null·'' 를 '' 하나로 정규화한다 — 웹 명령으로 만든 노드(null)와 마크다운 파싱 노드('')가
 * 달라 AI 적용(updateYFragment)마다 이미지 노드가 다시 쓰이던 문제(WP-283)를 막는다.
 *
 * 그 밖의 제약(#750):
 * - 새 이름(wikiImage 등)을 쓰면 tiptap-markdown 이 직렬화기를 못 찾아 저장 시 이미지가 통째로 사라진다.
 * - allowBase64 는 기본값(false) 유지 — base64 를 본문에 심으면 wiki_page.body 가 비대해진다.
 *   단, parseHTML 셀렉터가 `img[src]:not([src^="data:"])` 라 data: URI 는 image 노드로
 *   파싱되지 않는다 — base64 인라인 이미지가 든 페이지를 열었다 저장하면 조용히 사라진다.
 *   확정된 제약의 알려진 대가로 감수한다.
 *
 * width(WP-2524): 본문 폭 대비 % 정수(10~100) 또는 null(원래 크기). 폭이 있을 때만 `<img src alt [title] width="N%">` 로 저장하고
 * 없으면 아래 기본 `![alt](src "title")` 그대로라 옛 노트는 열고 저장해도 바이트가 같다.
 *
 * 직렬화는 prosemirror-markdown 기본 image 와 같은 출력이되, 표 셀 안에선 alt·주소·title 의 | 를 이스케이프한다 —
 * 이미지 직렬화기는 Text 직렬화기(WikiMarkdownText)를 거치지 않아 | 가 셀 구분자로 새어 셀이 쪼개졌다.
 * (이미지만 든 셀을 살린 WP-299 로 처음 드러난 경계.) 웹 WikiImage 는 이 확장을 extend 하므로 그대로 물려받는다.
 */
export const WikiImageSchema = Image.configure({ inline: true }).extend({
  addAttributes() {
    const parent = this.parent?.() ?? {}
    return {
      ...parent,
      alt: { default: '', parseHTML: (el: HTMLElement) => el.getAttribute('alt') ?? '' },
      width: {
        default: null,
        // HTML 의 단위 없는 width="64" 는 px 라 sanitizeImageWidth 가 null 로 거른다(`N%` 만 받는다).
        parseHTML: (el: HTMLElement) => sanitizeImageWidth(el.getAttribute('width')),
        // 화면용: width 속성과 style 둘 다(복사·붙여넣기 때 parseHTML 이 width 를 다시 읽는다).
        renderHTML: (attrs: Record<string, unknown>) => {
          const w = sanitizeImageWidth(attrs.width)
          return w === null ? {} : { width: `${w}%`, style: `width:${w}%` }
        },
      },
    }
  },
  addStorage() {
    return {
      markdown: {
        serialize(state: TableAwareState & { esc(str: string, startOfLine?: boolean): string }, node: PMNode) {
          // alt·title(src 아님)의 줄바꿈은 공백으로 바꾼다 — 표 칸 안이면 행이 끊긴다(왕복에서 공백이 되는 것이 &#10; 보다 단순하고 표 밖 alt 도 한 줄로 안정).
          const rawAlt = singleLine((node.attrs.alt as string | null) ?? '')
          const rawTitle = node.attrs.title ? singleLine(node.attrs.title as string) : null
          const alt = escapeTablePipes(state, state.esc(rawAlt))
          const src = escapeTablePipes(state, (node.attrs.src as string).replace(/[()]/g, '\\$&'))
          const titlePart = rawTitle ? ` "${escapeTablePipes(state, rawTitle.replace(/"/g, '\\"'))}"` : ''
          const width = sanitizeImageWidth(node.attrs.width)
          if (width === null) {
            state.write(`![${alt}](${src}${titlePart})`)
            return
          }
          // 폭이 있으면 HTML <img> — 마크다운 이미지 문법에는 폭이 없다. 값은 HTML 속성 이스케이프(| 는 &#124; 라 표 칸도 안전).
          // escapeHtmlAttr 가 | 를 &#124; 로 바꾸므로 표 칸 이스케이프(escapeTablePipes)는 겹쳐 쓰지 않는다(htmlNodes.ts 관례).
          const t = rawTitle ? ` title="${escapeHtmlAttr(rawTitle)}"` : ''
          state.write(`<img src="${escapeHtmlAttr(node.attrs.src as string)}" alt="${escapeHtmlAttr(rawAlt)}"${t} width="${width}%">`)
        },
        parse: {
          // 본체는 markdown-it 이 처리하고, 여기서는 홀로 선 <img> 줄이 다음 줄을 삼키지 않게 블록 규칙만 손본다.
          setup(markdownit: MarkdownIt) {
            applyLoneImgAsInline(markdownit)
          },
        },
      },
    }
  },
})
