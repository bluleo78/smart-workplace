import { defaultKeymap, history, historyKeymap, insertNewline } from '@codemirror/commands'
import { search, searchKeymap } from '@codemirror/search'
import { Annotation, Compartment, EditorState, type Extension, type Range, StateEffect, StateField, type Text, Transaction } from '@codemirror/state'
import { Decoration, type DecorationSet, EditorView, keymap, lineNumbers } from '@codemirror/view'
import { type Ref, useImperativeHandle, useLayoutEffect, useRef, useState } from 'react'

import { cn } from '@/lib/utils'
import type { WorkflowProblem } from '@/lib/workflows'

import { workflowYamlSearchPhrases } from './workflowYamlSearchPhrases'

/** 바깥(WorkflowTab)이 편집기를 다루는 손잡이 — textarea 요소 대신 이것만 내준다(WP-2548). */
export interface WorkflowYamlEditorHandle {
  /** 편집 영역에 초점 */
  focus(): void
  /** 서버의 1-기반 UTF-16 행·열로 커서를 옮기고 그 줄을 화면 가운데로, 초점도 준다. 범위 밖 값은 문서 안으로 맞춘다 */
  goToProblem(problem: Pick<WorkflowProblem, 'line' | 'column'>): void
}

/** 바깥에서 yaml prop 으로 바뀐 트랜잭션 표시 — 이 표시가 있으면 onChange 를 부르지 않는다(초안 되먹임 방지). */
const externalChange = Annotation.define<boolean>()
/** 문제 목록이 바뀌었음을 알리는 효과 — 밑줄 장식을 다시 만든다. */
const setProblems = StateEffect.define<WorkflowProblem[]>()

const UNDERLINE_CLASS = { ERROR: 'workflow-yaml-underline-error', WARNING: 'workflow-yaml-underline-warning' } as const

/**
 * 문제 줄에 물결 밑줄 장식을 만든다 — 줄당 가장 심한 것(오류 > 경고) 하나, 문서 밖 줄은 무시.
 * 글자 폭만 밑줄을 긋도록 줄 글자 범위에 mark 를 단다. 빈 줄은 mark 가 그릴 글자가 없어 줄 장식으로 대신한다.
 */
function buildUnderlines(doc: Text, problems: WorkflowProblem[]): DecorationSet {
  const severityByLine = new Map<number, WorkflowProblem['severity']>()
  for (const problem of problems) {
    if (problem.line < 1 || problem.line > doc.lines) continue
    if (severityByLine.get(problem.line) !== 'ERROR') severityByLine.set(problem.line, problem.severity)
  }
  const ranges: Range<Decoration>[] = []
  for (const [lineNo, severity] of severityByLine) {
    const line = doc.line(lineNo)
    const className = UNDERLINE_CLASS[severity]
    ranges.push(line.length > 0
      ? Decoration.mark({ class: className }).range(line.from, line.to)
      : Decoration.line({ class: className + ' workflow-yaml-underline-empty' }).range(line.from))
  }
  // sort=true — 줄 번호 순서가 Map 삽입 순서와 달라도 CM 이 요구하는 위치 순으로 맞춘다
  return Decoration.set(ranges, true)
}

/**
 * 문제 밑줄 상태 — 문제 목록과 장식을 함께 든다. 문서가 바뀌어도 서버가 다시 검사할 때까지 같은 「줄 번호」에 긋는다
 * (옛 textarea 겹친 층과 같은 동작 — 글자 위치를 따라 옮기지 않는다).
 */
const problemField = StateField.define<{ problems: WorkflowProblem[]; decorations: DecorationSet }>({
  create: () => ({ problems: [], decorations: Decoration.none }),
  update(value, tr) {
    let problems = value.problems
    for (const effect of tr.effects) if (effect.is(setProblems)) problems = effect.value
    if (problems === value.problems && !tr.docChanged) return value
    // 문제가 없으면 장식도 없다 — 정상 YAML 에서 키 입력마다 빈 장식을 새로 만들지 않는다
    if (problems.length === 0) return value.decorations === Decoration.none ? { ...value, problems } : { problems, decorations: Decoration.none }
    return { problems, decorations: buildUnderlines(tr.state.doc, problems) }
  },
  provide: (field) => EditorView.decorations.from(field, (value) => value.decorations),
})

/**
 * 기본 키맵에서 뺄 키 — 언어(구문 트리)가 없는 편집기에서 뜻이 없는 것들이 브라우저·앱 키를 가로챈다:
 * Windows/Linux Alt+←/→(구문 이동)는 브라우저 뒤로·앞으로를, Mac Cmd+[ / ] 는 들여쓰기로 바뀌어 막힌다. 주석 토글·괄호 이동·부모 구문 선택도 구문 없이 의미가 없다.
 * Ctrl/Cmd+Enter(빈 줄 삽입)는 윗줄 들여쓰기를 복사해 「자동 들여쓰기 없음」(plainNewline)과 어긋난다.
 */
const DROPPED_DEFAULT_KEYS = new Set(['Alt-ArrowLeft', 'Alt-ArrowRight', 'Mod-i', 'Mod-[', 'Mod-]', 'Mod-/', 'Alt-A', 'Mod-Alt-\\', 'Shift-Mod-\\', 'Mod-Enter'])
const editorDefaultKeymap = defaultKeymap.filter((binding) => !(binding.key && DROPPED_DEFAULT_KEYS.has(binding.key)))

/** 자동 들여쓰기 없이 줄만 바꾸는 명령 — 읽기 전용이면 아무것도 하지 않고 키를 소비한다 */
const plainNewline = (view: EditorView): boolean => (view.state.readOnly ? true : insertNewline(view))

/** 읽기 전용 전환 — 상태(명령·찾기 창 바꾸기)와 화면(contenteditable)을 함께 바꾼다. */
function readOnlyExtension(readOnly: boolean): Extension {
  // contenteditable=false 인 요소는 tabindex 가 없으면 초점을 못 받는다 — 읽기 전용에서도 클릭·Tab 으로 초점이 가야 Ctrl+F 찾기가 열린다
  return [EditorState.readOnly.of(readOnly), EditorView.editable.of(!readOnly), EditorView.contentAttributes.of(readOnly ? { tabindex: '0', 'aria-readonly': 'true' } : {})]
}

/**
 * 모양 — 옛 textarea 와 같게: font-mono·14px·줄 높이 24px·패딩 py-2 px-3·배경 투명, 줄 번호는 muted 배경·오른쪽 정렬·오른쪽 테두리.
 * 줄 높이를 24px 로 고정해 거터와 글자가 같은 줄을 쓴다. 터치 기기는 iOS 확대 방지로 16px(index.css 의 입력 요소 규칙과 같은 조건).
 */
const editorTheme = EditorView.theme({
  '&': { height: '100%', backgroundColor: 'transparent', fontSize: '14px' },
  '&.cm-focused': { outline: 'none' },
  '.cm-scroller': { fontFamily: 'var(--font-mono, ui-monospace, monospace)', lineHeight: '24px' },
  // CM 기본(밝은 테마) 캐럿 색은 검정이라 어두운 테마에서 안 보인다 — 앱 테마는 .dark 클래스라 CM 의 dark 판정과 무관하게 글자색을 따른다
  '.cm-content': { padding: '8px 0', caretColor: 'var(--foreground)' },
  '.cm-cursor, .cm-dropCursor': { borderLeftColor: 'var(--foreground)' },
  // 찾기 창·일치 강조 — CM 기본은 밝은 테마 색이라 어두운 테마에서 눈부시다. 디자인 토큰만 쓴다
  '.cm-panels': { backgroundColor: 'var(--muted)', color: 'var(--foreground)', borderColor: 'var(--border)' },
  '.cm-panels.cm-panels-top': { borderBottom: '1px solid var(--border)' },
  '.cm-panel.cm-search': { fontSize: '13px' },
  '.cm-panel.cm-search input, .cm-panel.cm-search button, .cm-panel.cm-search label': { color: 'var(--foreground)' },
  '.cm-panel.cm-search .cm-textfield': { backgroundColor: 'var(--background)', border: '1px solid var(--input)', borderRadius: '4px' },
  '.cm-panel.cm-search .cm-button': { backgroundImage: 'none', backgroundColor: 'var(--background)', border: '1px solid var(--input)', borderRadius: '4px' },
  '.cm-searchMatch': { backgroundColor: 'color-mix(in oklab, var(--warning-text) 25%, transparent)', outline: '1px solid color-mix(in oklab, var(--warning-text) 50%, transparent)' },
  '.cm-searchMatch.cm-searchMatch-selected': { backgroundColor: 'color-mix(in oklab, var(--primary) 30%, transparent)', outline: '1px solid var(--primary)' },
  '.cm-line': { padding: '0 12px' },
  '.cm-gutters': {
    // 거터는 가로 스크롤한 본문 위에 떠 있어(sticky) 반투명이면 밀려간 글자가 비친다 — 배경색과 섞어 불투명하게 둔다
    // 어두운 테마의 --muted 는 반투명(알파 6.5%)이라 --background 와 섞어도 불투명하지 않다 — 글자색을 배경에 살짝 섞어 알파 없는 색을 만든다
    backgroundColor: 'color-mix(in oklab, var(--foreground) 4%, var(--background))',
    color: 'var(--muted-foreground)',
    borderRight: '1px solid var(--border)',
    fontVariantNumeric: 'tabular-nums',
  },
  '.cm-lineNumbers .cm-gutterElement': { padding: '0 12px', textAlign: 'right' },
  '.workflow-yaml-underline-error': { textDecoration: 'underline wavy var(--destructive)', textUnderlineOffset: '2px' },
  '.workflow-yaml-underline-warning': { textDecoration: 'underline wavy var(--warning-text)', textUnderlineOffset: '2px' },
  // 빈 줄은 밑줄 칠 글자가 없어 빈칸 두 개짜리 글자를 겹쳐 그 밑에 긋는다 — absolute 라 줄 배치·커서 위치는 그대로다
  '.workflow-yaml-underline-empty::before': { content: '"\\00a0\\00a0"', position: 'absolute', pointerEvents: 'none', textDecoration: 'inherit' },
  // 터치 기기 — 입력칸이 16px 미만이면 iOS 가 초점 때 화면을 확대한다. 찾기 창 입력칸은 CodeMirror 기본(70%)이 전역 규칙보다 앞서 따로 맞춘다
  '@media (pointer: coarse)': { '.cm-content, .cm-gutters, .cm-panel.cm-search .cm-textfield': { fontSize: '16px' } },
})

/**
 * 워크플로우 YAML 편집기 — CodeMirror 6 으로 보이는 줄만 그린다(1154줄 정의도 탭이 바로 뜨게, WP-2548).
 * 뷰는 마운트 때 한 번 만들고, 이후 yaml·problems·readOnly 변경은 트랜잭션으로 반영한다.
 * 바깥 yaml 변경은 onChange 를 되부르지 않고, 되돌리기 기록도 비운다(그 앞 사용자 입력을 바뀐 문서에 되살리지 않게).
 * WP-2202: 고정 줄 수 대신 부모가 준 높이를 채우고, 부모 높이가 정해지지 않은 곳에서도 기본 최소 높이 max(24rem, 60svh) 를 둔다.
 */
export function WorkflowYamlEditor({
  yaml, problems, editorRef, onChange, readOnly, className,
}: {
  yaml: string
  problems: WorkflowProblem[]
  /** 바깥이 받을 손잡이 — 콜백 ref 도 마운트 순간 불리며, 그때 이미 뷰가 있다 */
  editorRef: Ref<WorkflowYamlEditorHandle>
  /** 사용자 입력일 때만 부른다 — 바깥 yaml 교체에는 부르지 않는다 */
  onChange: (yaml: string) => void
  readOnly: boolean
  /** 바깥에서 주는 크기 클래스 — 루트에 합친다(기본 최소 높이를 넓은 폭에서 덮어쓰는 등) */
  className?: string
}) {
  const host = useRef<HTMLDivElement>(null)
  const viewRef = useRef<EditorView | null>(null)
  // 인스턴스마다 한 번 만드는 CM Compartment — 렌더 중 ref 접근을 피하려 지연 초기화 state 로 든다
  const [readOnlyCompartment] = useState(() => new Compartment())
  const [historyCompartment] = useState(() => new Compartment())
  // 뷰의 갱신 감시는 마운트 때 한 번 걸리므로 최신 onChange 는 ref 로 든다
  const onChangeRef = useRef(onChange)
  useLayoutEffect(() => { onChangeRef.current = onChange })
  // 최신 yaml prop — 사용자 입력을 부모가 받아들였는지(prop 이 따라왔는지) 확인하는 데 쓴다
  const yamlRef = useRef(yaml)
  useLayoutEffect(() => { yamlRef.current = yaml })
  const problemsRef = useRef(problems)
  useLayoutEffect(() => { problemsRef.current = problems })
  // 되돌림 확인 타이머 — 입력마다 하나씩 쌓지 않고 마지막 것만 둔다(긴 문서 doc.toString() 반복 방지)
  const syncTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  // 문서를 지금 yaml prop 에 맞춘다 — 바깥 교체 때와, 부모가 사용자 수정을 받아들이지 않았을 때(되돌림) 쓴다.
  // 되돌리기 기록은 비운다 — 기록에 남은 사용자 입력을 통째로 바뀐 문서에 되돌리면 옛 글자가 섞여 들어간다.
  const syncToProp = (view: EditorView) => {
    if (viewRef.current !== view) return // 그사이 뷰가 정리됐다
    if (view.compositionStarted) return // 한글 조합 중에 문서를 통째로 바꾸면 조합이 깨진다 — 조합이 끝난 뒤(flushDeferred)로 미룬다
    const doc = view.state.doc
    const next = yamlRef.current
    const normalized = next.replace(/\r\n?/g, '\n')
    if (normalized === doc.toString()) return
    // 커서는 새 문서 길이 안으로 맞춰 둔다 — 안 그러면 처음으로 튀어 긴 문서에서 자리를 잃는다
    const head = Math.min(view.state.selection.main.head, normalized.length)
    view.dispatch({
      changes: { from: 0, to: doc.length, insert: next },
      selection: { anchor: head },
      annotations: [externalChange.of(true), Transaction.addToHistory.of(false)],
      effects: historyCompartment.reconfigure([]),
    })
    view.dispatch({ effects: historyCompartment.reconfigure(history()) })
  }

  // 문제 장식을 지금 problems prop 에 맞춘다 — 조합 중에는 조합 중 글자를 감싼 mark 가 다시 그려져 자모가 빠지거나 겹칠 수 있어 미룬다
  const applyProblems = (view: EditorView) => {
    if (viewRef.current !== view || view.compositionStarted) return
    if (view.state.field(problemField).problems !== problemsRef.current) view.dispatch({ effects: setProblems.of(problemsRef.current) })
  }
  // 조합이 끝난 뒤 미뤄 둔 반영(되돌림·문제 장식)을 한꺼번에 한다
  const flushDeferred = (view: EditorView) => {
    syncToProp(view)
    applyProblems(view)
  }

  // 뷰를 한 번 만든다 — 손잡이(useImperativeHandle)보다 먼저 선언해, 콜백 ref 가 마운트 순간 focus() 를 불러도 뷰가 있게 한다
  useLayoutEffect(() => {
    const view = new EditorView({
      parent: host.current!,
      state: EditorState.create({
        doc: yaml,
        extensions: [
          lineNumbers(),
          historyCompartment.of(history()),
          // Tab 은 초점 이동으로 둔다 — indentWithTab 을 넣지 않는다(기본 keymap 에는 Tab 이 없다)
          // Enter 는 앞 줄 들여쓰기를 따라가는 기본(insertNewlineAndIndent)이 아니라 줄만 바꾼다 — 자동 들여쓰기 없음(옛 textarea 와 같게)
          // 읽기 전용(저장 중·게시본)에서는 줄을 넣지 않는다 — tabindex 로 초점이 가므로 명령이 state.readOnly 를 직접 봐야 한다. Shift+Enter 도 같은 동작(기본의 자동 들여쓰기를 가린다)
          keymap.of([{ key: 'Enter', run: plainNewline }, { key: 'Shift-Enter', run: plainNewline }, ...editorDefaultKeymap, ...historyKeymap, ...searchKeymap]),
          EditorState.tabSize.of(2),
          search({ top: true }),
          EditorState.phrases.of(workflowYamlSearchPhrases),
          readOnlyCompartment.of(readOnlyExtension(readOnly)),
          problemField.init((state) => ({ problems, decorations: buildUnderlines(state.doc, problems) })),
          EditorView.contentAttributes.of({ 'aria-label': '워크플로우 YAML', autocapitalize: 'off', spellcheck: 'false', 'aria-multiline': 'true' }),
          editorTheme,
          EditorView.updateListener.of((update) => {
            if (update.docChanged && !update.transactions.some((tr) => tr.annotation(externalChange))) {
              onChangeRef.current(update.state.doc.toString())
              // 부모가 이 수정을 버리면(로그아웃 중·허용 목록 밖 등) yaml prop 이 그대로라 화면에만 친 글이 남고 저장은 옛 글을 쓴다 —
              // 옛 textarea(제어 컴포넌트)처럼 글이 되돌아가게, 부모가 반영할 시간을 준 뒤 prop 과 다르면 prop 으로 맞춘다
              if (syncTimer.current) clearTimeout(syncTimer.current)
              syncTimer.current = setTimeout(() => { syncTimer.current = null; syncToProp(view) }, 0)
            }
          }),
          // 조합이 끝나면(CM 자신의 처리가 끝난 다음 차례에) 조합 중 미룬 것을 반영한다
          EditorView.domEventHandlers({ compositionend: (_event, view) => { setTimeout(() => flushDeferred(view), 0); return false } }),
        ],
      }),
    })
    viewRef.current = view
    return () => {
      if (syncTimer.current) clearTimeout(syncTimer.current)
      view.destroy()
      viewRef.current = null
    }
    // 뷰는 마운트 때 한 번만 만든다 — 이후 yaml·problems·readOnly 변경은 아래 effect 들이 트랜잭션으로 반영한다
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useImperativeHandle(editorRef, () => ({
    focus: () => viewRef.current?.focus(),
    goToProblem: ({ line, column }) => {
      const view = viewRef.current
      if (!view) return
      const doc = view.state.doc
      const target = doc.line(Math.min(Math.max(line, 1), doc.lines))
      const pos = target.from + Math.min(Math.max(column, 1), target.length + 1) - 1
      view.dispatch({ selection: { anchor: pos }, effects: EditorView.scrollIntoView(pos, { y: 'nearest' }) })
      view.focus()
    },
  }), [])

  // 바깥 yaml 교체 — 문서와 다를 때만(사용자 입력이 onChange 로 되돌아온 같은 글자는 건너뛴다). CM 은 \r\n 을 \n 으로 바꿔 들므로 같은 규칙으로 비교한다.
  // 그리기 전에 맞춰야 화면이 옛 글자를 한 번 보이지 않는다(제어되는 textarea 와 같게).
  useLayoutEffect(() => {
    const view = viewRef.current
    if (view) syncToProp(view)
    // syncToProp 은 안정된 ref·Compartment 만 쓴다 — yaml 이 바뀔 때만 돈다
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [yaml])

  // 문제·읽기 전용 갱신도 그리기 전에 맞춘다 — 저장 중(busy) 전환 뒤 한 프레임 동안 입력이 들어가지 않게
  useLayoutEffect(() => {
    const view = viewRef.current
    if (view) applyProblems(view)
    // applyProblems 는 안정된 ref 만 쓴다 — problems 가 바뀔 때만 돈다
  }, [problems])

  useLayoutEffect(() => {
    const view = viewRef.current
    if (view && view.state.readOnly !== readOnly) view.dispatch({ effects: readOnlyCompartment.reconfigure(readOnlyExtension(readOnly)) })
  }, [readOnly, readOnlyCompartment])

  return (
    <div
      data-testid="workflow-yaml-editor"
      className={cn('relative h-full min-h-[max(24rem,60svh)] min-w-0 overflow-hidden rounded-md border border-input bg-background focus-within:ring-2 focus-within:ring-ring/50', className)}
    >
      {/* 편집기 크기가 글자 양에 끌려 늘지 않게 루트를 꽉 채우는 절대 배치로 둔다 — 스크롤은 .cm-scroller 안에서 */}
      <div ref={host} className="absolute inset-0" />
    </div>
  )
}
