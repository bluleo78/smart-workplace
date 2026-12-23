// 메일 목록의 대화 묶음 행(WP-2982) — 「목록 보기」가 「대화로 묶기」일 때 같은 대화의 메일을 한 줄로 보이고, 펼치면 그 대화의 모든 메일을 들여 써 보인다.
// 대표 행은 보통 행(MessageRow)을 그대로 쓰되 보낸 사람 자리에 참여자·통 수, 안 읽음은 대화 기준, 맨 앞에 펼침 화살표를 둔다.
import { ChevronRight } from 'lucide-react'

import { Skeleton } from '@/components/ui/skeleton'
import { useMailConversation } from '@/hooks/queries/useMailConversation'
import { conversationUnread, participantLabel } from '@/lib/mailConversation'
import { cn } from '@/lib/utils'
import { MessageRow, type MessageRowProps } from '@/pages/mail/MailMessageRow'
import { mailRowPositionAttrs } from '@/pages/mail/mailRowPosition'
import type { EmailMessageSummary } from '@/types/mailMessage'

/** 묶음 행 props — 대표 행에 넘기던 MessageRow props 전부 + 펼침·펼친 메일 열기. */
export type ConversationRowProps = MessageRowProps & {
  /** 펼쳐져 있는가 — 상태는 페이지가 대표 id 집합으로 들고, 목록이 새로 고쳐지면 남은 대표만 남긴다. */
  expanded: boolean
  /** 펼침 켜고 끄기. */
  onToggleExpand(): void
  /**
   * 펼친 메일 한 통 열기. 목록 행이 아닌 메일(보낸편지함 회신 등)도 열 수 있어 그 메일의 요약 행(child)을 함께 넘긴다 —
   * 페이지가 열린 메일의 행 정보(AI 화면 컨텍스트 등)를 목록 행처럼 갖게.
   */
  onOpenChild(id: number, child: EmailMessageSummary): void
  /** 읽기 창에 열린 메일 id — 펼친 메일 중 열린 것을 표시한다. */
  openId: number | null
  /** 펼친 메일의 별표 켜기/끄기 — 없으면 별은 보이기만 한다. */
  onToggleChildFlag?: (child: EmailMessageSummary) => void
  /** 펼친 메일의 읽음 켜기/끄기 — 그 한 통만 바꾼다(묶음 행의 읽음 전환은 대화 전부). 없으면 전환 단추가 없다. */
  onToggleChildRead?: (child: EmailMessageSummary) => void
}

const noop = () => {}

/**
 * 대화 묶음 행. 화살표는 펼침만 바꾸고, 행 본문을 누르면 펼치면서(이미 펼쳤으면 그대로) 대표 메일(이 메일함의 최신)을 연다 —
 * 보낸편지함 회신이 더 최신이어도 지금 메일함 메일을 여는 것이 목록에서 고른 줄과 맞다.
 * 묶음 행은 끌어 옮기지 않는다(한 통이 아니라 여러 통이라 일괄 작업이 맡는다).
 */
export function ConversationRow({ expanded, onToggleExpand, onOpenChild, openId, onToggleChildFlag, onToggleChildRead, position, setSize, ...row }: ConversationRowProps) {
  const { m } = row
  const conv = m.conversation
  const label = participantLabel(conv?.participants ?? [])
  return (
    // WP-3162: 대표 행과 펼친 묶음을 바깥 목록의 항목 하나로 묶는다(대표 행은 listItem={false} 로 중첩을 피한다).
    // WP-3280: 창 렌더링 속성은 펼친 메일까지 덮는 이 바깥 항목에만 단다 — 행 높이를 여기서 잰다.
    <div role="listitem" data-testid={`mail-conv-item-${m.id}`} {...mailRowPositionAttrs(position, setSize)}>
      <MessageRow
        {...row}
        listItem={false}
        unread={conversationUnread(m)}
        senderLabel={label || undefined}
        senderExtra={
          // 대화의 통 수 — 이 메일함 밖(보낸편지함 등) 메일도 센 서버 값.
          <span
            data-testid={`mail-conv-count-${m.id}`}
            className="shrink-0 rounded-full bg-muted px-1.5 py-0.5 text-xs leading-4 text-muted-foreground"
          >
            {conv?.messageCount}
          </span>
        }
        leading={
          // 펼침 화살표 — 열기 단추 밖 형제(버튼 중첩 금지, WP-1550). 행 열기로 올라가지 않게 클릭을 멈춘다.
          <button
            type="button"
            data-testid={`mail-conv-toggle-${m.id}`}
            aria-expanded={expanded}
            aria-label={expanded ? '대화 접기' : '대화 펼치기'}
            title={expanded ? '대화 접기' : '대화 펼치기'}
            onClick={(e) => {
              e.stopPropagation()
              onToggleExpand()
            }}
            className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded text-muted-foreground hover:text-foreground"
          >
            <ChevronRight className={cn('h-4 w-4 transition-transform', expanded && 'rotate-90')} />
          </button>
        }
        dragDisabled
        // 우클릭 메뉴는 대화 작업 다섯 개만 — 대상(대화 메일 전부)은 페이지가 menu·moveActions 에 묶어 넘긴다.
        conversationMenu
        onSelect={() => {
          if (!expanded) onToggleExpand()
          row.onSelect()
        }}
      />
      {expanded && (
        <ConversationChildren
          m={m}
          openId={openId}
          showToggle={row.showToggle}
          onOpenChild={onOpenChild}
          onToggleChildFlag={onToggleChildFlag}
          onToggleChildRead={onToggleChildRead}
        />
      )}
    </div>
  )
}

/**
 * 펼친 대화의 메일들 — 펼쳤을 때만 그려 접힌 묶음 행은 대화 조회(쿼리 관찰자)를 만들지 않는다.
 * 대화 전체를 받아 서버 순서(최신순)대로 들여 써 보인다.
 */
function ConversationChildren({
  m,
  openId,
  showToggle,
  onOpenChild,
  onToggleChildFlag,
  onToggleChildRead,
}: Pick<ConversationRowProps, 'm' | 'openId' | 'showToggle' | 'onOpenChild' | 'onToggleChildFlag' | 'onToggleChildRead'>) {
  const thread = useMailConversation(m.id, true)
  // 지금 메일함 id — 서버의 대화 묶음 목록 행은 메일함 값을 채우지 않으므로(별표 모아 보기 목록만 채운다)
  // 펼침 결과 속 대표 메일 자신의 메일함으로 안다(대표는 늘 지금 메일함 메일이다). 이 메일함 밖 메일(보낸편지함 회신 등)에만 꼬리표를 단다.
  const hereFolderId = thread.data?.find((c) => c.id === m.id)?.folderId ?? null
  return (
    // role=list·이름 — 화면 낭독기가 펼친 메일들을 한 대화의 목록(항목 수 포함)으로 알린다(WP-3162: group → list).
    // 목록 역할은 메일을 받은 뒤에만 준다 — 불러오는 중·오류 줄을 가짜 항목(「항목 1개」)으로 읽지 않고 상태 알림(status)으로 읽게 한다(WP-3162).
    <div data-testid={`mail-conv-children-${m.id}`} {...(thread.isSuccess && { role: 'list', 'aria-label': '대화 메일' })} className="bg-muted/30">
      {thread.isPending ? (
        <div role="status" aria-label="대화 메일 불러오는 중" className="border-b py-3 pr-4 pl-10">
          <Skeleton className="h-4 w-2/3" />
        </div>
      ) : thread.isError ? (
        <p role="status" className="border-b py-3 pr-4 pl-10 text-sm text-muted-foreground">대화를 불러오지 못했습니다</p>
      ) : (
        // 서버 순서(최신순) 그대로 — 대표 메일 자신도 들어 있다. 선택·우클릭·hover 작업·끌기 없이 열기만 한다.
        thread.data.map((child) => (
          <MessageRow
            key={child.id}
            m={child}
            open={openId === child.id}
            sheetTarget={false}
            onSelect={() => onOpenChild(child.id, child)}
            pendingVisible={false}
            aiSignalsVisible={false}
            viewCategory={null}
            // 읽음 전환은 그 한 통만(hover 단추) — 터치 셸은 hover 가 없어 묶음 행과 같이 단추를 그리지 않는다.
            showToggle={showToggle && onToggleChildRead != null}
            onToggleRead={onToggleChildRead ? () => onToggleChildRead(child) : noop}
            onToggleFlag={onToggleChildFlag ? () => onToggleChildFlag(child) : noop}
            moveActions={null}
            showFolder={(child.folderId ?? null) !== hereFolderId}
            selectable={false}
            checked={false}
            onSelectClick={noop}
            dragDisabled
            // 대표 메일은 묶음 행과 펼친 목록에 두 번 나온다 — 펼친 쪽은 길게 눌러도 대화 작업 시트를 열지 않는다.
            longPressDisabled
            // 펼친 쪽 대표 사본은 test id 를 따로(conv-{id}) 두고 aria-current 를 빼 열린 메일이 하나로만 알려지게 한다.
            repCopy={child.id === m.id}
            className="pl-10"
          />
        ))
      )}
    </div>
  )
}
