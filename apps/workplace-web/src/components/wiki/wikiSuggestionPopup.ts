// 에디터 제안 메뉴(슬래시 메뉴·@ 멘션 후보)의 tippy 팝업 수명 관리(WP-3294).
// 열림 여부·편집 영역 aria 속성·읽기 전용 전환을 한곳에 둬, 메뉴마다 수명 규칙이 갈리지 않게 한다.

import type { Editor } from '@tiptap/core'
import type { SuggestionProps } from '@tiptap/suggestion'
import tippy, { type Instance as TippyInstance, type Placement } from 'tippy.js'

/** 팝업이 지금 보이는 모습. activeId=null 은 고를 항목 없음. */
export interface SuggestionPopupState {
  kind: 'listbox' | 'grid'
  popupId: string
  activeId: string | null
}

export interface SuggestionPopup {
  /** 목록 컴포넌트의 onPopupChange 로 넘긴다. 열려 있을 때만 속성에 옮기고, null 이면 셋 다 걷는다. */
  onPopupChange: (state: SuggestionPopupState | null) => void
  /** ReactRenderer 를 만들기 전에 부른다 — 첫 알림을 놓치지 않게 열림으로 표시하고 읽기 전용 전환을 듣는다. */
  start: (editor: Editor) => void
  /** tippy 를 띄운다. */
  show: (content: Element, clientRect: SuggestionProps['clientRect']) => void
  /** 기준 위치 갱신. */
  move: (clientRect: SuggestionProps['clientRect']) => void
  isOpen: () => boolean
  /** 숨긴다(제안 플러그인은 살아 있다). */
  hide: () => void
  /** 듣기 해제·속성 걷기·tippy 제거. */
  destroy: () => void
}

/**
 * 메뉴가 보이는 모습을 편집 영역 속성으로 옮긴다(WP-3256) — 포커스가 편집 영역에 남아, 이것이 없으면 스크린리더가 고른 항목을 읽지 못한다.
 * null(닫힘)이면 모두 걷는다. aria-expanded 는 role=textbox 에 무효라 달지 않는다.
 */
function setPopupAria(dom: HTMLElement, state: SuggestionPopupState | null): void {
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

/** 제안 메뉴 하나가 쓸 팝업 도우미를 만든다. */
export function createSuggestionPopup(): SuggestionPopup {
  let popup: TippyInstance | null = null
  // 편집기와 메뉴가 보이는지(WP-3256) — 숨긴 뒤에도 제안 플러그인은 살아 있어 갱신·키 입력이 계속 온다.
  let editor: Editor | null = null
  let open = false
  let resizeObserver: ResizeObserver | null = null

  const close = () => {
    open = false
    if (editor) setPopupAria(editor.view.dom, null)
  }
  // 메뉴가 열린 채 읽기 전용이 되면(권한 강등·미리 보기가 덮음) 숨긴다(WP-3256).
  // setEditable 은 트랜잭션 없이 update 이벤트만 내서 제안 플러그인의 갱신·종료가 불리지 않는다.
  const onEditorUpdate = () => {
    if (!editor?.isEditable) popup?.hide()
  }

  // 지금 보이는 쪽(위·아래)을 먼저 쓸 자리로 되먹인다(WP-3314) — popper 는 크기가 바뀔 때마다 처음 자리부터 다시 골라,
  // 창 아래쪽에서 결과 수가 바뀌면 목록이 줄 위아래를 오간다. 이 쪽에 안 들어갈 때만 popper 가 뒤집는다.
  const keepSide = (): Placement =>
    popup?.popperInstance?.state.placement.startsWith('top') ? 'top-start' : 'bottom-start'

  return {
    onPopupChange: (state) => {
      if (open && editor) setPopupAria(editor.view.dom, state)
    },
    start: (target) => {
      editor = target
      editor.on('update', onEditorUpdate)
      open = true
    },
    show: (content, clientRect) => {
      popup = tippy(document.body, {
        getReferenceClientRect: clientRect as () => DOMRect,
        appendTo: () => document.body,
        content,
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
      // 후보가 늦게 도착해 목록이 커지면 열린 자리에서 창 밖으로 넘친다 — popper 는 내용 크기를 지켜보지 않아 다시 재게 한다(WP-3294).
      resizeObserver = new ResizeObserver(() => {
        // 쪽이 바뀌었으면 setProps 가 popper 를 새로 만들며 자리도 다시 잰다(WP-3314).
        const placement = keepSide()
        if (popup && popup.props.placement !== placement) popup.setProps({ placement })
        else void popup?.popperInstance?.update()
      })
      resizeObserver.observe(content)
    },
    move: (clientRect) => {
      popup?.setProps({ getReferenceClientRect: clientRect as () => DOMRect, placement: keepSide() })
    },
    isOpen: () => open,
    hide: () => {
      popup?.hide()
    },
    destroy: () => {
      editor?.off('update', onEditorUpdate)
      close()
      resizeObserver?.disconnect()
      resizeObserver = null
      popup?.destroy()
      popup = null
      editor = null
    },
  }
}
