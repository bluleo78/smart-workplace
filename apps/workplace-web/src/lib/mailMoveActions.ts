// WP-962 메일 보관·옮기기·삭제(+ WP-1681 휴지통 되살리기) — 보기별로 어떤 작업을 보일지, 「옮기기」 메뉴에 어떤 메일함을 둘지 정하는 순수 판정.
// 목록 행 hover 버튼·상세 툴바·모바일 길게 누르기 시트·모바일 상세 ⋯ 메뉴가 모두 같은 판정을 쓴다(화면마다 규칙이 갈리지 않게).
import type { MailMoveTarget, MailServerFolder } from '@/types/mailFolder'

import { ARCHIVE_LABEL, buildMailFolderTree, serverFolderLabel, visibleFolderRows } from './mailFolders'
import type { TrashButtonState } from './mailTrashActions'
import type { MailView } from './mailView'

/** 받은편지함의 화면 이름 — 「옮기기」 메뉴·별표 보기 대기 중 배지(mailMoveRowPatch)가 같은 이름을 쓴다. */
export const INBOX_LABEL = '받은편지함'

/** 받은편지함 계열 보기(업무·전체·분류·회신필요) — 모두 서버 받은편지함 메일을 보여 준다. */
export function isInboxView(kind: MailView['kind']): boolean {
  return kind === 'work' || kind === 'all' || kind === 'category' || kind === 'needsReply'
}

/** 「옮기기」 메뉴 한 줄. */
export interface MailMoveTargetOption {
  /** React key·testid 접미사(inbox·archive·folder-<id>). */
  key: string
  label: string
  target: MailMoveTarget
  /** 내 메일함 트리 깊이(받은편지함·보관은 0). */
  depth: number
  /** false 면 메일을 담지 못하는 묶음 메일함 — 하위를 보여 주려고 이름만 두고 고를 수 없다. */
  selectable: boolean
  /** 메뉴 구획 — 기본 메일함(받은편지함·보관) / 내 메일함 트리. */
  section: 'base' | 'user'
}

/** 지금 보는 메일함이 주어진 역할(보관·휴지통)인가(WP-1681 — 보관·휴지통 판정을 한 함수로 합쳤다). */
function viewingRole(
  view: Pick<MailView, 'kind' | 'folderId'>,
  folders: readonly MailServerFolder[] | undefined,
  role: MailServerFolder['role'],
): boolean {
  return view.kind === 'folder' && folders?.find((f) => f.id === view.folderId)?.role === role
}

/** WP-1742 별표 목록 행의 원래 메일함 — 서버가 채운 id·역할(EmailMessageSummary.folderId·folderRole). 표시 이름(folderName)은 쓰지 않는다. */
export interface MailRowFolder {
  folderId?: number | null
  folderRole?: string | null
}

/**
 * WP-1742 별표 모아 보기의 한 메일에 대한 작업 판정 범위 — 별표 보기는 여러 메일함의 메일이 섞여 보기 하나로는 「지금 메일함」을 알 수 없다.
 * 메일의 원래 메일함(목록 행 folderRole·folderId)을 그 메일함 보기로 바꿔 기존 판정(mailMoveTargets·mailMoveAvailability)에 넘긴다 —
 * 받은편지함(INBOX) 메일엔 「받은편지함으로 옮기기」가, 보관 메일엔 「보관」이 빠지고, 보낸(SENT) 메일은 옮길 수 없다(서버가 거절한다).
 * 그 밖은 folderId 가 내 메일함 목록에 있으면 그 메일함 보기. 표시 이름으로 맞추지 않는다(이름이 겹치거나 바뀌어도 틀리지 않게).
 * 별표 보기인데 행·메일함을 모르면(행 스냅샷 없음·메일함 목록 전·목록에 없는 id) null — 호출 측은 옮기기·보관·삭제를 모두 숨긴다
 * (보수적으로: 모르는 메일에 받은편지함으로 옮기기·삭제를 보이면 보낸 메일·같은 메일함으로 옮기기 같은 틀린 작업이 열린다).
 * 별표 보기가 아니면 보기를 그대로 돌려준다.
 */
export function mailRowMoveScope(
  view: Pick<MailView, 'kind' | 'folderId'>,
  folders: readonly MailServerFolder[] | undefined,
  row: MailRowFolder | null | undefined,
): Pick<MailView, 'kind' | 'folderId'> | null {
  if (view.kind !== 'flagged') return view
  if (row?.folderRole === 'INBOX') return { kind: 'all', folderId: null }
  if (row?.folderRole === 'SENT') return { kind: 'sent', folderId: null }
  const id = row?.folderId
  return id != null && folders?.some((f) => f.id === id) ? { kind: 'folder', folderId: id } : null
}

/**
 * WP-2982 열린 메일이 지금 보는 메일함 밖 메일인가 — 대화 묶음을 펼쳐 연 다른 메일함 메일(받은편지함 보기에서 연 보낸편지함 회신 등).
 * 이 메일에 지금 보기의 작업(보관·옮기기·삭제·분류)을 그대로 보이면 틀린 작업이 열리므로, 호출 측이 별표 보기처럼 메일 자신의 메일함으로 판정한다.
 * 받은편지함 계열 보기는 folderRole 이 INBOX 가 아닌 메일, 보낸편지함 보기는 SENT 가 아닌 메일, 내 메일함·보관·휴지통 보기는 folderId 가 다른 메일이 밖이다.
 * 행이 메일함 값을 모르면(대화 묶음 목록 행은 값을 채우지 않는다) 밖으로 단정하지 않는다 — 지금 메일함 메일과 같게 둔다.
 * 별표·임시보관함·예약·할 일 보기는 여기서 다루지 않는다(별표는 mailRowMoveScope 가 이미 메일마다 판정한다).
 */
export function mailRowOutsideView(view: Pick<MailView, 'kind' | 'folderId'>, row: MailRowFolder | null | undefined): boolean {
  if (!row) return false
  if (isInboxView(view.kind)) return row.folderRole != null && row.folderRole !== 'INBOX'
  if (view.kind === 'sent') return row.folderRole != null && row.folderRole !== 'SENT'
  // 받은편지함·보낸편지함은 서버 메일함 목록에 없어 folderId 가 비어 있을 수 있으므로 역할로도 밖을 안다.
  if (view.kind === 'folder') return row.folderRole === 'INBOX' || row.folderRole === 'SENT' || (row.folderId != null && row.folderId !== view.folderId)
  return false
}

/** WP-1742 대기 중인 옮기기의 목적지 메일함 값 — 행의 원래 메일함 필드(MailRowFolder)에 표시 이름까지. */
export interface MailRowFolderPatch {
  folderId: number | null
  folderRole: string
  folderName: string
}

/**
 * WP-1742 별표 보기에서 보관·옮기기를 누른 뒤 실행 취소 대기 중(약 5초)인 행에 얹을 목적지 메일함 값.
 * 행을 숨기지 않으므로 옛 메일함 값이 남으면 같은 행·읽기 창에 「보관」이 또 보이고 같은 이동이 대기열에 한 번 더 들어간다 —
 * 그래서 대기 중에는 목적지 메일함에 있는 것처럼 보이게 한다(배지·작업 판정 mailRowMoveScope 모두).
 * 이름은 메일함 목록 규칙과 같다 — 보관은 「보관」(serverFolderLabel), 받은편지함은 「받은편지함」, 내 메일함은 표시 이름.
 * 받은편지함은 서버 메일함 목록에 없어 id 를 모른다(null) — mailRowMoveScope 는 INBOX 를 역할로만 판정한다.
 * 삭제(목록에서 숨긴다)·되살리기(휴지통 보기)·모르는 메일함이면 null — 얹지 않는다.
 */
export function mailMoveRowPatch(
  target: MailMoveTarget,
  folders: readonly MailServerFolder[] | undefined,
): MailRowFolderPatch | null {
  if (target.kind === 'INBOX') return { folderId: null, folderRole: 'INBOX', folderName: INBOX_LABEL }
  const f =
    target.kind === 'ARCHIVE' ? folders?.find((x) => x.role === 'ARCHIVE')
    : target.kind === 'FOLDER' ? folders?.find((x) => x.id === target.folderId)
    : undefined
  return f ? { folderId: f.id, folderRole: f.role, folderName: serverFolderLabel(f) } : null
}

/** WP-1742 대기 중인 옮기기가 있으면 행의 메일함 값을 목적지로 바꾼 사본, 없으면 그 행 그대로(같은 객체 — 다시 그리기를 줄인다). */
export function withMovePatch<T extends { id: number }>(row: T, patches: ReadonlyMap<number, MailRowFolderPatch>): T {
  const p = patches.get(row.id)
  return p ? { ...row, ...p } : row
}

/**
 * 「옮기기」 메뉴 — 받은편지함 · 보관 · 내 메일함 트리(모두 펼침). 지금 보는 메일함은 뺀다:
 * 받은편지함 계열 보기에선 받은편지함, 보관 보기에선 보관, 내 메일함 보기에선 그 메일함(하위는 남긴다).
 * 보낸편지함·임시보관함은 옮길 수 없어 빈 목록. 메일함 목록을 아직 못 받았으면 받은편지함만.
 * 휴지통은 넣지 않는다(WP-1681) — 휴지통으로 보내는 것은 「삭제」가 맡는다(buildMailFolderTree 가 트리에서 뺀다).
 */
export function mailMoveTargets(
  view: Pick<MailView, 'kind' | 'folderId'>,
  folders: readonly MailServerFolder[] | undefined,
): MailMoveTargetOption[] {
  if (view.kind === 'sent' || view.kind === 'drafts' || view.kind === 'scheduled' || view.kind === 'todos') return []
  const out: MailMoveTargetOption[] = []
  if (!isInboxView(view.kind)) {
    out.push({ key: 'inbox', label: INBOX_LABEL, target: { kind: 'INBOX' }, depth: 0, selectable: true, section: 'base' })
  }
  const { archive, tree } = buildMailFolderTree(folders ?? [])
  if (archive && !viewingRole(view, folders, 'ARCHIVE')) {
    out.push({ key: 'archive', label: ARCHIVE_LABEL, target: { kind: 'ARCHIVE' }, depth: 0, selectable: true, section: 'base' })
  }
  for (const row of visibleFolderRows(tree, new Set())) {
    if (view.kind === 'folder' && row.folder.id === view.folderId) continue
    out.push({
      key: `folder-${row.folder.id}`,
      label: row.folder.displayName,
      target: { kind: 'FOLDER', folderId: row.folder.id },
      depth: row.depth,
      selectable: row.folder.selectable,
      section: 'user',
    })
  }
  return out
}

/**
 * 보기에서 보일 작업 — 보관(보관 메일함이 있고 보관 보기가 아닐 때)·옮기기(고를 곳이 있을 때)·삭제. 보낸편지함은 삭제만(WP-2625), 임시보관함은 없음.
 * 휴지통 보기(WP-1681)는 되살리기만 — 휴지통 메일을 다른 곳으로 옮기거나 다시 삭제하는 길은 두지 않고 원래 메일함으로 돌린다.
 */
export interface MailMoveAvailability {
  archive: boolean
  move: boolean
  trash: boolean
  restore: boolean
}

export function mailMoveAvailability(
  view: Pick<MailView, 'kind' | 'folderId'>,
  folders: readonly MailServerFolder[] | undefined,
): MailMoveAvailability {
  if (view.kind === 'drafts' || view.kind === 'scheduled' || view.kind === 'todos') return { archive: false, move: false, trash: false, restore: false }
  // WP-2625 보낸편지함 — 삭제(휴지통)만 있다. 보관·옮기기는 서버가 400 으로 막으므로 두지 않는다(휴지통에서 되살리면 보낸편지함으로 돌아간다).
  if (view.kind === 'sent') return { archive: false, move: false, trash: true, restore: false }
  if (viewingRole(view, folders, 'TRASH')) return { archive: false, move: false, trash: false, restore: true }
  const hasArchive = (folders ?? []).some((f) => f.role === 'ARCHIVE')
  return {
    archive: hasArchive && !viewingRole(view, folders, 'ARCHIVE'),
    move: mailMoveTargets(view, folders).some((t) => t.selectable),
    trash: true,
    restore: false,
  }
}

/** 실행 취소 토스트 문구 — 「보관했습니다」·「삭제했습니다」·「되살렸습니다」·「받은편지함으로 옮겼습니다」·「'이름' 메일함으로 옮겼습니다」. 여러 통이면 앞에 통 수. */
export function mailMoveToastMessage(
  target: MailMoveTarget,
  folders: readonly MailServerFolder[] | undefined,
  count = 1,
): string {
  const prefix = count > 1 ? `${count}통을 ` : ''
  switch (target.kind) {
    case 'ARCHIVE':
      return `${prefix}보관했습니다`
    case 'TRASH':
      return `${prefix}삭제했습니다`
    case 'RESTORE':
      // WP-1681 — 메일마다 돌아가는 곳(원래 메일함·받은편지함)이 달라 이름을 붙이지 않는다.
      return `${prefix}되살렸습니다`
    case 'INBOX':
      return `${prefix}받은편지함으로 옮겼습니다`
    case 'FOLDER': {
      const f = folders?.find((x) => x.id === target.folderId)
      if (f?.role === 'ARCHIVE') return `${prefix}보관했습니다`
      return f ? `${prefix}'${f.displayName}' 메일함으로 옮겼습니다` : `${prefix}메일함으로 옮겼습니다`
    }
  }
}

/** WP-962 한 메일에 대한 보관·옮기기·삭제(+ WP-1681 휴지통 보기의 되살리기) — 목록 행(hover·우클릭 메뉴)·상세가 같은 묶음을 받는다. */
export interface MailMoveActions {
  avail: MailMoveAvailability
  targets: readonly MailMoveTargetOption[]
  onArchive: () => void
  onTrash: () => void
  onMove: (target: MailMoveTarget) => void
  /** WP-1681 원래 메일함(모르면 받은편지함)으로 되살리기 — 휴지통 보기에서만 보인다(avail.restore). */
  onRestore: () => void
  /**
   * WP-1682 휴지통 메일 「완전히 삭제」 — 휴지통 보기(avail.restore)에서만 채운다. 상세 작업 줄·휴대폰 ⋯ 메뉴·목록 행 우클릭 메뉴(WP-1730)가
   * 쓰고, 목록 행 hover·길게 누르기 시트에는 두지 않는다. onRequest 는 확인 창을 연다(제목은 확인 창 본문에 쓴다).
   */
  permanentDelete?: { state: TrashButtonState; pending: boolean; onRequest: (subject: string | null) => void }
}

/**
 * 읽음 전환 항목의 글자 — 읽은 메일이면 「안 읽음으로 표시」, 아니면 「읽음으로 표시」.
 * 행 hover ✉ 단추·행 우클릭 메뉴·길게 누르기 시트가 같은 글자를 쓰게 한 곳에서 정한다.
 */
export function toggleReadLabel(seen: boolean): string {
  return seen ? '안 읽음으로 표시' : '읽음으로 표시'
}
