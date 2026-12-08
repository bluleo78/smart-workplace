// WP-2524 — 노트 사진 NodeView: 저장된 폭 표시, 선택 시 손잡이(정렬에 따라 좌·우), 끌어 폭 바꾸기(놓을 때 한 번 = 실행 취소 한 걸음).
import { markdownToDoc } from '@smart-workplace/wiki-editor-schema'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { Editor } from '@tiptap/core'
import { NodeSelection, TextSelection } from '@tiptap/pm/state'
import { EditorContent, useEditor } from '@tiptap/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { WikiImage } from './wikiImageNode'
import { nodePos, TestHistory } from './wikiImageTestUtils'
import { wikiRenderExtensions } from './wikiRenderExtensions'

const coarse = vi.hoisted(() => ({ value: false }))
vi.mock('@/hooks/useIsCoarsePointer', () => ({ useIsCoarsePointer: () => coarse.value }))

// 첨부 사진(/api/v1/…) 로딩·오류 자리표시를 만들려고 blob 훅 결과를 테스트가 정한다(null 이면 실제 훅).
const blob = vi.hoisted(() => ({ value: null as { url: string | null; isError: boolean } | null }))
vi.mock('@/hooks/queries/useApiBlobUrl', async (orig) => {
  const actual = await orig<typeof import('@/hooks/queries/useApiBlobUrl')>()
  return { ...actual, useApiBlobUrl: (...a: Parameters<typeof actual.useApiBlobUrl>) => blob.value ?? actual.useApiBlobUrl(...a) }
})

beforeEach(() => {
  coarse.value = false
  blob.value = null
})

function Note({ md, editable = true, onEditor }: { md: string; editable?: boolean; onEditor: (e: Editor) => void }) {
  const editor = useEditor(
    { extensions: [...wikiRenderExtensions({ image: WikiImage }), TestHistory], content: markdownToDoc(md).toJSON(), editable },
    [],
  )
  if (editor) onEditor(editor)
  return <EditorContent editor={editor} />
}

async function mount(md: string, editable = true): Promise<Editor> {
  let ed: Editor | null = null
  const qc = new QueryClient()
  render(
    <QueryClientProvider client={qc}>
      <Note md={md} editable={editable} onEditor={(e) => (ed = e)} />
    </QueryClientProvider>,
  )
  // NodeView(React portal)는 편집기 생성 뒤 비동기로 붙는다 — 사진이 나올 때까지 기다린다.
  await screen.findByTestId('wiki-image')
  return ed!
}

const IMG_50 = '<img src="https://example.com/a.png" alt="a" width="50%">'
const IMG_PLAIN = '![a](https://example.com/a.png)'

const imagePos = (ed: Editor) => nodePos(ed, 'image')

function select(ed: Editor) {
  act(() => {
    ed.view.dispatch(ed.state.tr.setSelection(NodeSelection.create(ed.state.doc, imagePos(ed))))
  })
}

function imageWidth(ed: Editor): unknown {
  return ed.state.doc.nodeAt(imagePos(ed))!.attrs.width
}

/** 레이아웃 모킹 — jsdom 은 레이아웃이 없다. 감싸개 400px, 기준 컨테이너(가장 가까운 블록 조상인 문단) 800px.
 * 감싸개의 바로 윗 요소는 인라인 렌더러 span 이라 기준이 아니다(브라우저 E2E 가 실제 값으로 지킨다). */
function mockLayout() {
  const wrapper = screen.getByTestId('wiki-image').parentElement as HTMLElement
  vi.spyOn(wrapper, 'getBoundingClientRect').mockReturnValue({ width: 400 } as DOMRect)
  for (let el = wrapper.parentElement; el; el = el.parentElement) {
    Object.defineProperty(el, 'clientWidth', { configurable: true, value: 800 })
  }
}

/** 손잡이를 from 에서 눌러 to 까지 끈다. release 가 false 면 놓지 않는다. */
function dragHandle(handle: HTMLElement, from: number, to: number, opts: { release?: boolean } = {}) {
  fireEvent.pointerDown(handle, { clientX: from, pointerId: 1 })
  fireEvent.pointerMove(handle, { clientX: to, pointerId: 1 })
  if (opts.release ?? true) fireEvent.pointerUp(handle, { clientX: to, pointerId: 1 })
}

describe('WikiImageNodeView 폭 표시', () => {
  it('width 50 이면 감싸개가 50% 폭이고 img 는 감싼 폭을 채운다', async () => {
    await mount(IMG_50)
    const img = screen.getByTestId('wiki-image')
    const wrapper = img.parentElement as HTMLElement
    expect(wrapper.style.width).toBe('50%')
    expect(img.className).toContain('w-full')
  })

  it('width 가 없으면 폭 스타일이 없고 지금처럼 max-w-full', async () => {
    await mount(IMG_PLAIN)
    const img = screen.getByTestId('wiki-image')
    expect((img.parentElement as HTMLElement).style.width).toBe('')
    expect(img.className).toContain('max-w-full')
  })
})

describe('WikiImageNodeView 손잡이', () => {
  it('편집 가능 + 선택이면 오른쪽 손잡이 하나만 있다', async () => {
    const ed = await mount(IMG_50)
    select(ed)
    expect(screen.queryByTestId('wiki-image-handle-left')).toBeNull()
    expect(screen.getByTestId('wiki-image-handle-right')).toBeInTheDocument()
    expect(screen.getAllByLabelText('사진 폭 조절')).toHaveLength(1)
  })

  it('선택이 아니면 없다', async () => {
    await mount(IMG_50)
    expect(screen.queryByTestId('wiki-image-handle-right')).toBeNull()
  })

  it('읽기 전용이면 선택돼도 없다', async () => {
    const ed = await mount(IMG_50, false)
    select(ed)
    expect(screen.queryByTestId('wiki-image-handle-right')).toBeNull()
  })

  // 읽기 전용이 되면 손잡이가 언마운트돼 pointerup 자체가 오지 않는다 — 놓기 가드(setImageWidth)는 wikiImageResize.test 가 검증한다.
  it('선택된 채 읽기 전용으로 바뀌면 손잡이가 사라지고 끌기 미리보기가 풀린다', async () => {
    const ed = await mount(IMG_50)
    select(ed)
    mockLayout()
    const handle = screen.getByTestId('wiki-image-handle-right')
    dragHandle(handle, 100, 196, { release: false })
    expect((screen.getByTestId('wiki-image').parentElement as HTMLElement).style.width).toBe('62%')
    act(() => {
      ed.setEditable(false)
    })
    expect(screen.queryByTestId('wiki-image-handle-right')).toBeNull()
    expect(screen.queryByTestId('wiki-image-width-label')).toBeNull()
    expect((screen.getByTestId('wiki-image').parentElement as HTMLElement).style.width).toBe('50%')
    expect(imageWidth(ed)).toBe(50)
  })

  it('거친 포인터(손가락)면 없다', async () => {
    coarse.value = true
    const ed = await mount(IMG_50)
    select(ed)
    expect(screen.queryByTestId('wiki-image-handle-right')).toBeNull()
  })
})

describe('WikiImageNodeView 끌기', () => {
  it('끄는 동안은 라벨만 바뀌고 놓을 때 attrs 한 번, 실행 취소 한 번에 원래 값', async () => {
    const ed = await mount(IMG_50)
    select(ed)
    mockLayout()

    const handle = screen.getByTestId('wiki-image-handle-right')
    dragHandle(handle, 100, 196, { release: false })
    expect(screen.getByTestId('wiki-image-width-label')).toHaveTextContent('62%')
    expect(imageWidth(ed)).toBe(50)

    fireEvent.pointerUp(handle, { clientX: 196, pointerId: 1 })
    expect(imageWidth(ed)).toBe(62)

    act(() => {
      ed.commands.undo()
    })
    expect(imageWidth(ed)).toBe(50)
  })

  it('이동 없이 누르기만 하면 원래 크기(null)를 그대로 두고 실행 취소 걸음도 만들지 않는다', async () => {
    const ed = await mount(IMG_PLAIN)
    select(ed)
    const before = ed.state.doc
    const handle = screen.getByTestId('wiki-image-handle-right')
    fireEvent.pointerDown(handle, { clientX: 100, pointerId: 1 })
    fireEvent.pointerUp(handle, { clientX: 100, pointerId: 1 })
    expect(imageWidth(ed)).toBeNull()
    expect(ed.state.doc.eq(before)).toBe(true)
  })

  it('pointercancel 은 끌던 폭을 저장하지 않고 라벨만 지운다', async () => {
    const ed = await mount(IMG_50)
    select(ed)
    mockLayout()
    const handle = screen.getByTestId('wiki-image-handle-right')
    dragHandle(handle, 100, 196, { release: false })
    expect(screen.getByTestId('wiki-image-width-label')).toBeInTheDocument()
    fireEvent.pointerCancel(handle, { pointerId: 1 })
    expect(screen.queryByTestId('wiki-image-width-label')).toBeNull()
    expect(imageWidth(ed)).toBe(50)
    // 취소 뒤 놓기가 와도 저장하지 않는다.
    fireEvent.pointerUp(handle, { clientX: 196, pointerId: 1 })
    expect(imageWidth(ed)).toBe(50)
  })

  it('2px 미만 흔들림은 원래 크기 사진을 % 폭으로 바꾸지 않는다', async () => {
    const ed = await mount(IMG_PLAIN)
    select(ed)
    mockLayout()
    const before = ed.state.doc
    const handle = screen.getByTestId('wiki-image-handle-right')
    dragHandle(handle, 100, 101, { release: false })
    expect(screen.queryByTestId('wiki-image-width-label')).toBeNull()
    fireEvent.pointerUp(handle, { clientX: 101, pointerId: 1 })
    expect(imageWidth(ed)).toBeNull()
    expect(ed.state.doc.eq(before)).toBe(true)
  })

  it('끄는 중 선택이 풀려 손잡이가 사라지면 끌던 폭과 라벨이 남지 않고 저장도 하지 않는다', async () => {
    const ed = await mount(IMG_50)
    select(ed)
    mockLayout()
    const handle = screen.getByTestId('wiki-image-handle-right')
    dragHandle(handle, 100, 196, { release: false })
    expect(screen.getByTestId('wiki-image-width-label')).toHaveTextContent('62%')
    // 동료 편집 등으로 선택이 풀린다 — 손잡이가 언마운트돼 pointerup/cancel 이 오지 않는다.
    act(() => {
      ed.view.dispatch(ed.state.tr.setSelection(TextSelection.create(ed.state.doc, 1)))
    })
    expect(screen.queryByTestId('wiki-image-handle-right')).toBeNull()
    expect(screen.queryByTestId('wiki-image-width-label')).toBeNull()
    expect((screen.getByTestId('wiki-image').parentElement as HTMLElement).style.width).toBe('50%')
    expect(imageWidth(ed)).toBe(50)
  })

  it('포인터 캡처를 잃으면(lostpointercapture) 끌던 상태를 비우고 저장하지 않는다', async () => {
    const ed = await mount(IMG_50)
    select(ed)
    mockLayout()
    const handle = screen.getByTestId('wiki-image-handle-right')
    dragHandle(handle, 100, 196, { release: false })
    fireEvent.lostPointerCapture(handle, { pointerId: 1 })
    expect(screen.queryByTestId('wiki-image-width-label')).toBeNull()
    expect(imageWidth(ed)).toBe(50)
  })

  it('끌기를 놓은 뒤에도 사진이 통째 선택된 채라 손잡이가 남는다', async () => {
    const ed = await mount(IMG_50)
    select(ed)
    mockLayout()
    const handle = screen.getByTestId('wiki-image-handle-right')
    dragHandle(handle, 100, 196)
    expect(imageWidth(ed)).toBe(62)
    expect(ed.state.selection).toBeInstanceOf(NodeSelection)
    expect(screen.getByTestId('wiki-image-handle-right')).toBeInTheDocument()
  })
})

// 문단 정렬에 따라 고정점이 달라 손잡이가 포인터를 따라가야 한다(왼쪽 끝 고정 1배, 가운데 2배, 오른쪽 끝 고정은 왼쪽 손잡이·반대 방향).
describe('WikiImageNodeView 정렬별 끌기', () => {
  /** 첫 문단에 textAlign 을 주고 사진을 선택한다. */
  async function mountAligned(align: 'center' | 'right' | null): Promise<Editor> {
    const ed = await mount(IMG_50)
    act(() => {
      ed.view.dispatch(ed.state.tr.setNodeAttribute(0, 'textAlign', align))
    })
    select(ed)
    mockLayout()
    return ed
  }

  /** 선택을 유지한 채 첫 문단 정렬만 바꾼다 — 노드뷰는 다시 그려지지 않는다. */
  function setAlign(ed: Editor, align: 'right' | null) {
    act(() => {
      ed.view.dispatch(ed.state.tr.setNodeAttribute(0, 'textAlign', align))
    })
  }

  it('왼쪽(기본): 오른쪽 손잡이, +96px 이면 400+96=496 → 62%', async () => {
    const ed = await mountAligned(null)
    const handle = screen.getByTestId('wiki-image-handle-right')
    dragHandle(handle, 100, 196)
    expect(imageWidth(ed)).toBe(62)
  })

  it('가운데: 오른쪽 손잡이, +48px 이면 폭 변화 2배(400+96) → 62%', async () => {
    const ed = await mountAligned('center')
    expect(screen.queryByTestId('wiki-image-handle-left')).toBeNull()
    const handle = screen.getByTestId('wiki-image-handle-right')
    dragHandle(handle, 100, 148)
    expect(imageWidth(ed)).toBe(62)
  })

  it('오른쪽: 왼쪽 손잡이, 왼쪽으로 96px 끌면 넓어져 62%', async () => {
    const ed = await mountAligned('right')
    expect(screen.queryByTestId('wiki-image-handle-right')).toBeNull()
    const handle = screen.getByTestId('wiki-image-handle-left')
    dragHandle(handle, 100, 4)
    expect(imageWidth(ed)).toBe(62)
  })

  it('사진 선택 중 문단 정렬을 right 로 바꾸면 손잡이가 왼쪽으로 옮겨진다', async () => {
    const ed = await mountAligned(null)
    expect(screen.getByTestId('wiki-image-handle-right')).toBeTruthy()
    setAlign(ed, 'right')
    expect(screen.getByTestId('wiki-image-handle-left')).toBeTruthy()
    expect(screen.queryByTestId('wiki-image-handle-right')).toBeNull()
  })

  it('정렬을 바꾼 뒤 왼쪽 손잡이를 왼쪽으로 끌면 커진다', async () => {
    const ed = await mountAligned(null)
    setAlign(ed, 'right')
    mockLayout()
    const handle = screen.getByTestId('wiki-image-handle-left')
    dragHandle(handle, 100, 4)
    expect(imageWidth(ed)).toBe(62)
  })

  it('끄는 중 문단 정렬이 바뀌어도 놓을 때까지 손잡이·라벨 쪽이 시작 때 그대로다', async () => {
    const ed = await mountAligned(null)
    const handle = screen.getByTestId('wiki-image-handle-right')
    dragHandle(handle, 100, 196, { release: false })
    setAlign(ed, 'right')
    expect(screen.getByTestId('wiki-image-handle-right')).toBeTruthy()
    expect(screen.queryByTestId('wiki-image-handle-left')).toBeNull()
    expect(screen.getByTestId('wiki-image-width-label').className).toContain('right-1')
    // 정렬이 바뀐 뒤에도 배율이 시작 때(1배)로 얼어 있어야 한다 — 풀렸다면 -1배로 400-96 → 38% 가 된다.
    fireEvent.pointerMove(screen.getByTestId('wiki-image-handle-right'), { clientX: 196, pointerId: 1 })
    expect(screen.getByTestId('wiki-image-width-label')).toHaveTextContent('62%')
    fireEvent.pointerUp(screen.getByTestId('wiki-image-handle-right'), { clientX: 196, pointerId: 1 })
    expect(imageWidth(ed)).toBe(62)
    expect(screen.getByTestId('wiki-image-handle-left')).toBeTruthy()
  })

  it('getPos 가 범위 밖 위치를 주어도 던지지 않고 기본(오른쪽) 손잡이를 그린다', async () => {
    const ed = await mount(IMG_50)
    select(ed)
    // 낡은 위치에서 resolve 가 RangeError 를 던지는 상황 — 손잡이의 정렬 구독(parentAlign)이 부른 호출만 던지게 하고 나머지(선택 매핑 등)는 원래대로 둔다.
    const proto = Object.getPrototypeOf(ed.state.doc)
    const original = proto.resolve
    const pos = imagePos(ed)
    const resolve = vi.spyOn(proto, 'resolve').mockImplementation(function (this: unknown, ...args: unknown[]) {
      const p = args[0]
      if (p === pos && new Error().stack?.includes('parentAlign')) throw new RangeError('stale pos')
      return original.call(this, ...args)
    })
    try {
      expect(() => {
        act(() => {
          ed.view.dispatch(ed.state.tr.setMeta('stale', true))
        })
      }).not.toThrow()
    } finally {
      resolve.mockRestore()
    }
    expect(screen.getByTestId('wiki-image-handle-right')).toBeTruthy()
  })

  it('오른쪽 정렬이면 끄는 중 라벨도 왼쪽에 놓인다', async () => {
    await mountAligned('right')
    const handle = screen.getByTestId('wiki-image-handle-left')
    dragHandle(handle, 100, 4, { release: false })
    expect(screen.getByTestId('wiki-image-width-label').className).toContain('left-1')
  })

  it('정렬을 없음으로 되돌리면 다시 오른쪽', async () => {
    const ed = await mountAligned('right')
    expect(screen.getByTestId('wiki-image-handle-left')).toBeTruthy()
    setAlign(ed, null)
    expect(screen.getByTestId('wiki-image-handle-right')).toBeTruthy()
    expect(screen.queryByTestId('wiki-image-handle-left')).toBeNull()
  })
})

// 첨부 사진 로딩·오류 자리표시도 저장된 폭을 채워 다 받은 뒤 레이아웃이 튀지 않는다.
describe('WikiImageNodeView 자리표시 폭', () => {
  const ATTACH_50 = '<img src="/api/v1/wiki/attachments/7/content" alt="a" width="50%">'

  it('로딩 자리표시가 저장된 폭(50%)의 감싸개 안에서 폭을 채운다', async () => {
    blob.value = { url: null, isError: false }
    let ed: Editor | null = null
    render(
      <QueryClientProvider client={new QueryClient()}>
        <Note md={ATTACH_50} onEditor={(e) => (ed = e)} />
      </QueryClientProvider>,
    )
    const ph = await screen.findByTestId('wiki-image-loading')
    expect(ed).not.toBeNull()
    expect((ph.parentElement as HTMLElement).style.width).toBe('50%')
    expect(ph.className).toContain('w-full')
  })

  it('오류 자리표시도 저장된 폭을 채운다', async () => {
    blob.value = { url: null, isError: true }
    render(
      <QueryClientProvider client={new QueryClient()}>
        <Note md={ATTACH_50} onEditor={() => {}} />
      </QueryClientProvider>,
    )
    const ph = await screen.findByTestId('wiki-image-error')
    expect((ph.parentElement as HTMLElement).style.width).toBe('50%')
    expect(ph.className).toContain('w-full')
  })

  it('폭이 없으면 자리표시는 기존 크기 그대로(감싸개 폭 없음)', async () => {
    blob.value = { url: null, isError: false }
    render(
      <QueryClientProvider client={new QueryClient()}>
        <Note md="![a](/api/v1/wiki/attachments/7/content)" onEditor={() => {}} />
      </QueryClientProvider>,
    )
    const ph = await screen.findByTestId('wiki-image-loading')
    expect((ph.parentElement as HTMLElement).style.width).toBe('')
    expect(ph.className).not.toContain('w-full')
  })
})
