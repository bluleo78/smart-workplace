// WP-1242 — HTML 블록 NodeView. 편집기·판 미리보기·공개 공유가 함께 쓰는 확장 묶음(wikiRenderExtensions)으로 띄워
// 격리 iframe(allow-same-origin 없음)·srcdoc(소스 + 높이 스크립트)·높이 메시지(보낸 창 확인·범위)·소스 편집 토글(편집 가능할 때만)을 본다.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type { Editor } from '@tiptap/core'
import { history, undo } from '@tiptap/pm/history'
import { keymap } from '@tiptap/pm/keymap'
import { AllSelection, NodeSelection, TextSelection } from '@tiptap/pm/state'
import { EditorContent, useEditor } from '@tiptap/react'
import { http, HttpResponse } from 'msw'
import { type RefObject, useEffect } from 'react'
import { toast } from 'sonner'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { HTML_TEXT_EDIT_FLUSH_GIVE_UP_MS } from '@/hooks/useHtmlTextEdit'
import { emitAiStreamEvent } from '@/lib/aiEventBus'
import { IN_PROGRESS_POLLS } from '@/lib/driveSummary'
import { registerUnsavedInputSource } from '@/lib/unsavedInput'
import { moveIframe, sendPickerMessage } from '@/test/kits/wiki/htmlEditFrame'
import { doneView, htmlScriptsCheckHandlers, htmlScriptsHash } from '@/test/kits/wiki/htmlScriptsCheck'
import { server } from '@/test/msw/server'
import { renderWithProviders } from '@/test/renderWithProviders'

import { CONFIRM_CHANGED_MESSAGE, NoteScriptFrame, useHtmlSourceScripts, useNoteScriptsRunning, WikiHtmlBlockScopeProvider, WikiHtmlScriptBar } from './wikiHtmlBlockSecurity'
import { type WikiHtmlEmbedAi, WikiHtmlEmbedAiProvider } from './WikiHtmlEmbedAiContext'
import { HTML_EMBED_DEFAULT_HEIGHT, HTML_EMBED_HEIGHT_SCRIPT, HTML_EMBED_MAX_HEIGHT } from './wikiHtmlEmbedFrame'
import { HIGHLIGHT_MAX_CHARS } from './wikiHtmlEmbedHighlight'
import { insertHtmlEmbed } from './wikiHtmlEmbedNode'
import { PREVIEW_DEBOUNCE_MS, REMOTE_PREVIEW_DEBOUNCE_MS, TEXT_EDIT_CONFLICT_MESSAGE, TEXT_EDIT_REJECTED_MESSAGE, TEXT_EDIT_RELOADED_MESSAGE, TEXT_EDIT_UNANSWERED_MESSAGE } from './WikiHtmlEmbedView'
import { HTML_IMPORT_MAX_BYTES } from './wikiHtmlImportInsert'
import { WikiInputRejectedProvider } from './WikiInputRejectedContext'
import { wikiRenderExtensions } from './wikiRenderExtensions'
import { WikiRevisionPreview } from './WikiRevisionPreview'

// 크기 초과 안내(toast.error)·글자 고치기 충돌 알림(toast.info)을 확인하려고 sonner 의 toast 만 바꾼다.
vi.mock('sonner', async (importOriginal) => ({
  ...(await importOriginal<typeof import('sonner')>()),
  toast: { error: vi.fn(), success: vi.fn(), warning: vi.fn(), info: vi.fn(), dismiss: vi.fn() },
}))

const SOURCE = '<canvas id="c"></canvas>\n\n<script>document.title = "</scr" + "ipt>"</script>'
const BODY = ['앞 문단', '', '```html-embed', SOURCE, '```'].join('\n')

/** 노트 본문을 그리는 화면과 같은 확장 묶음으로 에디터를 띄운다(편집 가능 여부 지정). onEditor 로 에디터를 테스트에 넘긴다. */
function Body({ markdown, editable, onEditor }: { markdown: string; editable: boolean; onEditor?: (e: Editor) => void }) {
  const editor = useEditor({ extensions: wikiRenderExtensions(), content: markdown, editable }, [])
  useEffect(() => {
    if (editor) onEditor?.(editor)
  }, [editor, onEditor])
  return <EditorContent editor={editor} className="wiki-editor" />
}

/** 에디터를 띄우고 만들어질 때까지 기다린다. */
async function mountEditor(markdown: string, editable = true): Promise<Editor> {
  let ed: Editor | null = null
  render(<Body markdown={markdown} editable={editable} onEditor={(e) => (ed = e)} />)
  await waitFor(() => expect(ed).not.toBeNull())
  return ed!
}

/** 블록 소스 글자 위치(첫 글자 앞) — 문서의 index 번째 HTML 블록(기본은 첫 블록). */
function embedTextPos(ed: Editor, index = 0): number {
  const found: number[] = []
  ed.state.doc.descendants((n, pos) => {
    if (n.type.name === 'wikiHtmlEmbed') found.push(pos + 1)
    return true
  })
  return found[index] ?? -1
}

/** 편집기에 키를 누른다 — 단축키 플러그인(handleKeyDown)을 실제 키 이벤트로 거친다. */
function pressKey(ed: Editor, key: string, init: KeyboardEventInit = {}) {
  ed.view.someProp('handleKeyDown', (f) => f(ed.view, new KeyboardEvent('keydown', { key, ...init })))
}

/** 문서 안 HTML 블록들의 소스 — 순서대로. */
function embedSources(ed: Editor): string[] {
  const out: string[] = []
  ed.state.doc.descendants((n) => {
    if (n.type.name === 'wikiHtmlEmbed') out.push(n.textContent)
    return true
  })
  return out
}

const frame = () => screen.getByTestId('wiki-html-embed-frame') as HTMLIFrameElement

/** /ai 시작 요청을 모으고 correlationId 를 돌려준다. 취소(DELETE)도 모은다. */
function mockAi() {
  const starts: Array<Record<string, unknown>> = []
  const cancels: string[] = []
  server.use(
    http.post('/api/v1/wiki/pages/:id/ai', async ({ request, params }) => {
      starts.push({ pageId: params.id, ...((await request.json()) as Record<string, unknown>) })
      return HttpResponse.json({ correlationId: `corr-${starts.length}` })
    }),
    http.delete('/api/v1/wiki/pages/:id/ai/:cid', ({ params }) => {
      cancels.push(String(params.cid))
      return new HttpResponse(null, { status: 200 })
    }),
  )
  return { starts, cancels }
}

const stream = (cid: string, ...chunks: string[]) =>
  act(() => {
    for (const text of chunks) emitAiStreamEvent('wiki.ai.delta', { correlationId: cid, text })
    emitAiStreamEvent('wiki.ai.done', { correlationId: cid })
  })

describe('HTML 블록 NodeView', () => {
  it('스크립트만 허용하고 same-origin 은 주지 않는 격리 iframe 에 소스 + 높이 스크립트를 넣는다', async () => {
    render(<Body markdown={BODY} editable={false} />)
    const iframe = await waitFor(frame)
    const sandbox = iframe.getAttribute('sandbox')!.split(/\s+/)
    expect(sandbox).toEqual(expect.arrayContaining(['allow-scripts', 'allow-popups', 'allow-downloads']))
    expect(sandbox).not.toContain('allow-same-origin')
    // 스크립트가 연 새 창도 같은 격리를 물려받는다(WP-1290) — 블록 밖에서 격리 없이 도는 가짜 화면을 띄우지 못하게.
    expect(sandbox).not.toContain('allow-popups-to-escape-sandbox')
    // 대화상자(alert·confirm 되풀이)로 앱 탭을 잠그지 못하게.
    expect(sandbox).not.toContain('allow-modals')
    expect(sandbox).not.toContain('allow-top-navigation')
    const srcdoc = iframe.getAttribute('srcdoc')!
    expect(srcdoc).toContain(SOURCE)
    expect(srcdoc.endsWith(HTML_EMBED_HEIGHT_SCRIPT)).toBe(true)
    expect(iframe.style.height).toBe(`${HTML_EMBED_DEFAULT_HEIGHT}px`)
    // 흰 종이 바탕(WP-1661) — 배경 없는 문서가 다크 테마에서 어두운 바탕에 묻히지 않게.
    expect(iframe).toHaveClass('bg-white')
  })

  it('그 iframe 이 보낸 높이만 받아 범위로 자르고, 다른 창이 보낸 메시지는 무시한다', async () => {
    render(<Body markdown={BODY} editable={false} />)
    const iframe = await waitFor(frame)
    const post = (source: Window | null, height: unknown) =>
      act(() => {
        window.dispatchEvent(new MessageEvent('message', { data: { type: 'wp-html-embed-height', height }, source }))
      })
    post(iframe.contentWindow, 321)
    expect(iframe.style.height).toBe('321px')
    // 다른 창(여기선 상위 창 자신)이 같은 꼴로 보낸 메시지 — 무시.
    post(window, 700)
    expect(iframe.style.height).toBe('321px')
    post(iframe.contentWindow, 99999)
    expect(iframe.style.height).toBe(`${HTML_EMBED_MAX_HEIGHT}px`)
  })

  it('보기 전용이면 머리 띠·소스 편집 단추가 없고 소스 칸은 숨긴다', async () => {
    render(<Body markdown={BODY} editable={false} />)
    const block = await screen.findByTestId('wiki-html-embed')
    expect(within(block).queryByText('HTML 블록')).not.toBeInTheDocument()
    expect(screen.queryByTestId('wiki-html-embed-toggle')).not.toBeInTheDocument()
    expect(block).not.toHaveAttribute('data-source-open')
  })

  it('편집 가능하면 「소스 편집」으로 소스 칸(노드 글자)을 열고 닫는다', async () => {
    render(<Body markdown={BODY} editable />)
    const block = await screen.findByTestId('wiki-html-embed')
    expect(within(block).getByText('HTML 블록')).toBeInTheDocument()
    const toggle = screen.getByTestId('wiki-html-embed-toggle')
    expect(toggle).toHaveTextContent('소스 편집')
    expect(toggle).toHaveAttribute('aria-pressed', 'false')
    expect(block).not.toHaveAttribute('data-source-open')
    fireEvent.click(toggle)
    expect(toggle).toHaveAttribute('aria-pressed', 'true')
    // 연 동안 단추는 「완료」(WP-1300).
    expect(toggle).toHaveTextContent('완료')
    expect(block).toHaveAttribute('data-source-open')
    // 소스 칸은 노드 글자(contentDOM)다 — 빈 줄·</script> 글자까지 그대로.
    expect(screen.getByTestId('wiki-html-embed-source').textContent).toBe(SOURCE)
    fireEvent.click(toggle)
    expect(block).not.toHaveAttribute('data-source-open')
  })

  it('머리 띠·소스 편집 단추는 노트 CSS 가 숨기지 못하게 인라인 !important 로 고정된다', async () => {
    render(<Body markdown={BODY} editable />)
    const bar = await screen.findByTestId('wiki-html-embed-bar')
    const toggle = screen.getByTestId('wiki-html-embed-toggle')
    for (const [el, display] of [
      [bar, 'flex'],
      [toggle, 'inline-flex'],
    ] as const) {
      expect(el.style.getPropertyValue('display')).toBe(display)
      for (const prop of ['display', 'visibility', 'opacity', 'pointer-events', 'position']) {
        expect(el.style.getPropertyPriority(prop)).toBe('important')
      }
    }
  })

  it('동료가 넣은 빈 블록(문서로 받은 블록)은 소스 칸이 닫힌 채다', async () => {
    render(<Body markdown={'```html-embed\n\n```'} editable />)
    expect(await screen.findByTestId('wiki-html-embed')).not.toHaveAttribute('data-source-open')
  })

  it('이 화면에서 슬래시로 넣은 블록만 소스 칸이 열린 채 시작한다', async () => {
    const ed = await mountEditor('본문')
    act(() => {
      ed.commands.setTextSelection(2)
      ed.commands.command(insertHtmlEmbed)
    })
    expect(await screen.findByTestId('wiki-html-embed')).toHaveAttribute('data-source-open')
  })

  it('닫힌 소스 글자 안으로 커서가 들어오면 칸을 열지 않고 블록 통째 선택(선택 테두리)이 된다(WP-1288)', async () => {
    const ed = await mountEditor(BODY)
    const block = await screen.findByTestId('wiki-html-embed')
    act(() => {
      ed.view.focus()
      ed.commands.setTextSelection(embedTextPos(ed) + 2)
    })
    expect(ed.state.selection).toBeInstanceOf(NodeSelection)
    expect(block).not.toHaveAttribute('data-source-open')
    await waitFor(() => expect(block.parentElement).toHaveClass('ProseMirror-selectednode'))
    // 통째 선택에서 Enter·↓ 는 다음 줄(노트 끝이면 새 줄)로, ↑ 는 앞 줄 끝으로 간다.
    act(() => {
      pressKey(ed, 'Enter')
    })
    expect(ed.state.doc.lastChild!.type.name).toBe('paragraph')
    expect(ed.state.selection.$from.index(0)).toBe(ed.state.doc.childCount - 1)
    await waitFor(() => expect(block.parentElement).not.toHaveClass('ProseMirror-selectednode'))
    act(() => {
      ed.commands.setNodeSelection(embedTextPos(ed) - 1)
      pressKey(ed, 'ArrowUp')
    })
    expect(ed.state.selection.$from.parent.textContent).toBe('앞 문단')
    expect(ed.state.selection.$from.parentOffset).toBe('앞 문단'.length)
    // 다음 줄이 이미 있으면 Enter·↓ 모두 그 줄로 간다 — 새 줄을 더 만들지 않는다(기본 Enter 는 노드 선택 옆에 문단을 또 만든다).
    const count = ed.state.doc.childCount
    for (const key of ['Enter', 'ArrowDown']) {
      act(() => {
        ed.commands.setNodeSelection(embedTextPos(ed) - 1)
        pressKey(ed, key)
      })
      expect(ed.state.doc.childCount).toBe(count)
      expect(ed.state.selection.$from.index(0)).toBe(count - 1)
    }
  })

  it('「소스 편집」으로 열면 커서가 소스 끝에 들어가고, 커서가 안에 있을 때 닫으면 블록 통째 선택이 된다', async () => {
    const ed = await mountEditor(BODY + '\n\n뒤 문단')
    const block = await screen.findByTestId('wiki-html-embed')
    fireEvent.click(screen.getByTestId('wiki-html-embed-toggle'))
    expect(block).toHaveAttribute('data-source-open')
    expect(ed.state.selection.$from.parent.type.name).toBe('wikiHtmlEmbed')
    expect(ed.state.selection.$from.parentOffset).toBe(SOURCE.length)
    fireEvent.click(screen.getByTestId('wiki-html-embed-toggle'))
    expect(block).not.toHaveAttribute('data-source-open')
    expect(ed.state.selection).toBeInstanceOf(NodeSelection)
    expect(ed.state.selection.from).toBe(embedTextPos(ed) - 1)
  })

  describe('막대·선택 안내·소스 편집 개선(WP-1300)', () => {
    const TWO = ['앞 문단', '', '```html-embed', '<p>첫</p>', '```', '', '가운데', '', '```html-embed', '<p>둘</p>', '```', '', '뒤 문단'].join('\n')
    const blockAt = (i: number) => screen.getAllByTestId('wiki-html-embed')[i]
    /** i 번째 HTML 블록 앞 위치. */
    const embedPos = (ed: Editor, i: number) => {
      const found: number[] = []
      ed.state.doc.descendants((n, pos) => {
        if (n.type.name === 'wikiHtmlEmbed') found.push(pos)
        return true
      })
      return found[i]
    }
    const selectBlock = (ed: Editor, i = 0) =>
      act(() => {
        ed.view.focus()
        ed.commands.setNodeSelection(embedPos(ed, i))
      })

    it('선택하지 않은 블록 막대는 이름표·소스 편집·고르기·⋯ 만, 선택하면 다시 올리기·크게 보기·삭제와 키 안내가 보인다', async () => {
      const ed = await mountEditor(BODY + '\n\n뒤 문단')
      const block = await screen.findByTestId('wiki-html-embed')
      const bar = within(block).getByTestId('wiki-html-embed-bar')
      expect(within(bar).getByTestId('wiki-html-embed-label')).toHaveTextContent('HTML 블록')
      expect(within(bar).getByTestId('wiki-html-embed-more')).toBeInTheDocument()
      for (const id of ['wiki-html-embed-reupload', 'wiki-html-embed-expand', 'wiki-html-embed-delete', 'wiki-html-embed-hint']) {
        expect(within(block).queryByTestId(id)).not.toBeInTheDocument()
      }
      // 고르기(WP-1301)는 이름표·소스 편집 다음에 늘 있고, AI로 고치기(WP-1302)는 AI 를 쓰는 노트 편집 화면(컨텍스트)이 아니면 없다.
      expect(within(bar).getByTestId('wiki-html-embed-pick')).toHaveTextContent('고르기')
      expect(within(block).queryByText(/AI로 고치기/)).not.toBeInTheDocument()
      expect(block).not.toHaveAttribute('data-selected')

      selectBlock(ed)
      await waitFor(() => expect(block).toHaveAttribute('data-selected'))
      expect(within(bar).getByTestId('wiki-html-embed-reupload')).toHaveTextContent('다시 올리기')
      expect(within(bar).getByTestId('wiki-html-embed-expand')).toHaveTextContent('크게 보기')
      expect(within(bar).getByTestId('wiki-html-embed-delete')).toHaveTextContent('삭제')
      expect(within(bar).queryByTestId('wiki-html-embed-more')).not.toBeInTheDocument()
      // jsdom 의 navigator.platform 은 맥이 아니다 — Ctrl+Enter 로 표기한다.
      expect(within(block).getByTestId('wiki-html-embed-hint')).toHaveTextContent('Enter 다음 줄 · Esc 바깥으로 · Ctrl+Enter 바로 나가기')
      // 새로 붙인 막대 요소도 노트 CSS 가 숨기지 못하게 고정된다.
      for (const el of [within(bar).getByTestId('wiki-html-embed-label'), within(bar).getByTestId('wiki-html-embed-delete'), within(block).getByTestId('wiki-html-embed-hint')]) {
        expect(el.style.getPropertyPriority('display')).toBe('important')
      }

      // 선택을 풀면 안내·선택 단추가 사라진다.
      act(() => {
        ed.commands.setTextSelection(ed.state.doc.content.size - 1)
      })
      await waitFor(() => expect(within(block).queryByTestId('wiki-html-embed-hint')).not.toBeInTheDocument())
      expect(within(bar).queryByTestId('wiki-html-embed-reupload')).not.toBeInTheDocument()
    })

    it('막대 이름표를 누르면 블록 통째 선택이 된다', async () => {
      const ed = await mountEditor(BODY + '\n\n뒤 문단')
      act(() => {
        ed.commands.setTextSelection(ed.state.doc.content.size - 1)
      })
      fireEvent.click(await screen.findByTestId('wiki-html-embed-label'))
      expect(ed.state.selection).toBeInstanceOf(NodeSelection)
      expect(ed.state.selection.from).toBe(embedTextPos(ed) - 1)
    })

    it('소스 칸 안에서 Esc 를 누르면 칸이 닫히고 블록 통째 선택이 된다 — 그 상태의 Esc 는 옆 글 줄로 나간다', async () => {
      const ed = await mountEditor(BODY + '\n\n뒤 문단')
      const block = await screen.findByTestId('wiki-html-embed')
      fireEvent.click(screen.getByTestId('wiki-html-embed-toggle'))
      expect(block).toHaveAttribute('data-source-open')
      // 소스 안 Enter 는 코드 줄바꿈 그대로(다음 줄로 나가지 않는다).
      act(() => {
        ed.commands.setTextSelection(embedTextPos(ed) + 3)
      })
      act(() => {
        pressKey(ed, 'Escape')
      })
      expect(block).not.toHaveAttribute('data-source-open')
      expect(ed.state.selection).toBeInstanceOf(NodeSelection)
      expect(ed.state.selection.from).toBe(embedTextPos(ed) - 1)
      await waitFor(() => expect(screen.getByTestId('wiki-html-embed-hint')).toBeInTheDocument())
      // 통째 선택에서 Esc — 뒤 글 줄 처음으로(새 줄을 만들지 않는다).
      const count = ed.state.doc.childCount
      act(() => {
        pressKey(ed, 'Escape')
      })
      expect(ed.state.doc.childCount).toBe(count)
      expect(ed.state.selection.$from.parent.textContent).toBe('뒤 문단')
      expect(ed.state.selection.$from.parentOffset).toBe(0)
    })

    it('통째 선택에서 ⌘/Ctrl+Enter 는 바로 다음 줄로 나간다', async () => {
      const ed = await mountEditor(BODY)
      selectBlock(ed)
      act(() => {
        pressKey(ed, 'Enter', { ctrlKey: true })
      })
      expect(ed.state.doc.lastChild!.type.name).toBe('paragraph')
      expect(ed.state.selection.$from.index(0)).toBe(ed.state.doc.childCount - 1)
    })

    it('소스를 열면 줄 번호와 색 구분이 붙고, 닫으면 색 구분 데코레이션이 빠진다', async () => {
      await mountEditor(BODY)
      const source = await screen.findByTestId('wiki-html-embed-source')
      const gutter = screen.getByTestId('wiki-html-embed-code').querySelector('.wiki-html-embed__gutter')!
      expect(gutter).toHaveAttribute('aria-hidden')
      // 닫힌 동안은 줄 번호를 세지 않는다.
      expect(gutter.textContent).toBe('')
      expect(source.querySelectorAll('.wiki-html-tok')).toHaveLength(0)
      fireEvent.click(screen.getByTestId('wiki-html-embed-toggle'))
      // SOURCE 는 3줄(빈 줄 포함).
      expect(gutter.textContent).toBe('1\n2\n3')
      await waitFor(() => expect(source.querySelectorAll('.wiki-html-tok--tag').length).toBeGreaterThan(0))
      expect([...source.querySelectorAll('.wiki-html-tok--attr')].map((e) => e.textContent)).toEqual(['id'])
      expect([...source.querySelectorAll('.wiki-html-tok--value')].map((e) => e.textContent)).toEqual(['"c"'])
      // 꾸밈만 얹었다 — 노드 글자는 그대로다.
      expect(source.textContent).toBe(SOURCE)
      fireEvent.click(screen.getByTestId('wiki-html-embed-toggle'))
      await waitFor(() => expect(source.querySelectorAll('.wiki-html-tok')).toHaveLength(0))
    })

    it('블록을 덮는 글자 범위 선택(전체 선택·드래그)은 통째 선택이 아니다 — 선택 단추·안내가 뜨지 않는다', async () => {
      const ed = await mountEditor(BODY + '\n\n뒤 문단')
      const block = await screen.findByTestId('wiki-html-embed')
      selectBlock(ed)
      await waitFor(() => expect(block).toHaveAttribute('data-selected'))
      // 노드 선택 → 전체 선택: tiptap 의 selected 는 그대로 참이지만 단추·안내는 사라져야 한다.
      act(() => {
        ed.view.dispatch(ed.state.tr.setSelection(new AllSelection(ed.state.doc)))
      })
      await waitFor(() => expect(block).not.toHaveAttribute('data-selected'))
      expect(within(block).queryByTestId('wiki-html-embed-hint')).not.toBeInTheDocument()
      expect(within(block).queryByTestId('wiki-html-embed-reupload')).not.toBeInTheDocument()
      // 앞 문단부터 뒤 문단까지 끌어 고른 글자 선택도 같다.
      act(() => {
        ed.view.dispatch(ed.state.tr.setSelection(TextSelection.create(ed.state.doc, 1, ed.state.doc.content.size - 1)))
      })
      expect(block).not.toHaveAttribute('data-selected')
      expect(within(block).queryByTestId('wiki-html-embed-hint')).not.toBeInTheDocument()
    })

    it('통째 선택된 블록의 소스 칸이 열려 있으면 Esc 는 칸만 닫고 통째 선택을 둔다(한 단계씩)', async () => {
      const ed = await mountEditor(BODY + '\n\n뒤 문단')
      const block = await screen.findByTestId('wiki-html-embed')
      fireEvent.click(screen.getByTestId('wiki-html-embed-toggle'))
      // 이름표로 블록을 고른다 — 소스 칸은 열린 채.
      fireEvent.click(screen.getByTestId('wiki-html-embed-label'))
      expect(ed.state.selection).toBeInstanceOf(NodeSelection)
      expect(block).toHaveAttribute('data-source-open')
      act(() => {
        pressKey(ed, 'Escape')
      })
      expect(block).not.toHaveAttribute('data-source-open')
      expect(ed.state.selection).toBeInstanceOf(NodeSelection)
      expect(ed.state.selection.from).toBe(embedTextPos(ed) - 1)
    })

    it('옆에 글 줄이 없는 통째 선택 블록(노트 끝)에서 Esc 는 뒤에 새 줄을 만들어 나간다', async () => {
      const ed = await mountEditor('```html-embed\n<p>a</p>\n```')
      selectBlock(ed)
      const count = ed.state.doc.childCount
      act(() => {
        pressKey(ed, 'Escape')
      })
      expect(ed.state.doc.childCount).toBe(count + 1)
      expect(ed.state.doc.lastChild!.type.name).toBe('paragraph')
      expect(ed.state.selection.$from.index(0)).toBe(count)
    })

    it('소스를 연 채 고치면 바뀐 글자만 새로 칠한다 — 새 속성도 색이 붙는다', async () => {
      const ed = await mountEditor(BODY)
      const source = await screen.findByTestId('wiki-html-embed-source')
      fireEvent.click(screen.getByTestId('wiki-html-embed-toggle'))
      await waitFor(() => expect(source.querySelectorAll('.wiki-html-tok--attr')).toHaveLength(1))
      act(() => {
        const at = embedTextPos(ed)
        ed.view.dispatch(ed.state.tr.insertText('<b class="x">', at))
      })
      await waitFor(() => expect([...source.querySelectorAll('.wiki-html-tok--attr')].map((e) => e.textContent)).toEqual(['class', 'id']))
      expect([...source.querySelectorAll('.wiki-html-tok--value')].map((e) => e.textContent)).toEqual(['"x"', '"c"'])
    })

    it('소스가 칠하기 상한(HIGHLIGHT_MAX_CHARS)을 넘으면 열어도 칠하지 않는다', async () => {
      const long = '<p class="a">x</p>\n'.repeat(Math.ceil(HIGHLIGHT_MAX_CHARS / 19) + 1)
      await mountEditor(['```html-embed', long, '```'].join('\n'))
      const source = await screen.findByTestId('wiki-html-embed-source')
      fireEvent.click(screen.getByTestId('wiki-html-embed-toggle'))
      await waitFor(() => expect(screen.getByTestId('wiki-html-embed')).toHaveAttribute('data-source-open'))
      expect(source.querySelectorAll('.wiki-html-tok')).toHaveLength(0)
    })

    it('「다시 올리기」를 닫은 뒤 늦게 끝난 파일 읽기는 다음에 연 칸에 들어가지 않는다', async () => {
      const ed = await mountEditor(BODY)
      selectBlock(ed)
      fireEvent.click(await screen.findByTestId('wiki-html-embed-reupload'))
      let dialog = await screen.findByTestId('wiki-html-embed-reupload-dialog')
      let finish: (text: string) => void = () => {}
      const slow = { name: 'slow.html', type: 'text/html', size: 10, text: () => new Promise<string>((r) => (finish = r)) }
      fireEvent.change(within(dialog).getByTestId('wiki-html-embed-reupload-file'), { target: { files: [slow] } })
      fireEvent.click(within(dialog).getByRole('button', { name: '취소' }))
      await waitFor(() => expect(screen.queryByTestId('wiki-html-embed-reupload-dialog')).not.toBeInTheDocument())
      await act(async () => {
        finish('<p>늦게 온 소스</p>')
      })
      fireEvent.click(screen.getByTestId('wiki-html-embed-reupload'))
      dialog = await screen.findByTestId('wiki-html-embed-reupload-dialog')
      expect((within(dialog).getByTestId('wiki-html-embed-reupload-text') as HTMLTextAreaElement).value).toBe('')
      expect(within(dialog).getByTestId('wiki-html-embed-reupload-apply')).toBeDisabled()
    })

    it('「다시 올리기」에 붙여 넣은 소스로 이 블록 소스만 바꾼다', async () => {
      const ed = await mountEditor(TWO)
      selectBlock(ed, 1)
      await waitFor(() => expect(blockAt(1)).toHaveAttribute('data-selected'))
      fireEvent.click(within(blockAt(1)).getByTestId('wiki-html-embed-reupload'))
      const dialog = await screen.findByTestId('wiki-html-embed-reupload-dialog')
      const apply = within(dialog).getByTestId('wiki-html-embed-reupload-apply')
      // 손대기 전에는 바꿀 수 없다(실수로 블록을 비우지 않게).
      expect(apply).toBeDisabled()
      fireEvent.change(within(dialog).getByTestId('wiki-html-embed-reupload-text'), { target: { value: '<h1>새</h1>\r\n<p>본문</p>' } })
      fireEvent.click(apply)
      await waitFor(() => expect(screen.queryByTestId('wiki-html-embed-reupload-dialog')).not.toBeInTheDocument())
      expect(embedSources(ed)).toEqual(['<p>첫</p>', '<h1>새</h1>\n<p>본문</p>'])
      expect(ed.state.doc.textBetween(0, ed.state.doc.content.size, '|')).toBe('앞 문단|<p>첫</p>|가운데|<h1>새</h1>\n<p>본문</p>|뒤 문단')
    })

    it('「다시 올리기」로 바꾸면 늦춘 미리보기를 기다리지 않고 새 소스가 바로 보인다(WP-3623)', async () => {
      const ed = await mountEditor(BODY)
      selectBlock(ed)
      fireEvent.click(await screen.findByTestId('wiki-html-embed-reupload'))
      const dialog = await screen.findByTestId('wiki-html-embed-reupload-dialog')
      fireEvent.change(within(dialog).getByTestId('wiki-html-embed-reupload-text'), { target: { value: '<h1>새 파일</h1>' } })
      fireEvent.click(within(dialog).getByTestId('wiki-html-embed-reupload-apply'))
      // 제한이 REMOTE_PREVIEW_DEBOUNCE_MS 보다 짧아야 「바로」를 본 것이다.
      await waitFor(() => expect(frame().getAttribute('srcdoc')).toContain('<h1>새 파일</h1>'), { timeout: 500 })
    })

    it('「다시 올리기」는 5MB 넘는 파일을 거르고(안내), HTML 파일은 칸에 불러온 뒤 바꾼다 — 비운 칸으로 바꾸면 빈 블록', async () => {
      vi.mocked(toast.error).mockClear()
      const ed = await mountEditor(TWO)
      selectBlock(ed, 0)
      await waitFor(() => expect(blockAt(0)).toHaveAttribute('data-selected'))
      fireEvent.click(within(blockAt(0)).getByTestId('wiki-html-embed-reupload'))
      const dialog = await screen.findByTestId('wiki-html-embed-reupload-dialog')
      const text = within(dialog).getByTestId('wiki-html-embed-reupload-text') as HTMLTextAreaElement

      const big = new File(['<p>big</p>'], 'big.html', { type: 'text/html' })
      Object.defineProperty(big, 'size', { value: HTML_IMPORT_MAX_BYTES + 1 })
      fireEvent.drop(within(dialog).getByTestId('wiki-html-embed-dropzone'), { dataTransfer: { files: [big] } })
      expect(toast.error).toHaveBeenCalledWith(expect.stringContaining('5MB'))
      expect(text.value).toBe('')
      expect(within(dialog).getByTestId('wiki-html-embed-reupload-apply')).toBeDisabled()

      // 파일 고르기(숨은 input) — 크기 검사 뒤 칸에 채운다.
      const ok = new File(['<p>파일</p>'], 'chart.html', { type: 'text/html' })
      fireEvent.change(within(dialog).getByTestId('wiki-html-embed-reupload-file'), { target: { files: [ok] } })
      await waitFor(() => expect(text.value).toBe('<p>파일</p>'))
      expect(within(dialog).getByText('불러온 파일: chart.html')).toBeInTheDocument()
      fireEvent.change(text, { target: { value: '' } })
      fireEvent.click(within(dialog).getByTestId('wiki-html-embed-reupload-apply'))
      expect(embedSources(ed)).toEqual(['', '<p>둘</p>'])
    })

    it('「크게 보기」는 같은 소스를 격리 iframe(스크립트 허용·same-origin 없음)으로 큰 창에 띄운다', async () => {
      const ed = await mountEditor(BODY)
      selectBlock(ed)
      fireEvent.click(await screen.findByTestId('wiki-html-embed-expand'))
      const big = await screen.findByTestId('wiki-html-embed-expand-frame')
      expect(big.getAttribute('srcdoc')).toContain(SOURCE)
      // 블록 스크립트가 도는 크게 보기는 창 스크롤 그대로(WP-1749) — 창 스크롤에 기대는 블록 스크립트가 깨지지 않게.
      expect(big.getAttribute('srcdoc')).not.toContain('data-scrolling-document')
      expect(big.getAttribute('sandbox')).toContain('allow-scripts')
      expect(big.getAttribute('sandbox')).not.toContain('allow-same-origin')
      // 크게 보기도 블록과 같은 흰 종이 바탕(WP-1661).
      expect(big).toHaveClass('bg-white')
    })

    it('「삭제」는 그 블록만 지우고 선택은 문서 안 유효한 자리에 남는다', async () => {
      const ed = await mountEditor(TWO)
      selectBlock(ed, 0)
      await waitFor(() => expect(blockAt(0)).toHaveAttribute('data-selected'))
      fireEvent.click(within(blockAt(0)).getByTestId('wiki-html-embed-delete'))
      expect(embedSources(ed)).toEqual(['<p>둘</p>'])
      expect(ed.state.doc.textBetween(0, ed.state.doc.content.size, '|')).toBe('앞 문단|가운데|<p>둘</p>|뒤 문단')
      const { from } = ed.state.selection
      expect(from).toBeGreaterThanOrEqual(0)
      expect(from).toBeLessThanOrEqual(ed.state.doc.content.size)
    })

    it('보기 전용이면 블록을 통째 선택해도 막대·안내·선택 단추가 없다', async () => {
      const ed = await mountEditor(BODY, false)
      const block = await screen.findByTestId('wiki-html-embed')
      act(() => {
        ed.commands.setNodeSelection(embedTextPos(ed) - 1)
      })
      for (const id of ['wiki-html-embed-bar', 'wiki-html-embed-label', 'wiki-html-embed-hint', 'wiki-html-embed-reupload', 'wiki-html-embed-more']) {
        expect(within(block).queryByTestId(id)).not.toBeInTheDocument()
      }
      expect(block).not.toHaveAttribute('data-selected')
    })
  })

  describe('미리보기 다시 그리기', () => {
    afterEach(() => {
      vi.useRealTimers()
    })

    /** 블록 소스를 통째로 바꾼다(동료 편집처럼 커서·포커스와 무관하게). */
    const setSource = (ed: Editor, text: string) =>
      act(() => {
        const at = embedTextPos(ed)
        const end = at + ed.state.doc.resolve(at).parent.content.size
        ed.view.dispatch(ed.state.tr.replaceWith(at, end, ed.schema.text(text)))
      })

    it('소스 칸이 닫힌 채면 2초 뒤에, 연 채면 0.5초 뒤에 다시 그리고, 같은 소스로 돌아오면 iframe 을 새로 만들지 않는다', async () => {
      const ed = await mountEditor(BODY)
      const first = frame()
      vi.useFakeTimers()
      // 닫힌 채(동료 편집) — 0.5초로는 그대로, 2초 뒤에 바뀐다.
      setSource(ed, '<p>remote</p>')
      act(() => vi.advanceTimersByTime(PREVIEW_DEBOUNCE_MS + 10))
      expect(frame().getAttribute('srcdoc')).toContain(SOURCE)
      act(() => vi.advanceTimersByTime(REMOTE_PREVIEW_DEBOUNCE_MS))
      expect(frame().getAttribute('srcdoc')).toContain('<p>remote</p>')
      expect(frame()).not.toBe(first)
      // 연 채(이 화면에서 고침) — 0.5초 뒤에 바뀐다.
      fireEvent.click(screen.getByTestId('wiki-html-embed-toggle'))
      setSource(ed, '<p>local</p>')
      act(() => vi.advanceTimersByTime(PREVIEW_DEBOUNCE_MS + 10))
      expect(frame().getAttribute('srcdoc')).toContain('<p>local</p>')
      // 고쳤다가 기다림 안에 되돌리면(마지막으로 그린 소스와 같음) iframe 을 다시 만들지 않는다.
      const drawn = frame()
      setSource(ed, '<p>tmp</p>')
      setSource(ed, '<p>local</p>')
      act(() => vi.advanceTimersByTime(REMOTE_PREVIEW_DEBOUNCE_MS + 10))
      expect(frame()).toBe(drawn)
    })
  })
})

// WP-1301 — 요소 고르기. iframe 안 스크립트의 실제 마우스 동작은 E2E(@input)가 보고, 여기서는 부모 쪽 배선을 본다:
// 편집 화면에만 토큰 실은 고르기 스크립트를 넣고, 그 iframe·그 토큰의 메시지로만 칩을 그리며, 단추·칩·Esc 가 iframe 에 맞는 명령을 보낸다.
describe('HTML 블록 요소 고르기', () => {
  const ITEM = (text: string, kind = '제목') => ({ path: `h1#${text}`, tag: 'h1', kind, text, html: '<h1>', rect: { x: 0, y: 0, width: 10, height: 10 } })
  const tokenOf = (iframe: HTMLIFrameElement) => /var TOKEN="([^"]+)"/.exec(iframe.getAttribute('srcdoc') ?? '')?.[1]
  const send = (source: Window | null, data: Record<string, unknown>) =>
    act(() => {
      window.dispatchEvent(new MessageEvent('message', { data: { type: 'wp-html-picker', ...data }, source }))
    })

  it('편집 화면에만 블록 토큰을 실은 고르기 스크립트를 넣는다', async () => {
    const ed = await mountEditor(BODY, true)
    const iframe = await waitFor(frame)
    expect(tokenOf(iframe)).toMatch(/^[0-9a-f-]{32,}$/)
    expect(iframe.getAttribute('srcdoc')).toContain('<script data-wp-html-picker>')
    act(() => ed.setEditable(false))
    await waitFor(() => expect(frame().getAttribute('srcdoc')).not.toContain('data-wp-html-picker'))
    expect(screen.queryByTestId('wiki-html-embed-pick')).not.toBeInTheDocument()
  })

  it('「고르기」를 누르면 켜짐으로 바뀌고 그 iframe 에 켜기를 보낸다 — 다시 누르면 끈다', async () => {
    render(<Body markdown={BODY} editable />)
    const iframe = await waitFor(frame)
    const postSpy = vi.spyOn(iframe.contentWindow!, 'postMessage')
    const btn = screen.getByTestId('wiki-html-embed-pick')
    expect(btn).toHaveTextContent('고르기')
    fireEvent.click(btn)
    expect(btn).toHaveAttribute('aria-pressed', 'true')
    expect(btn).toHaveTextContent('고르기 켜짐')
    expect(postSpy).toHaveBeenLastCalledWith({ type: 'wp-html-picker', token: tokenOf(iframe), cmd: 'enable' }, '*')
    // 켜져 있고 고른 것이 없으면 안내 한 줄.
    expect(screen.getByTestId('wiki-html-embed-picks')).toHaveTextContent('누르면 고릅니다 · Shift+클릭 여러 개 · Esc 끄기')
    fireEvent.click(btn)
    expect(btn).toHaveAttribute('aria-pressed', 'false')
    expect(postSpy).toHaveBeenLastCalledWith({ type: 'wp-html-picker', token: tokenOf(iframe), cmd: 'disable' }, '*')
    expect(screen.queryByTestId('wiki-html-embed-picks')).not.toBeInTheDocument()
  })

  it('그 iframe 이 그 토큰으로 보낸 상태만 칩으로 그린다 — 다른 창·토큰이 틀린 메시지는 무시한다', async () => {
    render(<Body markdown={BODY} editable />)
    const iframe = await waitFor(frame)
    const token = tokenOf(iframe)
    // 다른 창(상위 창 자신)·다른 블록 토큰 — 무시.
    send(window, { token, event: 'state', enabled: true, items: [ITEM('남의 창')] })
    send(iframe.contentWindow, { token: 'other-block', event: 'state', enabled: true, items: [ITEM('남의 블록')] })
    expect(screen.queryByTestId('wiki-html-embed-chip')).not.toBeInTheDocument()
    expect(screen.getByTestId('wiki-html-embed-pick')).toHaveAttribute('aria-pressed', 'false')
    // iframe 안 ⌘+클릭으로 켜지고 두 개를 고른 상태 — 단추도 켜짐을 따라간다.
    send(iframe.contentWindow, { token, event: 'state', enabled: true, items: [ITEM('3분기 회고'), ITEM('', '차트')] })
    const chips = screen.getAllByTestId('wiki-html-embed-chip')
    expect(chips.map((c) => c.textContent)).toEqual(['1제목 · 3분기 회고', '2차트'])
    expect(screen.getByTestId('wiki-html-embed-pick')).toHaveAttribute('aria-pressed', 'true')
  })

  it('칩을 누르면 그 요소 강조, ✕ 는 빼기를 보낸다', async () => {
    render(<Body markdown={BODY} editable />)
    const iframe = await waitFor(frame)
    const token = tokenOf(iframe)
    const postSpy = vi.spyOn(iframe.contentWindow!, 'postMessage')
    send(iframe.contentWindow, { token, event: 'state', enabled: true, items: [ITEM('가'), ITEM('나')] })
    fireEvent.click(within(screen.getAllByTestId('wiki-html-embed-chip')[1]).getByText(/나/))
    expect(postSpy).toHaveBeenLastCalledWith({ type: 'wp-html-picker', token, cmd: 'highlight', index: 1 }, '*')
    fireEvent.click(screen.getByRole('button', { name: '1번 고른 것 빼기' }))
    expect(postSpy).toHaveBeenLastCalledWith({ type: 'wp-html-picker', token, cmd: 'remove', index: 0 }, '*')
  })

  // 고른 것 풀기 단계는 iframe 이 스스로 한다(E2E) — 부모에는 고른 것 없이 누른 Esc 만 온다.
  it('iframe 안 Esc(고른 것 없음) — 고르기를 끄고 블록을 통째 선택한다', async () => {
    const ed = await mountEditor(BODY, true)
    const iframe = await waitFor(frame)
    const token = tokenOf(iframe)
    const postSpy = vi.spyOn(iframe.contentWindow!, 'postMessage')
    send(iframe.contentWindow, { token, event: 'state', enabled: true, items: [] })
    send(iframe.contentWindow, { token, event: 'escape' })
    expect(postSpy).toHaveBeenLastCalledWith({ type: 'wp-html-picker', token, cmd: 'disable' }, '*')
    expect(screen.getByTestId('wiki-html-embed-pick')).toHaveAttribute('aria-pressed', 'false')
    expect(ed.state.selection).toBeInstanceOf(NodeSelection)
    expect((ed.state.selection as NodeSelection).node.type.name).toBe('wikiHtmlEmbed')
  })

  it('새 문서가 뜨면(ready) 고른 것을 비우고, 켜져 있었으면 다시 켜 보낸다', async () => {
    render(<Body markdown={BODY} editable />)
    const iframe = await waitFor(frame)
    const token = tokenOf(iframe)
    const postSpy = vi.spyOn(iframe.contentWindow!, 'postMessage')
    send(iframe.contentWindow, { token, event: 'state', enabled: true, items: [ITEM('가')] })
    send(iframe.contentWindow, { token, event: 'ready' })
    expect(screen.queryByTestId('wiki-html-embed-chip')).not.toBeInTheDocument()
    expect(postSpy).toHaveBeenLastCalledWith({ type: 'wp-html-picker', token, cmd: 'enable' }, '*')
  })
})

// 글자 고치기 iframe 의 토큰·요소 번호를 읽고, 그 iframe 이 보낸 것처럼 메시지를 보낸다.
const editTokenOf = (iframe: HTMLIFrameElement) => /<script data-wp-html-edit[^>]*>[\s\S]*?var TOKEN="([^"]+)"/.exec(iframe.getAttribute('srcdoc') ?? '')?.[1]
const indexOf = (iframe: HTMLIFrameElement, selector: string) => {
  const tpl = document.createElement('template')
  tpl.innerHTML = iframe.getAttribute('srcdoc') ?? ''
  return tpl.content.querySelector(selector)!.getAttribute('data-wp-src')!
}
const sendEdit = (iframe: HTMLIFrameElement, data: Record<string, unknown>) =>
  act(() => {
    window.dispatchEvent(
      new MessageEvent('message', { data: { type: 'wp-html-edit', token: editTokenOf(iframe), ...data }, source: iframe.contentWindow }),
    )
  })
const textEditButton = () => screen.getByTestId('wiki-html-embed-text-edit')
/** 글자 고치기를 켜고 새로 뜬 iframe(글자 고치기 스크립트를 실은)을 돌려준다. */
const startTextEdit = async () => {
  fireEvent.click(textEditButton())
  return waitFor(() => {
    const iframe = frame()
    expect(editTokenOf(iframe)).toBeTruthy()
    return iframe
  })
}
/** 지금 iframe 이 받은 마지막 flush 의 번호 — 「완료」의 답(flushed)에 싣는다. */
const lastFlushId = (postSpy: { mock: { calls: unknown[][] } }) =>
  postSpy.mock.calls
    .map(([data]) => data as { cmd?: string; id?: number })
    .filter((d) => d.cmd === 'flush')
    .at(-1)!.id!

// WP-1309 — 「글자 고치기」. iframe 안 클릭·서식·붙여넣기는 E2E(@input)가 보고, 여기서는 부모 쪽 배선을 본다:
// 켜면 번호를 단 소스 + 글자 고치기 스크립트로 iframe 을 다시 띄우고, 받은 고친 것을 소스에 한 거래로 되돌리며, 동료가 소스를 바꿨으면 덮지 않고 끝낸다.
describe('HTML 블록 글자 고치기', () => {
  const TEXT_SOURCE = '<h1 class="t">3분기 회고</h1>\n<div id="chart"></div>\n<script>document.getElementById("chart").textContent = "차트"</script>'
  const TEXT_BODY = ['앞 문단', '', '```html-embed', TEXT_SOURCE, '```'].join('\n')

  it('막대의 「글자 고치기」를 켜면 번호를 단 소스와 글자 고치기 스크립트로 다시 띄우고, 소스 편집은 끝낼 때까지 막는다', async () => {
    await mountEditor(TEXT_BODY, true)
    const btn = await screen.findByTestId('wiki-html-embed-text-edit')
    expect(btn).toHaveTextContent('글자 고치기')
    const iframe = await startTextEdit()
    const srcdoc = iframe.getAttribute('srcdoc') ?? ''
    expect(srcdoc).toMatch(/<h1 class="t" data-wp-src="\d+" data-wp-t="[0-9a-z]+">3분기 회고<\/h1>/)
    expect(srcdoc).toContain('<script data-wp-html-picker>')
    expect(iframe.getAttribute('sandbox')).not.toContain('allow-same-origin')
    expect(btn).toHaveAttribute('aria-pressed', 'true')
    expect(btn).toHaveTextContent('글자 고치기 완료')
    expect(screen.getByTestId('wiki-html-embed-toggle')).toBeDisabled()
    expect(screen.getByTestId('wiki-html-embed-text-edit-hint')).toHaveTextContent('글자를 눌러 바로 고칩니다')
  })

  it('받은 고친 글자는 소스(노드 글자)에 한 거래로 되돌린다 — 스크립트·편집 표지는 그대로·들어가지 않고, 완료하면 평소 문서로 돌아간다', async () => {
    const ed = await mountEditor(TEXT_BODY, true)
    const iframe = await startTextEdit()
    let steps = 0
    ed.on('transaction', ({ transaction }) => {
      if (transaction.docChanged) steps++
    })
    sendEdit(iframe, { event: 'edits', items: [{ ref: `s:${indexOf(iframe, 'h1')}`, html: '3분기 회고 <b>(최종)</b>' }] })
    const edited = TEXT_SOURCE.replace('3분기 회고</h1>', '3분기 회고 <b>(최종)</b></h1>')
    expect(embedSources(ed)).toEqual([edited])
    expect(steps).toBe(1)
    // 같은 것을 다시 받으면 바꾸지 않는다.
    sendEdit(iframe, { event: 'edits', items: [{ ref: `s:${indexOf(iframe, 'h1')}`, html: '3분기 회고 <b>(최종)</b>' }] })
    expect(steps).toBe(1)
    // 완료 — iframe 에 남은 입력을 받고(flush), 평소 문서(고친 소스·번호 없음)로 돌아간다.
    const postSpy = vi.spyOn(iframe.contentWindow!, 'postMessage')
    fireEvent.click(screen.getByTestId('wiki-html-embed-text-edit'))
    expect(postSpy).toHaveBeenCalledWith({ type: 'wp-html-edit', token: editTokenOf(iframe), cmd: 'flush', id: expect.any(Number) }, '*')
    sendEdit(iframe, {
      event: 'edits',
      items: [{ ref: `s:${indexOf(iframe, 'h1')}`, html: '3분기 회고 <b>(최종)</b>' }],
      flushed: lastFlushId(postSpy),
    })
    await waitFor(() => expect(screen.getByTestId('wiki-html-embed-text-edit')).toHaveAttribute('aria-pressed', 'false'))
    await waitFor(() => expect(frame().getAttribute('srcdoc')).toContain('3분기 회고 <b>(최종)</b></h1>'))
    // 번호 속성이 없다(고르기 스크립트가 걷을 표지 이름 목록 글자는 늘 있다).
    expect(frame().getAttribute('srcdoc')).not.toContain('data-wp-src="')
    expect(screen.getByTestId('wiki-html-embed-toggle')).toBeEnabled()
  })

  it('켜 있는 동안 동료가 소스를 바꿨으면 덮지 않고 글자 고치기를 끝내며 알린다', async () => {
    const ed = await mountEditor(TEXT_BODY, true)
    const iframe = await startTextEdit()
    vi.mocked(toast.info).mockClear()
    // 동료 편집 — 블록 소스 끝에 글자를 넣는다.
    const pos = embedTextPos(ed)
    act(() => {
      ed.view.dispatch(ed.state.tr.insertText('<p>동료</p>', pos + TEXT_SOURCE.length))
    })
    sendEdit(iframe, { event: 'edits', items: [{ ref: `s:${indexOf(iframe, 'h1')}`, html: '내 고침' }] })
    expect(embedSources(ed)).toEqual([`${TEXT_SOURCE}<p>동료</p>`])
    expect(toast.info).toHaveBeenCalledWith(TEXT_EDIT_CONFLICT_MESSAGE)
    await waitFor(() => expect(screen.getByTestId('wiki-html-embed-text-edit')).toHaveAttribute('aria-pressed', 'false'))
  })

  /** 폭이 바뀜 — iframe 을 옮기고 새 창의 글자 고치기 스크립트가 ready 를 보낸 것까지. */
  const resize = () => {
    moveIframe(frame())
    sendEdit(frame(), { event: 'ready' })
  }
  /** 지금 iframe 의 제목을 고친 것으로 알린다. */
  const editHeading = (html: string) => sendEdit(frame(), { event: 'edits', items: [{ ref: 's:' + indexOf(frame(), 'h1'), html }] })
  const headingReplaced = (title: string) => TEXT_SOURCE.replace('3분기 회고</h1>', title + '</h1>')
  /** 고르기가 제목을 골랐을 때 알리는 항목. */
  const PICKED = { path: 'h1:nth-of-type(1)', tag: 'h1', kind: '제목', text: '3분기 회고', html: '<h1>', rect: { x: 0, y: 0, width: 10, height: 10 } }

  it('폭이 바뀌어 iframe 이 새 창으로 다시 떠도 고친 글자가 남고, 같은 곳을 이어 고친 것까지 소스에 들어간다(WP-3488)', async () => {
    const ed = await mountEditor(TEXT_BODY, true)
    await startTextEdit()
    editHeading('회고 (1)')
    resize()
    expect(frame().getAttribute('srcdoc')).toContain('회고 (1)</h1>')
    expect(textEditButton()).toHaveAttribute('aria-pressed', 'true')
    editHeading('회고 (1) (2)')
    expect(embedSources(ed)).toEqual([headingReplaced('회고 (1) (2)')])
    // 되풀이해도 매번 그때까지 고친 것이 남는다.
    resize()
    expect(frame().getAttribute('srcdoc')).toContain('회고 (1) (2)</h1>')
    editHeading('회고 (1) (2) (3)')
    expect(embedSources(ed)).toEqual([headingReplaced('회고 (1) (2) (3)')])
    expect(embedSources(ed)[0]).not.toContain('data-wp-')
  })

  it('친 직후 폭이 바뀌어도 방금 친 글자가 새 화면과 소스에 있다(WP-3505)', async () => {
    const ed = await mountEditor(TEXT_BODY, true)
    await startTextEdit()
    editHeading('회고 가')
    // 1초 안에 이어 친 글자 — 부모 훅이 아직 모으는 중이라 소스에는 없다.
    editHeading('회고 가나다')
    resize()
    expect(frame().getAttribute('srcdoc')).toContain('회고 가나다</h1>')
    expect(embedSources(ed)).toEqual([headingReplaced('회고 가나다')])
  })

  it('모으는 중에 동료가 고치고 폭이 바뀌면 덮지 않고 한 번만 알린다(WP-3505)', async () => {
    const ed = await mountEditor(TEXT_BODY, true)
    await startTextEdit()
    editHeading('내 가')
    editHeading('내 가나다')
    vi.mocked(toast.info).mockClear()
    act(() => {
      ed.view.dispatch(ed.state.tr.insertText('<p>동료</p>', embedTextPos(ed) + headingReplaced('내 가').length))
    })
    resize()
    expect(toast.info).toHaveBeenCalledTimes(1)
    expect(embedSources(ed)).toEqual([headingReplaced('내 가') + '<p>동료</p>'])
  })

  it('한 자도 고치지 않고 폭이 바뀌어도 iframe 을 다시 띄우고 그 뒤 고친 글자가 들어간다(WP-3488)', async () => {
    const ed = await mountEditor(TEXT_BODY, true)
    const before = await startTextEdit()
    resize()
    expect(frame()).not.toBe(before)
    editHeading('나중 고침')
    expect(embedSources(ed)).toEqual([headingReplaced('나중 고침')])
  })

  it('동료가 블록을 고친 뒤 폭이 바뀌면 덮지 않고 글자 고치기를 끝내며 알린다(WP-3488)', async () => {
    const ed = await mountEditor(TEXT_BODY, true)
    await startTextEdit()
    vi.mocked(toast.info).mockClear()
    const pos = embedTextPos(ed)
    act(() => {
      ed.view.dispatch(ed.state.tr.insertText('<p>동료</p>', pos + TEXT_SOURCE.length))
    })
    resize()
    expect(toast.info).toHaveBeenCalledTimes(1)
    expect(toast.info).toHaveBeenCalledWith(TEXT_EDIT_CONFLICT_MESSAGE)
    await waitFor(() => expect(textEditButton()).toHaveAttribute('aria-pressed', 'false'))
    expect(embedSources(ed)).toEqual([TEXT_SOURCE + '<p>동료</p>'])
  })

  it('「글자 고치기 완료」가 답을 기다리는 사이 폭이 바뀌어도 받은 고침이 남고 끝난다(WP-3488)', async () => {
    const ed = await mountEditor(TEXT_BODY, true)
    await startTextEdit()
    editHeading('받은 고침')
    vi.mocked(toast.info).mockClear()
    vi.mocked(toast.warning).mockClear()
    fireEvent.click(textEditButton()) // flush 답은 보내지 않는다
    resize()
    // 다시 띄우며 기다리던 flush 를 바로 풀어 준다 — 시간 초과(500ms)를 기다리지 않는다.
    await act(async () => {})
    expect(textEditButton()).toHaveAttribute('aria-pressed', 'false')
    expect(embedSources(ed)).toEqual([headingReplaced('받은 고침')])
    expect(toast.info).not.toHaveBeenCalled() // 충돌이 아니라 정상 완료
    // 옛 창의 답은 오지 않으니 끝내되 확인해 달라고 알린다(WP-3588).
    expect(toast.warning).toHaveBeenCalledExactlyOnceWith(TEXT_EDIT_RELOADED_MESSAGE, expect.anything())
  })

  /** 블록을 띄우고 내릴 수 있게 render 결과와 편집기를 함께 돌려준다. */
  const mountUnmountable = async (markdown = TEXT_BODY) => {
    let ed: Editor | null = null
    const view = render(<Body markdown={markdown} editable onEditor={(e) => (ed = e)} />)
    await waitFor(() => expect(ed).not.toBeNull())
    return { ed: ed!, unmount: view.unmount }
  }
  /** 「완료」를 눌렀지만 문서가 답하지 않아 알림이 뜰 때까지 기다린다. */
  const waitForUnanswered = () =>
    waitFor(() => expect(toast.warning).toHaveBeenCalledWith(TEXT_EDIT_UNANSWERED_MESSAGE, expect.anything()), { timeout: 3000 })

  it('친 직후 노트를 떠나도 방금 친 글자까지 소스에 들어간다(WP-3588)', async () => {
    const { ed, unmount } = await mountUnmountable()
    await startTextEdit()
    editHeading('회고 가')
    // 이어 친 글자 — 부모 훅이 아직 모으는 중이라 소스에는 없다.
    editHeading('회고 가나다')
    expect(embedSources(ed)).toEqual([headingReplaced('회고 가')])
    unmount()
    expect(embedSources(ed)).toEqual([headingReplaced('회고 가나다')])
  })

  it('같은 소스의 블록이 앞에 있어도 떠날 때 고친 블록만 바뀐다(WP-3588)', async () => {
    const block = ['```html-embed', TEXT_SOURCE, '```'].join('\n')
    const { ed, unmount } = await mountUnmountable([block, '', block].join('\n'))
    const second = () => screen.getAllByTestId('wiki-html-embed-frame')[1] as HTMLIFrameElement
    await waitFor(() => expect(screen.getAllByTestId('wiki-html-embed-text-edit')).toHaveLength(2))
    fireEvent.click(screen.getAllByTestId('wiki-html-embed-text-edit')[1])
    await waitFor(() => expect(editTokenOf(second())).toBeTruthy())
    for (const title of ['회고 가', '회고 가나다']) {
      sendEdit(second(), { event: 'edits', items: [{ ref: 's:' + indexOf(second(), 'h1'), html: title }] })
    }
    unmount()
    expect(embedSources(ed)).toEqual([TEXT_SOURCE, headingReplaced('회고 가나다')])
  })

  it('친 직후 편집할 수 없게 돼도 방금 친 글자까지 소스에 들어간다(WP-3588)', async () => {
    const ed = await mountEditor(TEXT_BODY, true)
    await startTextEdit()
    editHeading('회고 가')
    editHeading('회고 가나다')
    act(() => ed.setEditable(false))
    expect(embedSources(ed)).toEqual([headingReplaced('회고 가나다')])
    act(() => ed.setEditable(true))
    expect(textEditButton()).toHaveAttribute('aria-pressed', 'false')
    expect(frame().getAttribute('srcdoc')).toContain('회고 가나다</h1>')
  })

  it('모으는 중에 동료가 고친 뒤 떠나면 덮지 않고 알린다(WP-3588)', async () => {
    const { ed, unmount } = await mountUnmountable()
    await startTextEdit()
    editHeading('내 가')
    editHeading('내 가나다')
    vi.mocked(toast.info).mockClear()
    act(() => {
      ed.view.dispatch(ed.state.tr.insertText('<p>동료</p>', embedTextPos(ed) + headingReplaced('내 가').length))
    })
    unmount()
    expect(embedSources(ed)).toEqual([headingReplaced('내 가') + '<p>동료</p>'])
    expect(toast.info).toHaveBeenCalledExactlyOnceWith(TEXT_EDIT_CONFLICT_MESSAGE)
  })

  it('모으는 중에 블록이 지워지면 아무것도 쓰지 않는다(WP-3588)', async () => {
    const ed = await mountEditor(TEXT_BODY, true)
    await startTextEdit()
    editHeading('회고 가')
    editHeading('회고 가나다')
    vi.mocked(toast.info).mockClear()
    act(() => {
      const at = embedTextPos(ed) - 1
      ed.view.dispatch(ed.state.tr.delete(at, at + ed.state.doc.nodeAt(at)!.nodeSize))
    })
    expect(embedSources(ed)).toEqual([])
    expect(ed.getText()).not.toContain('회고 가나다')
    expect(toast.info).not.toHaveBeenCalled()
  })

  it('문서가 답하지 않으면 끝내지 않고 알리고, 답하면 다시 눌러 끝낸다(WP-3588)', async () => {
    const ed = await mountEditor(TEXT_BODY, true)
    const iframe = await startTextEdit()
    editHeading('회고 가')
    vi.mocked(toast.warning).mockClear()
    vi.mocked(toast.dismiss).mockClear()
    const postSpy = vi.spyOn(iframe.contentWindow!, 'postMessage')
    fireEvent.click(textEditButton())
    await waitForUnanswered()
    expect(toast.warning).toHaveBeenCalledExactlyOnceWith(TEXT_EDIT_UNANSWERED_MESSAGE, {
      id: expect.any(String),
      duration: 10_000,
      action: { label: '그대로 마치기', onClick: expect.any(Function) },
    })
    expect(textEditButton()).toHaveAttribute('aria-pressed', 'true')
    fireEvent.click(textEditButton())
    sendEdit(frame(), {
      event: 'edits',
      items: [{ ref: 's:' + indexOf(frame(), 'h1'), html: '회고 가나다' }],
      flushed: lastFlushId(postSpy),
    })
    await waitFor(() => expect(textEditButton()).toHaveAttribute('aria-pressed', 'false'))
    expect(embedSources(ed)).toEqual([headingReplaced('회고 가나다')])
    expect(toast.dismiss).toHaveBeenCalledWith(vi.mocked(toast.warning).mock.calls[0][1]!.id)
  })

  it('답하지 않을 때 알림의 「그대로 마치기」로 끝낼 수 있다(WP-3588)', async () => {
    const ed = await mountEditor(TEXT_BODY, true)
    await startTextEdit()
    editHeading('받은 고침')
    vi.mocked(toast.warning).mockClear()
    fireEvent.click(textEditButton())
    await waitForUnanswered()
    const { action } = vi.mocked(toast.warning).mock.calls[0][1] as unknown as { action: { onClick: () => void } }
    act(() => action.onClick())
    expect(textEditButton()).toHaveAttribute('aria-pressed', 'false')
    expect(embedSources(ed)).toEqual([headingReplaced('받은 고침')])
  })

  it('「AI로 고치기」도 문서가 답하지 않으면 칸을 열지 않는다(WP-3588)', async () => {
    render(
      <WikiHtmlEmbedAiProvider value={{ pageId: 7, commit: async () => true }}>
        <Body markdown={TEXT_BODY} editable />
      </WikiHtmlEmbedAiProvider>,
    )
    await screen.findByTestId('wiki-html-embed-text-edit')
    await startTextEdit()
    editHeading('회고 가')
    vi.mocked(toast.warning).mockClear()
    fireEvent.click(screen.getByTestId('wiki-html-embed-ai-toggle'))
    await waitForUnanswered()
    expect(screen.queryByTestId('wiki-html-embed-ai')).not.toBeInTheDocument()
    expect(textEditButton()).toHaveAttribute('aria-pressed', 'true')
  })

  it('문서가 스스로 다른 화면으로 바뀌었으면 답이 없어도 끝난다(WP-3588)', async () => {
    const ed = await mountEditor(TEXT_BODY, true)
    await startTextEdit()
    sendEdit(frame(), { event: 'ready' })
    editHeading('받은 고침')
    fireEvent.load(frame())
    sendEdit(frame(), { event: 'leave' })
    fireEvent.load(frame())
    vi.mocked(toast.warning).mockClear()
    fireEvent.click(textEditButton())
    await waitFor(() => expect(textEditButton()).toHaveAttribute('aria-pressed', 'false'), { timeout: 3000 })
    expect(toast.warning).not.toHaveBeenCalled()
    expect(embedSources(ed)).toEqual([headingReplaced('받은 고침')])
  })

  it('답을 기다리는 사이 동료 편집으로 끝나거나 화면을 떠나면 경고하지 않는다(WP-3588)', async () => {
    const { ed, unmount } = await mountUnmountable()
    await startTextEdit()
    editHeading('내 가')
    vi.mocked(toast.warning).mockClear()
    fireEvent.click(textEditButton()) // flush 답은 보내지 않는다
    act(() => {
      ed.view.dispatch(ed.state.tr.insertText('<p>동료</p>', embedTextPos(ed) + headingReplaced('내 가').length))
    })
    // 다음 입력이 동료 편집을 알아채 끝낸다.
    editHeading('내 가나')
    resize()
    await waitFor(() => expect(textEditButton()).toHaveAttribute('aria-pressed', 'false'))
    await startTextEdit()
    editHeading('받은 고침')
    fireEvent.click(textEditButton())
    unmount()
    await act(async () => new Promise((resolve) => setTimeout(resolve, HTML_TEXT_EDIT_FLUSH_GIVE_UP_MS + 100)))
    expect(toast.warning).not.toHaveBeenCalled()
  })

  it('답을 기다리는 사이 편집이 꺼지면 경고하지 않는다(WP-3588)', async () => {
    const ed = await mountEditor(TEXT_BODY, true)
    await startTextEdit()
    editHeading('받은 고침')
    vi.mocked(toast.warning).mockClear()
    fireEvent.click(textEditButton()) // flush 답은 보내지 않는다
    act(() => ed.setEditable(false))
    await act(async () => {})
    expect(toast.warning).not.toHaveBeenCalled()
    expect(embedSources(ed)).toEqual([headingReplaced('받은 고침')])
  })

  /** 새로고침·탭 닫기 — 브라우저가 묻게 됐는지(preventDefault)를 돌려준다. */
  const beforeUnload = () => {
    const e = new Event('beforeunload', { cancelable: true })
    act(() => void window.dispatchEvent(e))
    return e.defaultPrevented
  }

  /** 읽기 전용이 된 서버가 입력을 버리는 노트 화면 — rejected 로 버렸는지를 정한다. */
  const mountWithSync = async (rejected: () => boolean) => {
    let ed: Editor | null = null
    render(
      <WikiInputRejectedProvider isRejected={rejected}>
        <Body markdown={TEXT_BODY} editable onEditor={(e) => (ed = e)} />
      </WikiInputRejectedProvider>,
    )
    await waitFor(() => expect(ed).not.toBeNull())
    vi.mocked(toast.warning).mockClear()
    return ed!
  }

  it('편집이 꺼질 때 서버가 마지막 글자를 버렸으면 저장되지 않았다고 알린다(WP-3588)', async () => {
    // 모으던 글자를 넣은 뒤에야 버려진 입력이 생긴다 — 넣기 전에 물으면 놓친다.
    const ed: Editor = await mountWithSync(() => embedSources(ed)[0] === headingReplaced('회고 가나다'))
    await startTextEdit()
    editHeading('회고 가')
    editHeading('회고 가나다')
    act(() => ed.setEditable(false))
    expect(embedSources(ed)).toEqual([headingReplaced('회고 가나다')])
    expect(toast.warning).toHaveBeenCalledExactlyOnceWith(TEXT_EDIT_REJECTED_MESSAGE, expect.anything())
    // 글자가 이 화면에만 남아 있는 동안 새로고침을 묻고, 편집이 돌아오면(동기화가 다시 보낸다) 묻지 않는다.
    expect(beforeUnload()).toBe(true)
    act(() => ed.setEditable(true))
    expect(beforeUnload()).toBe(false)
  })

  it('편집이 꺼져도 버려진 글자가 없거나 글자 고치기 중이 아니면 알리지 않는다(WP-3588)', async () => {
    let rejected = false
    const ed = await mountWithSync(() => rejected)
    await startTextEdit()
    editHeading('회고 가')
    act(() => ed.setEditable(false)) // 버전 미리보기로 가려짐 등 — 글자는 서버로 간다
    act(() => ed.setEditable(true))
    rejected = true
    act(() => ed.setEditable(false))
    expect(toast.warning).not.toHaveBeenCalled()
  })

  it('친 직후 새로고침하면 모으던 글자를 먼저 넣고, 못 보낸 입력이 생겼으면 묻는다(WP-3588)', async () => {
    const ed = await mountEditor(TEXT_BODY, true)
    const unregister = registerUnsavedInputSource(() => embedSources(ed)[0] === headingReplaced('회고 가나다'))
    try {
      await startTextEdit()
      editHeading('회고 가')
      expect(beforeUnload()).toBe(false) // 모으던 것도 못 보낸 것도 없다
      editHeading('회고 가나다')
      expect(embedSources(ed)).toEqual([headingReplaced('회고 가')])
      expect(beforeUnload()).toBe(true)
      expect(embedSources(ed)).toEqual([headingReplaced('회고 가나다')])
    } finally {
      unregister()
    }
  })

  it('beforeunload 없이 화면이 닫혀도(pagehide) 모으던 글자를 넣는다(WP-3588)', async () => {
    const ed = await mountEditor(TEXT_BODY, true)
    await startTextEdit()
    editHeading('회고 가')
    editHeading('회고 가나다')
    act(() => void window.dispatchEvent(new Event('pagehide')))
    expect(embedSources(ed)).toEqual([headingReplaced('회고 가나다')])
  })

  it('「다시 올리기」는 글자 고치기를 먼저 끝내고 창을 연다 — 바꾼 뒤 옛 화면에 이어 쓰지 않는다(WP-3588)', async () => {
    const ed = await mountEditor(TEXT_BODY, true)
    const iframe = await startTextEdit()
    editHeading('회고 가')
    act(() => void ed.commands.setNodeSelection(embedTextPos(ed) - 1))
    const postSpy = vi.spyOn(iframe.contentWindow!, 'postMessage')
    fireEvent.click(await screen.findByTestId('wiki-html-embed-reupload'))
    expect(screen.queryByTestId('wiki-html-embed-reupload-dialog')).not.toBeInTheDocument()
    sendEdit(iframe, {
      event: 'edits',
      items: [{ ref: 's:' + indexOf(iframe, 'h1'), html: '회고 가나다' }],
      flushed: lastFlushId(postSpy),
    })
    const dialog = await screen.findByTestId('wiki-html-embed-reupload-dialog')
    expect(screen.getByTestId('wiki-html-embed')).not.toHaveAttribute('data-text-edit')
    expect(embedSources(ed)).toEqual([headingReplaced('회고 가나다')])
    fireEvent.change(within(dialog).getByTestId('wiki-html-embed-reupload-text'), { target: { value: '<h1>새 파일</h1>' } })
    fireEvent.click(within(dialog).getByTestId('wiki-html-embed-reupload-apply'))
    expect(embedSources(ed)).toEqual(['<h1>새 파일</h1>'])
  })

  it('「AI로 고치기」에서 뜬 알림의 「그대로 마치기」는 끝낸 뒤 AI 칸을 연다(WP-3588)', async () => {
    render(
      <WikiHtmlEmbedAiProvider value={{ pageId: 7, commit: async () => true }}>
        <Body markdown={TEXT_BODY} editable />
      </WikiHtmlEmbedAiProvider>,
    )
    await screen.findByTestId('wiki-html-embed-text-edit')
    await startTextEdit()
    editHeading('회고 가')
    vi.mocked(toast.warning).mockClear()
    fireEvent.click(screen.getByTestId('wiki-html-embed-ai-toggle'))
    await waitForUnanswered()
    const { action } = vi.mocked(toast.warning).mock.calls[0][1] as unknown as { action: { onClick: () => void } }
    act(() => action.onClick())
    expect(textEditButton()).toHaveAttribute('aria-pressed', 'false')
    expect(screen.getByTestId('wiki-html-embed-ai')).toBeInTheDocument()
  })

  it('폭이 바뀐 뒤에도 높이 보고와 고른 요소를 이어 받는다(WP-3488)', async () => {
    await mountEditor(TEXT_BODY, true)
    await startTextEdit()
    sendPickerMessage(frame(), { event: 'state', enabled: true, items: [PICKED] })
    expect(screen.getAllByTestId('wiki-html-embed-chip')).toHaveLength(1)
    // WebKit 의 순서(실측): 옮긴 iframe 의 load → 새 창(옛 기준 문서)의 고르기 ready → 글자 고치기 ready.
    moveIframe(frame())
    fireEvent.load(frame())
    sendPickerMessage(frame(), { event: 'ready' })
    sendEdit(frame(), { event: 'ready' })
    expect(screen.getAllByTestId('wiki-html-embed-chip')).toHaveLength(1)
    const postSpy = vi.spyOn(frame().contentWindow!, 'postMessage')
    sendPickerMessage(frame(), { event: 'ready' })
    expect(postSpy).toHaveBeenCalledWith(expect.objectContaining({ type: 'wp-html-picker', cmd: 'restore' }), '*')
    expect(screen.getAllByTestId('wiki-html-embed-chip')).toHaveLength(1)
    act(() => {
      window.dispatchEvent(new MessageEvent('message', { data: { type: 'wp-html-embed-height', height: 321 }, source: frame().contentWindow }))
    })
    expect(frame().style.height).toBe('321px')
    // 고르기를 켠 채 다시 떴으니 새 문서의 글자 고치기에 멈춤을 다시 보낸다.
    postSpy.mockClear()
    sendEdit(frame(), { event: 'ready' })
    expect(postSpy).toHaveBeenCalledWith(expect.objectContaining({ type: 'wp-html-edit', cmd: 'pause' }), '*')
  })

  it('글자 고치기를 켜지 않은 블록은 iframe 이 새 창이 되면 load 때 통로를 다시 붙인다(WP-3488)', async () => {
    await mountEditor(TEXT_BODY, true)
    await waitFor(frame)
    moveIframe(frame())
    fireEvent.load(frame())
    sendPickerMessage(frame(), { event: 'state', enabled: true, items: [PICKED] })
    expect(screen.getAllByTestId('wiki-html-embed-chip')).toHaveLength(1)
  })

  it('고르기만 켠 블록이 새 창이 되면 ready 를 놓쳐도 고른 요소를 되살린다(WP-3488)', async () => {
    await mountEditor(TEXT_BODY, true)
    await waitFor(frame)
    sendPickerMessage(frame(), { event: 'state', enabled: true, items: [PICKED] })
    // Chromium·Firefox 의 순서: 새 창의 ready 가 load 보다 먼저 와 통로가 옛 창만 듣는 사이 지나간다 — 그래서 보내지 않는다.
    moveIframe(frame())
    const postSpy = vi.spyOn(frame().contentWindow!, 'postMessage')
    fireEvent.load(frame())
    expect(postSpy).toHaveBeenCalledWith(expect.objectContaining({ type: 'wp-html-picker', cmd: 'restore', items: [PICKED] }), '*')
    expect(screen.getAllByTestId('wiki-html-embed-chip')).toHaveLength(1)
    // WebKit 의 순서: load 뒤에 ready 가 온다 — 고른 것을 비우지 않고 다시 고르게 한다.
    postSpy.mockClear()
    sendPickerMessage(frame(), { event: 'ready' })
    expect(postSpy).toHaveBeenCalledWith(expect.objectContaining({ type: 'wp-html-picker', cmd: 'restore', items: [PICKED] }), '*')
    expect(screen.getAllByTestId('wiki-html-embed-chip')).toHaveLength(1)
  })

  it('고르기만 켜고 고른 것이 없으면 새 창에 켜기만 다시 보내고, 꺼져 있으면 아무 고르기 명령도 보내지 않는다(WP-3488)', async () => {
    await mountEditor(TEXT_BODY, true)
    await waitFor(frame)
    const pickerCommands = () => {
      moveIframe(frame())
      const postSpy = vi.spyOn(frame().contentWindow!, 'postMessage')
      fireEvent.load(frame())
      return postSpy.mock.calls.map(([data]) => data as { type: string; cmd?: string }).filter((d) => d.type === 'wp-html-picker').map((d) => d.cmd)
    }
    expect(pickerCommands()).toEqual([])
    fireEvent.click(screen.getByTestId('wiki-html-embed-pick'))
    expect(pickerCommands()).toEqual(['enable'])
  })

  it('새 창에서 되살린 뒤 소스가 바뀌어 새 문서가 뜨면 전처럼 고른 것을 비운다(WP-3488)', async () => {
    const ed = await mountEditor(TEXT_BODY, true)
    await waitFor(frame)
    sendPickerMessage(frame(), { event: 'state', enabled: true, items: [PICKED] })
    moveIframe(frame())
    fireEvent.load(frame())
    const before = frame()
    act(() => {
      ed.view.dispatch(ed.state.tr.insertText('<p>동료</p>', embedTextPos(ed) + TEXT_SOURCE.length))
    })
    await waitFor(() => expect(frame()).not.toBe(before), { timeout: REMOTE_PREVIEW_DEBOUNCE_MS + 3000 })
    sendPickerMessage(frame(), { event: 'ready' })
    expect(screen.queryByTestId('wiki-html-embed-chip')).not.toBeInTheDocument()
  })

  it('글자 고치기 중 편집 권한이 꺼졌다 켜지면 글자 고치기가 끝나 있고, 앞서 고친 글자가 화면과 소스에 남는다(WP-3488)', async () => {
    const ed = await mountEditor(TEXT_BODY, true)
    await startTextEdit()
    editHeading('회고 (1)')
    act(() => ed.setEditable(false))
    act(() => ed.setEditable(true))
    expect(frame().getAttribute('srcdoc')).toContain('회고 (1)</h1>')
    expect(textEditButton()).toHaveAttribute('aria-pressed', 'false')
    // 다시 켜면 지금 소스가 기준이다 — 다른 곳을 고쳐도 앞 고침을 덮지 않는다.
    await startTextEdit()
    sendEdit(frame(), { event: 'edits', items: [{ ref: 's:' + indexOf(frame(), 'h1'), html: '회고 (1) (2)' }] })
    expect(embedSources(ed)).toEqual([headingReplaced('회고 (1) (2)')])
  })

  it('고르기를 켜면 글자 고치기를 멈추고, 끄면 다시 켠다 — 소스 칸을 연 동안은 「글자 고치기」가 없다', async () => {
    await mountEditor(TEXT_BODY, true)
    const iframe = await startTextEdit()
    const postSpy = vi.spyOn(iframe.contentWindow!, 'postMessage')
    fireEvent.click(screen.getByTestId('wiki-html-embed-pick'))
    expect(postSpy).toHaveBeenCalledWith({ type: 'wp-html-edit', token: editTokenOf(iframe), cmd: 'pause' }, '*')
    fireEvent.click(screen.getByTestId('wiki-html-embed-pick'))
    expect(postSpy).toHaveBeenLastCalledWith({ type: 'wp-html-edit', token: editTokenOf(iframe), cmd: 'resume' }, '*')
  })

  it('소스 칸을 열면 「글자 고치기」 단추가 없다', async () => {
    await mountEditor(TEXT_BODY, true)
    fireEvent.click(await screen.findByTestId('wiki-html-embed-toggle'))
    expect(screen.queryByTestId('wiki-html-embed-text-edit')).not.toBeInTheDocument()
  })

  /** 블록 화면의 글자를 누른 것처럼 — iframe 이 포커스를 받고 창이 blur 된다. */
  const focusFrame = (iframe = frame()) =>
    act(async () => {
      iframe.focus()
      window.dispatchEvent(new Event('blur'))
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
  /** index 번째 블록(기본은 첫 블록)의 「완료」를 누르고 블록 문서의 답까지 보낸다. */
  const completeTextEdit = async (index = 0) => {
    const button = screen.getAllByTestId('wiki-html-embed-text-edit')[index]
    const iframe = screen.getAllByTestId<HTMLIFrameElement>('wiki-html-embed-frame')[index]
    const postSpy = vi.spyOn(iframe.contentWindow!, 'postMessage')
    fireEvent.click(button)
    sendEdit(iframe, { event: 'edits', items: [], flushed: lastFlushId(postSpy) })
    await waitFor(() => expect(button).toHaveAttribute('aria-pressed', 'false'))
  }
  /** 동료가 소스를 바꾸고, 다음 입력이 그것을 알아채 글자 고치기를 끝낸다. */
  const endByColleague = (ed: Editor) => {
    act(() => {
      ed.view.dispatch(ed.state.tr.insertText('<p>동료</p>', embedTextPos(ed) + TEXT_SOURCE.length))
    })
    editHeading('내 고침')
    expect(textEditButton()).toHaveAttribute('aria-pressed', 'false')
  }
  /** 「완료」의 답이 없어 뜬 알림의 「그대로 마치기」를 누른다 — 누른 알림 단추가 포커스를 쥔 상태를 흉내 낸다. */
  const endByToast = async (focusBefore?: HTMLElement) => {
    editHeading('받은 고침')
    vi.mocked(toast.warning).mockClear()
    fireEvent.click(textEditButton())
    await waitForUnanswered()
    const { action } = vi.mocked(toast.warning).mock.calls[0][1] as unknown as { action: { onClick: () => void } }
    const toastButton = document.body.appendChild(document.createElement('button'))
    act(() => toastButton.focus())
    // sonner 처럼 단추에서 포커스가 빠지는 그 자리에서 알림 앞에 있던 칸으로 돌려준다.
    if (focusBefore) toastButton.addEventListener('blur', () => focusBefore.focus())
    act(() => action.onClick())
    toastButton.remove()
    expect(textEditButton()).toHaveAttribute('aria-pressed', 'false')
  }

  it('글자를 고치고 「완료」하면 편집기로 포커스가 돌아온다(WP-3641)', async () => {
    const ed = await mountEditor(TEXT_BODY, true)
    await startTextEdit()
    await focusFrame()
    editHeading('회고 가')
    await completeTextEdit()
    expect(ed.view.hasFocus()).toBe(true)
  })

  it('키보드로 「완료」해도 편집기로 포커스가 돌아온다(WP-3641)', async () => {
    const ed = await mountEditor(TEXT_BODY, true)
    await screen.findByTestId('wiki-html-embed-text-edit')
    act(() => {
      ed.view.focus()
      ed.commands.setNodeSelection(embedTextPos(ed) - 1)
    })
    await startTextEdit()
    await focusFrame()
    act(() => textEditButton().focus())
    await completeTextEdit()
    expect(ed.view.hasFocus()).toBe(true)
  })

  /** 블록 화면에서 치던 중에 동료 편집으로 끝낸다 — iframe 이 새로 떠 포커스는 body 로 빠진다. */
  const endByColleagueWhileTyping = async () => {
    const ed = await mountEditor(TEXT_BODY, true)
    await startTextEdit()
    await focusFrame()
    endByColleague(ed)
    expect(document.activeElement).toBe(document.body)
    return ed
  }
  const pressUndo = () => fireEvent.keyDown(document.activeElement!, { key: 'z', code: 'KeyZ', ctrlKey: true })

  it('치던 중에 동료가 고쳐 끝나면 오래 쉰 뒤의 Backspace 도 블록을 지우지 않고, Esc 를 누르면 편집기로 돌아온다(WP-3641)', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      const ed = await endByColleagueWhileTyping()
      await act(async () => {
        await vi.advanceTimersByTimeAsync(60_000)
      })
      for (const init of [{ key: 'Backspace' }, { key: 'Backspace', ctrlKey: true }, { key: 'Delete' }, { key: 'Enter' }]) {
        fireEvent.keyDown(document.activeElement!, init)
        expect(ed.view.hasFocus()).toBe(false)
      }
      expect(embedSources(ed)).toHaveLength(1)
      fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
      expect(ed.view.hasFocus()).toBe(true)
    } finally {
      vi.useRealTimers()
    }
  })

  it('치던 중에 동료가 고쳐 끝난 뒤의 Ctrl+Z 는 편집기로 돌아와 그 키를 처리한다(WP-3641)', async () => {
    const ed = await endByColleagueWhileTyping()
    const undoKey = vi.fn(() => true)
    ed.registerPlugin(keymap({ 'Mod-z': undoKey }))
    fireEvent.keyDown(document.body, { key: 'Control', ctrlKey: true })
    // 처리한 키는 브라우저 기본 되돌리기로 이어지지 않게 막는다(fireEvent 는 막혔으면 false)
    expect(pressUndo()).toBe(false)
    expect(ed.view.hasFocus()).toBe(true)
    expect(undoKey).toHaveBeenCalledTimes(1)
  })

  it('글자를 누르지 않은 채 동료 편집으로 끝나도 저절로 돌려주지 않는다(WP-3641)', async () => {
    const ed = await mountEditor(TEXT_BODY, true)
    await screen.findByTestId('wiki-html-embed-text-edit')
    act(() => {
      ed.view.focus()
      ed.commands.setNodeSelection(embedTextPos(ed) - 1)
    })
    await startTextEdit()
    endByColleague(ed)
    expect(ed.view.hasFocus()).toBe(false)
    pressUndo()
    expect(ed.view.hasFocus()).toBe(true)
  })

  it('동료 편집으로 끝난 뒤 노트 밖을 누르면(글자 선택) 되돌리기를 눌러도 포커스를 가져가지 않는다(WP-3641)', async () => {
    const ed = await endByColleagueWhileTyping()
    fireEvent.pointerDown(document.body)
    pressUndo()
    expect(ed.view.hasFocus()).toBe(false)
  })

  it('동료 편집으로 끝난 뒤 다른 칸으로 옮기면 그 칸에 남긴다(WP-3641)', async () => {
    await endByColleagueWhileTyping()
    const input = document.body.appendChild(document.createElement('input'))
    try {
      act(() => input.focus())
      pressUndo()
      expect(document.activeElement).toBe(input)
    } finally {
      input.remove()
    }
  })

  it('동료 편집으로 끝난 뒤 글자 고치기를 다시 켜면 편집기에 주지 않는다(WP-3641)', async () => {
    const ed = await endByColleagueWhileTyping()
    await startTextEdit()
    pressUndo()
    expect(ed.view.hasFocus()).toBe(false)
  })

  /** 같은 편집기에 블록을 하나 더 넣고 그 블록의 글자 고치기를 켠다. 두 블록의 글자 고치기 단추를 돌려준다. */
  const startSecondBlock = async (ed: Editor) => {
    act(() => {
      // 글자가 같은 블록을 넣으면 ProseMirror 가 앞 블록의 화면을 새 블록에 옮겨 쓴다 — 두 블록을 가리게 글자를 달리한다.
      const other = ed.schema.nodes.wikiHtmlEmbed.create(null, ed.schema.text('<h1>다른 블록</h1>'))
      ed.view.dispatch(ed.state.tr.insert(ed.state.doc.content.size, other))
    })
    await waitFor(() => expect(screen.getAllByTestId('wiki-html-embed-text-edit')).toHaveLength(2))
    const [first, second] = screen.getAllByTestId('wiki-html-embed-text-edit')
    fireEvent.click(second)
    expect(second).toHaveAttribute('aria-pressed', 'true')
    return { first, second }
  }

  it('동료 편집으로 끝난 뒤 다른 블록의 글자 고치기를 켜면 편집기에 주지 않는다(WP-3641)', async () => {
    const ed = await endByColleagueWhileTyping()
    await startSecondBlock(ed)
    pressUndo()
    fireEvent.keyDown(document.activeElement!, { key: 'Backspace' })
    expect(ed.view.hasFocus()).toBe(false)
    expect(embedSources(ed)).toHaveLength(2)
  })

  it('「완료」의 답을 기다리는 사이 다른 블록의 글자 고치기를 켜면 늦은 답이 와도 편집기에 주지 않고, 그 블록을 끝내면 준다(WP-3641)', async () => {
    const ed = await mountEditor(TEXT_BODY, true)
    const waiting = await startTextEdit()
    await focusFrame()
    editHeading('회고 가')
    const postSpy = vi.spyOn(waiting.contentWindow!, 'postMessage')
    fireEvent.click(textEditButton())
    const { first, second } = await startSecondBlock(ed)
    // 단추는 포커스를 받지 않아 앞 블록 화면이 포커스를 쥐고 있다 — 답에 실린 앞서 친 글자를 지금 치는 것으로 세면 안 된다.
    act(() => waiting.focus())
    sendEdit(waiting, { event: 'edits', items: [{ ref: 's:' + indexOf(waiting, 'h1'), html: '회고 나' }] })
    sendEdit(waiting, { event: 'edits', items: [{ ref: 's:' + indexOf(waiting, 'h1'), html: '회고 가나' }], flushed: lastFlushId(postSpy) })
    await waitFor(() => expect(first).toHaveAttribute('aria-pressed', 'false'))
    expect(second).toHaveAttribute('aria-pressed', 'true')
    expect(ed.view.hasFocus()).toBe(false)

    // 앞 블록이 돌려주지 못한 포커스는 남은 블록이 이어받는다 — 글자를 누르지 않고 끝내도 돌아온다.
    await completeTextEdit(1)
    expect(ed.view.hasFocus()).toBe(true)
  })

  it('다른 블록의 글자 고치기를 켜 둔 채 이 블록을 고치고 「완료」하면 편집기로 포커스가 돌아온다(WP-3641)', async () => {
    const ed = await mountEditor(TEXT_BODY, true)
    await startTextEdit()
    const { second } = await startSecondBlock(ed)
    await focusFrame(screen.getAllByTestId<HTMLIFrameElement>('wiki-html-embed-frame')[0])
    await completeTextEdit(0)
    expect(second).toHaveAttribute('aria-pressed', 'true')
    expect(ed.view.hasFocus()).toBe(true)
  })

  it('글자를 친 뒤 다른 블록을 켜기만 하고 「완료」해도 편집기로 포커스가 돌아온다(WP-3641)', async () => {
    const ed = await mountEditor(TEXT_BODY, true)
    await startTextEdit()
    await focusFrame()
    editHeading('회고 가')
    await startSecondBlock(ed)
    await completeTextEdit(0)
    expect(ed.view.hasFocus()).toBe(true)
  })

  /** 둘째 블록을 고치다 첫 블록 화면을 바로 누르고 글자를 친다 — iframe 사이를 옮길 때는 창 blur 가 다시 오지 않는다. */
  const typeInFirstAfterSecond = async () => {
    const ed = await mountEditor(TEXT_BODY, true)
    await startTextEdit()
    await startSecondBlock(ed)
    const [first, second] = screen.getAllByTestId<HTMLIFrameElement>('wiki-html-embed-frame')
    await focusFrame(second)
    act(() => first.focus())
    const type = (html: string) => sendEdit(first, { event: 'edits', items: [{ ref: 's:' + indexOf(first, 'h1'), html }] })
    type('회고 가')
    return { ed, type }
  }

  it('다른 블록을 고치다 이 블록을 바로 눌러 고치고 「완료」하면 편집기로 포커스가 돌아온다(WP-3641)', async () => {
    const { ed } = await typeInFirstAfterSecond()
    await completeTextEdit(0)
    expect(ed.view.hasFocus()).toBe(true)
  })

  it('다른 블록을 고치다 이 블록을 바로 눌러 고치던 중 동료 편집으로 끝나면 되돌리기 키로 편집기로 돌아온다(WP-3641)', async () => {
    const { ed, type } = await typeInFirstAfterSecond()
    act(() => {
      ed.view.dispatch(ed.state.tr.insertText('<p>동료</p>', embedTextPos(ed) + embedSources(ed)[0].length))
    })
    type('회고 가나')
    await waitFor(() => expect(screen.getAllByTestId('wiki-html-embed-text-edit')[0]).toHaveAttribute('aria-pressed', 'false'))
    expect(ed.view.hasFocus()).toBe(false)
    pressUndo()
    expect(ed.view.hasFocus()).toBe(true)
  })

  it('나중에 켠 블록이 지워지면 먼저 켠 블록을 끝낼 때 편집기로 포커스가 돌아온다(WP-3641)', async () => {
    const ed = await mountEditor(TEXT_BODY, true)
    await startTextEdit()
    await focusFrame()
    await startSecondBlock(ed)
    act(() => {
      const at = embedTextPos(ed, 1) - 1
      ed.view.dispatch(ed.state.tr.delete(at, at + ed.state.doc.nodeAt(at)!.nodeSize))
    })
    await waitFor(() => expect(screen.getAllByTestId('wiki-html-embed-text-edit')).toHaveLength(1))
    await completeTextEdit()
    expect(embedSources(ed)).toEqual([TEXT_SOURCE])
    expect(ed.view.hasFocus()).toBe(true)
  })

  it('「응답 없음」 뒤 다른 블록의 글자 고치기를 켜고 「그대로 마치기」를 누르면 편집기에 주지 않는다(WP-3641)', async () => {
    const ed = await mountEditor(TEXT_BODY, true)
    await startTextEdit()
    await focusFrame()
    editHeading('받은 고침')
    vi.mocked(toast.warning).mockClear()
    fireEvent.click(textEditButton())
    await waitForUnanswered()
    const { action } = vi.mocked(toast.warning).mock.calls[0][1] as unknown as { action: { onClick: () => void } }
    const { first, second } = await startSecondBlock(ed)
    act(() => action.onClick())
    expect(first).toHaveAttribute('aria-pressed', 'false')
    expect(second).toHaveAttribute('aria-pressed', 'true')
    expect(ed.view.hasFocus()).toBe(false)
  })

  it('동료 편집으로 끝난 뒤 블록이 사라지면 편집기에 포커스를 주지 않는다(WP-3641)', async () => {
    const ed = await endByColleagueWhileTyping()
    const focus = vi.spyOn(ed.view, 'focus')
    // 블록만 내려가고 편집기는 살아 있고 편집할 수 있다.
    act(() => {
      const at = embedTextPos(ed) - 1
      ed.view.dispatch(ed.state.tr.delete(at, at + ed.state.doc.nodeAt(at)!.nodeSize))
    })
    await waitFor(() => expect(screen.queryByTestId('wiki-html-embed')).not.toBeInTheDocument())
    pressUndo()
    expect(focus).not.toHaveBeenCalled()
  })

  it('답을 기다리는 사이 문서가 다시 열려 끝나도 편집기로 포커스가 돌아온다(WP-3641)', async () => {
    const ed = await mountEditor(TEXT_BODY, true)
    await startTextEdit()
    await focusFrame()
    fireEvent.click(textEditButton()) // flush 답은 보내지 않는다
    resize()
    await act(async () => {})
    expect(textEditButton()).toHaveAttribute('aria-pressed', 'false')
    expect(ed.view.hasFocus()).toBe(true)
  })

  it('「그대로 마치기」로 끝나도 편집기로 포커스가 돌아온다(WP-3641)', async () => {
    const ed = await mountEditor(TEXT_BODY, true)
    await startTextEdit()
    await focusFrame()
    await endByToast()
    expect(ed.view.hasFocus()).toBe(true)
  })

  it('그사이 다른 칸으로 옮긴 포커스는 빼앗지 않는다(WP-3641)', async () => {
    const ed = await mountEditor(TEXT_BODY, true)
    const input = document.body.appendChild(document.createElement('input'))
    try {
      await startTextEdit()
      await focusFrame()
      act(() => input.focus())
      await completeTextEdit()
      expect(document.activeElement).toBe(input)

      await startTextEdit()
      await focusFrame()
      act(() => input.focus())
      endByColleague(ed)
      expect(document.activeElement).toBe(input)

      await startTextEdit()
      await focusFrame()
      await endByToast(input)
      expect(document.activeElement).toBe(input)
    } finally {
      input.remove()
    }
  })

  it('편집기에 포커스가 없던 채 켜고 글자를 누르지 않고 끝내면 포커스를 옮기지 않는다(WP-3641)', async () => {
    const ed = await mountEditor(TEXT_BODY, true)
    await startTextEdit()
    await completeTextEdit()
    expect(ed.view.hasFocus()).toBe(false)
  })

  it('편집할 수 없게 되어 끝나면 포커스를 주지 않는다(WP-3641)', async () => {
    const ed = await mountEditor(TEXT_BODY, true)
    await startTextEdit()
    await focusFrame()
    const focus = vi.spyOn(ed.view, 'focus')
    act(() => ed.setEditable(false))
    expect(screen.getByTestId('wiki-html-embed')).not.toHaveAttribute('data-text-edit')
    expect(focus).not.toHaveBeenCalled()
  })

  it('「AI로 고치기」로 끝내면 포커스는 AI 입력 칸에 있다(WP-3641)', async () => {
    render(
      <WikiHtmlEmbedAiProvider value={{ pageId: 7, commit: async () => true }}>
        <Body markdown={TEXT_BODY} editable />
      </WikiHtmlEmbedAiProvider>,
    )
    await screen.findByTestId('wiki-html-embed-text-edit')
    await startTextEdit()
    await focusFrame()
    editHeading('회고 가')
    const postSpy = vi.spyOn(frame().contentWindow!, 'postMessage')
    fireEvent.click(screen.getByTestId('wiki-html-embed-ai-toggle'))
    sendEdit(frame(), { event: 'edits', items: [], flushed: lastFlushId(postSpy) })
    const aiInput = await screen.findByTestId('wiki-html-embed-ai-input')
    expect(textEditButton()).toHaveAttribute('aria-pressed', 'false')
    expect(document.activeElement).toBe(aiInput)
  })
})

describe('판 미리보기의 HTML 블록', () => {
  it('읽기 전용으로 같은 격리 iframe 을 그리고, 바뀐 블록은 통째 지움+추가로 표시한다', async () => {
    // 멘션 라벨 조회(WikiMentionLabelsProvider) — 이 본문엔 멘션이 없어 빈 목록.
    server.use(http.get('/api/v1/wiki/pages/:id/mentions', () => HttpResponse.json([])))
    renderWithProviders(
      <WikiRevisionPreview pageId={1} title="판" body={BODY} compareTo={BODY.replace('canvas id="c"', 'canvas id="d"')} showDiff />,
    )
    const preview = await screen.findByTestId('wiki-revision-preview')
    await waitFor(() => expect(within(preview).getAllByTestId('wiki-html-embed-frame')).toHaveLength(2))
    const frames = within(preview).getAllByTestId('wiki-html-embed-frame')
    for (const f of frames) expect(f.getAttribute('sandbox')).not.toContain('allow-same-origin')
    expect(frames[0].getAttribute('srcdoc')).toContain('canvas id="c"')
    expect(frames[1].getAttribute('srcdoc')).toContain('canvas id="d"')
    expect(frames[0].closest('.wiki-diff-removed')).not.toBeNull()
    expect(frames[1].closest('.wiki-diff-added')).not.toBeNull()
    expect(within(preview).queryByTestId('wiki-html-embed-toggle')).not.toBeInTheDocument()
    // 지난 판도 스크립트는 기본 멈춤(WP-1290) — 서버가 지난 판은 점검하지 않아 점검 칩 없이 스위치만 둔다.
    for (const f of frames) expect(f.getAttribute('sandbox')).not.toContain('allow-scripts')
    const bar = within(preview).getByTestId('wiki-html-script-bar')
    expect(bar).toHaveTextContent('스크립트가 있는 HTML 블록 2개')
    expect(within(bar).queryByRole('button', { name: /점검/ })).not.toBeInTheDocument()
    fireEvent.click(within(bar).getByRole('switch', { name: '스크립트 실행' }))
    await waitFor(() =>
      within(preview).getAllByTestId('wiki-html-embed-frame').forEach((f) => expect(f.getAttribute('sandbox')).toContain('allow-scripts')),
    )
  })
})

// WP-1290 — 노트 스크립트 스위치. 노트 편집 화면처럼 범위(Provider)로 감싼 편집기에서 기본 멈춤·스위치 하나로 모든 블록 켜기·
// 블록이 바뀌면 다시 멈춤·서버 지문이 같을 때만 결과를 씀·↻ 요청·「높음」 확인 창·멈춘 블록의 크게 보기와 고르기를 본다.
describe('노트 HTML 블록 스크립트 스위치(WP-1290)', () => {
  const SECOND = '<button onclick="go()">이동</button>'
  const TWO = ['```html-embed', SOURCE, '```', '', '```html-embed', SECOND, '```', '', '```html-embed', '<p>스크립트 없음</p>', '```'].join('\n')

  /** ai 를 주면 노트 편집 화면처럼 AI 컨텍스트까지 감싼다. */
  async function mountNote(check: Parameters<typeof htmlScriptsCheckHandlers>[0], markdown = TWO, ai?: WikiHtmlEmbedAi) {
    const mock = htmlScriptsCheckHandlers(check)
    server.use(...mock.handlers)
    let ed: Editor | null = null
    renderWithProviders(
      <WikiHtmlBlockScopeProvider scope={{ pageId: 7 }}>
        <WikiHtmlScriptBar />
        <WikiHtmlEmbedAiProvider value={ai ?? null}>
          <Body markdown={markdown} editable onEditor={(e) => (ed = e)} />
        </WikiHtmlEmbedAiProvider>
      </WikiHtmlBlockScopeProvider>,
    )
    await waitFor(() => expect(ed).not.toBeNull())
    return { ed: ed!, calls: mock.calls, bar: await screen.findByTestId('wiki-html-script-bar') }
  }
  const sandboxes = () => screen.getAllByTestId('wiki-html-embed-frame').map((f) => f.getAttribute('sandbox') ?? '')

  it('스크립트 블록만 세어 기본 멈춤으로 그리고, 스위치 하나로 모두 켠다 — 스크립트 없는 블록은 처음부터 돈다', async () => {
    const { bar } = await mountNote({})
    await waitFor(() => expect(bar).toHaveTextContent('스크립트가 있는 HTML 블록 2개 · 스크립트가 멈춰 있습니다'))
    await waitFor(() => expect(sandboxes()).toHaveLength(3))
    const [a, b, plain] = sandboxes()
    expect(a).not.toContain('allow-scripts')
    expect(b).not.toContain('allow-scripts')
    expect(plain).toContain('allow-scripts')
    expect(screen.getAllByTestId('wiki-html-block-badge')).toHaveLength(2)
    fireEvent.click(within(bar).getByRole('switch', { name: '스크립트 실행' }))
    await waitFor(() => sandboxes().forEach((sb) => expect(sb).toContain('allow-scripts')))
    expect(bar).toHaveAttribute('data-on', 'true')
    expect(screen.queryByTestId('wiki-html-block-badge')).not.toBeInTheDocument()
  })

  it('문서에서 떨어진 채 남은 블록은 세지 않는다 — 개발 모드에서 언마운트되지 않은 NodeView 가 블록을 두 번 세던 것', async () => {
    server.use(...htmlScriptsCheckHandlers().handlers)
    // 떨어진 블록 흉내 — 알린 뒤 요소만 문서에서 떼고 컴포넌트는 남긴다(tiptap 이 남긴 NodeView 와 같은 상태).
    const orphan = document.createElement('div')
    document.body.append(orphan)
    const Reporter = ({ source, anchor }: { source: string; anchor?: RefObject<Element | null> }) => {
      useHtmlSourceScripts(source, anchor)
      return null
    }
    const anchor = { current: orphan }
    const note = (live: string) => (
      <WikiHtmlBlockScopeProvider scope={{ pageId: 7 }}>
        <WikiHtmlScriptBar />
        <Reporter source={SOURCE} anchor={anchor} />
        <Reporter source={live} />
      </WikiHtmlBlockScopeProvider>
    )
    const { rerender } = renderWithProviders(note('<script>a()</script>'))
    const bar = await screen.findByTestId('wiki-html-script-bar')
    await waitFor(() => expect(bar).toHaveTextContent('스크립트가 있는 HTML 블록 2개'))
    // 요소가 떨어진 뒤 다른 블록이 바뀌면(다시 알림) 떨어진 블록은 빠진다.
    orphan.remove()
    rerender(note('<script>b()</script>'))
    await waitFor(() => expect(bar).toHaveTextContent('스크립트가 있는 HTML 블록 1개'))
  })

  it('점검 폴링이 상한에 닿은 뒤 ↻(다시 점검)를 누르면 다시 폴링한다', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      const hash = await htmlScriptsHash([SOURCE])
      const checking = { hash, blockCount: 1, view: { ...doneView('LOW'), status: 'CHECKING' as const, risk: null } }
      const { bar, calls } = await mountNote(checking, ['```html-embed', SOURCE, '```'].join('\n'))
      const gets = () => calls.filter((c) => c.method === 'GET').length
      await waitFor(() => expect(gets()).toBeGreaterThan(0))
      // 상한(IN_PROGRESS_POLLS)을 넘길 만큼 흘려 폴링이 멈추게 한다.
      for (let i = 0; i < IN_PROGRESS_POLLS + 2; i++) {
        await act(async () => {
          await vi.advanceTimersByTimeAsync(3000)
        })
      }
      const stopped = gets()
      await act(async () => {
        await vi.advanceTimersByTimeAsync(9000)
      })
      expect(gets()).toBe(stopped)
      fireEvent.click(within(bar).getByRole('button', { name: /다시 점검|점검/ }))
      await waitFor(() => expect(calls.some((c) => c.method === 'POST')).toBe(true))
      await act(async () => {
        await vi.advanceTimersByTimeAsync(6100)
      })
      expect(gets()).toBeGreaterThan(stopped)
    } finally {
      vi.useRealTimers()
    }
  })

  it('지문을 낼 수 없는 출처(http — crypto.subtle 없음)에서도 앱 안 스위치로 켤 수 있다', async () => {
    const subtle = vi.spyOn(globalThis.crypto, 'subtle', 'get').mockReturnValue(undefined as unknown as SubtleCrypto)
    try {
      const { bar, calls } = await mountNote({})
      await waitFor(() => expect(sandboxes()).toHaveLength(3))
      fireEvent.click(within(bar).getByRole('switch', { name: '스크립트 실행' }))
      await waitFor(() => sandboxes().forEach((sb) => expect(sb).toContain('allow-scripts')))
      // 지문이 없으니 점검은 묻지 않는다.
      expect(calls).toEqual([])
    } finally {
      subtle.mockRestore()
    }
  })

  it('켠 뒤 블록 하나가 바뀌면 노트 지문이 달라져 다시 멈춘다', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      const { ed, bar } = await mountNote({})
      fireEvent.click(within(bar).getByRole('switch', { name: '스크립트 실행' }))
      await waitFor(() => expect(bar).toHaveAttribute('data-on', 'true'))
      act(() => {
        ed.commands.insertContentAt(embedTextPos(ed), '<!-- 고침 -->')
      })
      await act(async () => {
        await vi.advanceTimersByTimeAsync(REMOTE_PREVIEW_DEBOUNCE_MS + 50)
      })
      await waitFor(() => expect(bar).toHaveAttribute('data-on', 'false'))
      expect(sandboxes()[0]).not.toContain('allow-scripts')
    } finally {
      vi.useRealTimers()
    }
  })

  /**
   * 새로 붙는 iframe 을 모두 기록한다(WP-3504) — 허용하지 않은 소스가 잠깐 실행 허용으로 떴다 바뀌어도 잡기 위해서다.
   * iframe 은 문서·허용이 바뀌면 새로 만들어지므로(key) 붙은 것만 모으면 그려진 상태를 모두 본다.
   */
  function watchFrames() {
    const seen: { srcdoc: string; sandbox: string }[] = []
    const record = (records: MutationRecord[]) => {
      for (const node of records.flatMap((r) => Array.from(r.addedNodes))) {
        if (!(node instanceof Element)) continue
        const added = node instanceof HTMLIFrameElement ? [node] : Array.from(node.querySelectorAll('iframe'))
        for (const f of added) seen.push({ srcdoc: f.getAttribute('srcdoc') ?? '', sandbox: f.getAttribute('sandbox') ?? '' })
      }
    }
    const observer = new MutationObserver(record)
    observer.observe(document.body, { childList: true, subtree: true })
    return {
      /** 바뀐 소스로 그려진 iframe 들. */
      changed: () => {
        record(observer.takeRecords())
        return seen.filter((f) => f.srcdoc.includes('changed()'))
      },
      stop: () => observer.disconnect(),
    }
  }
  const CHANGED = '<script>changed()</script>'
  /** 첫 블록 소스 앞에 새 스크립트를 넣고 미리보기가 따라올 때까지 흘린다. */
  async function changeFirstBlock(ed: Editor) {
    act(() => {
      ed.view.dispatch(ed.state.tr.insertText(CHANGED, embedTextPos(ed)))
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(REMOTE_PREVIEW_DEBOUNCE_MS + 50)
    })
  }
  const turnOn = async (bar: HTMLElement) => {
    // 소스가 바뀐 직후에는 스위치가 한 렌더 늦게 꺼진다 — 꺼진 것을 보고 눌러야 켜진 스위치를 끄지 않는다(WP-3581).
    await waitFor(() => expect(bar).toHaveAttribute('data-on', 'false'))
    fireEvent.click(within(bar).getByRole('switch', { name: '스크립트 실행' }))
    await waitFor(() => expect(bar).toHaveAttribute('data-on', 'true'))
  }

  it('켠 뒤 블록 스크립트가 바뀌면 새 스크립트는 한 번도 실행 허용으로 그려지지 않는다(WP-3504)', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const frames = watchFrames()
    try {
      const { ed, bar } = await mountNote({})
      await turnOn(bar)
      await changeFirstBlock(ed)
      await waitFor(() => expect(bar).toHaveAttribute('data-on', 'false'))
      expect(frames.changed().length).toBeGreaterThan(0)
      for (const f of frames.changed()) expect(f.sandbox).not.toContain('allow-scripts')
      const [a, b, plain] = sandboxes()
      expect(a).not.toContain('allow-scripts')
      expect(b).not.toContain('allow-scripts')
      expect(plain).toContain('allow-scripts')
    } finally {
      frames.stop()
      vi.useRealTimers()
    }
  })

  it('바뀐 소스를 되돌리면 허용한 그대로라 다시 실행된다(WP-3504)', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      const { ed, bar } = await mountNote({})
      await turnOn(bar)
      await changeFirstBlock(ed)
      await waitFor(() => expect(bar).toHaveAttribute('data-on', 'false'))
      act(() => {
        const from = embedTextPos(ed)
        ed.view.dispatch(ed.state.tr.delete(from, from + CHANGED.length))
      })
      await act(async () => {
        await vi.advanceTimersByTimeAsync(REMOTE_PREVIEW_DEBOUNCE_MS + 50)
      })
      await waitFor(() => expect(bar).toHaveAttribute('data-on', 'true'))
      await waitFor(() => sandboxes().forEach((sb) => expect(sb).toContain('allow-scripts')))
      expect(sandboxes()).toHaveLength(3)
    } finally {
      vi.useRealTimers()
    }
  })

  it('크게 보기를 연 채 소스가 바뀌어도 새 스크립트는 실행 허용으로 그려지지 않는다(WP-3504)', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const frames = watchFrames()
    try {
      const { ed, bar } = await mountNote({}, BODY)
      await turnOn(bar)
      act(() => {
        ed.commands.setNodeSelection(embedTextPos(ed) - 1)
      })
      fireEvent.click(await screen.findByRole('button', { name: '크게 보기' }))
      const big = () => screen.getByTestId('wiki-html-embed-expand-frame')
      await waitFor(() => expect(big().getAttribute('sandbox')).toContain('allow-scripts'))
      await changeFirstBlock(ed)
      await waitFor(() => expect(big().getAttribute('srcdoc')).toContain('changed()'))
      expect(big().getAttribute('sandbox')).not.toContain('allow-scripts')
      for (const f of frames.changed()) expect(f.sandbox).not.toContain('allow-scripts')
    } finally {
      frames.stop()
      vi.useRealTimers()
    }
  })

  // WP-3504: 「글자 고치기」는 늦춘 미리보기가 아니라 최신 소스를 띄운다 — 실행 여부도 그 최신 소스로 정해야 한다.
  /** 블록을 통째로 `next` 소스로 바꾼다(동료 편집) — 시간은 흘리지 않아 미리보기는 아직 옛 소스다. */
  const replaceBlockSource = (ed: Editor, next: string) => {
    act(() => {
      const from = embedTextPos(ed)
      ed.view.dispatch(ed.state.tr.insertText(next, from, from + SOURCE.length))
    })
  }
  const blockFrame = () => screen.getByTestId('wiki-html-embed-frame')
  const startBlockTextEdit = () => fireEvent.click(screen.getByTestId('wiki-html-embed-text-edit'))

  it('미리보기가 따라오기 전에 「글자 고치기」를 켜도 바뀐 스크립트는 우리 스크립트만으로 띄운다(WP-3504)', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      const { ed, bar } = await mountNote({}, BODY)
      await turnOn(bar)
      replaceBlockSource(ed, `<h1>제목</h1>${CHANGED}`)
      startBlockTextEdit()
      await waitFor(() => expect(blockFrame().getAttribute('srcdoc')).toContain('제목'))
      expect(blockFrame().getAttribute('srcdoc')).toContain("script-src 'nonce-")
      expect(blockFrame().getAttribute('srcdoc')).not.toContain(CHANGED)
      expect(screen.getByTestId('wiki-html-block-badge')).toBeInTheDocument()
    } finally {
      vi.useRealTimers()
    }
  })

  it('허용한 소스 그대로면 「글자 고치기」에서도 지금처럼 문서 스크립트를 실행한다(WP-3504)', async () => {
    const { bar } = await mountNote({}, BODY)
    await turnOn(bar)
    startBlockTextEdit()
    await waitFor(() => expect(blockFrame().getAttribute('srcdoc')).toContain('data-wp-'))
    expect(blockFrame().getAttribute('srcdoc')).not.toContain("script-src 'nonce-")
    expect(blockFrame().getAttribute('sandbox')).toContain('allow-scripts')
    expect(screen.queryByTestId('wiki-html-block-badge')).not.toBeInTheDocument()
  })

  // WP-3504: AI 「바뀐 뒤」는 아직 노트에 없는 소스다 — 허용 목록 대신 바탕 소스(proposalOf)가 허용된 것인지와 스위치로 판정한다.
  /** 켠 노트에서 AI 에 고치기를 요청하고 결과(result)를 흘려 「바뀐 뒤」 iframe 까지 띄운다. */
  async function requestAiFix(result: string) {
    fireEvent.click(screen.getByTestId('wiki-html-embed-ai-toggle'))
    fireEvent.change(screen.getByTestId('wiki-html-embed-ai-input'), { target: { value: '고쳐 줘' } })
    fireEvent.click(screen.getByTestId('wiki-html-embed-ai-send'))
    await waitFor(() => {
      stream('corr-1', result)
      expect(screen.getByTestId('wiki-html-embed-ai-result')).toBeInTheDocument()
    })
    return screen.getByTestId('wiki-html-embed-ai-after-frame')
  }
  const aiContext = (): WikiHtmlEmbedAi => ({ pageId: 7, commit: async (insert) => insert(), onResult: () => {} })

  it('동료가 방금 바꾼 소스를 AI 로 고치면 「바뀐 뒤」는 한 번도 실행 허용으로 그려지지 않는다(WP-3504)', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const frames = watchFrames()
    try {
      const { starts } = mockAi()
      const { ed, bar } = await mountNote({}, BODY, aiContext())
      await turnOn(bar)
      replaceBlockSource(ed, `<h1>제목</h1>${CHANGED}`)
      const after = await requestAiFix(`<h1>AI</h1>${CHANGED}`)
      // 요청은 늦추지 않은 소스로 나간다. 스위치는 미리보기가 따라오기 전이라 아직 켜져 있다 — 이 사이가 위험한 때다.
      expect(starts[0]).toMatchObject({ selection: `<h1>제목</h1>${CHANGED}` })
      expect(bar).toHaveAttribute('data-on', 'true')
      expect(after.getAttribute('srcdoc')).toContain('<h1>AI</h1>')
      expect(after.getAttribute('sandbox')).not.toContain('allow-scripts')
      for (const f of frames.changed()) expect(f.sandbox).not.toContain('allow-scripts')
    } finally {
      frames.stop()
      vi.useRealTimers()
    }
  })

  it('허용한 소스 그대로 AI 로 고치면 「바뀐 뒤」는 실행 허용이다(WP-3504)', async () => {
    mockAi()
    const { bar } = await mountNote({}, BODY, aiContext())
    await turnOn(bar)
    const after = await requestAiFix(`<h1>AI</h1>${CHANGED}`)
    expect(after.getAttribute('sandbox')).toContain('allow-scripts')
  })

  it('목록에 없는 소스는 스위치를 켠 노트에서도 멈추고, 제안(proposalOf)은 스위치를 켠 노트의 허용한 바탕일 때만 돈다(WP-3504)', async () => {
    server.use(...htmlScriptsCheckHandlers().handlers)
    // 제안은 AI 비교 미리보기처럼 판정만 읽는다.
    const Proposal = ({ of, id }: { of: string; id: string }) => <output data-testid={id}>{useNoteScriptsRunning(SECOND, of) ? '실행' : '멈춤'}</output>
    renderWithProviders(
      <WikiHtmlBlockScopeProvider scope={{ pageId: 7 }}>
        <WikiHtmlScriptBar />
        <NoteScriptFrame html={SOURCE} title="허용" data-testid="listed" />
        <NoteScriptFrame register={false} html={SECOND} title="목록 밖" data-testid="unlisted" />
        <Proposal of={SOURCE} id="of-listed" />
        <Proposal of="<p>스크립트 없음</p>" id="of-plain" />
        <Proposal of="<script>other()</script>" id="of-unlisted" />
      </WikiHtmlBlockScopeProvider>,
    )
    const sandbox = (id: string) => screen.getByTestId(id).getAttribute('sandbox')
    const bar = await screen.findByTestId('wiki-html-script-bar')
    // 스위치가 꺼져 있으면 바탕에 스크립트가 없어도 제안의 스크립트는 멈춘다.
    expect(screen.getByTestId('of-plain')).toHaveTextContent('멈춤')
    await turnOn(bar)
    expect(sandbox('listed')).toContain('allow-scripts')
    expect(sandbox('unlisted')).not.toContain('allow-scripts')
    expect(screen.getByTestId('of-listed')).toHaveTextContent('실행')
    expect(screen.getByTestId('of-plain')).toHaveTextContent('실행')
    expect(screen.getByTestId('of-unlisted')).toHaveTextContent('멈춤')
  })

  it('AI 결과를 보는 동안 블록이 바뀌면 비교 미리보기에 「스크립트 멈춤」을 붙이고, 스위치를 다시 켜도 멈춰 있으면 다시 요청하라고 알린다(WP-3504)', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      mockAi()
      const { ed, bar } = await mountNote({}, BODY, aiContext())
      await turnOn(bar)
      await requestAiFix(`<h1>AI</h1>${SOURCE}`)
      const paused = () => ['before', 'after'].filter((side) => screen.queryByTestId(`wiki-html-embed-ai-${side}-paused`))
      expect(paused()).toEqual([])
      expect(screen.queryByTestId('wiki-html-embed-ai-outdated')).not.toBeInTheDocument()

      // 스위치가 꺼진 동안은 표지만 — 켜면 되는 일이라 다시 요청하라고 하지 않는다.
      await changeFirstBlock(ed)
      await waitFor(() => expect(bar).toHaveAttribute('data-on', 'false'))
      expect(paused()).toEqual(['before', 'after'])
      expect(screen.queryByTestId('wiki-html-embed-ai-outdated')).not.toBeInTheDocument()

      // 다시 켜도 요청 때 소스는 허용한 것이 아니라 멈춘 채다 — 판정은 그대로, 까닭과 할 일을 보인다.
      await turnOn(bar)
      expect(paused()).toEqual(['before', 'after'])
      for (const side of ['before', 'after']) expect(screen.getByTestId(`wiki-html-embed-ai-${side}-frame`).getAttribute('sandbox')).not.toContain('allow-scripts')
      expect(screen.getByTestId('wiki-html-embed-ai-outdated')).toHaveTextContent('다시 요청')
      expect(screen.getByTestId('wiki-html-embed-ai-retry')).toBeEnabled()
    } finally {
      vi.useRealTimers()
    }
  })

  const HIGH_REASON = '바깥으로 데이터를 보내는 스크립트입니다'
  /** 「높음」으로 점검된 노트를 띄우고 스위치를 눌러 확인 창을 연다. */
  async function openHighConfirm() {
    const hash = await htmlScriptsHash([SOURCE])
    const note = await mountNote({ hash, blockCount: 1, view: { ...doneView('HIGH'), headline: HIGH_REASON } }, BODY)
    await waitFor(() => expect(note.bar).toHaveAttribute('data-risk', 'HIGH'))
    fireEvent.click(within(note.bar).getByRole('switch', { name: '스크립트 실행' }))
    return { ...note, dialog: await screen.findByRole('alertdialog') }
  }

  it('「높음」 확인 창이 떠 있는 사이 스크립트가 바뀌면 「그래도 실행」을 눌러도 켜지 않고 알린다(WP-3504)', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    vi.mocked(toast.info).mockClear()
    try {
      const { ed, bar, dialog } = await openHighConfirm()
      await changeFirstBlock(ed)
      // 점검 결과가 새 소스와 맞지 않게 돼도 창의 이유 글은 연 때 그대로다.
      await waitFor(() => expect(bar).not.toHaveAttribute('data-risk'))
      expect(dialog).toHaveTextContent(HIGH_REASON)
      fireEvent.click(within(dialog).getByRole('button', { name: '그래도 실행' }))
      await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument())
      expect(toast.info).toHaveBeenCalledExactlyOnceWith(CONFIRM_CHANGED_MESSAGE)
      expect(bar).toHaveAttribute('data-on', 'false')
      expect(sandboxes()[0]).not.toContain('allow-scripts')
    } finally {
      vi.useRealTimers()
    }
  })

  it('확인 창을 연 때 그대로면 「그래도 실행」으로 켠다(WP-3504)', async () => {
    vi.mocked(toast.info).mockClear()
    const { bar, dialog } = await openHighConfirm()
    fireEvent.click(within(dialog).getByRole('button', { name: '그래도 실행' }))
    await waitFor(() => expect(bar).toHaveAttribute('data-on', 'true'))
    expect(toast.info).not.toHaveBeenCalled()
  })

  it('「글자 고치기」를 끝낸 직후 「크게 보기」는 고친 소스로 열려 멈추지 않는다(WP-3504)', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      const { ed, bar } = await mountNote({}, BODY.replace(SOURCE, `<h1>제목</h1>${CHANGED}`))
      await turnOn(bar)
      startBlockTextEdit()
      const iframe = (await waitFor(() => {
        expect(blockFrame().getAttribute('srcdoc')).toContain('data-wp-src="')
        return blockFrame()
      })) as HTMLIFrameElement
      // 번호는 켤 때 한 번 읽는다 — 끝낸 뒤에는 iframe 이 번호 없는 문서로 바뀐다.
      const ref = indexOf(iframe, 'h1')
      const edits = { event: 'edits', items: [{ ref: `s:${ref}`, html: '고친 제목' }] }
      sendEdit(iframe, edits)
      // 완료 — flush 답까지 보낸다. 시간은 흘리지 않아 늦춘 미리보기는 아직 옛 소스다.
      const postSpy = vi.spyOn(iframe.contentWindow!, 'postMessage')
      fireEvent.click(screen.getByTestId('wiki-html-embed-text-edit'))
      sendEdit(iframe, { ...edits, flushed: lastFlushId(postSpy) })
      await waitFor(() => expect(screen.getByTestId('wiki-html-embed-text-edit')).toHaveAttribute('aria-pressed', 'false'))
      await turnOn(bar)
      act(() => {
        ed.commands.setNodeSelection(embedTextPos(ed) - 1)
      })
      fireEvent.click(await screen.findByRole('button', { name: '크게 보기' }))
      const big = await screen.findByTestId('wiki-html-embed-expand-frame')
      expect(big.getAttribute('srcdoc')).toContain('고친 제목')
      expect(big.getAttribute('sandbox')).toContain('allow-scripts')
    } finally {
      vi.useRealTimers()
    }
  })

  it('서버 지문이 화면 노트와 같을 때만 결과를 보이고(다르면 점검 전), ↻ 는 같은 경로로 다시 점검을 요청한다', async () => {
    const hash = await htmlScriptsHash([SOURCE, SECOND])
    const same = await mountNote({ hash, blockCount: 2, view: doneView('LOW') })
    await waitFor(() => expect(same.bar).toHaveAttribute('data-risk', 'LOW'))
    fireEvent.click(within(same.bar).getByRole('button', { name: '다시 점검' }))
    await waitFor(() => expect(same.calls).toContainEqual({ method: 'POST', path: '/api/v1/wiki/pages/7/html-scripts/security-check' }))
    cleanup()

    const other = await mountNote({ hash: 'f'.repeat(64), blockCount: 2, view: doneView('HIGH', '옛 내용') })
    await waitFor(() => expect(other.calls.some((c) => c.method === 'GET')).toBe(true))
    expect(other.bar).not.toHaveAttribute('data-risk')
    expect(other.bar).not.toHaveTextContent('옛 내용')
  })

  it('노트가 「높음」이면 줄이 이유를 보이고, 켜기 전에 확인 창을 한 번 거친다', async () => {
    const hash = await htmlScriptsHash([SOURCE, SECOND])
    const { bar } = await mountNote({ hash, blockCount: 2, view: doneView('HIGH', '로그인 화면을 흉내 낸다') })
    await waitFor(() => expect(bar).toHaveAttribute('data-risk', 'HIGH'))
    expect(bar).toHaveTextContent('로그인 화면을 흉내 낸다')
    fireEvent.click(within(bar).getByRole('switch', { name: '스크립트 실행' }))
    expect(bar).toHaveAttribute('data-on', 'false')
    const dialog = await screen.findByRole('alertdialog')
    expect(dialog).toHaveTextContent('이 노트의 HTML 블록이 모두 실행됩니다')
    fireEvent.click(within(dialog).getByRole('button', { name: /실행/ }))
    await waitFor(() => expect(bar).toHaveAttribute('data-on', 'true'))
  })

  it('멈춘 블록은 고르기를 쓸 수 없고(까닭을 보임) 크게 보기도 스크립트 없이 연다', async () => {
    const { ed } = await mountNote({}, BODY)
    act(() => {
      ed.commands.setNodeSelection(embedTextPos(ed) - 1)
    })
    const pick = await screen.findByTestId('wiki-html-embed-pick')
    expect(pick).toBeDisabled()
    expect(pick).toHaveAttribute('title', '노트 스크립트를 켜면 고를 수 있습니다')
    fireEvent.click(await screen.findByRole('button', { name: '크게 보기' }))
    const big = await screen.findByTestId('wiki-html-embed-expand-frame')
    expect(big.getAttribute('sandbox')).not.toContain('allow-scripts')
    // 크게 보기는 높이 고정(80vh)이라 스크립트가 멈춘 동안 body 가 스크롤을 맡는다(WP-1749). 블록 본체는 높이를 문서에 맞춰 재므로 넣지 않는다.
    expect(big.getAttribute('srcdoc')).toContain('data-scrolling-document')
    expect(frame().getAttribute('srcdoc')).not.toContain('data-scrolling-document')
  })

  it('멈춘 블록에서도 「글자 고치기」는 우리 스크립트만(CSP nonce) 돌려 쓸 수 있고, 그동안 고르기도 켤 수 있다(WP-1309)', async () => {
    const { ed } = await mountNote({}, BODY)
    act(() => {
      ed.commands.setNodeSelection(embedTextPos(ed) - 1)
    })
    fireEvent.click(await screen.findByTestId('wiki-html-embed-text-edit'))
    const iframe = await waitFor(() => {
      const f = frame()
      expect(f.getAttribute('srcdoc')).toContain('data-wp-html-edit')
      return f
    })
    const srcdoc = iframe.getAttribute('srcdoc') ?? ''
    // 편집 도구 때문에 allow-scripts 지만, 문서 스크립트는 사본에서 빠지고 CSP 가 nonce 없는 스크립트를 막는다.
    expect(iframe.getAttribute('sandbox')).toContain('allow-scripts')
    const nonce = /script-src 'nonce-([0-9a-f]+)'/.exec(srcdoc)?.[1]
    expect(nonce).toBeTruthy()
    expect(srcdoc).toContain(`<script data-wp-html-edit nonce="${nonce}">`)
    expect(srcdoc).toContain(`<script data-wp-html-embed-height nonce="${nonce}">`)
    expect(srcdoc).not.toContain('<script>')
    // 노트 스크립트는 여전히 멈춤이라 표지는 그대로, 고르기는 쓸 수 있다.
    expect(screen.getByTestId('wiki-html-block-badge')).toBeInTheDocument()
    expect(screen.getByTestId('wiki-html-embed-pick')).toBeEnabled()
  })
})

// WP-1302 — 「✦ AI로 고치기」. 노트 편집 화면처럼 AI 컨텍스트로 감싼 편집기에서 입력 칸 열기·Esc(글 남김)·요청 칩·고른 요소 칩·요청 본문(MSW)·
// 스트림(이벤트 버스)·결과 비교(지금/바뀐 뒤 격리 iframe·바뀐 코드)·적용(한 거래·울타리 벗김)·취소·다시 요청을 본다.
// 실제 키 입력의 포커스(입력 칸 ↔ 편집기)와 ⌘Z 되돌리기는 E2E(@input)가 본다.
describe('HTML 블록 AI로 고치기', () => {
  const ITEM = { path: 'h1#t', tag: 'h1', kind: '제목', text: '3분기 회고', html: '<h1 id="t">3분기 회고</h1>', rect: { x: 0, y: 0, width: 10, height: 10 } }
  const tokenOf = (iframe: HTMLIFrameElement) => /var TOKEN="([^"]+)"/.exec(iframe.getAttribute('srcdoc') ?? '')?.[1]
  const NEW_SOURCE = '<canvas id="c2"></canvas>\n<script>draw("4분기")</script>'

  /** 노트 편집 화면처럼 AI 컨텍스트로 감싼 편집기 — commit 은 바로 넣는다(핸드셰이크는 aiApplyHandshake.test). */
  async function mountAi(markdown = BODY, editable = true) {
    const ai: WikiHtmlEmbedAi = { pageId: 77, commit: vi.fn(async (insert: () => boolean) => insert()), onResult: vi.fn() }
    let ed: Editor | null = null
    render(
      <WikiHtmlEmbedAiProvider value={ai}>
        <Body markdown={markdown} editable={editable} onEditor={(e) => (ed = e)} />
      </WikiHtmlEmbedAiProvider>,
    )
    await waitFor(() => expect(ed).not.toBeNull())
    return { ed: ed!, ai }
  }

  const input = () => screen.getByTestId('wiki-html-embed-ai-input') as HTMLTextAreaElement
  const openPanel = () => fireEvent.click(screen.getByTestId('wiki-html-embed-ai-toggle'))

  it('AI 컨텍스트가 있는 편집 화면에서만 막대 맨 앞(이름표 다음)에 보이고, 보기 전용이면 없다', async () => {
    const { ed } = await mountAi()
    const bar = await screen.findByTestId('wiki-html-embed-bar')
    const buttons = Array.from(bar.querySelectorAll(':scope > button')).map((b) => b.getAttribute('data-testid'))
    expect(buttons.slice(0, 3)).toEqual(['wiki-html-embed-label', 'wiki-html-embed-ai-toggle', 'wiki-html-embed-toggle'])
    expect(screen.getByTestId('wiki-html-embed-ai-toggle')).toHaveTextContent('AI로 고치기')
    // AI 1차 표식 — 토글 안 아이콘은 AiIcon(sparkles) 이고 전용 CSS 클래스를 단다(WP-1529).
    expect(screen.getByTestId('wiki-html-embed-ai-toggle').querySelector('svg.lucide-sparkles.wiki-html-embed__icon')).not.toBeNull()
    expect(screen.getByTestId('wiki-html-embed-ai-toggle').style.getPropertyPriority('display')).toBe('important')
    act(() => ed.setEditable(false))
    await waitFor(() => expect(screen.queryByTestId('wiki-html-embed-ai-toggle')).not.toBeInTheDocument())
  })

  it('누르면 블록 아래 입력 칸이 열려 포커스를 받고, Esc 는 쓴 글을 남긴 채 닫고 블록 통째 선택으로 돌아간다', async () => {
    const { ed } = await mountAi(BODY + '\n\n뒤 문단')
    const block = await screen.findByTestId('wiki-html-embed')
    openPanel()
    const panel = screen.getByTestId('wiki-html-embed-ai')
    expect(block).toHaveAttribute('data-ai-open')
    expect(screen.getByTestId('wiki-html-embed-ai-toggle')).toHaveAttribute('aria-pressed', 'true')
    expect(document.activeElement).toBe(input())
    // 노트 CSS 가 숨기지 못하게 칸·입력이 고정된다.
    expect(panel.style.getPropertyPriority('display')).toBe('important')
    expect(input().style.getPropertyPriority('display')).toBe('important')
    // 요청 칩 다섯 가지.
    expect(within(panel).getAllByRole('button').map((b) => b.textContent).slice(0, 5)).toEqual(['값 바꾸기', '색 바꾸기', '제목 바꾸기', '항목 추가', '꺾은선으로'])

    fireEvent.change(input(), { target: { value: '제목을 4분기로' } })
    fireEvent.keyDown(input(), { key: 'Escape' })
    expect(screen.queryByTestId('wiki-html-embed-ai')).not.toBeInTheDocument()
    expect(block).not.toHaveAttribute('data-ai-open')
    expect(ed.state.selection).toBeInstanceOf(NodeSelection)
    expect(ed.state.selection.from).toBe(embedTextPos(ed) - 1)

    openPanel()
    expect(input().value).toBe('제목을 4분기로')
    // 칸 안 보내기 단추에는 AI 표식을 또 달지 않는다(마커 중첩 금지, WP-1529).
    const send = screen.getByTestId('wiki-html-embed-ai-send')
    expect(send.querySelector('svg.lucide-sparkles')).toBeNull()
    expect(send).toHaveTextContent('보내기')
  })

  it('요청 칩은 입력 칸에 시작 말을 채운다 — 쓴 글은 뒤에 남는다', async () => {
    await mountAi()
    await screen.findByTestId('wiki-html-embed')
    openPanel()
    fireEvent.click(screen.getByTestId('wiki-html-embed-ai-chip-color'))
    expect(input().value).toBe('색을 이렇게 바꿔 줘: ')
    fireEvent.change(input(), { target: { value: '막대를 빨강으로' } })
    fireEvent.click(screen.getByTestId('wiki-html-embed-ai-chip-title'))
    expect(input().value).toBe('제목을 이렇게 바꿔 줘: 막대를 빨강으로')
  })

  it('고른 요소 칩은 칸이 열리면 칸 안으로 옮겨 가고(한곳에만), Enter 로 보낸 요청에 고른 요소·지금 소스·지시가 실린다', async () => {
    const { starts } = mockAi()
    await mountAi()
    const iframe = await waitFor(frame)
    act(() => {
      window.dispatchEvent(
        new MessageEvent('message', { data: { type: 'wp-html-picker', token: tokenOf(iframe), event: 'state', enabled: true, items: [ITEM] }, source: iframe.contentWindow }),
      )
    })
    expect(screen.getAllByTestId('wiki-html-embed-chip')).toHaveLength(1)
    openPanel()
    const panel = screen.getByTestId('wiki-html-embed-ai')
    expect(screen.getAllByTestId('wiki-html-embed-chip')).toHaveLength(1)
    expect(within(panel).getByTestId('wiki-html-embed-chip')).toHaveTextContent('1제목 · 3분기 회고')
    expect(input()).toHaveAttribute('placeholder', '고른 부분을 어떻게 고칠까요?')

    fireEvent.change(input(), { target: { value: '제목을 4분기로' } })
    // Shift+Enter 는 줄바꿈 — 보내지 않는다. 조합 중 Enter 도 보내지 않는다.
    fireEvent.keyDown(input(), { key: 'Enter', shiftKey: true })
    fireEvent.keyDown(input(), { key: 'Enter', isComposing: true })
    fireEvent.keyDown(input(), { key: 'Enter' })
    await waitFor(() => expect(starts).toHaveLength(1))
    expect(starts[0]).toEqual({
      pageId: '77',
      action: 'fix_html',
      selection: SOURCE,
      prompt: '제목을 4분기로',
      targets: ['선택자: h1#t\n태그: h1\n종류: 제목\n글자: 3분기 회고\nHTML: <h1 id="t">3분기 회고</h1>'],
    })
    expect(screen.getByTestId('wiki-html-embed-ai-running')).toHaveTextContent('AI가 고치는 중…')
  })

  it('고른 요소가 없으면 targets 없이 블록 전체로 보내고, 고치는 중 「취소」는 스트림을 끊고 입력으로 돌아간다', async () => {
    const { starts, cancels } = mockAi()
    await mountAi()
    await screen.findByTestId('wiki-html-embed')
    openPanel()
    expect(screen.getByTestId('wiki-html-embed-ai-send')).toBeDisabled()
    fireEvent.change(input(), { target: { value: '색을 파랑으로' } })
    fireEvent.click(screen.getByTestId('wiki-html-embed-ai-send'))
    await waitFor(() => expect(starts).toHaveLength(1))
    expect(starts[0]).not.toHaveProperty('targets')
    // 시작 응답이 와 구독이 붙은 뒤 델타가 받은 글자 수로 보인다.
    await waitFor(() => {
      act(() => emitAiStreamEvent('wiki.ai.delta', { correlationId: 'corr-1', text: '<p>' }))
      expect(screen.getByTestId('wiki-html-embed-ai-running')).toHaveTextContent('자 받음')
    })
    fireEvent.click(screen.getByTestId('wiki-html-embed-ai-stop'))
    await waitFor(() => expect(cancels).toEqual(['corr-1']))
    expect(screen.queryByTestId('wiki-html-embed-ai-running')).not.toBeInTheDocument()
    expect(input().value).toBe('색을 파랑으로')
  })

  it('결과는 지금/바뀐 뒤 격리 미리보기(고르기 스크립트 없음)와 바뀐 코드로 보이고, 「취소」는 블록을 그대로 둔다', async () => {
    mockAi()
    const { ed, ai } = await mountAi()
    await screen.findByTestId('wiki-html-embed')
    openPanel()
    fireEvent.change(input(), { target: { value: '4분기로' } })
    fireEvent.keyDown(input(), { key: 'Enter' })
    await waitFor(() => {
      stream('corr-1', '```html\n', NEW_SOURCE, '\n```')
      expect(screen.getByTestId('wiki-html-embed-ai-result')).toBeInTheDocument()
    })
    expect(ai.onResult).toHaveBeenCalled()
    const before = screen.getByTestId('wiki-html-embed-ai-before-frame')
    const after = screen.getByTestId('wiki-html-embed-ai-after-frame')
    // 전·후 비교도 흰 종이 바탕(WP-1661) — 블록 CSS 가 닿지 않는 자리다.
    expect(before).toHaveClass('bg-white')
    expect(after).toHaveClass('bg-white')
    expect(within(screen.getByTestId('wiki-html-embed-ai-before')).getByText('지금')).toBeInTheDocument()
    expect(within(screen.getByTestId('wiki-html-embed-ai-after')).getByText('바뀐 뒤')).toBeInTheDocument()
    for (const f of [before, after]) {
      expect(f.getAttribute('sandbox')).toContain('allow-scripts')
      expect(f.getAttribute('sandbox')).not.toContain('allow-same-origin')
      expect(f.getAttribute('srcdoc')).not.toContain('data-wp-html-picker')
    }
    expect(before.getAttribute('srcdoc')).toContain(SOURCE)
    // 울타리를 벗긴 소스.
    expect(after.getAttribute('srcdoc')).toContain(NEW_SOURCE)
    expect(after.getAttribute('srcdoc')).not.toContain('```')

    const toggle = screen.getByTestId('wiki-html-embed-ai-code-toggle')
    expect(toggle).toHaveTextContent('바뀐 코드 보기 ▾')
    expect(toggle).toHaveTextContent('+2 −3')
    fireEvent.click(toggle)
    const diff = screen.getByTestId('wiki-html-embed-ai-diff')
    expect(within(diff).getAllByText(/^\+ /).map((l) => l.textContent)).toEqual(['+ <canvas id="c2"></canvas>', '+ <script>draw("4분기")</script>'])
    expect(diff.querySelectorAll('[data-kind="removed"]')).toHaveLength(3)

    fireEvent.click(screen.getByTestId('wiki-html-embed-ai-discard'))
    expect(screen.queryByTestId('wiki-html-embed-ai-result')).not.toBeInTheDocument()
    expect(embedSources(ed)).toEqual([SOURCE])
    expect(ai.commit).not.toHaveBeenCalled()
    expect(input().value).toBe('4분기로')
  })

  it('「적용」은 다듬은 결과로 소스를 한 거래에 바꾸고(AI 넣기 길), 칸을 닫아 블록을 통째 선택한다 — 지시는 비운다', async () => {
    mockAi()
    const { ed, ai } = await mountAi()
    await screen.findByTestId('wiki-html-embed')
    openPanel()
    fireEvent.change(input(), { target: { value: '4분기로' } })
    fireEvent.keyDown(input(), { key: 'Enter' })
    await waitFor(() => {
      stream('corr-1', `\n${NEW_SOURCE}\r\n`)
      expect(screen.getByTestId('wiki-html-embed-ai-apply')).toBeInTheDocument()
    })
    let docChanges = 0
    const onTr = ({ transaction }: { transaction: { docChanged: boolean } }) => {
      if (transaction.docChanged) docChanges++
    }
    ed.on('transaction', onTr)
    fireEvent.click(screen.getByTestId('wiki-html-embed-ai-apply'))
    await waitFor(() => expect(embedSources(ed)).toEqual([NEW_SOURCE]))
    ed.off('transaction', onTr)
    expect(docChanges).toBe(1)
    expect(ai.commit).toHaveBeenCalledTimes(1)
    expect(screen.queryByTestId('wiki-html-embed-ai')).not.toBeInTheDocument()
    expect(ed.state.selection).toBeInstanceOf(NodeSelection)
    openPanel()
    expect(input().value).toBe('')
  })

  it('「다시 요청」은 고친 지시로 다시 보낸다 — 오류 이벤트는 칸에 알린다', async () => {
    const { starts } = mockAi()
    await mountAi()
    await screen.findByTestId('wiki-html-embed')
    openPanel()
    fireEvent.change(input(), { target: { value: '꺾은선으로' } })
    fireEvent.keyDown(input(), { key: 'Enter' })
    await waitFor(() => {
      stream('corr-1', NEW_SOURCE)
      expect(screen.getByTestId('wiki-html-embed-ai-retry')).toBeInTheDocument()
    })
    fireEvent.change(input(), { target: { value: '꺾은선으로, 점 표시' } })
    fireEvent.click(screen.getByTestId('wiki-html-embed-ai-retry'))
    await waitFor(() => expect(starts).toHaveLength(2))
    expect(starts[1]).toMatchObject({ action: 'fix_html', prompt: '꺾은선으로, 점 표시', selection: SOURCE })
    await waitFor(() => {
      act(() => emitAiStreamEvent('wiki.ai.error', { correlationId: 'corr-2', message: 'AI 비서가 설정되지 않았습니다' }))
      expect(screen.getByTestId('wiki-html-embed-ai-error')).toHaveTextContent('AI 비서가 설정되지 않았습니다')
    })
  })

  it('결과를 보는 동안 소스가 바뀌면 알리고, 「지금」 미리보기는 요청 때 소스 그대로 둔다(다시 만들지 않는다)', async () => {
    mockAi()
    const { ed } = await mountAi()
    await screen.findByTestId('wiki-html-embed')
    openPanel()
    fireEvent.change(input(), { target: { value: '4분기로' } })
    fireEvent.keyDown(input(), { key: 'Enter' })
    await waitFor(() => {
      stream('corr-1', NEW_SOURCE)
      expect(screen.getByTestId('wiki-html-embed-ai-result')).toBeInTheDocument()
    })
    const before = screen.getByTestId('wiki-html-embed-ai-before-frame')
    expect(screen.queryByTestId('wiki-html-embed-ai-stale')).not.toBeInTheDocument()
    // 동료·내 편집처럼 블록 소스에 글자가 들어온다.
    act(() => {
      ed.commands.insertContentAt(embedTextPos(ed), '<!-- x -->')
    })
    expect(screen.getByTestId('wiki-html-embed-ai-stale')).toBeInTheDocument()
    expect(screen.getByTestId('wiki-html-embed-ai-before-frame')).toBe(before)
    expect(before.getAttribute('srcdoc')).toContain(SOURCE)
    expect(before.getAttribute('srcdoc')).not.toContain('<!-- x -->')
  })

  it('빈 결과는 적용하지 않고 다시 요청하라고 알린다', async () => {
    mockAi()
    await mountAi()
    await screen.findByTestId('wiki-html-embed')
    openPanel()
    fireEvent.change(input(), { target: { value: 'x' } })
    fireEvent.keyDown(input(), { key: 'Enter' })
    await waitFor(() => {
      stream('corr-1', '```html\n```')
      expect(screen.getByTestId('wiki-html-embed-ai-error')).toHaveTextContent('빈 결과')
    })
    expect(screen.queryByTestId('wiki-html-embed-ai-apply')).not.toBeInTheDocument()
  })

  // WP-3623 — AI 칸과 「글자 고치기」는 함께 켜지지 않는다(겹친 채 적용하면 친 글자가 동료 편집으로 여겨져 버려진다).
  const HEADING = '<h1>3분기 회고</h1>'
  const HEADING_AI = '<h1>4분기 회고</h1>'

  /** 제목 블록에서 칸을 열고 지시를 보낸다(결과는 아직 없다). */
  async function sendHeadingRequest() {
    const mocked = mockAi()
    const mounted = await mountAi(['```html-embed', HEADING, '```'].join('\n'))
    await screen.findByTestId('wiki-html-embed')
    openPanel()
    fireEvent.change(input(), { target: { value: '4분기로' } })
    fireEvent.keyDown(input(), { key: 'Enter' })
    await waitFor(() => expect(mocked.starts).toHaveLength(1))
    return { ...mounted, ...mocked }
  }

  /** 위 요청의 결과까지 받아 「적용」을 누를 수 있게 한다. */
  async function showHeadingResult() {
    const sent = await sendHeadingRequest()
    await waitFor(() => {
      stream('corr-1', HEADING_AI)
      expect(screen.getByTestId('wiki-html-embed-ai-apply')).toBeInTheDocument()
    })
    return sent
  }

  it('결과를 띄운 채 「글자 고치기」를 켜면 AI 칸을 닫고 지시는 남긴다 — 친 글자가 들어가고 동료 편집 알림이 없다(WP-3623)', async () => {
    const { ed } = await showHeadingResult()
    vi.mocked(toast.info).mockClear()
    const iframe = await startTextEdit()
    expect(screen.queryByTestId('wiki-html-embed-ai')).not.toBeInTheDocument()
    // 편집기에 포커스를 주지 않는다 — 글자를 누르기 전에 친 Backspace 가 블록을 지우지 않게.
    expect(ed.view.hasFocus()).toBe(false)
    sendEdit(iframe, { event: 'edits', items: [{ ref: `s:${indexOf(iframe, 'h1')}`, html: '3분기 회고 가' }] })
    expect(embedSources(ed)).toEqual(['<h1>3분기 회고 가</h1>'])
    expect(toast.info).not.toHaveBeenCalled()
    // 끝낸 뒤 칸을 다시 열면 쓴 지시가 그대로다.
    const postSpy = vi.spyOn(iframe.contentWindow!, 'postMessage')
    openPanel()
    sendEdit(iframe, { event: 'edits', items: [], flushed: lastFlushId(postSpy) })
    await waitFor(() => expect(input().value).toBe('4분기로'))
  })

  it('AI 가 고치는 중에 「글자 고치기」를 켜면 생성을 끊고 늦은 결과를 보이지 않는다(WP-3623)', async () => {
    const { ed, cancels } = await sendHeadingRequest()
    // 시작 응답이 와 구독이 붙은 뒤에 누른다.
    await waitFor(() => {
      act(() => emitAiStreamEvent('wiki.ai.delta', { correlationId: 'corr-1', text: '<h1>' }))
      expect(screen.getByTestId('wiki-html-embed-ai-running')).toHaveTextContent('자 받음')
    })
    fireEvent.click(textEditButton())
    await waitFor(() => expect(cancels).toEqual(['corr-1']))
    stream('corr-1', HEADING_AI)
    expect(screen.queryByTestId('wiki-html-embed-ai-result')).not.toBeInTheDocument()
    expect(embedSources(ed)).toEqual([HEADING])
  })

  /** 「적용」을 눌러 서버 답(ack)을 기다리는 채로 둔다 — 실제 requestAiApply 와 같은 약속(답이 온 때 신호가 끊겨 있으면 넣지 않고 false). */
  async function applyAndHold(ai: WikiHtmlEmbedAi) {
    let waiting: AbortSignal | undefined
    let ack = () => {}
    vi.mocked(ai.commit).mockImplementationOnce(
      (insert, signal) =>
        new Promise<boolean>((resolve) => {
          waiting = signal
          ack = () => resolve(!signal?.aborted && insert())
        }),
    )
    fireEvent.click(screen.getByTestId('wiki-html-embed-ai-apply'))
    await waitFor(() => expect(waiting).toBeDefined())
    return { signal: waiting!, ack: () => act(async () => ack()) }
  }

  it('「적용」이 기다리는 중에 「글자 고치기」를 켜면 늦게 적용하지 않는다(WP-3623)', async () => {
    const { ed, ai } = await showHeadingResult()
    const { signal, ack } = await applyAndHold(ai)
    expect(signal.aborted).toBe(false)
    fireEvent.click(textEditButton())
    expect(signal.aborted).toBe(true)
    // 늦게 온 답은 블록을 바꾸지 않는다.
    await ack()
    expect(embedSources(ed)).toEqual([HEADING])
  })

  it('「적용」이 기다리는 중에 동료가 블록을 고치면 덮지 않고 결과를 남긴 채 알린다 — 알고 다시 누르면 넣는다(WP-3623)', async () => {
    const { ed, ai } = await showHeadingResult()
    vi.mocked(toast.warning).mockClear()
    vi.mocked(toast.error).mockClear()
    const { ack } = await applyAndHold(ai)
    act(() => {
      ed.commands.insertContentAt(embedTextPos(ed), '<!-- 동료 -->')
    })
    await ack()
    expect(embedSources(ed)).toEqual([`<!-- 동료 -->${HEADING}`])
    expect(toast.warning).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('적용하는 사이 이 블록 소스가 바뀌어 넣지 않았습니다'))
    expect(toast.error).not.toHaveBeenCalled()
    // 결과·지시가 남고, 덮어쓰게 된다는 안내가 보인다.
    expect(screen.getByTestId('wiki-html-embed-ai-stale')).toBeInTheDocument()
    expect(input().value).toBe('4분기로')
    fireEvent.click(screen.getByTestId('wiki-html-embed-ai-apply'))
    await waitFor(() => expect(embedSources(ed)).toEqual([HEADING_AI]))
  })

  it('편집기에 포커스가 있는 채(블록 통째 선택) 「글자 고치기」를 켜면 포커스를 뗀다(WP-3623)', async () => {
    const { ed } = await showHeadingResult()
    fireEvent.click(screen.getByTestId('wiki-html-embed-ai-apply'))
    await waitFor(() => expect(embedSources(ed)).toEqual([HEADING_AI]))
    // 적용한 뒤 블록이 통째 선택되고 편집기가 포커스를 가진다 — 여기서 친 Backspace 는 블록을 지운다.
    expect(ed.state.selection).toBeInstanceOf(NodeSelection)
    expect(ed.view.hasFocus()).toBe(true)
    const iframe = await startTextEdit()
    expect(ed.view.hasFocus()).toBe(false)
    // 글자를 누르지 않고 끝내면 포커스가 돌아온다 — 선택된 블록의 단축키(⌘Z·Enter·Esc)가 다시 듣는다.
    const postSpy = vi.spyOn(iframe.contentWindow!, 'postMessage')
    fireEvent.click(textEditButton())
    sendEdit(iframe, { event: 'edits', items: [], flushed: lastFlushId(postSpy) })
    await waitFor(() => expect(ed.view.hasFocus()).toBe(true))
  })

  it('적용하면 늦춘 미리보기를 기다리지 않고 바로 보이고, 되돌리면 고치기 전 화면이 돌아온다(WP-3623)', async () => {
    const { ed } = await showHeadingResult()
    // 읽기 확장 묶음에는 되돌리기가 없어(노트 편집 화면은 협업 확장이 준다) 여기서 붙인다.
    ed.registerPlugin(history())
    expect(frame().getAttribute('srcdoc')).toContain(HEADING)
    fireEvent.click(screen.getByTestId('wiki-html-embed-ai-apply'))
    // 제한이 REMOTE_PREVIEW_DEBOUNCE_MS 보다 짧아야 「바로」를 본 것이다.
    await waitFor(() => expect(frame().getAttribute('srcdoc')).toContain(HEADING_AI), { timeout: 500 })
    act(() => {
      undo(ed.state, ed.view.dispatch)
    })
    expect(embedSources(ed)).toEqual([HEADING])
    await waitFor(() => expect(frame().getAttribute('srcdoc')).toContain(HEADING), { timeout: REMOTE_PREVIEW_DEBOUNCE_MS + 1000 })
  })

  it('적용한 직후 「글자 고치기」를 켜면 적용한 소스에서 시작해 친 글자가 들어간다(WP-3623)', async () => {
    const { ed } = await showHeadingResult()
    vi.mocked(toast.info).mockClear()
    fireEvent.click(screen.getByTestId('wiki-html-embed-ai-apply'))
    await waitFor(() => expect(embedSources(ed)).toEqual([HEADING_AI]))
    const iframe = await startTextEdit()
    sendEdit(iframe, { event: 'edits', items: [{ ref: `s:${indexOf(iframe, 'h1')}`, html: '4분기 회고 가' }] })
    expect(embedSources(ed)).toEqual(['<h1>4분기 회고 가</h1>'])
    expect(toast.info).not.toHaveBeenCalled()
  })
})
