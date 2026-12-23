// 노드 지시 서식 편집칸(WP-2177) — 노트 편집기와 같은 스키마(wikiSchemaExtensions)로 마크다운 지시를 결과 모습으로 고친다.
// 마크다운 읽기·쓰기만 지시용(instructionSchemaExtensions — 꺾쇠 태그·주석을 글자로, 문단 안 줄바꿈을 줄로 둔다)으로 바꿔 끼운다.
// 테두리 상자 머리에 아이콘 도구 줄(굵게·기울임·제목·글머리·번호·표·코드·링크)을 붙이고, 오른쪽에 「마크다운 원문」 보기를 둔다.
// 실시간 동기화가 없는 단독 편집기라 노트 편집기(WikiEditor)의 collab·멘션·슬래시는 쓰지 않는다.
import '@/components/wiki/wiki-editor.css'

import { EditorContent, useEditor, type UseEditorOptions,useEditorState } from '@tiptap/react'
import { FileCode } from 'lucide-react'
import { type Ref, useEffect, useId, useImperativeHandle, useMemo, useRef, useState } from 'react'

import {
  BOLD_ACTION,
  BULLET_LIST_ACTION,
  CODE_BLOCK_ACTION,
  type EditorFormatAction,
  FORMAT_BUTTON_CLASS,
  formatActionTitle,
  HEADING3_ACTION,
  ITALIC_ACTION,
  ORDERED_LIST_ACTION,
  TABLE_ACTION,
} from '@/components/editor/editorFormatActions'
import { EditorLinkButton } from '@/components/editor/EditorLinkButton'
import { BodyHistory } from '@/components/mentions/bodyHistory'
import { Button } from '@/components/ui/button'
import { WikiMarkdownSourceDialog } from '@/components/wiki/WikiMarkdownSourceDialog'
import { flushPendingDomChanges, ImeCommitFlush } from '@/lib/imeCommitFlush'
import { isImeComposing } from '@/lib/imeKey'
import { keepFocusProps } from '@/lib/keepFocus'
import { ghostToggleClass } from '@/lib/selectionStyles'
import { cn } from '@/lib/utils'

import { instructionSchemaExtensions } from './instructionMarkdown'

/** 도구 단추 순서 — 글자 꾸밈 | 블록(제목·목록·표·코드). 링크는 그 뒤 따로(주소 입력 팝오버). 묶음 사이에 구분선. */
const GROUPS: EditorFormatAction[][] = [
  [BOLD_ACTION, ITALIC_ACTION],
  [HEADING3_ACTION, BULLET_LIST_ACTION, ORDERED_LIST_ACTION, TABLE_ACTION, CODE_BLOCK_ACTION],
]

/** 도구 줄 묶음 사이 세로 구분선(채팅 서식 줄과 같은 모양). */
function Divider() {
  return <span className="mx-1 h-4 w-px shrink-0 bg-border" aria-hidden />
}

/** 부모(지시 창)가 편집칸에 시키는 일. */
export interface InstructionRichEditorHandle {
  /** 지시 본문에 초점을 준다 — 잠긴(읽기 전용) 편집칸에도 된다. */
  focusBody: () => void
}

export interface InstructionRichEditorProps {
  /** 본문 초점 손잡이 — 창이 잠기며 초점 둘 곳이 사라졌을 때 쓴다(WP-3331). */
  ref?: Ref<InstructionRichEditorHandle>
  /** 마운트 때 한 번 읽는 처음 글(마크다운). 바뀌어도 다시 쓰지 않는다 — 새 글로 바꾸려면 부모가 key 로 다시 마운트한다. */
  value: string
  /** 글이 바뀔 때마다 지금 글을 마크다운으로 알린다. */
  onChange: (md: string) => void
  /** 읽기 전용 — 편집칸을 잠그고 서식 단추를 끈다(원문 보기는 남는다). */
  readOnly: boolean
  /** Cmd/Ctrl+Enter — 한글 조합 중에는 부르지 않는다. */
  onSubmitShortcut?: () => void
  /** Esc — 한글 조합 중에는 부르지 않는다. 없으면 키를 그대로 흘려보낸다. */
  onEscape?: () => void
  /** 편집칸 접근 이름. */
  ariaLabel: string
  /** 원문 보기의 내려받기 파일 이름에 쓰인다. */
  sourceTitle: string
  /** 바깥 상자에 덧붙일 클래스 — 창 안에서 남은 높이를 채울 때(flex-1) 쓴다. */
  className?: string
}

/** 이 편집기가 복사·잘라낼 때 클립보드 html 에 남기는 출처 표지 — 붙여넣을 때 구조 유지 여부를 가른다. */
const CLIP_MARK = 'data-wp-instruction-clip="1"'

/**
 * 노드 지시 서식 편집칸 — 비제어 편집기. `## `·`- `·`1. ` 입력과 마크다운 표 붙여넣기는 공용 스키마의 입력 규칙·붙여넣기 변환으로 바로 서식이 된다.
 * 단축키 콜백은 에디터 옵션에 직접 넣지 않고 ref 로 최신 값을 읽는다 — 옵션이 바뀌면 다시 적용되며 한글 조합이 끊긴다(WP-3122).
 */
export function InstructionRichEditor({
  ref,
  value,
  onChange,
  readOnly,
  onSubmitShortcut,
  onEscape,
  ariaLabel,
  sourceTitle,
  className,
}: InstructionRichEditorProps) {
  const latest = useRef({ onChange, onSubmitShortcut, onEscape })
  useEffect(() => {
    latest.current = { onChange, onSubmitShortcut, onEscape }
  })
  const [sourceOpen, setSourceOpen] = useState(false)
  const [sourceMarkdown, setSourceMarkdown] = useState('')
  const [initialContent] = useState(() => value)

  // 리렌더마다 새 배열·객체 참조를 넘기면 TipTap EditorInstanceManager.compareOptions 가 옵션 변경으로 보고
  // editor.setOptions -> view.updateState 를 호출해 한글 IME 조합이 끊기므로 참조를 고정한다(WP-3122).
  const extensions = useMemo(
    () => [
      // 노트와 같은 문서 스키마(표·링크 포함)에 지시용 마크다운 설정 — AI 가 원문으로 읽는 꺾쇠 태그·주석·줄바꿈을 지우지 않는다.
      // 변경 판정(instructionMarkdown)도 같은 목록으로 왕복해야 저장 글과 판정이 어긋나지 않는다.
      ...instructionSchemaExtensions(),
      // 공용 스키마는 실행 취소를 끈다(노트는 Yjs 가 맡는다) — 단독 편집기라 Ctrl/Cmd+Z 기록을 따로 단다.
      BodyHistory,
      // macOS Chrome 에서 한글 조합을 끝내는 Enter 가 마지막 글자를 지우지 않게(WP-333).
      ImeCommitFlush,
    ],
    [],
  )

  // 읽기 전용이면서 지시가 비었으면 「지시 없음」을 보이고 본문 설명으로 잇는다(WP-3297).
  // 편집 중에는 늘 false 라 입력으로 value 가 바뀌어도 아래 attributes 참조가 그대로다(WP-3122).
  const showEmptyHint = readOnly && value.trim() === ''
  const emptyHintId = useId()

  // 읽기 전용을 textbox 로 두면 화면 낭독기가 입력란으로 알려 브라우즈 모드로 제목·목록·표를 훑지 못한다 — 문서로 알린다.
  // 함수형 attributes 는 tiptap 이 생성 때 무시해 객체로 둔다. 전환 때는 setEditable 이 어차피 옵션을 다시 적용해 한글 조합 끊김(WP-3122)에 새 영향이 없다.
  // tabindex 는 두 모드 모두 직접 단다 — tiptap 은 편집할 수 있을 때만 달아, 잠긴 본문이 Tab 으로 닿지 않고
  // 본문에 초점이 있는 채 잠기면 초점을 잃는다(WP-3297).
  const attributes = useMemo(
    (): Record<string, string> =>
      readOnly
        ? { role: 'document', 'aria-label': ariaLabel, tabindex: '0', ...(showEmptyHint && { 'aria-describedby': emptyHintId }) }
        : { role: 'textbox', 'aria-multiline': 'true', 'aria-label': ariaLabel, tabindex: '0' },
    [ariaLabel, readOnly, showEmptyHint, emptyHintId],
  )

  const editorProps = useMemo<UseEditorOptions['editorProps']>(
    () => ({
      // 서식 붙여넣기(웹·워드의 span style·div align 등)는 지시에 HTML 로 저장되므로 글자만 붙인다 — 마크다운 글(## 제목·표)은 transformPastedText 가 서식으로 바꾼다.
      handlePaste: (view, e) => {
        const cd = e.clipboardData
        const plain = cd?.getData('text/plain')
        if (!cd || !plain || !cd.types.includes('text/html')) return false
        // 이 편집기가 복사할 때 클립보드 html 에 남긴 표지(CLIP_MARK)가 있는 것만 ProseMirror 기본 처리로 — 표·목록·제목·링크 구조를 그대로 붙인다.
        // 표지가 html 에 실려 있어 다른 노드 지시 창(새 편집기 인스턴스)에 붙여도 구조가 유지된다.
        // 노트 편집기 등 바깥 복사는 data-pm-slice 가 있어도 표지가 없어 글자로 붙는다(노트의 정렬·색 글자가 span style·div align HTML 로 저장되지 않게).
        const html = cd.getData('text/html')
        if (html.includes(CLIP_MARK) && html.includes('data-pm-slice')) return false
        e.preventDefault()
        view.pasteText(plain)
        return true
      },
      attributes,
      handleKeyDown: (_view, e) => {
        // 한글 조합 중의 Enter·Esc 는 조합 확정용이다 — 저장·닫기로 받지 않는다.
        if (isImeComposing(e)) return false
        const { onSubmitShortcut: submit, onEscape: escape } = latest.current
        if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && submit) {
          e.preventDefault()
          submit()
          return true
        }
        if (e.key === 'Escape' && escape) {
          e.preventDefault()
          escape()
          return true
        }
        return false
      },
    }),
    [attributes],
  )

  const editor = useEditor({
    extensions,
    // 마크다운 문자열 — tiptap-markdown 이 content 를 마크다운으로 읽는다.
    content: initialContent,
    editable: !readOnly,
    editorProps,
    onUpdate: ({ editor: ed }) => latest.current.onChange(ed.storage.markdown.getMarkdown()),
  })

  // tiptap 의 focus 명령은 잠긴 편집기에서 아무것도 하지 않아 본문 요소에 직접 초점을 준다(WP-3331).
  useImperativeHandle(ref, () => ({ focusBody: () => editor?.view.dom.focus({ preventScroll: true }) }), [editor])

  // 복사·잘라내기 출처 표지 — 편집기 안 복사일 때 ProseMirror 가 쓴 클립보드 html 의 첫 요소에 CLIP_MARK 를 더한다.
  // ProseMirror 의 copy 처리는 편집기 요소에서 끝나므로 덧붙임은 document 의 버블 단계(그 뒤)에서 한다.
  // 다만 cut 은 ProseMirror 가 클립보드를 쓴 직후 선택을 지워 target 이 DOM 에서 떨어지므로, 출처(편집기 안인가)는 그 전인 capture 단계에서 판정해 둔다.
  // 판정값은 이 effect 안 변수라 창을 닫았다 열어도 클립보드 html 의 표지만 남는다.
  useEffect(() => {
    if (!editor) return
    let fromEditor = false
    const detect = (e: ClipboardEvent) => {
      fromEditor = e.target instanceof Node && editor.view.dom.contains(e.target)
    }
    const mark = (e: ClipboardEvent) => {
      const own = fromEditor
      fromEditor = false
      if (!own) return
      const cd = e.clipboardData
      const html = cd?.getData('text/html')
      if (!cd || !html || !html.includes('data-pm-slice') || html.includes(CLIP_MARK)) return
      cd.setData('text/html', html.replace(/<([a-zA-Z][^\s>/]*)/, `<$1 ${CLIP_MARK}`))
    }
    document.addEventListener('copy', detect, true)
    document.addEventListener('cut', detect, true)
    document.addEventListener('copy', mark)
    document.addEventListener('cut', mark)
    return () => {
      document.removeEventListener('copy', detect, true)
      document.removeEventListener('cut', detect, true)
      document.removeEventListener('copy', mark)
      document.removeEventListener('cut', mark)
    }
  }, [editor])

  // 읽기 전용이 열린 뒤 바뀌어도(노드가 사라짐 등) 편집칸에 바로 반영한다 — useEditor 는 옵션이 바뀌어 다시 적용할 때도 editable 은 지금 값을 지킨다.
  // emitUpdate=false — 글은 그대로라 update 이벤트(onChange)를 내지 않는다. 내면 부모 초안이 편집기 직렬화 글로 덮인다.
  useEffect(() => {
    if (!editor || editor.isEditable !== readOnly) return
    // 한글 조합 중에 잠기면 초점이 본문에 남아(WP-3297 tabindex) blur 가 없고, 브라우저 조합이 살아 view.composing 이 true 로 남는다.
    // 그러면 풀린 뒤 첫 글자가 앞서 조합하던 글자를 덮어쓴다 — 잠그기 직전에 초점을 뗐다 다시 줘 조합을 확정시킨다.
    // 조합 중이 아닐 때는 부르지 않는다(blur/focus 이벤트를 괜히 내지 않는다).
    if (readOnly && editor.view.composing) {
      editor.view.dom.blur()
      editor.view.dom.focus({ preventScroll: true })
    }
    // 확정하며 바뀐 글자(하→한)나 막 지운 글자처럼 아직 문서에 없는 DOM 변경을 잠그기 전에 반영한다. ProseMirror 는 잠긴 뒤의
    // DOM 변경을 버려 화면과 「마크다운 원문」이 달라진다(WP-3331). 밀린 변경이 없으면 아무 일도 하지 않는다.
    if (readOnly) flushPendingDomChanges(editor.view)
    editor.setEditable(!readOnly, false)
  }, [editor, readOnly])

  // 선택·문서가 바뀔 때 단추 눌림 상태만 다시 읽는다.
  const active = useEditorState({
    editor,
    selector: ({ editor: e }) =>
      e
        ? (Object.fromEntries([...GROUPS.flat().map((a) => [a.key, a.isActive(e)]), ['link', e.isActive('link')]]) as Record<string, boolean>)
        : {},
  })

  // 원문 보기 — 여는 순간의 마크다운만 담는다(노트 원문 보기와 같은 방식, WikiEditor onViewSource).
  const openSource = () => {
    if (!editor) return
    setSourceMarkdown(editor.storage.markdown.getMarkdown())
    setSourceOpen(true)
  }

  return (
    <div
      data-testid="instruction-rich-editor"
      // 도구 줄과 편집칸을 한 테두리 상자로 묶는다 — 편집칸에 초점이 오면 상자 전체에 초점 링(입력칸과 같은 토큰).
      className={cn(
        'flex min-h-0 flex-col rounded-md border border-input bg-background focus-within:border-ring focus-within:ring-[3px] focus-within:ring-ring',
        className,
      )}
    >
      <div
        role="toolbar"
        aria-label="서식"
        className="flex flex-wrap items-center gap-0.5 border-b px-1 py-1"
      >
        {GROUPS.map((group, gi) => (
          <div key={gi} className="flex shrink-0 items-center gap-0.5">
            {gi > 0 && <Divider />}
            {group.map((a) => (
              <Button
                key={a.key}
                type="button"
                variant="ghost"
                size="icon"
                aria-label={a.label}
                title={formatActionTitle(a)}
                aria-pressed={!!active?.[a.key]}
                disabled={readOnly || !editor}
                data-testid={`instruction-format-${a.key}`}
                onClick={() => editor && a.run(editor)}
                // 누를 때 편집칸 선택을 잃지 않게 한다.
                {...keepFocusProps}
                className={cn(FORMAT_BUTTON_CLASS, ghostToggleClass(!!active?.[a.key]))}
              >
                <a.icon aria-hidden />
              </Button>
            ))}
          </div>
        ))}
        <Divider />
        {editor && (
          <EditorLinkButton editor={editor} active={!!active?.link} testId="instruction-format-link" disabled={readOnly} />
        )}
        {/* 원문 보기 — 노트의 「마크다운 소스」와 같은 대화상자(복사·.md 내려받기). 읽기만 하므로 읽기 전용에서도 쓴다. */}
        <Button
          type="button"
          variant="ghost"
          size="sm"
          aria-label="마크다운 원문"
          data-testid="instruction-source"
          className="ml-auto shrink-0 text-muted-foreground hover:text-foreground"
          onClick={openSource}
        >
          <FileCode aria-hidden />
          마크다운 원문
        </Button>
      </div>
      {showEmptyHint && (
        <p id={emptyHintId} className="px-3 py-2 text-sm text-muted-foreground" data-testid="instruction-empty">
          지시 없음
        </p>
      )}
      {/* wiki-editor — 노트 본문 CSS(빈 글 안내·링크·표) 스코프. 제목·목록·코드·표 모양은 전역 .ProseMirror 규칙이 노트와 같게 그린다. */}
      {/* 읽기 전용에서 글이 비어도 숨기지 않는다 — 숨기면 다 지운 채 잠길 때 본문이 초점을 잃는다(WP-3297). */}
      <EditorContent
        editor={editor}
        className="wiki-editor min-h-0 flex-1 overflow-y-auto px-3 py-2 text-sm [&_.ProseMirror]:min-h-[240px] [&_.ProseMirror]:outline-none"
      />
      <WikiMarkdownSourceDialog open={sourceOpen} onOpenChange={setSourceOpen} title={sourceTitle} markdown={sourceMarkdown} />
    </div>
  )
}
