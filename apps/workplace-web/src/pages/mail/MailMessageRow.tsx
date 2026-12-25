// 메일 목록 한 행(MessageRow)과 행의 별표·hover 작업 단추 — 받은편지함 페이지(MailInboxPage)와 대화 묶음 행(ConversationRow, WP-2982)이 함께 쓴다.
// WP-2982 에서 페이지 파일에서 옮겼다: 묶음 행이 이 행을 감싸 쓰는데, 페이지에 두면 페이지 ↔ 묶음 행이 서로를 불러오는 순환 import 가 된다.
import { Archive, ArchiveRestore, FolderInput, Mail, MailOpen, Paperclip, Star, Trash2, User } from 'lucide-react'
import { type ReactNode, useState } from 'react'
import { useNavigate } from 'react-router-dom'

import { AiSignalBadge } from '@/components/ai/AiSignalBadge'
import { MailConfidentialBadge } from '@/components/mail/MailConfidentialBadge'
import { type RowLinkMenuAnchor, rowLinkMenuAnchorFromContextMenu } from '@/components/share/rowLinkMenuAnchor'
import { preventHeldEnter } from '@/lib/busyControl'
import { mailDisplaySubject } from '@/lib/mailConfidentialSubject'
import { formatReceivedAt } from '@/lib/mailListTime'
import { type MailMoveActions, toggleReadLabel } from '@/lib/mailMoveActions'
import { mailRowActionLabel, mailRowContext } from '@/lib/mailRowActionLabel'
import { hasMailRowBadges, mailRowBadges } from '@/lib/mailRowBadges'
import { mailViewHref } from '@/lib/mailView'
import { SELECTED_BG_CLASS } from '@/lib/selectionStyles'
import { cn } from '@/lib/utils'

import { useMailRowDrag } from '../../components/mail/MailDnd'
import { MailMoveMenu } from '../../components/mail/MailMoveMenu'
import { MailRowContextMenu, type MailRowMenuHandlers } from '../../components/mail/MailRowContextMenu'
import type { EmailMessageSummary, MailCategory } from '../../types/mailMessage'
import { ROW_HOVER_ACTIONS_INBOX_CLASS, ROW_ICON_BUTTON_CLASS } from './mailRowIconButton'
import { mailRowPositionAttrs } from './mailRowPosition'

/**
 * WP-962 목록 행 hover 작업(데스크톱) — 보관 · 옮기기(메뉴) · 삭제(휴지통 보기는 되살리기만, WP-1681). 읽음 전환 버튼 왼쪽에 둔다. 평소에는 폭 0 으로 접어 자리를
 * 차지하지 않고(보낸사람 이름이 줄지 않게), hover·키보드 포커스·메뉴가 열린 동안에만 펼친다. display 가 아니라 폭으로 접어 탭 순서에 남는다
 * (Tab 으로 들어오면 focus-within 으로 펼쳐진다).
 * 행 열기와 분리하려고 클릭을 멈춘다(행은 키를 받지 않는다 — WP-1550). 터치(coarse) 태블릿에선 숨은 채 탭이 닿지 않게 pointer-events 를 끈다(WP-237).
 */
// WP-3162 context 는 행 맥락(보낸 사람·제목) — 단추 이름에 붙여 어느 메일의 단추인지 스크린리더가 가르게 한다(title 은 그대로).
function MailRowMoveActions({ testKey, actions, context }: { testKey: string; actions: MailMoveActions; context: string }) {
  return (
    <span
      data-testid={`mail-row-move-actions-${testKey}`}
      className={ROW_HOVER_ACTIONS_INBOX_CLASS}
      onClick={(e) => e.stopPropagation()}
    >
      {actions.avail.archive && (
        <button
          type="button"
          data-testid={`mail-row-archive-${testKey}`}
          aria-label={mailRowActionLabel('보관', context)}
          title="보관"
          onClick={actions.onArchive}
          className={ROW_ICON_BUTTON_CLASS}
        >
          <Archive className="h-3.5 w-3.5" />
        </button>
      )}
      {actions.avail.move && (
        <MailMoveMenu
          targets={actions.targets}
          onPick={actions.onMove}
          trigger={
            <button type="button" data-testid={`mail-row-move-${testKey}`} aria-label={mailRowActionLabel('옮기기', context)} title="옮기기" className={ROW_ICON_BUTTON_CLASS}>
              <FolderInput className="h-3.5 w-3.5" />
            </button>
          }
        />
      )}
      {actions.avail.trash && (
        <button
          type="button"
          data-testid={`mail-row-trash-${testKey}`}
          aria-label={mailRowActionLabel('삭제', context)}
          title="삭제"
          onClick={actions.onTrash}
          // 삭제는 위험 색(디자인 시스템 07 — 위험/삭제 아이콘 text-destructive). 행 hover 묶음 안이라 평소엔 보이지 않는다.
          className={cn(ROW_ICON_BUTTON_CLASS, 'text-destructive hover:text-destructive')}
        >
          <Trash2 className="h-3.5 w-3.5" />
        </button>
      )}
      {/* WP-1681 휴지통 보기 — 보관·옮기기·삭제 대신 원래 메일함으로 되살리기 하나. */}
      {actions.avail.restore && (
        <button
          type="button"
          data-testid={`mail-row-restore-${testKey}`}
          aria-label={mailRowActionLabel('되살리기', context)}
          title="되살리기"
          onClick={actions.onRestore}
          className={ROW_ICON_BUTTON_CLASS}
        >
          <ArchiveRestore className="h-3.5 w-3.5" />
        </button>
      )}
    </span>
  )
}

/**
 * WP-1741 목록 행 별표 단추 — 행 맨 왼쪽에 늘 보인다(hover 단추가 아니다: 휴대폰·태블릿에서도 눌러야 한다).
 * 드라이브 별표(WP-1698)와 같은 별 아이콘·토글 규칙 — 이름은 늘 「별표」, 상태는 aria-pressed. 별표면 노란(warning) 별로 채운다.
 * 행 열기와 분리하려고 클릭을 멈춘다. 터치에서는 44px 로 키우되 음수 여백으로 행 높이는 그대로 둔다.
 */
// WP-3162 별표 단추 이름도 행 맥락을 붙인다(상태는 aria-pressed).
function MailRowStar({ testKey, flagged, onToggle, context }: { testKey: string; flagged: boolean; onToggle: () => void; context: string }) {
  return (
    <button
      type="button"
      data-testid={`mail-row-star-${testKey}`}
      aria-label={mailRowActionLabel('별표', context)}
      aria-pressed={flagged}
      title={flagged ? '별표 해제' : '별표'}
      onClick={(e) => {
        e.stopPropagation()
        onToggle()
      }}
      className={cn(
        // WP-3102 32px 타깃 — 음수 여백으로 차지하는 자리를 예전 24px 그대로 두어 행 높이·아이콘·뒤 글자 자리가 바뀌지 않는다.
        // 세로로 늘린 8px 는 위 6px·아래 2px(행 단추 공통 ROW_ICON_BUTTON_CLASS 와 같은 나눔) — 아래 제목 줄을 덮지 않게(리뷰 지적). pt-1 로 아이콘은 글줄 가운데.
        'inline-flex size-8 -mx-1 -mt-1.5 -mb-0.5 pt-1 shrink-0 items-center justify-center rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring',
        'pointer-coarse:-my-2.5 pointer-coarse:-ml-2.5 pointer-coarse:mr-0 pointer-coarse:size-11 pointer-coarse:pt-0',
        flagged ? 'text-warning' : 'text-muted-foreground hover:text-foreground',
      )}
    >
      <Star className={cn('h-4 w-4', flagged && 'fill-current')} />
    </button>
  )
}

/** 목록 한 행의 props — 대화 묶음 행(ConversationRow, WP-2982)이 같은 props 에 묶음 전용 값을 더해 받는다. */
export type MessageRowProps = {
  m: EmailMessageSummary
  /** 읽기 창에 열린 메일인가 — 선택 배경 + aria-current. */
  open: boolean
  /** 길게 누르기 시트의 대상인가 — 어느 메일에 대한 작업인지 선택 배경으로 강조만 하고, 열린 것으로 알리지는 않는다(M4). */
  sheetTarget: boolean
  onSelect: () => void
  /** "분류 전" 배지 노출 여부 — 받은편지함 계열이고 AI 분류가 켜진 계정일 때만. */
  pendingVisible: boolean
  /** AI 분류·답장필요 배지 노출 — 서버 메일함 보기(WP-961)는 받은편지함 AI 분석 대상이 아니라 끈다. */
  aiSignalsVisible: boolean
  /** 지금 보는 분류 보기의 분류(WP-1348) — 받은편지함 전체·회신필요·그 밖의 보기는 null. 같은 분류 배지를 숨기는 데 쓴다. */
  viewCategory: MailCategory | null
  /** WP-187 hover 읽음 전환 버튼 노출 — 터치 셸에는 hover 가 없어 렌더하지 않는다(길게 누르기 시트가 담당). */
  showToggle: boolean
  /** WP-187 읽음↔안읽음 전환(행 열기와 별개). */
  onToggleRead: () => void
  /** WP-1741 별표 켜기/끄기(행 열기와 별개) — 데스크톱·터치 모두. */
  onToggleFlag: () => void
  /** WP-962 hover 보관·옮기기·삭제 — 터치 셸·보낸편지함에선 없다(null). 터치는 길게 누르기 시트가 맡는다. */
  moveActions: MailMoveActions | null
  /**
   * 우클릭 메뉴의 메일 동작·링크 대상(WP-1236 링크 → WP-1730 메일 동작 합침) — 데스크톱만(터치 셸은 길게 누르기 시트가 맡는다).
   * 보관·옮기기·삭제·되살리기 항목은 moveActions 를 같이 쓰고, 읽음 전환은 묶음 안의 onToggleRead 로 받는다.
   * 핸들러 묶음 대신 만드는 함수를 받는다 — 행마다 렌더 때 묶음·클로저를 만들지 않고 메뉴가 열린 동안만 만든다.
   */
  menu?: () => MailRowMenuHandlers
  /** WP-1742 별표 모아 보기 — 보낸 사람 옆에 원래 메일함 이름 배지(여러 메일함이 한 목록에 섞여 어디 있는 메일인지 보이게). */
  showFolder?: boolean
  /** WP-2541 다중 선택 가능 여부 — 데스크톱(터치 셸 아님)이고 별표 보기가 아닐 때만. 체크박스·수정키 클릭이 여기에 달린다. */
  selectable: boolean
  /** WP-2541 이 행이 선택 집합에 들어 있는가. */
  checked: boolean
  /** WP-2541 선택 조작 — toggle(Ctrl·Cmd 클릭·체크박스) / range(Shift 클릭·Shift+체크박스). */
  onSelectClick: (mode: 'toggle' | 'range') => void
  /** WP-2982 대화 묶음 행 — 안 읽음 표시(굵게·막대) 기준을 덮어쓴다. 없으면 이 메일의 읽음(!m.seen). 묶음은 대화에 안 읽은 메일이 있는가. */
  unread?: boolean
  /** WP-2982 대화 묶음 행 — 보낸 사람 자리 글을 덮어쓴다(참여자 「김철수, 이영희, 나」). 열기 단추 이름·title 도 이 글을 쓴다. */
  senderLabel?: string
  /** WP-2982 보낸 사람 글 바로 뒤(열기 단추 안)에 붙일 것 — 묶음 행의 통 수 배지. 단추가 아닌 글만 넣는다(버튼 중첩 금지, WP-1550). */
  senderExtra?: ReactNode
  /** WP-2982 첫 줄 맨 앞(체크박스·별 앞, 열기 단추 밖 형제)에 둘 것 — 묶음 행의 펼침 화살표. 클릭은 스스로 멈춰야 한다. */
  leading?: ReactNode
  /** WP-2982 끌어 옮기기를 끈다 — 묶음 행·펼친 메일은 한 통 단위 끌기 대상이 아니다(묶음 옮기기는 일괄 작업이 맡는다). */
  dragDisabled?: boolean
  /** WP-2982 행 바깥 div 에 더할 클래스 — 펼친 메일의 들여쓰기 등. */
  className?: string
  /** WP-2982 대화 묶음 행 — 우클릭 메뉴를 대화 작업 다섯 개(읽음 전환·별표·보관·옮기기·삭제)로 줄인다. */
  conversationMenu?: boolean
  /**
   * WP-2982 길게 누르기 대상에서 뺀다 — 펼친 메일 행. 길게 누르기 위임은 data-message-id 로 행을 찾아 그 id 의 작업 시트를 여는데,
   * 대표 메일은 묶음 행과 펼친 목록에 두 번 그려져 펼친 쪽을 눌러도 대화 작업 시트가 열렸다. 표식을 달지 않으면 위임이 대상으로 보지 않는다.
   */
  longPressDisabled?: boolean
  /**
   * WP-2982 펼친 목록의 대표 메일 사본 — 대표 메일은 묶음 행과 펼친 목록에 두 번 그려진다.
   * test id 열쇠를 conv-{id} 로 바꿔 같은 test id 가 둘 생기지 않게 하고, 열린 메일이어도 aria-current 를 달지 않는다
   * (화면 낭독기가 「현재 항목」을 두 번 알리지 않게). 선택 배경은 그대로 둔다(눈으로는 펼친 목록에서도 열린 메일이 보이게).
   */
  repCopy?: boolean
  /**
   * WP-3162 바깥 div 를 목록 항목(role=listitem)으로 알릴지 — 기본 true.
   * 묶음 행은 ConversationRow 가 대표 행과 펼친 묶음을 한 항목으로 감싸므로 대표 행은 false 로 두어 항목이 중첩되지 않게 한다.
   */
  listItem?: boolean
  /** WP-3280 창 렌더링이 켜졌을 때의 목록 안 순서(0부터). setSize 와 함께 올 때만 항목에 data-index·aria-posinset·aria-setsize 를 단다. */
  position?: number
  /** WP-3280 목록 전체 행 수 — 그리지 않은 행이 있어도 보조 기술에 전체를 알린다. */
  setSize?: number
  /** WP-3280 우클릭 메뉴 여닫힘 — 메뉴는 행의 상태라, 창 렌더링이 그 행을 빼지 않게 페이지가 알아야 한다. */
  onMenuOpenChange?: (open: boolean) => void
}

// 목록 한 행 — 안 읽음은 굵게, 첨부 클립 표시.
export function MessageRow({
  m,
  open,
  sheetTarget,
  onSelect,
  pendingVisible,
  aiSignalsVisible,
  viewCategory,
  showToggle,
  onToggleRead,
  onToggleFlag,
  moveActions,
  menu,
  showFolder = false,
  selectable,
  checked,
  onSelectClick,
  unread = !m.seen,
  senderLabel,
  senderExtra,
  leading,
  dragDisabled = false,
  className,
  conversationMenu = false,
  longPressDisabled = false,
  repCopy = false,
  listItem = true,
  position,
  setSize,
  onMenuOpenChange,
}: MessageRowProps) {
  // test id 열쇠 — 펼친 목록의 대표 사본만 conv-{id}(repCopy).
  const tid = repCopy ? `conv-${m.id}` : String(m.id)
  const navigate = useNavigate()
  const [menuAt, setMenuAt] = useState<RowLinkMenuAnchor | null>(null)
  // WP-2742: 보낸사람·제목 칸 글 — 말줄임으로 잘린 뒷부분을 읽게 칸의 title 에도 같은 글을 쓴다(칸·title 이 어긋나지 않게 한 번만 계산).
  // WP-2982: 묶음 행은 보낸 사람 대신 참여자 글(senderLabel)을 쓴다.
  const fromLabel = senderLabel ?? (m.fromName || m.fromAddress || '(보낸사람 없음)')
  const displaySubject = mailDisplaySubject(m)
  // WP-3162 행 액션 단추 이름에 붙일 맥락 — 체크박스 이름과 같은 `보낸 사람 제목`.
  const rowContext = mailRowContext(fromLabel, displaySubject)
  // WP-2542 끌어 옮기기 — 끌기가 켜진 보기(데스크톱·옮길 곳 있는 보기)에서만 포인터 리스너가 붙는다. 끌기 중 원본 행은 흐려진다.
  const { setNodeRef: setDragRef, dragListeners, dragClass } = useMailRowDrag({ id: m.id, subject: displaySubject })
  // WP-146 배지 판정 — 서버 메일함 보기의 AI 배지 끄기(WP-961)·보기와 같은 분류 숨김(WP-1348). 창 렌더링의 어림 높이와 같은 함수다(WP-3280).
  const badges = mailRowBadges(m, { aiSignalsVisible, viewCategory, pendingVisible })
  const { category: categoryBadge, needsReply } = badges
  return (
    // WP-1550: 행은 버튼이 아니다 — role="button" 안에 실제 버튼(읽음 전환·보관·분류 배지 등)이 들어가면
    // 스크린리더가 안쪽 버튼을 따로 알리지 못한다(WCAG 4.1.2). 마우스·터치로 행 아무 데나 눌러 여는 편의는 행 onClick 으로 남기고,
    // 키보드·스크린리더 접근점은 첫 줄의 「열기」 버튼(이름 묶음) 하나로 두어 다른 컨트롤과 형제가 되게 한다.
    // (옛 #577: 바깥을 <button> 으로 감싸면 버튼 중첩이 되어 카드형 클릭 영역으로 전환했던 것의 후속.)
    <>
      <div
        // WP-2982: 끌기를 끈 행(묶음·펼친 메일)은 끌기 노드·포인터 리스너를 붙이지 않는다(훅은 순서 때문에 늘 부른다).
        ref={dragDisabled ? undefined : setDragRef}
        {...(dragDisabled ? {} : dragListeners)}
        data-testid={`mail-row-${tid}`}
        // WP-3162: 목록(role=list) 안의 항목 — 스크린리더가 항목 경계·개수를 알린다.
        role={listItem ? 'listitem' : undefined}
        {...mailRowPositionAttrs(position, setSize)}
        // WP-187: 길게 누르기 등 행 단위 위임 처리에서 메시지 id 를 찾기 위한 표식.
        data-message-id={longPressDisabled ? undefined : m.id}
        // WP-2541 수정키 클릭은 선택(Ctrl·Cmd 토글, Shift 범위), 그냥 클릭은 기존처럼 열기. 터치·별표 보기(selectable=false)는 항상 열기.
        onClick={(e) => {
          // 키보드 Enter·Space 로 낸 click(detail 0)은 수정 키가 실려 와도 선택이 아니라 열기다 — 실제 포인터 클릭만 선택으로 본다.
          const pointer = e.detail > 0
          if (selectable && pointer && (e.ctrlKey || e.metaKey)) onSelectClick('toggle')
          else if (selectable && pointer && e.shiftKey) onSelectClick('range')
          else onSelect()
        }}
        // Shift 클릭 때 브라우저가 글자 범위를 선택(파랗게 칠함)하지 않게 막는다.
        onMouseDown={selectable ? (e) => { if (e.shiftKey) e.preventDefault() } : undefined}
        onContextMenu={
          menu
            ? (e) => {
                const at = rowLinkMenuAnchorFromContextMenu(e)
                if (!at) return
                e.preventDefault()
                setMenuAt(at)
                onMenuOpenChange?.(true)
              }
            : undefined
        }
        className={cn(
          // group — 안의 읽음 전환 버튼을 행 hover 에 맞춰 드러낸다(WP-187).
          'group relative flex w-full cursor-pointer flex-col gap-0.5 border-b px-4 py-3 text-left transition-colors',
          // WP-1550: 열기 버튼은 자체 outline 을 끄고(outline-none) 행 전체가 전역 초점 테두리(outline-ring)와 같은 모양으로 초점을 그린다.
          'has-[[data-row-open]:focus-visible]:outline-2 has-[[data-row-open]:focus-visible]:-outline-offset-2 has-[[data-row-open]:focus-visible]:outline-ring',
          // 선택은 배경만 — 막대는 안 읽음 표시(아래, 같은 자리·같은 색)와 겹치고, 굵기도 안 읽음 표시라 둘 다 쓰지 않는다.
          open || sheetTarget || checked ? SELECTED_BG_CLASS : 'hover:bg-accent/50',
          dragClass,
          className,
        )}
      >
        {/* WP-155: 안 읽음은 굵기만으로는 훑어볼 때 잘 안 보여 왼쪽 primary 막대로 보강.
            글자색은 바꾸지 않는다(AI 배지 색과 경쟁 방지). 장식이라 SR 에서 제외. */}
        {unread && (
          <span
            aria-hidden="true"
            data-testid={`mail-unread-bar-${tid}`}
            className="absolute inset-y-0 left-0 w-[3px] bg-primary"
          />
        )}
        <span className="flex min-w-0 items-center gap-2">
          {leading}
          {/* WP-2541 선택 체크박스 — 별 앞의 형제(열기 버튼 안에 넣으면 버튼 중첩, WP-1550). 클릭은 행 열기로 올라가지 않는다. */}
          {selectable && (
            <input
              type="checkbox"
              data-testid={`mail-row-select-${tid}`}
              aria-label={`${rowContext} 메일 선택`}
              checked={checked}
              // 상태는 onClick 이 바꾼다(Shift 여부를 알아야 해서) — 제어 입력이 요구하는 onChange 는 빈 함수.
              onChange={() => {}}
              onClick={(e) => {
                e.stopPropagation()
                onSelectClick(e.shiftKey ? 'range' : 'toggle')
              }}
              className="h-4 w-4 shrink-0 cursor-pointer accent-primary"
            />
          )}
          {/* WP-1741 별표 — 열기 버튼 앞(형제). 안쪽에 넣으면 버튼 중첩이 된다(WP-1550). */}
          <MailRowStar testKey={tid} flagged={m.flagged} onToggle={onToggleFlag} context={rowContext} />
          {/* WP-1325: 이름과 「외부」 태그를 한 묶음으로 — 태그가 이름 바로 뒤에 붙고, 긴 이름만 줄여 태그는 늘 보인다.
              WP-1550: 이 묶음이 키보드·스크린리더의 「열기」 버튼이다 — 옛 행의 aria-label(발신자 + 제목, 스니펫·날짜 제외 #699)과
              aria-current 를 가져온다. 자체 onClick 은 두지 않는다 — 클릭·Enter·Space 의 click 이 행 onClick 으로 올라가 한 번만 연다. */}
          <button
            type="button"
            data-row-open
            data-testid={`mail-row-open-${tid}`}
            // a11y(#699): 발신자+제목만으로 accessible name 구성 — 스니펫/AI배지/날짜까지 섞이면 장문화되어 SR 청취성 저하(WCAG 1.3.1/4.1.2).
            // WP-1325: 외부 메일은 이름 뒤에 「외부」를 붙여 화면 읽기 프로그램에도 태그와 같은 정보를 준다.
            aria-label={`${fromLabel}${m.externalSender ? ' (외부)' : ''} ${displaySubject}${m.confidential ? ' (기밀)' : ''}`}
            aria-current={open && !repCopy ? 'true' : undefined}
            // WP-3560 앞 행의 「보관」 등에서 누르고 있던 Enter 의 자동 반복이, 초점을 이어받은 이 단추를 눌러 메일을 열지 않게 한다.
            onKeyDown={preventHeldEnter}
            className="flex min-w-0 flex-1 items-center gap-1.5 text-left outline-none"
          >
            {/* WP-2742: 말줄임(truncate)으로 잘린 긴 이름의 뒷부분을 마우스를 올려 읽게 칸 글과 같은 title 을 붙인다. */}
            <span
              title={fromLabel}
              className={cn(
                'min-w-0 truncate text-sm',
                unread ? 'font-semibold' : 'text-foreground',
              )}
            >
              {fromLabel}
            </span>
            {senderExtra}
            {/* WP-1325: 외부 메일만 「외부」 태그 — Outlook·Gmail 처럼 내부 메일은 표시하지 않아 목록을 덜 시끄럽게 하고 외부를 눈에 띄게 한다.
                외부 = 보낸 사람이 이 워크스페이스 구성원이 아님(서버 판정, 도메인 추정 없음). */}
            {/* WP-1742 별표 모아 보기 — 원래 메일함 이름(받은편지함·보관·내 메일함 이름) 회색 작은 배지. 서버가 이름을 주지 않으면 없다. */}
            {showFolder && m.folderName && (
              <span
                data-testid={`mail-row-folder-${tid}`}
                title={`${m.folderName} 메일함`}
                className="max-w-28 shrink-0 truncate rounded-full bg-muted px-1.5 py-0.5 text-xs leading-4 text-muted-foreground"
              >
                {m.folderName}
              </span>
            )}
            {m.externalSender && (
              <span
                data-testid={`mail-external-${tid}`}
                title="조직 밖에서 온 메일입니다"
                className="shrink-0 rounded-full border border-amber-300 bg-amber-50 px-1.5 py-0.5 text-xs leading-4 font-medium text-amber-700 dark:border-amber-500/40 dark:bg-amber-500/10 dark:text-amber-300"
              >
                외부
              </span>
            )}
          </button>
          {m.hasAttachment && <Paperclip className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />}
          {moveActions && <MailRowMoveActions testKey={tid} actions={moveActions} context={rowContext} />}
          {showToggle && (
            // WP-187: hover 시 읽음/안읽음 전환 — 행 열기와 분리(stopPropagation).
            // display 대신 opacity 로 숨겨 탭 순서에 남긴다 — 키보드 포커스 시에도 드러난다(접근성).
            // WP-237: 터치(coarse) ≥1024 태블릿에선 숨은 채로 남으므로 탭이 닿지 않게 pointer-events 를 끈다 — 탭은 행 열기로 간다.
            // (휴대폰 폭은 showToggle=false 로 아예 렌더 안 함. 읽음 전환은 메일 열기·상세 툴바로 대신한다.)
            <button
              type="button"
              data-testid={`mail-row-toggle-read-${tid}`}
              // WP-2982 글자·아이콘은 보이는 안 읽음 표시(unread)를 따른다 — 보통 행은 !m.seen 그대로, 묶음 행은 대화 기준.
              aria-label={mailRowActionLabel(toggleReadLabel(!unread), rowContext)}
              title={toggleReadLabel(!unread)}
              onClick={(e) => {
                e.stopPropagation()
                onToggleRead()
              }}
              // WP-3102 공통 32px 모양(ROW_ICON_BUTTON_CLASS)을 재사용하고, 이 단추만 평소 숨김·hover 노출 클래스를 더한다.
              // 평소에도 자리를 차지하므로(opacity 로만 숨김) -mx-1 로 가로 자리를 예전 24px 로 두어 보내는 사람 칸이 좁아지지 않게 한다.
              className={cn(
                ROW_ICON_BUTTON_CLASS,
                '-mx-1 opacity-0 transition-opacity focus-visible:opacity-100 group-hover:opacity-100 pointer-coarse:pointer-events-none',
              )}
            >
              {!unread ? <Mail className="h-3.5 w-3.5" /> : <MailOpen className="h-3.5 w-3.5" />}
            </button>
          )}
          <span className="shrink-0 text-xs text-muted-foreground">
            {formatReceivedAt(m.receivedAt)}
          </span>
        </span>
        {/* WP-2742: 말줄임으로 잘린 긴 제목을 마우스로 읽게 칸 글(머리말을 뺀 표시 제목)과 같은 title 을 붙인다. */}
        <span title={displaySubject} className={cn('truncate text-sm', unread ? 'font-medium' : 'text-muted-foreground')}>
          {/* WP-2030: 받은 기밀 메일은 서버가 붙인 「[기밀]」 머리말을 빼고 아래 배지로 보인다. */}
          {displaySubject}
        </span>
        {m.snippet && (
          <span
            data-testid={`mail-snippet-${tid}`}
            // a11y(#699): 시각적으로는 유지하되 행 accessible name(aria-label)에 중복 포함되지
            // 않도록 SR 에서 제외.
            aria-hidden="true"
            className="truncate text-xs text-muted-foreground"
          >
            {m.snippet}
          </span>
        )}
        {/* WP-146: 회신필요 = AI 판정 && 안 읽음 — 읽으면 배지 숨김. 분류 배지는 클릭 필터. */}
        {hasMailRowBadges(badges) && (
          <span className="mt-0.5 flex items-center gap-1">
            {/* 기밀 배지(WP-2030) — 본문을 열기 전에도 서버가 판정해 내려준 값으로 보인다. */}
            {badges.confidential && <MailConfidentialBadge />}
            {/* AI 분류 배지 — 클릭 시 해당 분류 필터로 이동(onClick + stopPropagation 으로 행 선택과 분리). */}
            {categoryBadge &&
              (m.categoryByMe ? (
                // WP-1341 내가 직접 바꾼 분류 — AI 판단이 아니라 AI 배지(✨·AI 색)가 아닌 일반 칩(같은 크기·모양)에 사람 아이콘 +
                // 「내가 정한 분류」. 클릭하면 AI 배지처럼 그 분류 보기로 간다. 개인 비서 분류는 따로 표시하지 않는다(소음).
                <button
                  type="button"
                  data-testid={`mail-badge-category-${tid}`}
                  title="내가 정한 분류"
                  onClick={(e) => {
                    e.stopPropagation()
                    navigate(mailViewHref(m.accountId, categoryBadge as MailCategory, false))
                  }}
                  className="inline-flex flex-none items-center gap-1 rounded-full bg-muted px-1.5 py-0.5 text-xs font-semibold text-muted-foreground hover:opacity-90"
                >
                  <User className="h-3 w-3" aria-hidden data-testid={`mail-badge-by-me-${tid}`} />
                  {categoryBadge}
                </button>
              ) : (
                <AiSignalBadge
                  variant="info"
                  data-testid={`mail-badge-category-${tid}`}
                  onClick={(e) => {
                    e.stopPropagation()
                    navigate(mailViewHref(m.accountId, categoryBadge as MailCategory, false))
                  }}
                >
                  {categoryBadge}
                </AiSignalBadge>
              ))}
            {badges.pending && (
              // WP-186: 분류가 없는 메일 — 업무 보기에 섞여 있는 이유를 알려 주는 점선 배지(클릭 없음).
              // WP-1347: 재시도를 모두 소진한 최종 실패면 title 로만 알린다(배지 문구는 그대로).
              <span
                data-testid={`mail-badge-pending-${tid}`}
                title={m.categoryFailed ? '분류하지 못했습니다' : undefined}
                className="rounded-full border border-dashed border-muted-foreground/50 px-2 py-0.5 text-xs leading-4 text-muted-foreground dark:border-muted-foreground/70"
              >
                분류 전
              </span>
            )}
            {/* 회신필요 배지 — action 변형으로 사용자 행동 필요를 강조. 읽으면 숨김. */}
            {needsReply && (
              <AiSignalBadge variant="action" data-testid={`mail-badge-needsreply-${tid}`}>
                답장필요
              </AiSignalBadge>
            )}
          </span>
        )}
      </div>
      {/* 행 밖(형제)에 둔다 — 포털 안 클릭도 React 트리로는 행에 올라와 행 열기(onClick)가 함께 불린다. */}
      {/* 열린 동안만 그린다 — 줄마다 메뉴를 늘 마운트하지 않게. */}
      {menu && menuAt && (
        <MailRowContextMenu m={m} anchor={menuAt} onClose={() => {
          setMenuAt(null)
          onMenuOpenChange?.(false)
        }} moveActions={moveActions} handlers={menu()} conversation={conversationMenu} />
      )}
    </>
  )
}
