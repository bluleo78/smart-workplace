// 노트 HTML 블록 NodeView(WP-1242) — 블록 소스를 격리 iframe 에서 원본처럼 실행해 보이고, 편집할 때만 막대·소스 편집 칸을 연다.
// WP-1300: 평소엔 미리보기만(올리면 막대), 선택하면 다시 올리기·크게 보기·삭제와 키 안내, 소스 편집은 코드(줄 번호·색 구분)와 미리보기를 나란히.
// WP-1302: 「✦ AI로 고치기」 — 블록 아래 입력 칸(WikiHtmlEmbedAiPanel)에서 지시하고, 결과를 비교해 「적용」할 때만 소스를 바꾼다.
// WP-1309: 「글자 고치기」 — 블록 화면 위 글자를 눌러 바로 고친다(HTML 문서 보이는 화면 편집과 같은 공용 모듈 lib/htmlTextEdit).
import { NodeSelection, TextSelection } from '@tiptap/pm/state'
import { NodeViewContent, NodeViewWrapper, type ReactNodeViewProps, useEditorState } from '@tiptap/react'
import { Code2, Crosshair, MoreHorizontal, Type, X } from 'lucide-react'
import { type RefObject, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { toast } from 'sonner'

import { AiIcon } from '@/components/ai/AiIcon'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/overlay/dropdown-menu'
import { useDebounceValue } from '@/hooks/useDebounceValue'
import { useHtmlEditFrame } from '@/hooks/useHtmlEditFrame'
import { useHtmlFrameReload } from '@/hooks/useHtmlFrameReload'
import type { HtmlPicker } from '@/hooks/useHtmlPicker'
import { useLatest } from '@/hooks/useLatest'
import { focusLost } from '@/hooks/useRestoreFocusOnExit'
import { useUnsavedChangesWarning } from '@/hooks/useUnsavedChangesWarning'
import { pickedLabel } from '@/lib/htmlPicker'
import type { HtmlTextEdit } from '@/lib/htmlTextEditSource'
import { isMacLike } from '@/lib/platform'
import { HTML_DOCUMENT_CANVAS_CLASS } from '@/lib/sandboxedHtml'
import { hasUnsavedInput } from '@/lib/unsavedInput'
import { cn } from '@/lib/utils'

import { SandboxedHtmlFrame } from '../SandboxedHtmlFrame'
import { useEmbedFrame } from './useEmbedFrame'
import { ScriptPausedBadge, useHtmlSourceScripts } from './wikiHtmlBlockSecurity'
import { useWikiHtmlEmbedAi } from './WikiHtmlEmbedAiContext'
import { type AiFixApplyResult, WikiHtmlEmbedAiPanel } from './WikiHtmlEmbedAiPanel'
import { WikiHtmlEmbedExpandDialog, WikiHtmlEmbedReuploadDialog } from './WikiHtmlEmbedDialogs'
import { htmlEmbedKeyHint, VISUAL_EDIT_HINT_NONE } from './wikiHtmlEmbedHint'
import {
  deleteHtmlEmbed,
  hasHtmlEmbedOpenMark,
  replaceHtmlEmbedSource,
  selectHtmlEmbed,
  setHtmlEmbedSourceOpen,
} from './wikiHtmlEmbedSource'
import { useWikiInputRejected } from './WikiInputRejectedContext'
import { keepFocus, pinBlock, pinFlex, pinInlineFlex } from './wikiPinVisible'
import { stopReturnKeyWait, waitForReturnKey } from './wikiReturnKey'
import { forgetTextEditing, markTextEditing, otherTextEditing, type TextEditingBlock } from './wikiTextEditingBlocks'

/** 소스 칸을 연 채(이 화면에서 고치는 중) 미리보기를 다시 그리기까지 기다리는 시간(ms) — 글자마다 스크립트를 다시 돌리지 않게. */
export const PREVIEW_DEBOUNCE_MS = 500
/** 소스 칸이 닫힌 채(동료가 고친 글자가 들어옴) 기다리는 시간(ms) — 보는 사람의 차트가 동료 타자마다 깜빡이며 다시 돌지 않게 더 길게. */
export const REMOTE_PREVIEW_DEBOUNCE_MS = 2000

/**
 * 편집 가능 여부를 따라간다 — 편집기 setEditable 은 거래 없이 'update' 이벤트만 내므로 그때 다시 읽는다.
 * view.editable 을 본다: 첫 그리기 때 editor.isEditable 은 view 가 정해지기 전이라 거짓일 수 있다(wikiStyleNode 와 같은 이유).
 * 편집할 수 없게 되면 상태를 바꾸기 전에 onLost 를 부른다 — 편집 중인 화면이 아직 그대로일 때 마무리한다(WP-3588).
 */
function useViewEditable({ editor, view }: Pick<ReactNodeViewProps, 'editor' | 'view'>, onLost: () => void): boolean {
  const [editable, setEditable] = useState(() => view.editable)
  const onLostRef = useLatest(onLost)
  useEffect(() => {
    const sync = () => {
      if (!view.editable) onLostRef.current()
      setEditable(view.editable)
    }
    sync()
    editor.on('update', sync)
    return () => {
      editor.off('update', sync)
    }
  }, [editor, view, onLostRef])
  return editable
}

/**
 * 이 블록이 노드 선택(블록 통째 선택)인지 — tiptap 의 selected 는 블록을 덮는 글자 범위 선택(전체 선택·드래그)에서도 참이라,
 * 그때 막대 단추·키 안내가 블록마다 뜨지 않게 NodeSelection 이고 그 위치가 이 블록일 때만 참으로 본다.
 * 선택 거래마다 다시 판정한다(useEditorState) — 노드 선택 → 전체 선택처럼 selected 가 그대로인 변화도 따라가게.
 */
function useNodeSelected(editor: ReactNodeViewProps['editor'], getPos: ReactNodeViewProps['getPos']): boolean {
  return (
    useEditorState({
      editor,
      selector: ({ editor: ed }) => {
        const sel = ed?.state.selection
        return sel instanceof NodeSelection && sel.from === getPos()
      },
    }) ?? false
  )
}

/** 노드 글자의 줄 수(줄바꿈 수 + 1) — 끝 줄바꿈 뒤 빈 줄도 한 줄로 센다(편집기가 그 줄에 커서를 둘 수 있다). */
function countLines(source: string): number {
  let count = 1
  for (let i = source.indexOf('\n'); i >= 0; i = source.indexOf('\n', i + 1)) count++
  return count
}

/** 줄 번호 칸 글자 — 1 부터 count 까지 한 줄에 하나. */
function lineNumberText(count: number): string {
  let out = count > 0 ? '1' : ''
  for (let n = 2; n <= count; n++) out += `\n${n}`
  return out
}

/** 블록 선택 안내 — 플랫폼(⌘·Ctrl)은 화면을 여는 동안 바뀌지 않아 모듈을 불러올 때 한 번 정한다. */
const KEY_HINT = htmlEmbedKeyHint(isMacLike())

/** 글자 고치기 중 동료가 블록 소스를 바꿨을 때 알림 — 그 전에 고친 글자는 이미 들어갔고, 막 친 글자만 들어가지 못했다. */
export const TEXT_EDIT_CONFLICT_MESSAGE = '다른 사람이 이 블록을 고쳐 글자 고치기를 마쳤습니다 — 그 전에 고친 글자는 반영되어 있어요'

/** 「완료」를 눌렀는데 블록 문서가 답하지 않을 때 알림 — 글자 고치기를 끝내지 않는다(WP-3588). */
export const TEXT_EDIT_UNANSWERED_MESSAGE = '문서가 응답하지 않아 마지막으로 고친 글자를 받지 못했습니다. 잠시 뒤 다시 눌러 주세요'

/** 답을 기다리는 사이 블록 문서가 다시 열려 끝낼 때 알림 — 옛 창의 답은 오지 않는다(WP-3588). */
export const TEXT_EDIT_RELOADED_MESSAGE = '문서가 다시 열려 마지막으로 고친 글자가 빠졌을 수 있습니다. 내용을 확인해 주세요'

/** 보기 권한으로 내려가거나 잠겨 마지막 글자를 서버가 받지 않았을 때 알림 — 글자는 이 화면에만 남아 있다(WP-3588). */
export const TEXT_EDIT_REJECTED_MESSAGE =
  '편집할 수 없게 되어 마지막으로 고친 글자가 저장되지 않았습니다. 이 화면을 떠나면 사라지니 필요하면 복사해 두세요'

/** 블록 대화상자 종류 — 「다시 올리기」·「크게 보기」. */
type EmbedDialog = 'reupload' | 'expand'

/** 블록 작업 — 막대 단추·「⋯」 메뉴 항목. */
type EmbedAction = EmbedDialog | 'delete'

// 막대·단추·안내는 노트 CSS 가 숨기지 못하게 고정 ref(pinBlock·pinFlex·pinInlineFlex)로 박고, 단추 mousedown 은 keepFocus 로
// 편집기 선택이 단추로 옮겨 가지 않게 한다 — 둘 다 「AI로 고치기」 칸과 함께 쓰는 wikiPinVisible 의 모듈 값이다.

/**
 * HTML 블록 화면.
 * - 미리보기: SandboxedHtmlFrame(allowScripts) — sandbox 에 allow-same-origin 이 없어 불투명 출처로 돈다(앱 쿠키·저장소·화면에 닿지 못함).
 *   CDN 스크립트 로드는 막지 않는다. 문서 끝에 높이 보고 스크립트를 붙이고, 이 iframe 이 보낸 메시지만 받아 범위로 잘라 높이를 맞춘다.
 * - 막대(편집할 때만, WP-1300): 「⟨⟩ HTML 블록」 이름표(누르면 블록 통째 선택)·「소스 편집」(열면 「완료」)·오른쪽에 선택 땐
 *   「다시 올리기」「크게 보기」「삭제」, 아니면 「⋯」 메뉴(같은 세 가지). 평소엔 자리만 두고 감춘다 — 올리거나(hover)·선택하거나·소스를 열면
 *   보인다(CSS). 자리를 늘 두는 것은 올릴 때마다 아래 글이 밀려 흔들리지 않게. 순서는 이름표 · 「✦ AI로 고치기」(WP-1302, 시안대로 맨 앞) · 「소스 편집」 · 「◎ 고르기」(WP-1301).
 * - 「✦ AI로 고치기」(WP-1302): AI 를 쓸 수 있는 노트 편집 화면(WikiHtmlEmbedAiContext)에서만 보인다. 누르면 블록 아래 입력 칸이 열리고, 고른 요소 칩도
 *   그 칸 안으로 들어간다(닫혀 있으면 지금처럼 블록 아래). 칸을 닫아도(Esc·단추) 쓴 글은 남는다 — 이 화면 상태라 동료에게는 보이지 않는다.
 * - 블록이 통째 선택되면 아래에 키 안내(Enter 다음 줄 · Esc 바깥으로 · ⌘/Ctrl+Enter 바로 나가기).
 * - 소스(노드 글자 = Yjs 텍스트)는 NodeViewContent(contentDOM)다 — 늘 DOM 에 두되(ProseMirror 가 글자 자리를 잃지 않게) 「소스 편집」을
 *   켰을 때만 보인다. 열면 코드(왼쪽, 줄 번호 + 색 구분 데코레이션)와 미리보기(오른쪽)를 나란히, 좁으면 위아래로 둔다(CSS 컨테이너 쿼리).
 *   줄 번호는 노드 글자 줄 수로 그린 aria-hidden 칸이고, 소스와 한 스크롤 상자에 있어 같이 움직인다. 보기 전용 화면은 미리보기만.
 * - 소스 칸은 기본 닫힘(동료가 넣은 빈 블록 포함). 열림은 이 편집기 플러그인 상태(wikiHtmlEmbedSource 의 htmlEmbedSourceKey)가 쥐고
 *   블록 데코레이션으로 받는다 — 이 화면에서 슬래시로 막 넣은 블록은 삽입 거래가 연 채로 표시한다.
 * - 닫힌 블록에는 커서가 들어가지 않고 블록 통째 선택(선택 테두리)이 된다(WP-1288, 같은 플러그인). 그래서 닫을 때(「완료」·Esc) 커서가
 *   안에 있어도 따로 옮기지 않는다 — 닫는 거래 뒤 플러그인이 통째 선택으로 바꾼다.
 * - 열 때는 커서를 소스 끝에 두고 편집기에 포커스를 준다 — 단추를 누르고 바로 이어 쓸 수 있게.
 * - 미리보기는 소스를 늦춰 따라간다 — 소스 칸을 연 채면 PREVIEW_DEBOUNCE_MS, 닫힌 채(동료 편집)면 REMOTE_PREVIEW_DEBOUNCE_MS.
 *   iframe 은 문서 글자가 바뀔 때만 새로 만든다(SandboxedHtmlFrame 이 문자열로 비교) — 기다리는 동안 고쳤다 되돌린 소스는 다시 그리지 않는다.
 * - 높이 보고는 모듈 하나짜리 message 듣기(watchEmbedHeight)에 이 iframe 창을 등록해 받는다.
 * - 「글자 고치기」(WP-1309): 켜면 그때 소스(base)에 번호·지문을 단 문서(prepareHtmlTextEdit)를 띄우고 글자 고치기 스크립트를 함께 넣는다 — 켜 있는 동안
 *   iframe 문서는 그대로다(늦춘 미리보기를 따라가지 않는다). 입력이 쉴 때마다 고친 것을 base 에 되돌려 소스를 한 거래로 바꾼다(동료에게 바로 간다).
 *   바꾸기 전 소스가 마지막으로 내가 쓴 것과 다르면(동료가 고쳤다) 덮지 않고 글자 고치기를 끝낸다(알림). AI 칸·「다시 올리기」를 열면 먼저 끝낸다.
 *   켜면 열린 AI 칸을 닫는다(지시는 남는다) — 적용과 겹치면 친 글자가 동료 편집으로 여겨져 버려진다(WP-3623).
 *   노트 스크립트가 멈춘 채(WP-1290) 켜면 「우리 스크립트만」 iframe 으로 띄운다 — 글자 고치기·고르기 스크립트만 돌고 문서 스크립트는 CSP 로 막는다.
 *   스크립트 실행 여부는 켤 때의 소스가 허용된 것인지로 정하고 끝날 때까지 간다(설계 docs/design/wiki-html-visual-edit.md 「WP-1290 와의 관계」).
 *   켠 채 창 폭이 바뀌어 iframe 이 새 창으로 다시 뜨면 지금 소스를 새 기준으로 다시 띄운다 — 동료가 고쳤으면 띄우지 않고 끝낸다(WP-3488).
 *   화면·탭을 떠나거나 편집 권한이 없어지면 모으던 입력을 바로 소스에 넣고(서버가 받지 않았으면 알린다), 끝낼 때 블록 문서가 답하지 않으면 끝내지 않고 알린다(WP-3588).
 */
export function WikiHtmlEmbedView({ node, editor, view, getPos, decorations }: ReactNodeViewProps) {
  const source = node.textContent
  // 편집할 수 없게 될 때 할 일 — 아래 글자 고치기 배선이 있어야 정해져 layout effect 에서 채운다.
  const lostRef = useRef<() => void>(() => {})
  const editable = useViewEditable({ editor, view }, () => lostRef.current())
  const sourceOpen = hasHtmlEmbedOpenMark(decorations)
  const showSource = editable && sourceOpen
  const nodeSelected = useNodeSelected(editor, getPos)
  const showSelected = editable && nodeSelected
  const previewSource = useDebounceValue(source, showSource ? PREVIEW_DEBOUNCE_MS : REMOTE_PREVIEW_DEBOUNCE_MS)
  // 글자 고치기(WP-1309) — 켠 때의 소스(base)·노트 스크립트 실행 여부(pageScripts)와 마지막으로 내가 쓴 소스(written, 동료 편집 가리기).
  // 실행 여부는 켤 때 굳힌다(WP-1290) — 고친 글자가 들어가면 블록 지문이 바뀌어 노트 스크립트가 멈추는데, 그때마다 편집 iframe 을 다시 띄우면
  // 커서·입력이 끊긴다. 고친 글자는 정리기를 거쳐 스크립트를 더하지 못한다. 쓴 소스는 렌더와 무관해 ref 에 둔다.
  // generation 은 iframe key — 창이 바뀌어 다시 띄울 때 올린다(WP-3488).
  const [textEdit, setTextEdit] = useState<{ base: string; pageScripts: boolean; generation: number } | null>(null)
  const textEditOn = editable && textEdit != null
  const writtenRef = useRef<string | null>(null)
  // 이 블록 화면이 사라졌는지 — 떠난 뒤 늦게 풀린 기다림·남은 알림 단추가 아무것도 하지 않게.
  const goneRef = useRef(false)
  // 이 글자 고치기가 포커스를 가졌던 적이 있는지(켤 때 편집기에 있었거나 블록 화면이 받음) — 끝날 때 편집기로 돌려줄지 정한다(WP-3641).
  const ownsFocusRef = useRef(false)
  // 같은 편집기의 다른 블록과 서로 알아보는 이름표(WP-3641).
  const [textEditing] = useState<TextEditingBlock>(() => ({ written: writtenRef, ownsFocus: ownsFocusRef }))
  // 내가 방금 바꾼 소스 — 글자 고치기를 끈 직후·AI 결과를 적용하거나 「다시 올리기」로 바꾼 직후(WP-3623)에
  // 늦춘 미리보기(동료 편집 박자 2초)가 따라올 때까지 바뀐 소스를 바로 보인다(고치기 전 모습이 남거나 잠깐 돌아오지 않게).
  const [settledSource, setSettledSource] = useState<string | null>(null)
  if (settledSource != null && previewSource === source) setSettledSource(null)
  // 블록 화면 요소 — 노트가 문서에서 떨어진(언마운트되지 않고 남은) 블록을 세지 않게 넘긴다(WP-1290).
  // 노트에 알리는 소스는 화면에 보이는 것 — 내가 방금 바꾼 직후엔 바뀐 소스(settledSource)를 알린다.
  // 늦춘 미리보기를 알리면 그것이 따라올 때 노트 지문이 한 번 더 바뀌어, 그 사이 켠 스위치가 다시 꺼진다.
  const wrapperRef = useRef<HTMLDivElement>(null)
  // 「크게 보기」도 같은 소스를 띄운다 — 옛 미리보기를 주면 고친 직후 허용 목록에 없는 소스로 멈춰 보인다(WP-3504).
  const shownSource = settledSource ?? previewSource
  const script = useBlockScript(shownSource, wrapperRef)
  // 이 iframe 에서 문서 스크립트가 도나 — 글자 고치기 중이면 켤 때 굳힌 값, 아니면 노트 스위치(WP-1290).
  const pageScriptsOn = textEditOn ? textEdit.pageScripts : script.running
  // 우리 스크립트(고르기·글자 고치기)가 도나 — 글자 고치기 중이면 노트 스크립트가 멈춰 있어도 「우리 스크립트만」으로 띄워 돈다.
  const ownScriptsOn = pageScriptsOn || textEditOn
  // 요소 고르기(WP-1301) + 글자 고치기 배선(HTML 문서 보이는 화면 편집과 같은 useHtmlEditFrame) — 켜 있을 때만 base 로 글자 고치기 문서를 준비한다.
  // iframe 안 Esc 로 고르기가 꺼지면 블록을 통째 선택한다(설계 §1, 고른 것 풀기 단계는 훅이 한다). 고르기를 켜는 동안 글자 고치기는 멈춘다.
  const {
    picker,
    textEdit: textEditor,
    prepared,
    script: editScript,
    attach: attachFrame,
    prepareReload,
  } = useHtmlEditFrame(textEditOn ? textEdit.base : null, {
    pageScripts: textEditOn ? textEdit.pageScripts : true,
    onExit: () => {
      const pos = getPos()
      if (typeof pos === 'number') selectHtmlEmbed(view, pos)
    },
    onChange: (edits) => commitTextEdits(edits),
    // 다른 블록 화면에서 이 블록 화면으로 바로 옮기면 창 blur 가 오지 않는다 — 여기서 친 글자가 왔으면 지금 고치는 블록이다(WP-3641).
    onInput: () => {
      if (document.activeElement !== frameEl.current) return
      ownsFocusRef.current = true
      markTextEditing(view, textEditing)
    },
  })
  /**
   * 지금 블록 앞 위치 — 동료 편집으로 옮겨졌을 수 있어 늘 다시 묻는다. 편집기가 내려갈 때는 노드뷰가 먼저 치워져 getPos() 가 비므로,
   * 이 노드 객체를 문서에서 찾는다(WP-3588). 블록이 지워졌으면 null.
   */
  const blockPos = (): number | null => {
    const pos = getPos()
    if (typeof pos === 'number') return pos
    if (view.isDestroyed) return null
    let found: number | null = null
    view.state.doc.descendants((n, at) => {
      if (n === node) found = at
      return found == null
    })
    return found
  }
  /** 지금 문서의 블록 소스 — 렌더 때 받은 node 는 동료 편집 뒤 낡았을 수 있어 늘 다시 읽는다. 블록이 사라졌으면 null. */
  const liveSource = (): string | null => {
    const pos = blockPos()
    if (pos == null || view.isDestroyed) return null
    return view.state.doc.nodeAt(pos)?.textContent ?? null
  }
  // 「응답 없음」 알림 번호 — 블록마다 따로라 끝난 블록의 알림만 내린다.
  const unansweredToastId = useId()
  /** 포커스가 아무 데도 없거나 이 블록 안에 있는지. */
  const focusHere = (): boolean => focusLost() || (wrapperRef.current?.contains(document.activeElement) ?? false)
  /** 편집기에 포커스를 준다 — 편집할 수 없거나 내려간 편집기에는 주지 않는다. */
  const focusEditor = (): boolean => {
    if (view.isDestroyed || !view.editable) return false
    view.focus()
    return true
  }
  /**
   * 포커스가 이 글자 고치기의 것이면 편집기로 돌려준다(WP-3641) — 끝나면 iframe 이 새로 만들어져 안의 포커스가 사라지고 ⌘Z·Esc 가 듣지 않는다.
   * iframe 이 아직 그대로일 때 판단한다. 그사이 옮긴 다른 칸의 포커스는 둔다.
   * 그사이 다른 블록으로 옮겨 고치는 중이면 주지 않는다 — 통째 선택된 블록을 이어 누른 Backspace 가 지운다. 그 블록이 끝날 때 대신 돌려준다.
   * 동료 편집으로 끝나면 사용자는 끝난 줄 모른다 — 돌아올 키를 누를 때까지 미룬다. 그 키는 이미 다른 곳으로 갔으므로 편집기 단축키에 직접 넘긴다.
   */
  const returnFocus = (byColleague: boolean) => {
    const active = document.activeElement
    const inFrame = active instanceof HTMLIFrameElement && (wrapperRef.current?.contains(active) ?? false)
    const ours = inFrame || (ownsFocusRef.current && focusHere())
    ownsFocusRef.current = false
    if (!ours) return
    const other = otherTextEditing(view, textEditing)
    if (other) {
      other.ownsFocus.current = true
      return
    }
    if (!byColleague) {
      focusEditor()
      return
    }
    waitForReturnKey(view, (undoKey) => {
      if (goneRef.current || !focusHere() || !focusEditor()) return
      if (undoKey && view.someProp('handleKeyDown', (handle) => handle(view, undoKey))) undoKey.preventDefault()
    })
  }
  /**
   * 글자 고치기 끄기 — 이미 넣은 것은 남는다. 블록 문서는 늦춘 미리보기로 돌아간다. 끝내는 모든 길이 이곳을 지난다.
   * byColleague 는 사용자가 끝낸 것이 아니라 동료 편집으로 끝나는지 — 그때만 포커스를 미뤄 돌려준다.
   */
  const endTextEdit = (byColleague = false) => {
    returnFocus(byColleague)
    setSettledSource(liveSource())
    setTextEdit(null)
    textEditor.reset()
    writtenRef.current = null
    toast.dismiss(unansweredToastId)
  }
  useLayoutEffect(() => () => forgetTextEditing(view, textEditing), [view, textEditing])
  const isInputRejected = useWikiInputRejected()
  // 서버가 버린 글자가 이 화면에만 남아 있는지 — 다시 편집할 수 있게 되면 동기화가 다시 보내므로(collabSession 의 forceSync) 푼다.
  const [rejected, setRejected] = useState(false)
  if (rejected && editable) setRejected(false)
  // 복사할 틈을 준다 — 읽기 전용 세션은 collabSession 이 탭 닫기 경고에서 빼므로 여기서 새로고침·새 버전 자동 새로고침을 막는다.
  useUnsavedChangesWarning(rejected)
  // endOnLost 가 도는 중인지 — 모으던 글자를 넣는 거래가 편집 꺼짐을 다시 알려 안에서 또 불린다. 알림을 두 번 띄우지 않게 바깥 것만 돈다.
  const endingOnLostRef = useRef(false)
  /**
   * 받은 글자까지 소스에 넣고 끝낸다 — 편집 권한이 없어질 때·「그대로 마치기」. 이미 끝났으면 아무것도 하지 않는다.
   * 서버가 이미 읽기 전용이라 버린 글자가 있으면 알린다(WP-3588).
   */
  const endOnLost = () => {
    if (writtenRef.current == null || endingOnLostRef.current) return
    endingOnLostRef.current = true
    try {
      textEditor.emitPending()
    } finally {
      endingOnLostRef.current = false
    }
    // 넣다가 동료 편집을 알아채 이미 끝냈을 수 있다.
    if (writtenRef.current != null) endTextEdit()
    if (!isInputRejected()) return
    setRejected(true)
    toast.warning(TEXT_EDIT_REJECTED_MESSAGE, { id: `${unansweredToastId}-rejected`, duration: 10_000 })
  }
  // 편집할 수 없게 되면 글자 고치기를 끝낸다(WP-3488) — 켠 채 두면 권한이 돌아왔을 때 켤 때의 옛 기준(base)으로 다시 떠, 이어 고친 것이 앞 고침을 덮는다.
  useLayoutEffect(() => {
    lostRef.current = endOnLost
  })
  // 화면을 떠날 때 모으던 입력을 소스에 넣는다(WP-3588, HTML 문서 편집 WP-3505 와 같다). 이때 편집기 view 는 아직 살아 있다.
  const { emitPending } = textEditor
  useLayoutEffect(() => {
    goneRef.current = false
    return () => {
      emitPending()
      goneRef.current = true
      if (writtenRef.current != null) toast.dismiss(unansweredToastId)
    }
  }, [emitPending, unansweredToastId])
  // 새로고침·탭 닫기 — 모으던 입력을 먼저 소스에 넣고, 그래서 못 보낸 입력이 생겼으면 여기서 바로 묻는다(WP-3588). 넣는 순간에야 붙는
  // 동기화 세션의 확인(collabSession)은 이미 시작된 이벤트를 놓칠 수 있다. beforeunload 가 없는 곳(iOS)은 pagehide 에서 넣기만 한다.
  // 글자 고치기를 켠 동안만 듣는다 — 리스너가 있으면 일부 브라우저가 뒤로 가기 캐시를 끈다.
  useEffect(() => {
    if (!textEditOn) return
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      emitPending()
      if (!hasUnsavedInput()) return
      e.preventDefault()
      e.returnValue = ''
    }
    window.addEventListener('beforeunload', onBeforeUnload, true)
    window.addEventListener('pagehide', emitPending)
    return () => {
      window.removeEventListener('beforeunload', onBeforeUnload, true)
      window.removeEventListener('pagehide', emitPending)
    }
  }, [emitPending, textEditOn])
  /**
   * 지금 소스가 마지막으로 내가 쓴 그대로면 돌려준다. 동료가 고쳤으면 덮지 않게 글자 고치기를 끝내고 알린 뒤 null, 블록이 사라졌어도 null.
   */
  const ownSource = (): string | null => {
    const current = liveSource()
    if (current == null || current === writtenRef.current) return current
    endTextEdit(true)
    toast.info(TEXT_EDIT_CONFLICT_MESSAGE)
    return null
  }
  // WP-3488: 창 폭이 바뀌어 새 창이 켤 때의 옛 기준 문서를 다시 로드하면(알아채기는 useHtmlFrameReload) 지금 소스(고친 것까지)를 새 기준으로
  // iframe 만 다시 띄운다. 동료가 고쳤으면 다시 띄우지 않고 끝낸다 — 켤 때 굳힌 pageScripts 가 동료가 더한 스크립트에 번지면 안 된다.
  // 글자 고치기를 켠 동안만 듣는다 — 고르기만 켠 블록은 아래 onAttach 가 잇는다.
  const onFrameReload = () => {
    // 모으던 입력을 소스에 먼저 넣는다(WP-3505). 넣다가 동료 편집을 알아채 끝냈으면(writtenRef 가 빈다) 여기서 멈춘다.
    textEditor.emitPending()
    if (writtenRef.current == null) return
    const current = ownSource()
    if (current == null) return
    // 고친 것은 이미 소스에 들어 있다 — 새 기준에서 다시 모은다.
    prepareReload()
    // 바로 그린다 — 새 기준이 자리 잡기 전에 새 창(옛 기준 문서)의 고침을 옛 prepared 로 받으면, 비운 목록으로 되돌려 앞 고침이 지워진다.
    // generation 을 올려 iframe 을 새로 만든다 — 한 자도 고치지 않아 문서가 그대로여도.
    flushSync(() => setTextEdit((prev) => prev && { ...prev, base: current, generation: prev.generation + 1 }))
  }
  const track = useHtmlFrameReload(textEditor.token, onFrameReload, textEditOn)
  const resumePicker = picker.resume
  const onAttach = useCallback(
    (win: Window, el: HTMLIFrameElement) => {
      // 글자 고치기 중 다시 로드된 창은 곧 버릴 옛 기준 문서다 — WebKit 은 load 가 먼저 와 여기서 통로를 붙이면 그 창의 고르기 ready 가
      // prepareReload 보다 먼저 처리돼 고른 요소를 비운다(WP-3488). 붙이지 않고 ready 를 따로 듣는 useHtmlFrameReload 가 새 iframe 을 만든다.
      const reloaded = track(el, win)
      if (reloaded && textEditOn) return () => {}
      const detach = attachFrame(win)
      // 글자 고치기가 꺼진 블록은 문서가 그대로라 다시 띄울 것이 없다 — 새 창에서 풀린 고르기만 되살린다.
      if (reloaded) resumePicker()
      return detach
    },
    [attachFrame, resumePicker, textEditOn, track],
  )
  // 문서·높이 보고·고르기 — iframe 이 붙으면 그 창을 높이 보고와 고르기(·글자 고치기)에 등록하고, 떨어지면(문서가 바뀌어 새 iframe·블록 사라짐) 해제한다.
  // 고르기 스크립트는 편집할 수 있는 화면에만 넣는다 — 보기 전용 화면(판 미리보기·공개 공유)은 고를 일이 없다.
  const frameSource = prepared ? prepared.html : shownSource
  const { ownScript, height, frameRef, frameEl } = useEmbedFrame(frameSource, {
    extraScript: editable ? editScript : '',
    onAttach,
  })
  // 우리 스크립트가 멈추면(노트 스위치를 끔·블록이 바뀜 — 글자 고치기 밖) 고르기도 끈다 — 멈춘 iframe 에는 고르기 스크립트가 돌지 않는다(WP-1290).
  const pickerEnabled = picker.enabled
  const setPickerEnabled = picker.setEnabled
  useEffect(() => {
    if (!ownScriptsOn && pickerEnabled) setPickerEnabled(false)
  }, [ownScriptsOn, pickerEnabled, setPickerEnabled])
  // 「AI로 고치기」(WP-1302) — 쓸 수 있는 화면이면 조건(페이지 id·넣기 길), 칸 열림, 쓴 지시(칸을 닫아도 남긴다).
  const ai = useWikiHtmlEmbedAi()
  const showAi = editable && ai != null
  const [aiOpen, setAiOpen] = useState(false)
  const [aiPrompt, setAiPrompt] = useState('')
  const aiPanelOpen = showAi && aiOpen
  const [menuOpen, setMenuOpen] = useState(false)
  const [dialog, setDialog] = useState<EmbedDialog | null>(null)
  // 줄 번호 — 소스 칸을 열었을 때만 센다(닫힌 블록은 동료 타자마다 다시 세지 않게). 줄 번호 글자는 줄 수가 바뀔 때만 다시 만든다.
  const lineCount = useMemo(() => (showSource ? countLines(source) : 0), [showSource, source])
  const lineNumbers = useMemo(() => lineNumberText(lineCount), [lineCount])

  // 미리보기(iframe)를 누르면 블록을 통째 선택해 보인다(WP-1288) — iframe 안 클릭은 편집기에 오지 않아, 포커스가 iframe 으로 넘어가며 창이
  // blur 되는 것으로 안다. 포커스는 iframe 에 남긴다 — 블록 안 입력칸·키보드로 다루는 화면이 키를 그대로 받게(편집기로 돌아가려면 블록
  // 아래 빈자리·다른 줄을 누른다). 소스 칸을 연 채면 고르지 않는다 — 소스를 고치다 미리보기를 눌러 보는 경우.
  useEffect(() => {
    if (!editable || sourceOpen) return
    const onBlur = () => {
      // blur 시점엔 activeElement 가 아직 바뀌기 전일 수 있어 한 틱 뒤에 본다.
      setTimeout(() => {
        if (document.activeElement !== frameEl.current) return
        // 글자 고치기 중 블록 화면이 포커스를 받았다 — 끝날 때 편집기로 돌려준다(WP-3641).
        if (writtenRef.current != null) {
          ownsFocusRef.current = true
          markTextEditing(view, textEditing)
        }
        const pos = getPos()
        if (typeof pos === 'number') selectHtmlEmbed(view, pos, false)
      }, 0)
    }
    window.addEventListener('blur', onBlur)
    return () => window.removeEventListener('blur', onBlur)
  }, [editable, sourceOpen, getPos, view, frameEl, textEditing])

  /** 지금 블록 앞 위치(blockPos)로 fn 을 부른다 — 블록이 사라졌으면 아무것도 하지 않는다(undefined). */
  const withPos =
    <A extends unknown[], R>(fn: (pos: number, ...args: A) => R) =>
    (...args: A): R | undefined => {
      const pos = blockPos()
      return pos == null ? undefined : fn(pos, ...args)
    }

  /** 소스 칸 열기·닫기(「소스 편집」·「완료」) — 이 편집기 플러그인 상태를 바꾼다. 열 때는 커서를 소스 끝에 두고 포커스를 준다. */
  const toggleSource = withPos((pos) => {
    const tr = setHtmlEmbedSourceOpen(editor.state.tr, pos, !sourceOpen)
    // 크기는 지금 문서에서 읽는다 — 렌더 때 받은 노드는 동료 편집 뒤 낡았을 수 있다.
    const current = tr.doc.nodeAt(pos)
    if (!sourceOpen && current) tr.setSelection(TextSelection.create(tr.doc, pos + current.nodeSize - 1))
    view.dispatch(tr)
    view.focus()
  })

  /** 이름표 — 블록 통째 선택(설계 §1). 소스 칸을 연 채여도 블록을 고른다(칸은 그대로). */
  const selectBlock = withPos((pos) => selectHtmlEmbed(view, pos))
  const removeBlock = withPos((pos) => deleteHtmlEmbed(view, pos))
  const replaceSource = withPos((pos, next: string) => replaceHtmlEmbedSource(view, pos, next))
  /** 소스를 통째로 바꾸고 늦춘 미리보기(2초)를 기다리지 않고 바로 보인다 — AI 「적용」·「다시 올리기」(WP-3623). 블록이 없으면 false. */
  const replaceAndShow = (next: string): boolean => {
    if (!replaceSource(next)) return false
    setSettledSource(liveSource())
    return true
  }

  /**
   * 글자 고치기에서 받은 것을 소스에 넣는다(입력이 쉴 때마다·끝낼 때) — base 에 되돌린 결과로 소스를 한 거래로 바꾼다.
   * 지금 소스가 마지막으로 내가 쓴 소스와 다르면 동료가 고친 것이다 — 번호가 base 기준이라 덮지 않고 끝낸다(그 전 고침은 이미 들어갔다).
   */
  function commitTextEdits(edits: HtmlTextEdit[]) {
    if (!prepared) return
    const current = ownSource()
    if (current == null) return
    const next = prepared.apply(edits)
    if (next === current) return
    // 넣는 거래가 편집 꺼짐을 알려 안에서 끝낼 수 있어(endTextEdit 가 비운다) 넣기 전에 적는다.
    writtenRef.current = next
    if (!replaceSource(next) && writtenRef.current === next) writtenRef.current = current
  }
  /**
   * 「글자 고치기」 켜기 — 지금 소스로 편집 화면을 띄운다. 고르기는 그대로 쓸 수 있다(켜는 동안 멈춤).
   * 열린 AI 칸은 닫는다 — 겹친 채 「적용」하면 그 뒤 친 글자가 동료 편집으로 여겨져 버려진다(WP-3623). 닫히며 진행 중인 생성·적용도 끊긴다.
   */
  const startTextEdit = () => {
    const current = liveSource()
    if (current == null) return
    // 다른 블록의 기다림도 그만둔다 — 남으면 이 블록을 고치는 중에 편집기로 포커스가 간다(WP-3641).
    stopReturnKeyWait(view)
    // closeAi 를 쓰지 않는다 — 블록을 통째 선택하며 편집기에 포커스를 줘, 글자를 누르기 전에 친 Backspace 가 블록을 지운다.
    setAiOpen(false)
    // 블록이 이미 통째로 선택돼 있으면(「적용」 직후 포함) 편집기에 포커스가 남아 있다 — 같은 까닭으로 뗀다.
    // 끝낼 때 되돌린다(returnFocus).
    ownsFocusRef.current = view.hasFocus()
    if (ownsFocusRef.current) view.dom.blur()
    writtenRef.current = current
    markTextEditing(view, textEditing)
    textEditor.reset()
    // 띄울 것은 늦춘 미리보기가 아니라 지금 소스라, 허용 여부도 지금 소스로 본다(WP-3504). 미리보기의 판정(script.running)을 쓰면
    // 동료가 방금 바꾼 스크립트가 아직 「허용됨」으로 보이는 사이에 켠 값이 굳어, 새 스크립트가 글자 고치기를 끝낼 때까지 돈다.
    setTextEdit({ base: current, pageScripts: script.allows(current), generation: 0 })
  }
  /**
   * 「완료」 — iframe 에 남은 입력까지 받아 넣고 끈다(받으면 onChange → commitTextEdits 가 먼저 돈다).
   * 문서가 답하지 않으면 마지막 글자를 말없이 버리지 않게 끝내지 않고 알린다(WP-3588).
   * next 는 글자 고치기를 끝내고 이어 할 일(「AI로 고치기」 칸·「다시 올리기」 창 열기) — 알림의 「그대로 마치기」로 끝내도 이어 한다.
   * 화면을 떠났거나 편집할 수 없게 됐으면 하지 않는다.
   */
  const finishTextEdit = async (next?: () => void): Promise<void> => {
    const proceed = () => {
      if (!goneRef.current && view.editable) next?.()
    }
    if (writtenRef.current == null) return proceed()
    // 끝내려고 누른 블록이 지금 고치는 블록이다 — 답을 기다리는 사이 켠 다른 블록은 이 뒤에 표시돼 그쪽이 이긴다(WP-3641).
    markTextEditing(view, textEditing)
    const asked = frameEl.current
    const { complete } = await textEditor.flush()
    // 기다리는 사이 끝났다(동료 편집·편집 권한·화면 떠남).
    if (goneRef.current || writtenRef.current == null) return proceed()
    if (complete) {
      endTextEdit()
      return proceed()
    }
    // 문서가 다시 열렸으면 옛 창의 답은 오지 않는다 — 다시 눌러도 받을 것이 없어 끝내고 알린다.
    if (frameEl.current !== asked) {
      endTextEdit()
      toast.warning(TEXT_EDIT_RELOADED_MESSAGE, { id: `${unansweredToastId}-reloaded` })
      return proceed()
    }
    toast.warning(TEXT_EDIT_UNANSWERED_MESSAGE, {
      id: unansweredToastId,
      // 멈춘 문서에서 빠져나갈 단추가 있어 기본(4초)보다 오래 둔다 — 키보드·스크린리더로 닿을 시간.
      duration: 10_000,
      action: {
        label: '그대로 마치기',
        onClick: () => {
          if (goneRef.current) return
          // 누른 알림 단추가 포커스를 쥐고 있다 — 떼면 sonner 가 알림 앞에 있던 칸(제목 등)으로 돌려주고, 없으면 body 가 된다(WP-3641).
          if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
          lostRef.current()
          proceed()
        },
      },
    })
  }

  /** 「AI로 고치기」 칸 닫기 — 한 단계 바깥(블록 통째 선택)으로 돌아간다(설계 §1). 쓴 지시는 남는다. */
  const closeAi = () => {
    setAiOpen(false)
    if (!view.isDestroyed) selectBlock()
  }
  /** 「적용」 — 소스를 한 거래로 바꾸고(⌘Z 한 번에 돌아감) 칸을 닫아 블록을 통째 선택한다.
   * 적용은 ack 를 기다린 뒤에 불려 그사이 편집기가 내려갔거나(missing) 동료가 소스를 고쳤을(changed) 수 있어 먼저 본다. */
  const applyAi = (html: string, expected: string): AiFixApplyResult => {
    const current = liveSource()
    if (current == null) return 'missing'
    if (current !== expected) return 'changed'
    if (!replaceAndShow(html)) return 'missing'
    setAiOpen(false)
    selectBlock()
    return 'applied'
  }

  // 고른 요소 칩 줄(WP-1301) — 고르기를 켰거나 고른 것이 있을 때만. 한 번 만들어 「AI로 고치기」 칸 안 또는 블록 아래 한곳에 둔다.
  const picks = editable && (picker.enabled || picker.items.length > 0) ? <HtmlBlockPicks picker={picker} /> : null

  /** 블록 작업 — 선택했을 때는 막대에 단추로, 아니면 「⋯」 메뉴 항목으로 같은 목록을 그린다. */
  const actions: Array<{ key: EmbedAction; label: string; danger?: boolean }> = [
    { key: 'reupload', label: '다시 올리기' },
    { key: 'expand', label: '크게 보기' },
    { key: 'delete', label: '삭제', danger: true },
  ]
  /** 블록 작업 실행. */
  const runAction = (key: EmbedAction) => {
    if (key === 'delete') removeBlock()
    // 글자 고치기 중이면 먼저 끝낸다 — 켠 채 바꾸면 그 뒤 친 글자가 동료 편집으로 여겨져 버려진다(WP-3588).
    else if (key === 'reupload') void finishTextEdit(() => setDialog('reupload'))
    else setDialog(key)
  }

  // 대화상자·메뉴를 닫으면 편집기로 포커스를 돌린다 — 연 단추(편집기 안 편집 불가 요소)로 돌아가면 키가 편집기로 가지 않는다.
  const closeFocus = useMemo(
    () => ({
      onCloseAutoFocus: (e: Event) => {
        e.preventDefault()
        // 닫히는 사이 편집기가 사라졌을 수 있다(노트 이동·화면 정리) — 그때는 포커스를 주지 않는다.
        if (!view.isDestroyed) view.focus()
      },
    }),
    [view],
  )
  /** 대화상자 공통 속성 — 열려 있을 때만 그리므로(아래) open 은 늘 참이고, 닫히면 상태를 비워 대화상자를 내린다. */
  const dialogProps = (kind: EmbedDialog) => ({
    open: dialog === kind,
    onOpenChange: (o: boolean) => setDialog(o ? kind : null),
    closeFocus,
  })

  return (
    <NodeViewWrapper
      ref={wrapperRef}
      className="wiki-html-embed wiki-html-embed-scope"
      data-testid="wiki-html-embed"
      data-editable={editable ? '' : undefined}
      data-selected={showSelected ? '' : undefined}
      data-source-open={showSource ? '' : undefined}
      data-menu-open={menuOpen ? '' : undefined}
      data-picking={picker.enabled ? '' : undefined}
      data-ai-open={aiPanelOpen ? '' : undefined}
      data-text-edit={textEditOn ? '' : undefined}
    >
      {editable && (
        <div ref={pinFlex} className="wiki-html-embed__bar" contentEditable={false} data-testid="wiki-html-embed-bar">
          <button
            ref={pinInlineFlex}
            type="button"
            className="wiki-html-embed__label"
            data-testid="wiki-html-embed-label"
            title="블록 전체 선택"
            onMouseDown={keepFocus}
            onClick={selectBlock}
          >
            <Code2 className="wiki-html-embed__icon" aria-hidden />
            HTML 블록
          </button>
          {/* AI로 고치기(WP-1302) — 누르면 블록 아래 입력 칸을 열고 닫는다(열린 동안 눌린 모양). */}
          {showAi && (
            <button
              ref={pinInlineFlex}
              type="button"
              className="wiki-html-embed__btn wiki-html-embed__btn--ai"
              aria-pressed={aiOpen}
              data-testid="wiki-html-embed-ai-toggle"
              onMouseDown={keepFocus}
              onClick={() => {
                if (aiOpen) closeAi()
                else void finishTextEdit(() => setAiOpen(true))
              }}
            >
              <AiIcon className="wiki-html-embed__icon" aria-hidden />
              AI로 고치기
            </button>
          )}
          <button
            ref={pinInlineFlex}
            type="button"
            className="wiki-html-embed__btn"
            aria-pressed={sourceOpen}
            data-testid="wiki-html-embed-toggle"
            disabled={textEditOn}
            title={textEditOn ? '글자 고치기를 마친 뒤 소스를 고칠 수 있습니다' : undefined}
            onMouseDown={keepFocus}
            onClick={toggleSource}
          >
            {sourceOpen ? '완료' : '소스 편집'}
          </button>
          {/* 글자 고치기(WP-1309) — 블록 화면 위 글자를 눌러 바로 고친다. 소스 칸을 연 동안은 없다(소스로 고치는 중). */}
          {!sourceOpen && (
            <button
              ref={pinInlineFlex}
              type="button"
              className="wiki-html-embed__btn"
              aria-pressed={textEditOn}
              data-testid="wiki-html-embed-text-edit"
              onMouseDown={keepFocus}
              onClick={() => (textEditOn ? void finishTextEdit() : startTextEdit())}
            >
              <Type className="wiki-html-embed__icon" aria-hidden />
              {textEditOn ? '글자 고치기 완료' : '글자 고치기'}
            </button>
          )}
          {/* 요소 고르기(WP-1301) — 켜면 블록 안을 눌러 고칠 대상을 짚는다(iframe 안 ⌘/Ctrl+클릭으로도 켜진다). */}
          <button
            ref={pinInlineFlex}
            type="button"
            className="wiki-html-embed__btn wiki-html-embed__btn--pick"
            aria-pressed={picker.enabled}
            data-testid="wiki-html-embed-pick"
            // 고르기는 블록 안 스크립트로 돈다 — 노트 스크립트가 멈춘 동안은 쓸 수 없어 까닭을 보인다(WP-1290).
            // 글자 고치기 중에는 「우리 스크립트만」 iframe 이라 멈춰 있어도 고를 수 있다.
            disabled={!ownScriptsOn}
            title={ownScriptsOn ? undefined : '노트 스크립트를 켜면 고를 수 있습니다'}
            onMouseDown={keepFocus}
            onClick={() => picker.setEnabled(!picker.enabled)}
          >
            <Crosshair className="wiki-html-embed__icon" aria-hidden />
            {picker.enabled ? '고르기 켜짐' : '고르기'}
          </button>
          <span ref={pinInlineFlex} className="wiki-html-embed__actions">
            {showSelected ? (
              actions.map((action) => (
                <button
                  key={action.key}
                  ref={pinInlineFlex}
                  type="button"
                  className={action.danger ? 'wiki-html-embed__btn wiki-html-embed__btn--danger' : 'wiki-html-embed__btn'}
                  data-testid={`wiki-html-embed-${action.key}`}
                  onMouseDown={keepFocus}
                  // eslint-disable-next-line react-hooks/refs -- 누를 때만 부른다(map 안이라 렌더 중 호출로 오인)
                  onClick={() => runAction(action.key)}
                >
                  {action.label}
                </button>
              ))
            ) : (
              // modal 아님 — 항목에서 대화상자를 열 때 메뉴의 포커스 가두기·바깥 막기가 대화상자와 겹치지 않게.
              <DropdownMenu modal={false} open={menuOpen} onOpenChange={setMenuOpen}>
                <DropdownMenuTrigger asChild>
                  <button
                    ref={pinInlineFlex}
                    type="button"
                    className="wiki-html-embed__btn wiki-html-embed__btn--icon"
                    aria-label="HTML 블록 메뉴"
                    data-testid="wiki-html-embed-more"
                    onMouseDown={keepFocus}
                  >
                    <MoreHorizontal className="wiki-html-embed__icon" aria-hidden />
                  </button>
                </DropdownMenuTrigger>
                <DropdownMenuContent
                  align="end"
                  // 메뉴를 닫을 때 포커스를 편집기로(대화상자와 같은 closeFocus) — 대화상자를 연 항목이면 이어 열리는 대화상자가 포커스를 가져간다.
                  onCloseAutoFocus={closeFocus.onCloseAutoFocus}
                >
                  {actions.map((action) => (
                    <DropdownMenuItem key={action.key} variant={action.danger ? 'destructive' : 'default'} onSelect={() => runAction(action.key)}>
                      {action.label}
                    </DropdownMenuItem>
                  ))}
                </DropdownMenuContent>
              </DropdownMenu>
            )}
          </span>
        </div>
      )}
      <div className="wiki-html-embed__body">
        {/* 소스 편집 칸 — 줄 번호와 소스(contentDOM)가 한 스크롤 상자에 있다. contentDOM 이라 늘 그려 두고 CSS(data-source-open)로 보이기만 바꾼다. */}
        <div className="wiki-html-embed__code" data-testid="wiki-html-embed-code">
          <div className="wiki-html-embed__gutter" contentEditable={false} aria-hidden>
            {lineNumbers}
          </div>
          {/* 줄을 접지 않는다(줄 번호와 맞게) — 긴 줄은 가로 스크롤. NodeViewContent 의 기본 pre-wrap 을 덮는다. */}
          <NodeViewContent
            as="pre"
            className="wiki-html-embed__source"
            spellCheck={false}
            style={{ whiteSpace: 'pre' }}
            data-testid="wiki-html-embed-source"
          />
        </div>
        <div className="wiki-html-embed__preview" contentEditable={false} data-testid="wiki-html-embed-preview">
          {!pageScriptsOn && <ScriptPausedBadge />}
          {/* 글자 고치기 중 노트 스크립트가 멈춰 있으면 「우리 스크립트만」 — 편집 도구는 돌고 문서 스크립트는 CSP 로 막는다(WP-1290 × WP-1309). */}
          <SandboxedHtmlFrame
            key={textEdit?.generation ?? 0}
            ref={frameRef}
            allowScripts={ownScriptsOn}
            pageScripts={pageScriptsOn}
            html={frameSource}
            ownScript={ownScript}
            title="HTML 블록"
            // 문서가 스스로 다른 화면으로 바뀐 것을 훅에 알린다 — 답할 스크립트가 없어도 「완료」가 막히지 않게(WP-3588).
            onLoad={(e) => textEditor.frameLoaded(e.currentTarget.contentWindow)}
            // 흰 종이 바탕(WP-1661) — 배경은 이 클래스 하나가 정한다(블록 CSS 는 배경을 두지 않는다).
            className={cn('wiki-html-embed__frame', HTML_DOCUMENT_CANVAS_CLASS)}
            data-testid="wiki-html-embed-frame"
            style={{ height }}
          />
        </div>
      </div>
      {textEditOn && (
        <div ref={pinBlock} className="wiki-html-embed__hint" contentEditable={false} data-testid="wiki-html-embed-text-edit-hint">
          {prepared && prepared.editable > 0 ? '글자를 눌러 바로 고칩니다 · 고친 글자는 바로 저장됩니다' : VISUAL_EDIT_HINT_NONE}
        </div>
      )}
      {showSelected && !textEditOn && (
        <div ref={pinBlock} className="wiki-html-embed__hint" contentEditable={false} data-testid="wiki-html-embed-hint">
          {KEY_HINT}
        </div>
      )}
      {/* 대화상자는 열려 있을 때만 그린다 — 닫으면 내려가 칸·불러온 파일이 함께 비워진다(늦게 끝난 파일 읽기도 내려간 대화상자에 남는다). */}
      {editable && dialog === 'reupload' && <WikiHtmlEmbedReuploadDialog {...dialogProps('reupload')} onReplace={replaceAndShow} />}
      {editable && dialog === 'expand' && (
        // 늦춘 소스 — 큰 창이 떠 있는 동안 동료·내 타자마다 iframe 을 새로 만들지 않게(블록 미리보기와 같은 박자).
        <WikiHtmlEmbedExpandDialog {...dialogProps('expand')} source={shownSource} />
      )}
      {aiPanelOpen && ai && (
        <WikiHtmlEmbedAiPanel
          ai={ai}
          source={source}
          picked={picker.items}
          picks={picks}
          prompt={aiPrompt}
          onPromptChange={setAiPrompt}
          onClose={closeAi}
          onApply={applyAi}
        />
      )}
      {/* 고른 요소 칩 — 「AI로 고치기」 칸이 열려 있으면 그 칸 안에 그린다(한곳에만). */}
      {!aiPanelOpen && picks}
    </NodeViewWrapper>
  )
}

/**
 * 고르기 안내와 고른 요소 칩(WP-1301) — 블록 바로 아래. 칩은 고른 순서대로 번호 + 짧은 설명이고, 누르면 그 요소를 강조하고 ✕ 로 뺀다.
 * 「AI로 고치기」 칸이 열려 있으면(WP-1302) 이 칩 줄을 그 칸 안에 넣고, 고른 목록(useHtmlPicker 의 items)을 요청에 함께 보낸다.
 */
export function HtmlBlockPicks({ picker }: { picker: HtmlPicker }) {
  return (
    <div ref={pinFlex} className="wiki-html-embed__picks" contentEditable={false} data-testid="wiki-html-embed-picks">
      {picker.items.length === 0 ? (
        <span className="wiki-html-embed__picks-hint">누르면 고릅니다 · Shift+클릭 여러 개 · Esc 끄기</span>
      ) : (
        picker.items.map((item, i) => (
          <span key={`${i}-${item.path}`} className="wiki-html-embed__chip" data-testid="wiki-html-embed-chip" title={item.text || item.kind}>
            <button type="button" className="wiki-html-embed__chip-main" onMouseDown={keepFocus} onClick={() => picker.highlight(i)}>
              <span className="wiki-html-embed__chip-num" aria-hidden>
                {i + 1}
              </span>
              {pickedLabel(item)}
            </button>
            <button
              type="button"
              className="wiki-html-embed__chip-remove"
              aria-label={`${i + 1}번 고른 것 빼기`}
              onMouseDown={keepFocus}
              onClick={() => picker.remove(i)}
            >
              <X aria-hidden />
            </button>
          </span>
        ))
      )}
    </div>
  )
}

/** 블록 스크립트 차단·실행(WP-1290) — 실행 여부는 노트 하나로 정한다(본문 위 줄). */
function useBlockScript(source: string, anchor: RefObject<Element | null>) {
  return useHtmlSourceScripts(source, anchor)
}
