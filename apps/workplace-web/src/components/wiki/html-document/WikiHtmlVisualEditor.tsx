// 「HTML 문서」 보이는 화면 편집(WP-1309, 설계 WP-1299 §6-3) — 원본 화면을 격리 iframe 에 그대로 띄우고 그 위에서 글자를 눌러 고친다.
// 스크립트가 그린 부분(차트 등)은 ◎ 고르기로 짚어 ✦ AI로 고치기(HTML 블록과 같은 공용 모듈)로 고친다.
import { Crosshair } from 'lucide-react'
import { type Ref, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { flushSync } from 'react-dom'

import { AiLabel } from '@/components/ai/AiLabel'
import { Button } from '@/components/ui/button'
import { useHtmlEditFrame } from '@/hooks/useHtmlEditFrame'
import { useHtmlFrameReload } from '@/hooks/useHtmlFrameReload'
import type { HtmlFlushedSource } from '@/hooks/useHtmlTextEdit'
import { useLatest } from '@/hooks/useLatest'
import { HTML_DOCUMENT_CANVAS_CLASS } from '@/lib/sandboxedHtml'
import { TOGGLE_ON_CLASS } from '@/lib/selectionStyles'
import { cn } from '@/lib/utils'

import { SandboxedHtmlFrame } from '../../SandboxedHtmlFrame'
import { useHtmlSourceScripts, useNoteAllowsSource } from '../wikiHtmlBlockSecurity'
import type { WikiHtmlEmbedAi } from '../WikiHtmlEmbedAiContext'
import { WikiHtmlEmbedAiPanel } from '../WikiHtmlEmbedAiPanel'
import { VISUAL_EDIT_HINT, VISUAL_EDIT_HINT_NONE } from '../wikiHtmlEmbedHint'
import { HtmlBlockPicks } from '../WikiHtmlEmbedView'

/** 보이는 화면 편집을 부르는 화면이 쓰는 손잡이 — 「저장」·「소스」 전환 전에 iframe 에 남은 입력까지 받아 원본에 되돌린 HTML 을 얻는다. */
export interface WikiHtmlVisualEditorHandle {
  /** complete 가 false 면 waitMs(기본 훅의 flush 시간) 안에 iframe 이 답하지 않아 마지막 입력이 빠졌을 수 있다(WP-3505). */
  flush: (waitMs?: number) => Promise<HtmlFlushedSource>
  /** iframe 에 초점을 돌려준 뒤 고치던 요소에도 돌려준다(WP-3593). */
  refocus: () => void
}

/**
 * 보이는 화면 편집.
 * - base: 편집 화면을 처음 띄운 원본 — 고친 것은 기준 원본(frame.base)에 되돌려(prepared.apply) onChange 로 알린다 — 편집 세션의 소스·임시 저장본이 된다.
 *   부르는 화면 쪽에서 기준이 바뀌면(소스에서 돌아옴·AI 적용) key 를 바꿔 새로 띄운다(고친 목록·토큰이 함께 비워진다).
 * - 기준 원본은 iframe 창이 그대로인 동안 바뀌지 않는다. 셸이 바뀌어(폭이 lg 경계를 넘음) iframe 이 떼었다 붙으면 새 창이 옛 기준 문서를
 *   다시 로드하므로(WP-3478), 새 창의 ready 를 받으면 지금 소스(current)를 새 기준으로 iframe 만 새 key 로 다시 띄운다 —
 *   고친 글자가 화면에 남고, AI 입력 칸 같은 이 컴포넌트의 상태와 고른 요소는 유지된다.
 * - 문서·배선은 HTML 블록과 같은 useHtmlEditFrame — 번호·지문을 단 원본 + 고르기·글자 고치기 스크립트, 스크립트는 허용하되 allow-same-origin 은 없다.
 * - ◎ 고르기를 켜는 동안 글자 고치기를 멈춘다(클릭이 고르기로 간다). ✦ AI로 고치기는 HTML 블록과 같은 입력 칸(WikiHtmlEmbedAiPanel)으로,
 *   지금 소스(current — 고친 글자까지)와 고른 요소를 보내고, 「적용」하면 onReplace 로 원본을 통째로 바꾼다(저장은 「저장」에서).
 * - 노트 스크립트(WP-1290): scriptSource(이 편집에서 스크립트 허용을 따질 소스 — 편집을 열 때·소스에서 돌아올 때·AI 적용 때의 소스)를 노트에 알리고
 *   허용됐으면 문서 스크립트까지 돌리고, 멈춰 있으면 「우리 스크립트만」(SandboxedHtmlFrame pageScripts=false)으로 띄운다 — 글자 고치기·고르기는
 *   어느 쪽이든 돈다. 글자 고치기는 정리기를 거쳐 스크립트를 더하지 못하므로 고친 글자로는 scriptSource 를 바꾸지 않는다(고칠 때마다 멈추지 않게).
 *   띄운 뒤 스위치가 바뀌면 남은 입력까지 받아 onRebase 로 지금 소스를 새 기준으로 다시 띄운다(같은 iframe 의 sandbox 는 바꿀 수 없다).
 */
export function WikiHtmlVisualEditor({
  base,
  scriptSource,
  current,
  pageId,
  title,
  onChange,
  onReplace,
  onRebase,
  handleRef,
}: {
  base: string
  scriptSource: string
  current: string
  pageId: number
  title: string
  onChange: (html: string) => void
  onReplace: (html: string) => void
  /**
   * 노트 스크립트 스위치가 바뀌어 다시 띄워야 할 때 — 지금까지 고친 소스를 넘긴다(부르는 화면이 그것을 base 로 새로 띄운다).
   * complete 가 false 면 문서가 답하지 않아 마지막 입력이 빠졌을 수 있다(WP-3505).
   */
  onRebase: (source: HtmlFlushedSource) => void
  handleRef?: Ref<WikiHtmlVisualEditorHandle>
}) {
  // 노트 스크립트(WP-1290) — 줄(스위치)이 이 문서를 세게 알리고, 실행 여부는 허용한 묶음과 바로 견준 값을 띄울 때 굳힌다.
  useHtmlSourceScripts(scriptSource)
  const allowed = useNoteAllowsSource(scriptSource)
  const [pageScripts] = useState(allowed)
  // 지금 iframe 을 띄운 기준 원본과 세대(iframe key) — 창이 바뀌면 지금 소스로 옮긴다(WP-3478).
  const [frame, setFrame] = useState(() => ({ base, generation: 0 }))
  // 지금 소스 — 다시 띄울 때 새 기준이 된다.
  const currentRef = useLatest(current)
  const { picker, textEdit, prepared: maybePrepared, script, attach, prepareReload } = useHtmlEditFrame(frame.base, {
    pageScripts,
    onChange: (edits) => {
      const html = prepared.apply(edits)
      // 다시 그리기를 기다리지 않고 바로 적어 둔다 — 바로 뒤에 새 창의 ready 가 와도 방금 받은 고침까지 새 기준에 들어가게.
      currentRef.current = html
      onChange(html)
    },
  })
  // base 가 늘 있으니 준비 결과도 늘 있다. 수 MB 문서의 번호 달기는 기준 원본마다 한 번 — 고치는 동안 iframe 문서는 그대로다.
  const prepared = maybePrepared!
  const { flush, token, emitPending, reset, frameLoaded, refocus } = textEdit
  // WP-3505: 화면을 떠날 때 모으던 입력을 편집 세션에 넣는다. layout effect 정리는 부모 화면의 세션 정리(passive effect — useHtmlEditSession 의
  // flushAndRelease)보다 먼저 돌아, 마지막 글자까지 임시 저장본으로 간다. 「취소」·편집 종료로 사라질 때는 세션이 이미 없어 버려진다.
  useLayoutEffect(() => () => emitPending(), [emitPending])
  // 이 화면이 사라졌는지 — 「취소」·떠나기 뒤에 늦게 풀린 기다림이 다시 띄우거나 알리지 않게(WP-3505).
  // AI 「적용」처럼 아직 사라지기 전에 바뀐 것은 부르는 화면이 가린다.
  const goneRef = useRef(false)
  useLayoutEffect(() => {
    goneRef.current = false
    return () => {
      goneRef.current = true
    }
  }, [])
  useImperativeHandle(
    handleRef,
    () => ({
      flush: async (waitMs) => {
        const { edits, complete } = await flush(waitMs)
        return { html: prepared.apply(edits), complete }
      },
      refocus,
    }),
    [flush, prepared, refocus],
  )

  // 스위치가 바뀌면 한 번만 다시 띄운다 — 남은 입력을 받은 뒤 지금 소스로.
  const rebasing = useRef(false)
  useEffect(() => {
    if (allowed === pageScripts || rebasing.current) return
    rebasing.current = true
    void flush().then(({ edits, complete }) => {
      if (!goneRef.current) onRebase({ html: prepared.apply(edits), complete })
    })
  }, [allowed, pageScripts, flush, onRebase, prepared])
  // WP-3478: 새 창이 옛 기준 문서를 다시 로드하면 지금 소스로 iframe 만 다시 띄운다(알아채기는 useHtmlFrameReload — WP-3488).
  const track = useHtmlFrameReload(token, () => {
    // 모으던 입력을 지금 소스에 넣은 뒤 새 기준에서 다시 모은다(WP-3505).
    emitPending()
    prepareReload()
    const next = currentRef.current
    // 바로 그린다 — 목록을 비운 뒤 새 기준이 자리 잡기 전에 「저장」이 끼면 옛 원본이 저장된다.
    flushSync(() => setFrame((prev) => ({ base: next, generation: prev.generation + 1 })))
  })
  const frameRef = useCallback(
    (el: HTMLIFrameElement | null) => {
      if (!el?.contentWindow) return undefined
      track(el, el.contentWindow)
      return attach(el.contentWindow)
    },
    [attach, track],
  )

  const [aiOpen, setAiOpen] = useState(false)
  const [aiPrompt, setAiPrompt] = useState('')
  // HTML 문서는 동기화 서버를 쓰지 않는다 — 「적용」은 편집 중인 소스를 바로 바꾸고(저장은 「저장」) 칸을 닫은 뒤라면 넣지 않는다.
  const ai = useMemo<WikiHtmlEmbedAi>(
    () => ({
      pageId,
      commit: async (insert, signal) => {
        if (signal?.aborted) return false
        return insert()
      },
    }),
    [pageId],
  )
  const picks = picker.enabled || picker.items.length > 0 ? <HtmlBlockPicks picker={picker} /> : null

  return (
    <div className="flex min-h-0 flex-1 flex-col" data-testid="wiki-html-visual">
      <div className="wiki-html-embed-scope flex max-h-[60%] shrink-0 flex-col gap-1 overflow-y-auto border-b px-4 py-2" data-testid="wiki-html-visual-bar">
        <div className="flex flex-wrap items-center gap-2">
          {/* WP-2165: 켜짐은 토글 켜짐으로 — outline 단추라 TOGGLE_ON_CLASS 만 붙인다 */}
          <Button
            type="button"
            size="sm"
            variant="outline"
            className={cn(picker.enabled && TOGGLE_ON_CLASS)}
            aria-pressed={picker.enabled}
            onClick={() => picker.setEnabled(!picker.enabled)}
            data-testid="wiki-html-visual-pick"
          >
            <Crosshair aria-hidden="true" />
            {picker.enabled ? '고르기 켜짐' : '고르기'}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            className={cn(aiOpen && TOGGLE_ON_CLASS)}
            aria-pressed={aiOpen}
            onClick={() => setAiOpen((v) => !v)}
            data-testid="wiki-html-visual-ai"
          >
            <AiLabel>AI로 고치기</AiLabel>
          </Button>
          <span className="min-w-0 text-xs text-muted-foreground" data-testid="wiki-html-visual-hint">
            {prepared.editable > 0 ? VISUAL_EDIT_HINT : VISUAL_EDIT_HINT_NONE}
          </span>
        </div>
        {aiOpen ? (
          <WikiHtmlEmbedAiPanel
            ai={ai}
            subject="문서"
            source={current}
            // 「지금」은 편집 화면과 같은 판정을 쓴다(WP-3504) — 고친 글자는 정리기를 거쳐 스크립트를 더하지 못하는데, 고친 초안으로 견주면
            // 허용한 소스와 달라 「지금」만 멈춘다.
            scriptSource={scriptSource}
            picked={picker.items}
            picks={picks}
            prompt={aiPrompt}
            onPromptChange={setAiPrompt}
            onClose={() => setAiOpen(false)}
            // 위 commit 은 기다림 없이 바로 넣어 누른 뒤 소스가 바뀔 틈이 없다 — 견주지 않는다.
            onApply={(html) => {
              setAiOpen(false)
              // 모으던 옛 글자가 화면을 다시 띄울 때 AI 결과를 덮지 않게 버린다(WP-3505).
              reset()
              onReplace(html)
              return 'applied'
            }}
          />
        ) : (
          picks
        )}
      </div>
      <SandboxedHtmlFrame
        key={frame.generation}
        ref={frameRef}
        onLoad={(e) => frameLoaded(e.currentTarget.contentWindow)}
        allowScripts
        pageScripts={pageScripts}
        // 고정 높이로 스스로 스크롤 — 스크롤바 칸이 문서 배경 위에 그려지게 body 가 스크롤을 맡는다(WP-1749).
        scrollingDocument
        html={prepared.html}
        ownScript={script}
        title={`${title || '제목 없음'} 편집`}
        data-testid="wiki-html-visual-frame"
        className={cn('min-h-0 w-full flex-1 border-0', HTML_DOCUMENT_CANVAS_CLASS)}
      />
    </div>
  )
}
