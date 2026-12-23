// 위키 에디터 슬래시(/) AI 메뉴용 TipTap 확장. RichInput 의 mention suggestion 을 미러하되
// 노드를 삽입하는 @tiptap/extension-mention 대신, raw @tiptap/suggestion 플러그인을
// Extension 으로 감싼다(우리는 노드가 아니라 "/" 트리거를 지우고 액션을 실행하기만 한다).
//
// 역할 게이트: 매번 useEditor 를 재생성하지 않고 suggestion.allow 가 ctx.canUseAiRef 를 읽어
// 동적으로 차단한다(VIEWER → allow false → onStart 미발화 → 팝업 미노출). 액션 콜백·게이트는
// 스테일 클로저를 피하려 ref 로 주입(RichInput 의 membersRef/onSubmitRef 패턴).

import { type ChainedCommands, type Editor, Extension } from '@tiptap/core'
import { PluginKey } from '@tiptap/pm/state'
import { ReactRenderer } from '@tiptap/react'
import Suggestion, {
  type SuggestionKeyDownProps,
  type SuggestionProps,
} from '@tiptap/suggestion'
import tippy, { type Instance as TippyInstance } from 'tippy.js'

// @tiptap/suggestion 의 기본 플러그인 키(suggestion$)는 @ 멘션 suggestion 과 충돌하므로 전용 키 부여.
const wikiSlashPluginKey = new PluginKey('wikiSlashAi')

import { GENERATE_ACTIONS, type GenerateActionKey } from './wikiAiActions'
import { isCodeText } from './wikiBlockExit'
import { insertAiInstructionBox, insertBox } from './wikiBox'
import { insertHtmlEmbed } from './wikiHtmlEmbedNode'
import {
  type WikiBlockCommand,
  type WikiSlashItem,
  WikiSlashMenu,
  type WikiSlashMenuHandle,
  type WikiSlashPopupState,
} from './WikiSlashMenu'

// 삽입 계열 — LLM 을 거치지 않고 에디터 트랜잭션만으로 끝나는 명령. '표' 선택 시 메뉴가
// 그리드 피커로 전환돼 행×열 크기를 고른 뒤 삽입한다(#748·#752). 삽입 후 행/열 추가·삭제는
// 표 툴바(WikiTableToolbar)·우클릭 메뉴(WikiTableContextMenu)·단축키(Ctrl-Alt-화살표,
// wikiTableShortcuts.ts) 세 경로로 모두 지원하며, 셋 다 wikiTableCommands.ts 를 단일 원천으로 쓴다.
// 이미지(#751) — 그리드 없이 바로 파일 선택기를 연다(WikiEditor 의 onImageInsertRef 경유).
const INSERT_ITEMS: WikiSlashItem[] = [
  { key: 'table', label: '표', kind: 'insert' },
  { key: 'image', label: '이미지', kind: 'insert' },
  // 파일(WP-1545) — PDF·로그 등 아무 파일을 골라 올리고 그 자리에 파일 칩(링크)을 넣는다(WikiEditor 의 onFileInsertRef 경유).
  { key: 'file', label: '파일', kind: 'insert' },
  // 상자(WP-1303) — 글을 카드처럼 감싸는 블록. 「기본」 모양 빈 상자를 넣고 커서를 그 안에 둔다(insertBox).
  { key: 'box', label: '상자', kind: 'insert' },
  // AI 지시 상자(WP-1482) — AI 에게 줄 지시를 적는 상자. 빈 지시 상자를 넣고 커서를 그 안에 둔다. LLM 을 거치지 않아 AI 꺼짐이어도 보인다.
  { key: 'aiInstruction', label: 'AI 지시', kind: 'insert' },
  // HTML 블록(WP-1242) — 스크립트가 필요한 HTML(차트 등)을 격리 iframe 으로 그리는 블록. 빈 블록은 소스 편집 칸이 열린 채 들어간다.
  { key: 'htmlEmbed', label: 'HTML 블록', kind: 'insert' },
  // HTML 파일 넣기(WP-1241) — .html 파일을 골라 노트 블록·모양·HTML 블록으로 바꿔 커서 자리에 넣는다(WikiEditor 의 onHtmlImportRef 경유).
  { key: 'htmlImport', label: 'HTML 파일 넣기', kind: 'insert' },
]

// 기본 서식 블록 7종(#687, 체크리스트 WP-1546) — 버블 툴바(WikiAiBubbleToolbar)의 서식 그룹과 대응하는 삽입/전환
// 명령. 전부 에디터 트랜잭션만으로 끝나 LLM 을 거치지 않는다(kind: 'block').
const BLOCK_ITEMS: WikiSlashItem[] = [
  { key: 'heading1', label: '제목1', kind: 'block' },
  { key: 'heading2', label: '제목2', kind: 'block' },
  { key: 'bulletList', label: '불릿 목록', kind: 'block' },
  { key: 'orderedList', label: '번호 목록', kind: 'block' },
  // 체크리스트(WP-1546) — GFM 작업 목록 `- [ ] 할 일` 로 저장된다. 상자를 눌러 체크·해제한다.
  { key: 'taskList', label: '체크리스트', kind: 'block' },
  { key: 'blockquote', label: '인용', kind: 'block' },
  { key: 'horizontalRule', label: '구분선', kind: 'block' },
]

// 생성 계열 3 액션 — 헤더 AI 버튼과 라벨을 공유하려 wikiAiActions 의 단일 원천에서 파생한다.
const SLASH_ITEMS: WikiSlashItem[] = [
  ...INSERT_ITEMS,
  ...BLOCK_ITEMS,
  ...GENERATE_ACTIONS.map(({ key, label }) => ({ key, label, kind: 'ai' as const })),
]

// 확장이 외부 React 상태를 스테일 없이 참조하기 위한 컨텍스트(전부 ref).
export interface WikiSlashContext {
  // OWNER|EDITOR 일 때만 true. allow 게이트가 매 트리거마다 읽는다.
  //
  // AI 전용 메뉴이던 시절엔 canUseAiRef 였으나, 표 삽입(#748)이 들어오며 게이트의 의미가
  // "AI 사용 가능"이 아니라 "편집 가능"이 됐다. 두 값은 원래부터 동일 식(OWNER|EDITOR)이라
  // 동작 변화는 없고, 에디터가 이미 갖고 있던 canEditRef 를 그대로 재사용한다.
  canEditRef: { current: boolean }
  // AI 액션 선택 시 호출(에디터에서 startWikiAiStream 트리거). 최신값 참조용 ref.
  onActionRef: { current: (action: GenerateActionKey) => void }
  // '이미지' 항목 선택 시 호출(#751) — WikiEditor 의 숨은 file input 을 연다. 최신값 참조용 ref.
  onImageInsertRef: { current: () => void }
  // '파일' 항목 선택 시 호출(WP-1545) — WikiEditor 의 형식 제한 없는 숨은 file input 을 연다. 생략하면 항목을 눌러도 트리거만 지운다.
  onFileInsertRef?: { current: () => void }
  // 'HTML 파일 넣기' 항목 선택 시 호출(WP-1241) — WikiEditor 의 숨은 HTML 파일 input 을 연다. 생략하면 항목을 눌러도 트리거만 지운다.
  onHtmlImportRef?: { current: () => void }
  // AI 항목(초안·이어쓰기)을 보일지 — 공유 링크로 연 편집 화면은 false(WP-579 설계 「하지 않는 것」: 공유로는 AI 를 쓰지 않는다).
  // 생략하면 보인다. 서식·삽입 항목은 편집 가능하면 그대로 쓴다.
  aiEnabledRef?: { current: boolean }
}

/**
 * 표 안에서 빼는 항목 — 표 셀은 마크다운 표(한 줄 셀)라 표·여러 줄 소스 블록·모양 영역(상자)을 담지 못한다.
 * 체크리스트(WP-1546)도 뺀다 — 셀에 넣으면 잃지는 않지만(tableNode.ts 가 HTML 표로 폴백) 표 전체가 파이프 표 대신 HTML 로 저장된다.
 */
const NOT_IN_TABLE: ReadonlySet<string> = new Set(['table', 'box', 'aiInstruction', 'htmlEmbed', 'htmlImport', 'taskList'])

/** 슬래시 메뉴 항목 — AI 를 못 쓰면 AI 항목을 빼고, 표 안이면 '표'·'상자'·'HTML 블록'·'HTML 파일 넣기'·'체크리스트'를 빼고, 입력한 말로 거른다(순수 함수 — 단위 테스트 대상). */
export function filterSlashItems(query: string, opts: { inTable: boolean; aiEnabled: boolean }): WikiSlashItem[] {
  const base = SLASH_ITEMS.filter((i) => (opts.aiEnabled || i.kind !== 'ai') && !(opts.inTable && NOT_IN_TABLE.has(i.key)))
  const q = query.trim().toLowerCase()
  if (!q) return base
  return base.filter((i) => i.label.toLowerCase().includes(q) || i.key.includes(q))
}

/**
 * 기본 서식 블록 명령 → 체인에 얹을 명령. Record 라 블록 키를 더하면 여기를 빠뜨렸을 때 컴파일러가 잡는다.
 * 체크리스트(WP-1546)는 지금 블록을 체크 안 된 항목으로 바꾼다(이미 체크리스트면 풀린다).
 */
const BLOCK_COMMANDS: Record<WikiBlockCommand, (chain: ChainedCommands) => ChainedCommands> = {
  heading1: (c) => c.toggleHeading({ level: 1 }),
  heading2: (c) => c.toggleHeading({ level: 2 }),
  bulletList: (c) => c.toggleBulletList(),
  orderedList: (c) => c.toggleOrderedList(),
  taskList: (c) => c.toggleTaskList(),
  blockquote: (c) => c.toggleBlockquote(),
  horizontalRule: (c) => c.setHorizontalRule(),
}

/**
 * 기본 서식 블록 명령을 체인에 얹어 실행한다 — 슬래시 메뉴 command 가 트리거 삭제 체인에 이어 부른다(한 트랜잭션).
 * 순수하게 체인만 다뤄 단위 테스트에서 실제 에디터로 결과 문서를 확인한다.
 */
export function applyBlockCommand(chain: ChainedCommands, key: WikiBlockCommand): void {
  BLOCK_COMMANDS[key](chain).run()
}

/**
 * 메뉴가 보이는 모습을 편집 영역 속성으로 옮긴다(WP-3256) — 포커스가 편집 영역에 남아, 이것이 없으면 스크린리더가 고른 항목을 읽지 못한다.
 * null(닫힘)이면 모두 걷는다. aria-expanded 는 role=textbox 에 무효라 달지 않는다.
 */
function setSlashPopupAria(dom: HTMLElement, state: WikiSlashPopupState | null): void {
  const attrs = {
    'aria-haspopup': state?.kind,
    'aria-controls': state?.popupId,
    'aria-activedescendant': state?.activeId,
  }
  for (const [name, value] of Object.entries(attrs)) {
    if (value) dom.setAttribute(name, value)
    else dom.removeAttribute(name)
  }
}

/** 슬래시 AI 메뉴 확장 생성. ctx 의 ref 를 통해 게이트/액션을 동적으로 주입. */
export function createWikiSlashExtension(ctx: WikiSlashContext): Extension {
  return Extension.create({
    name: 'wikiSlashAi',
    addProseMirrorPlugins() {
      return [
        Suggestion({
          editor: this.editor,
          pluginKey: wikiSlashPluginKey,
          char: '/',
          // 줄 어디서든 "/" 로 트리거(기본 prefix 제약 해제).
          allowedPrefixes: null,
          // 역할 게이트 — VIEWER 면 false 를 반환해 팝업 자체를 막는다.
          // 코드 블록·HTML 블록 소스 안은 막는다(WP-1300) — `</p>` 의 "/" 로 메뉴가 떠 Esc·Enter 를 가로챘다(소스 칸 Esc 닫기가 안 됐다).
          allow: ({ state, range }) => ctx.canEditRef.current && !isCodeText(state.doc.resolve(range.from).parent),
          // "/" 트리거 텍스트를 지우고 명령을 실행한다.
          command: ({ editor, range, props }) => {
            if (props.kind === 'insert') {
              if (props.key === 'image') {
                // 파일 선택 자체가 비동기(사용자 대화상자)라 표처럼 한 체인으로 묶을 수 없다.
                // "/이미지" 텍스트만 먼저 지우고, 실제 업로드는 WikiEditor 의 file input 이 맡는다.
                editor.chain().focus().deleteRange(range).run()
                ctx.onImageInsertRef.current()
                return
              }
              if (props.key === 'file') {
                // 이미지와 같다 — 파일 선택이 비동기라 트리거만 먼저 지우고, 업로드·삽입은 WikiEditor 의 file input 이 맡는다.
                editor.chain().focus().deleteRange(range).run()
                ctx.onFileInsertRef?.current()
                return
              }
              if (props.key === 'htmlImport') {
                // 이미지와 같다 — 파일 선택이 비동기라 트리거만 먼저 지우고, 변환·삽입은 WikiEditor 의 파일 input 이 맡는다.
                editor.chain().focus().deleteRange(range).run()
                ctx.onHtmlImportRef?.current()
                return
              }
              if (props.key === 'box') {
                // 트리거 삭제와 상자 삽입을 한 체인으로(표와 같은 이유 — 실행 취소 한 번). insertBox 참조.
                editor.chain().focus().deleteRange(range).command(insertBox).run()
                return
              }
              if (props.key === 'aiInstruction') {
                // 상자와 같다 — 트리거 삭제와 지시 상자 삽입을 한 체인으로. insertAiInstructionBox 참조.
                editor.chain().focus().deleteRange(range).command(insertAiInstructionBox).run()
                return
              }
              if (props.key === 'htmlEmbed') {
                // 트리거 삭제와 삽입을 한 체인으로(표와 같은 이유). insertHtmlEmbed 참조.
                editor.chain().focus().deleteRange(range).command(insertHtmlEmbed).run()
                return
              }
              // 표 — 크기는 그리드에서 확정돼 props 로 온다. 아직 안 골랐으면(rows 미지정) 아무것도
              // 하지 않는다 — 메뉴가 그리드 모드로 전환만 한 상태다.
              if (props.rows == null || props.cols == null) return
              // 트리거 삭제와 삽입을 한 체인(= 한 트랜잭션)으로 묶는다. 따로 실행하면 삭제로
              // 문서 위치가 밀린 뒤 삽입돼 커서가 어긋나고, undo 도 두 번 눌러야 한다.
              editor
                .chain()
                .focus()
                .deleteRange(range)
                .insertTable({ rows: props.rows, cols: props.cols, withHeaderRow: true })
                .run()
              return
            }
            if (props.kind === 'block') {
              // 트리거 삭제와 블록 전환/삽입을 한 체인(= 한 트랜잭션)으로 묶는다(표 삽입과 동일 이유
              // — 따로 실행하면 삭제로 문서 위치가 밀린 뒤 적용돼 undo 도 두 번 눌러야 한다).
              const chain = editor.chain().focus().deleteRange(range)
              applyBlockCommand(chain, props.key as WikiBlockCommand)
              return
            }
            editor.chain().focus().deleteRange(range).run()
            ctx.onActionRef.current(props.key as GenerateActionKey)
          },
          // query 로 라벨/key 필터(예: "/이어쓰기"). 셀 안('/'가 tableCell.content='block+' 안에서
          // 눌린 경우)에서는 '표' 항목을 뺀다 — 스키마상 중첩 표는 유효하지만 tiptap-markdown 은
          // 중첩 table 을 GFM 으로 직렬화 못 해 바깥 표 전체가 raw HTML 로 새어버린다(회귀 테스트
          // 참고: e2e/pages/wiki/wiki-table-editing.spec.ts 의 "중첩 표 회귀").
          items: ({ query, editor }) =>
            filterSlashItems(query, {
              inTable: editor.isActive('table'),
              aiEnabled: ctx.aiEnabledRef?.current ?? true,
            }),
          render: () => {
            let component: ReactRenderer<WikiSlashMenuHandle> | null = null
            let popup: TippyInstance | null = null
            // 편집 영역 DOM 과 메뉴가 보이는지(WP-3256) — 숨긴 뒤에도 제안 플러그인은 살아 있어 갱신·키 입력이 계속 온다.
            let dom: HTMLElement | null = null
            let open = false
            const onPopupChange = (state: WikiSlashPopupState) => {
              if (open && dom) setSlashPopupAria(dom, state)
            }
            const close = () => {
              open = false
              if (dom) setSlashPopupAria(dom, null)
            }
            // 메뉴가 열린 채 읽기 전용이 되면(권한 강등·미리 보기가 덮음) 숨긴다(WP-3256).
            // setEditable 은 트랜잭션 없이 update 이벤트만 내서 제안 플러그인의 갱신·종료가 불리지 않는다.
            const onEditorUpdate = ({ editor }: { editor: Editor }) => {
              if (!editor.isEditable) popup?.hide()
            }
            return {
              onStart: (props: SuggestionProps<WikiSlashItem>) => {
                dom = props.editor.view.dom
                props.editor.on('update', onEditorUpdate)
                // 메뉴의 첫 알림을 놓치지 않게 만들기 전에 켠다.
                open = true
                component = new ReactRenderer(WikiSlashMenu, {
                  props: { ...props, onPopupChange },
                  editor: props.editor,
                })
                popup = tippy(document.body, {
                  getReferenceClientRect: props.clientRect as () => DOMRect,
                  appendTo: () => document.body,
                  content: component.element,
                  showOnCreate: true,
                  interactive: true,
                  trigger: 'manual',
                  placement: 'bottom-start',
                  // tippy 기본값(role=tooltip, 기준 요소 body 에 aria-expanded)은 메뉴의 뜻을 흐려 끈다(WP-3256).
                  role: '',
                  aria: { content: null, expanded: false },
                  // Escape 뿐 아니라 바깥 클릭으로도 숨으므로, 속성은 숨는 순간 여기서 걷는다.
                  onHide: close,
                })
              },
              onUpdate: (props: SuggestionProps<WikiSlashItem>) => {
                component?.updateProps({ ...props, onPopupChange })
                popup?.setProps({ getReferenceClientRect: props.clientRect as () => DOMRect })
              },
              onKeyDown: (props: SuggestionKeyDownProps) => {
                // 숨은 메뉴는 Enter·화살표를 가로채거나 명령을 실행하지 않는다. Escape 는 지금처럼 삼킨다.
                if (!open) return props.event.key === 'Escape'
                // 메뉴에 먼저 위임한다. 그리드 모드의 Escape 는 팝업을 닫는 게 아니라
                // 목록으로 돌아가는 동작이라, 여기서 먼저 hide 하면 그 복귀가 불가능해진다.
                if (component?.ref?.onKeyDown(props)) return true
                if (props.event.key === 'Escape') {
                  popup?.hide()
                  return true
                }
                return false
              },
              onExit: (props: SuggestionProps<WikiSlashItem>) => {
                props.editor.off('update', onEditorUpdate)
                close()
                popup?.destroy()
                component?.destroy()
                popup = null
                component = null
              },
            }
          },
        }),
      ]
    },
  })
}
