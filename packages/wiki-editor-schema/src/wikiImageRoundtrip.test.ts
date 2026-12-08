// #750 회귀 — 노트 본문의 이미지 마크다운이 로드→저장 라운드트립에서 소실되지 않는지 고정한다.
// 원인: 스키마에 image 노드가 없으면 markdown-it 이 파싱한 이미지를 ProseMirror 가 통째로 버리고,
// WikiEditor 가 getMarkdown() 결과를 그대로 저장해 이미지가 영구 삭제된다(alt 조차 남지 않음).
// inline:true 가 아니면 URL 은 살아나도 문단 구조가 깨진다(빈 줄 소실).
import { Editor } from '@tiptap/core'
import { Table } from '@tiptap/extension-table'
import { TableCell } from '@tiptap/extension-table-cell'
import { TableHeader } from '@tiptap/extension-table-header'
import { TableRow } from '@tiptap/extension-table-row'
import StarterKit from '@tiptap/starter-kit'
import { Markdown } from 'tiptap-markdown'
import { describe, expect, it } from 'vitest'

import { DOMParser as PMDOMParser, DOMSerializer } from '@tiptap/pm/model'
import MarkdownIt from 'markdown-it'
import { applyLoneImgAsInline, WikiImageSchema } from './imageNode'
import { docToMarkdown, getMarkdownSchema, markdownToDoc } from './markdown'

/** WikiEditor 와 동일한 직렬화 경로로 마크다운을 왕복시킨다. */
function roundtrip(markdown: string): string {
  const editor = new Editor({
    extensions: [
      StarterKit,
      Markdown,
      WikiImageSchema,
      Table.configure({ resizable: false }),
      TableRow,
      TableHeader,
      TableCell,
    ],
    content: markdown,
  })
  const out = editor.storage.markdown.getMarkdown()
  editor.destroy()
  return out
}

describe('노트 이미지 마크다운 라운드트립 (#750)', () => {
  it('블록 이미지가 문단 구조까지 보존된다', () => {
    const md = '# 제목\n\n![대체텍스트](/api/v1/wiki/attachments/7/content)\n\n본문'
    expect(roundtrip(md)).toBe(md)
  })

  it('문단 안 인라인 이미지가 문단을 쪼개지 않는다', () => {
    const md = '문단 안 이미지 ![i](/z.png) 뒤 텍스트'
    expect(roundtrip(md)).toBe(md)
  })

  it('쿼리스트링이 보존된다', () => {
    const md = '![a](/x?y=1)'
    expect(roundtrip(md)).toBe(md)
  })

  it('title 속성이 보존된다', () => {
    const md = '![a](/x "제목")'
    expect(roundtrip(md)).toBe(md)
  })

  it('재라운드트립이 안정적이다 (반복 저장으로 열화하지 않음)', () => {
    const md = '# 제목\n\n![대체텍스트](/api/v1/wiki/attachments/7/content)\n\n본문'
    expect(roundtrip(roundtrip(md))).toBe(md)
  })

  // 첨부 API 경로는 저장-로드 왕복에서 문자 하나도 변하면 안 된다.
  // 백엔드 promote 파서(WikiAttachmentService.ATTACHMENT_URL)가 이 형태만 인식하므로,
  // 퍼센트 인코딩 등으로 형태가 바뀌면 업로드는 성공하는데 몇 시간 뒤 blob 이 만료 수거된다.
  it('첨부 API 경로가 라운드트립에서 그대로 유지된다', () => {
    const md = '![스크린샷](/api/v1/wiki/pages/12/attachments/34/content)'
    expect(roundtrip(md)).toBe(md)
  })
})

// WP-2524 — 폭(width) 속성. 폭이 있을 때만 <img width="N%"> 로 저장하고, 없으면 기존 ![](..) 그대로(바이트 동일).
describe('노트 이미지 폭 왕복 (WP-2524)', () => {
  /** 문서에서 첫 image 노드의 attrs. */
  function firstImageAttrs(md: string): Record<string, unknown> | null {
    let found: Record<string, unknown> | null = null
    markdownToDoc(md).descendants((n) => {
      if (n.type.name === 'image' && !found) found = n.attrs
    })
    return found
  }

  it('폭 없는 이미지는 옛 형태 그대로(바이트 동일)', () => {
    const md = '![a](/api/v1/x/1)'
    expect(docToMarkdown(markdownToDoc(md))).toBe(md)
    expect(firstImageAttrs(md)?.width).toBeNull()
  })

  it('문단 안 글자 사이의 <img width> 가 폭 50 으로 읽히고 왕복이 안정적이다', () => {
    const md = '앞 <img src="/api/v1/x/1" alt="a" width="50%"> 뒤'
    expect(firstImageAttrs(md)?.width).toBe(50)
    const once = docToMarkdown(markdownToDoc(md))
    expect(once).toBe(md)
    expect(docToMarkdown(markdownToDoc(once))).toBe(md)
  })

  it('줄에 홀로 둔 <img width> 도(html_block 경로) 이미지로 읽히고 왕복이 안정적이다', () => {
    const md = '<img src="/api/v1/x/1" alt="a" width="50%">'
    expect(firstImageAttrs(md)?.width).toBe(50)
    const once = docToMarkdown(markdownToDoc(md))
    expect(once).toBe(md)
    expect(docToMarkdown(markdownToDoc(once))).toBe(md)
  })

  it('앞뒤 문단이 있어도 홀로 둔 줄이 이미지 노드가 된다', () => {
    const md = '앞\n\n<img src="/x.png" alt="a" width="75%">\n\n뒤'
    expect(firstImageAttrs(md)?.width).toBe(75)
    expect(docToMarkdown(markdownToDoc(md))).toBe(md)
  })

  it('alt 에 따옴표·&·< 가 있고 title·폭이 함께 있어도 왕복 안정·attrs 보존', () => {
    const md = '<img src="/x.png" alt="He said &quot;hi&quot; &amp; &lt;b&gt;" title="t" width="30%">'
    const attrs = firstImageAttrs(md)
    expect(attrs).toMatchObject({ src: '/x.png', alt: 'He said "hi" & <b>', title: 't', width: 30 })
    const once = docToMarkdown(markdownToDoc(md))
    expect(once).toBe(md)
    expect(firstImageAttrs(once)).toMatchObject({ alt: 'He said "hi" & <b>', title: 't', width: 30 })
  })

  it('단위 없는 HTML width(px 로 읽혀야 하는 값)는 폭 없음(null)이고 다시 저장하면 ![]() 이다', () => {
    const md = '<img src="/x.png" alt="a" width="64">'
    expect(firstImageAttrs(md)?.width).toBeNull()
    expect(docToMarkdown(markdownToDoc(md))).toBe('![a](/x.png)')
  })

  it('HTML 붙여넣기 경로(DOMParser)도 % 가 없거나 px 면 null, N% 만 폭으로 읽는다', () => {
    const schema = markdownToDoc('![a](/x.png)').type.schema
    const parse = (html: string) => {
      const dom = new DOMParser().parseFromString(html, 'text/html').body
      let w: unknown = 'none'
      PMDOMParser.fromSchema(schema)
        .parse(dom)
        .descendants((n) => {
          if (n.type.name === 'image') w = n.attrs.width
        })
      return w
    }
    expect(parse('<img src="/x.png" width="48">')).toBeNull()
    expect(parse('<img src="/x.png" width="80">')).toBeNull()
    expect(parse('<img src="/x.png" width="48px">')).toBeNull()
    expect(parse('<img src="/x.png" width="200%">')).toBeNull()
    expect(parse('<img src="/x.png" width="50%">')).toBe(50)
  })

  it('무효 폭(200%)을 강제한 노드는 폭을 버리고 ![]() 로 직렬화된다', () => {
    const doc = markdownToDoc('![a](/x.png)')
    const schema = doc.type.schema
    const bad = schema.nodes.doc.create(null, schema.nodes.paragraph.create(null, schema.nodes.image.create({ src: '/x.png', alt: 'a', width: '200%' })))
    expect(docToMarkdown(bad)).toBe('![a](/x.png)')
  })
})

// WP-2524 — 화면 렌더(renderHTML). 무효 폭은 width 속성·style 둘 다 없어야 한다.
describe('노트 이미지 폭 renderHTML (WP-2524)', () => {
  /** 폭 값을 가진 image 노드를 스키마 DOM 직렬화로 그려 img 요소를 돌려준다. */
  function renderImg(width: unknown): HTMLElement {
    const schema = getMarkdownSchema()
    const node = schema.nodes.image.create({ src: '/x.png', alt: 'a', width })
    const dom = DOMSerializer.fromSchema(schema).serializeNode(node) as HTMLElement
    return dom
  }

  it('폭 50 이면 width="50%" 와 style width:50% 를 낸다', () => {
    const img = renderImg(50)
    expect(img.getAttribute('width')).toBe('50%')
    // DOM 이 style 을 'width: 50%;' 로 정규화하므로 공백을 허용한다.
    expect(img.getAttribute('style')).toMatch(/width:\s*50%/)
  })

  it('무효 폭(200%)·null 은 width 속성도 style 도 없다', () => {
    for (const w of ['200%', null]) {
      const img = renderImg(w)
      expect(img.hasAttribute('width'), String(w)).toBe(false)
      expect(img.getAttribute('style') ?? '', String(w)).not.toContain('width')
    }
  })
})

// WP-2524 코드리뷰 — 줄에 홀로 있는 <img> 가 html_block(type 7)로 읽혀 다음 줄(하위 목록)을 삼키던 문제.
describe('폭 준 사진 옆 줄이 삼켜지지 않는다 (WP-2524)', () => {
  /** 두 번 왕복해도 같은 결과여야 한다(안정). 첫 결과를 돌려준다. */
  function stable(md: string): string {
    const once = docToMarkdown(markdownToDoc(md))
    expect(docToMarkdown(markdownToDoc(once))).toBe(once)
    return once
  }

  it('촘촘한 목록: 폭 준 사진만 있는 항목의 하위 목록이 남는다', () => {
    const out = stable('- <img src="/x.png" alt="a" width="50%">\n  - nested **b**')
    expect(out).toContain('nested **b**')
    expect(out).toMatch(/^- <img [^\n]*width="50%">\n\s+- nested/)
  })

  // 옛 노트 불변 — 이 PR 이전(원래 html_block 규칙)과 같은 해석이어야 한다. 아래 기대값은 PR 이전 커밋에서 같은 입력으로 잰 값이다
  // (<br> 은 html_block 해석에서 원래 사라지고, <span> 은 글자만 남는다 — 이 PR 이 바꾸는 것이 아니다).
  it('폭 없는 옛 <img> 줄 바로 다음 HTML 줄(<br>·<span>)은 PR 이전과 같이 해석된다', () => {
    expect(docToMarkdown(markdownToDoc('<img src="/x.png" alt="a">\n<br>'))).toBe('![a](/x.png)')
    expect(docToMarkdown(markdownToDoc('<img src="/x.png" alt="a">\n<span>캡션</span>'))).toBe('![a](/x.png)캡션')
    expect(docToMarkdown(markdownToDoc('<img src="/x.png" alt="a" width="64">\n<span>캡션</span>'))).toBe('![a](/x.png)캡션')
  })

  it('% 폭 <img> 줄 바로 다음 HTML 줄(<span>)이 있어도 하위 목록이 보존된다', () => {
    const out = stable('- <img src="/x.png" alt="a" width="50%">\n  <span>캡션</span>\n  - sub')
    expect(out).toContain('- sub')
    expect(out).toContain('width="50%"')
    expect(out).toContain('캡션')
  })

  it('% 폭 <img> 줄 바로 다음 HTML 줄은 문단으로 읽혀 폭·캡션이 남는다', () => {
    const out = stable('<img src="/x.png" alt="a" width="50%">\n<span>캡션</span>')
    expect(out).toContain('width="50%"')
    expect(out).toContain('캡션')
  })

  it("작은따옴표·따옴표 없는 width 도 % 폭이면 감싸 하위 목록이 보존된다", () => {
    expect(stable("- <img src=\"/x.png\" alt=\"a\" width='50%'>\n  - sub")).toMatch(/\n\s+- sub/)
    expect(stable('- <img src="/x.png" alt="a" width=50%>\n  - sub')).toContain('- sub')
  })

  // WP-2562 — 읽을 수 없는 앞 속성(따옴표 없는 값 속 `'`, 홀로 있는 `/`)에서 멈추지 않고 뒤의 width 를 찾는다.
  it('깨진 앞 속성 뒤의 % 폭도 찾아 하위 목록이 남는다', () => {
    // 이 태그는 img 로 파싱되지 않아 글자로 남을 수 있다 — 여기서는 하위 목록이 삼켜지지 않는 것만 본다.
    expect(stable('- <img src="/x.png" alt=it\'s width="50%">\n  - sub')).toMatch(/\n\s+- sub/)
    expect(stable('- <img src="/x.png" / width="50%">\n  - sub')).toMatch(/\n\s+- sub/)
  })

  // WP-2562 — alt·title 값 안의 `width=` 글자를 속성으로 오인해 % 폭 줄 판정이 빗나가던 문제.
  it('alt 에 width= 가 든 % 폭 사진 목록 항목의 하위 목록이 왕복에서 남는다', () => {
    const out = stable('- <img src="/x.png" alt="set width=big" width="50%">\n  - sub')
    // 삼켜지면 하위 항목이 같은 줄로 붙으므로 줄 구조까지 확인한다.
    expect(out).toMatch(/^- <img [^\n]*width="50%">\n\s+- sub/)
  })

  it('title 에 width= 가 든 경우도 같다', () => {
    const out = stable('- <img src="/x.png" title="a width=1" width="50%">\n  - sub')
    expect(out).toMatch(/^- <img [^\n]*width="50%">\n\s+- sub/)
  })

  it('alt 에 width="50%" 글자만 있고 실제 폭이 없는 img 줄은 % 폭 줄이 아니다', () => {
    const md = applyLoneImgAsInline(new MarkdownIt({ html: true }))
    const types = (src: string) => md.parse(src, {}).map((t) => t.type)
    expect(types(`<img src="/x.png" alt='x width="50%"'>`)).toContain('html_block')
    // 대조: 실제 % 폭이 있으면 문단으로 읽힌다.
    expect(types('<img src="/x.png" alt="a" width="50%">')).not.toContain('html_block')
  })

  it('작업 목록과 인용 안에서도 다음 줄이 이어진다', () => {
    const task = stable('- [ ] <img src="/x.png" alt="a" width="50%">\n  - sub')
    expect(task).toContain('- sub')
    const quote = stable('> <img src="/x.png" alt="a" width="50%">\n> 다음 줄')
    expect(quote).toContain('다음 줄')
  })

  it('블록 HTML(<div>)은 그대로 html_block 으로 읽힌다', () => {
    const md = '<div>\n\n**굵게**\n\n</div>'
    const doc = markdownToDoc(md)
    expect(doc.textContent).toContain('굵게')
    const again = docToMarkdown(markdownToDoc(docToMarkdown(doc)))
    expect(again).toBe(docToMarkdown(doc))
  })

  it('<img> 뒤에 글이 더 붙은 줄은 (기존대로) 문단으로 읽혀 글이 남는다', () => {
    const out = stable('<img src="/x.png" alt="a" width="50%"> 뒤 글')
    expect(out).toContain('뒤 글')
  })
})
