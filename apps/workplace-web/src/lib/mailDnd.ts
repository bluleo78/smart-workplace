// 메일 끌어 옮기기(WP-2542) 순수 규칙 — 목록 행을 끌어 사이드바 메일함에 놓아 옮긴다.
// 드라이브 끌어 옮기기(lib/driveDnd, WP-364)를 본뜬다. 화면 쪽은 components/mail/MailDnd.tsx.
// 끌 수 있는 보기·옮길 묶음·칩 문구·스크린리더 안내만 여기서 정하고, 어디로 옮길 수 있는지는 「옮기기」 메뉴 규칙(mailMoveActions)을 그대로 쓴다.
import type { Announcements } from '@dnd-kit/core'

import type { MailMoveTarget, MailServerFolder } from '@/types/mailFolder'

import { mailMoveAvailability, mailMoveTargets } from './mailMoveActions'
import { mailSubjectText } from './mailSubject'
import type { MailView } from './mailView'

/** 끌 수 있는 메일 한 통 — 칩·안내에 제목이 필요해 id 와 함께 든다. */
export type MailDragItem = { id: number; subject: string | null }

/** 끌고 있는 묶음 — 맨 앞이 잡은 메일(칩에 제목이 보이는 메일). */
export type MailActiveDrag = MailDragItem[]

/** dnd-kit draggable id — 행마다 유일. */
export const mailDragId = (id: number): string => `mail-drag-${id}`

/**
 * 끌어 옮길 묶음 — 선택된 행을 잡았으면 선택 전체(잡은 메일이 맨 앞), 선택 밖 행을 잡았으면 그 한 통만.
 * 왜: 탐색기·드라이브와 같은 규칙이라 사용자가 따로 배울 것이 없고, 선택 밖 행을 끌 때 기존 선택을 건드리지 않는다.
 */
export function mailDragItemsFor(lead: MailDragItem, selected: readonly MailDragItem[]): MailDragItem[] {
  if (!selected.some((m) => m.id === lead.id)) return [lead]
  return [lead, ...selected.filter((m) => m.id !== lead.id)]
}

/** 이 메일이 끌리는 묶음에 들어 있는가 — 끄는 동안 원본 행을 흐리게 하는 데 쓴다. */
export function isMailDragged(active: MailActiveDrag | null, id: number): boolean {
  return active != null && active.some((m) => m.id === id)
}

/** 칩·안내 문구 — 「제목」, 여러 통이면 「제목」 외 N개. 제목이 비면 mailSubjectText 표기. */
export function mailDragLabel(active: MailActiveDrag): string {
  const [lead] = active
  const base = `「${mailSubjectText(lead?.subject)}」`
  return active.length > 1 ? `${base} 외 ${active.length - 1}개` : base
}

/**
 * 이 보기에서 행을 끌 수 있는가 — 별표 보기는 행마다 원래 메일함이 달라 끌기 대상 판정이 어렵고(다음 판), 되살리기만 있는 휴지통 보기·
 * 임시보관함 계열은 끌 이유가 없다. 보관·옮기기·삭제 중 하나라도 있으면 켠다(보낸편지함은 삭제만 있어 휴지통으로만 끌어 놓는다, WP-2625).
 */
export function mailDragEnabled(
  view: Pick<MailView, 'kind' | 'folderId'>,
  folders: readonly MailServerFolder[] | undefined,
): boolean {
  if (view.kind === 'flagged') return false
  const a = mailMoveAvailability(view, folders)
  if (a.restore) return false
  return a.archive || a.move || a.trash
}

/**
 * 스크린리더 안내(한국어) — dnd-kit 기본은 영어이고 원시 draggable id 를 읽는다. 포인터 끌기만 두어 키보드 안내는 필요 없다.
 * 끌기 시작 안내는 시작과 같은 틱에 만들어져 그때의 렌더 값(아직 묶음 없음)을 쓸 수 없으므로, 묶음은 안내를 읽는 순간 getter 로 받는다.
 */
export function mailDndAnnouncements(
  getCurrent: () => MailActiveDrag | null,
  isAllowed: (overData: unknown) => boolean = () => true,
): Announcements {
  const label = (a: { data: { current?: unknown } }) => {
    const current = getCurrent()
    if (current) return mailDragLabel(current)
    const lead = a.data.current as MailDragItem | undefined
    return lead ? mailDragLabel([lead]) : '메일'
  }
  return {
    onDragStart: ({ active }) => `${label(active)} 메일을 집었습니다.`,
    onDragOver: () => undefined,
    // 놓은 곳이 없거나(빈 곳) 막힌 대상(지금 메일함·묶음 메일함 등)이면 옮기지 않은 것 — 「놓았습니다」로 읽으면 옮긴 줄 알게 된다.
    // 허용 판정은 isAllowed(over 의 데이터)가 정한다 — 놓기 처리(handleDragEnd)와 같은 규칙을 provider 가 넘긴다.
    onDragEnd: ({ active, over }) =>
      over && isAllowed(over.data.current) ? `${label(active)} 메일을 놓았습니다.` : `${label(active)} 메일을 옮기지 않았습니다.`,
    onDragCancel: ({ active }) => `${label(active)} 메일 이동을 취소했습니다.`,
  }
}

/** 드롭 대상에 실어 두는 데이터 — 놓을 대상과 안내용 표시 이름(받은편지함·보관·휴지통·메일함 이름). */
export type MailDropData = { target: MailMoveTarget; name: string }

/** 끄는 중 대상의 상태 — idle(끌기 없음) / allowed(놓을 수 있음) / blocked(놓을 수 없음: 지금 메일함·묶음 메일함 등). */
export type MailDropState = 'idle' | 'allowed' | 'blocked'

/** 접힌 메일함 위에 이만큼 머물면 펼친다(ms) — 안쪽 하위 메일함까지 끌어 놓을 수 있게. */
export const MAIL_DROP_EXPAND_DELAY_MS = 600

/** 대상 키 — inbox·archive·trash·folder-<id>. 「옮기기」 메뉴의 key 와 같은 모양이라 두 판정을 맞추는 데 쓴다. */
export function mailDropKey(target: MailMoveTarget): string {
  switch (target.kind) {
    case 'INBOX':
      return 'inbox'
    case 'ARCHIVE':
      return 'archive'
    case 'TRASH':
      return 'trash'
    case 'FOLDER':
      return `folder-${target.folderId}`
    default:
      return 'restore'
  }
}

/** dnd-kit droppable id — 대상마다 유일. */
export const mailDropId = (target: MailMoveTarget): string => `mail-drop-${mailDropKey(target)}`

/** over.data.current 가 우리 드롭 대상 데이터인가 — 다른 droppable 이 섞여도 안전하게 좁힌다. */
export function isMailDropData(d: unknown): d is MailDropData {
  if (typeof d !== 'object' || d === null) return false
  const x = d as { target?: unknown; name?: unknown }
  return typeof x.name === 'string' && typeof x.target === 'object' && x.target !== null && typeof (x.target as { kind?: unknown }).kind === 'string'
}

/**
 * 끄는 동안 이 대상에 놓을 수 있는가 — 새 규칙 없이 「옮기기」 메뉴 판정을 그대로 쓴다.
 * 휴지통은 메뉴가 아니라 「삭제」 몫이라 mailMoveAvailability().trash, 그 밖은 mailMoveTargets 에 같은 대상이 있고 고를 수 있을 때(지금 메일함·묶음 메일함은 막힘).
 */
export function mailDropState(
  dragging: boolean,
  target: MailMoveTarget,
  view: Pick<MailView, 'kind' | 'folderId'>,
  folders: readonly MailServerFolder[] | undefined,
): MailDropState {
  if (!dragging) return 'idle'
  const allowed =
    target.kind === 'TRASH'
      ? mailMoveAvailability(view, folders).trash
      : mailMoveTargets(view, folders).some((t) => t.selectable && mailDropKey(t.target) === mailDropKey(target))
  return allowed ? 'allowed' : 'blocked'
}
