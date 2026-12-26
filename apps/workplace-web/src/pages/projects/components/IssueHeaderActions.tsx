// 이슈 상세 데스크톱 머리 줄 오른쪽 작업(WP-3649) — 본문이 좁으면 채팅과 ⋯ 만 밖에 두고 링크 복사·구독·삭제를 ⋯ 로 모은다.
// 왜: 도움말·AI 패널이 열리면 단추 줄이 ← 와 이슈 키 자리를 밀어내 눌리지 않았다. 모바일 배치는 IssueBreadcrumbHeader 가 따로 그린다.
import { BookmarkPlus, Eye, EyeOff, Link2, MoreHorizontal, Trash2 } from 'lucide-react'
import { Fragment, type ReactNode } from 'react'

import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuShortcut, DropdownMenuTrigger } from '@/components/overlay/dropdown-menu'
import { CopyLinkButton } from '@/components/share/CopyLinkButton'
import { LinkMenuItems } from '@/components/share/LinkMenuItems'
import { copyShareLink } from '@/components/share/shareActions'
import { Button } from '@/components/ui/button'
import { shareShortcutLabels, type ShareTarget } from '@/lib/shareTarget'

export function IssueHeaderActions({
  narrow,
  shareTarget,
  chatButton,
  inlineActions,
  watch,
  onSaveTemplate,
  onDelete,
  deletePending,
}: {
  /** 본문이 좁은가 — 좁으면 채팅·⋯ 만 밖에 둔다. */
  narrow: boolean
  shareTarget: ShareTarget | null
  chatButton: ReactNode
  /** 넓을 때 밖에 두는 구독·삭제 단추. */
  inlineActions: ReactNode
  watch: { label: string; watching: boolean; pending: boolean; onToggle: () => void }
  /** 없으면(권한·유형 없음) 항목을 두지 않는다. */
  onSaveTemplate?: () => void
  onDelete?: () => void
  /** 삭제 요청 중. */
  deletePending: boolean
}) {
  const hasLinkOrTemplate = shareTarget != null || onSaveTemplate != null
  const WatchIcon = watch.watching ? Eye : EyeOff

  // 넓고 공유 대상이 없으면 담을 것이 링크 항목뿐이라 ⋯ 를 두지 않는다.
  const menu = (narrow || shareTarget) && (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size={narrow ? 'icon-sm' : 'icon'} aria-label="이슈 메뉴" data-testid="issue-link-menu">
          <MoreHorizontal />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {narrow && shareTarget && (
          <DropdownMenuItem data-testid="menu-copy-link" onSelect={() => void copyShareLink(shareTarget)}>
            <Link2 aria-hidden="true" /> 링크 복사
            <DropdownMenuShortcut>{shareShortcutLabels().link}</DropdownMenuShortcut>
          </DropdownMenuItem>
        )}
        {shareTarget && <LinkMenuItems target={shareTarget} />}
        {onSaveTemplate && (
          <DropdownMenuItem
            data-testid="menu-save-as-template"
            // 메뉴가 닫히며 초점을 돌려주는 동안 창이 열리면 초점이 충돌한다 — 다음 틱에 연다(LinkMenuItems 와 같은 이유).
            onSelect={() => setTimeout(onSaveTemplate, 0)}
          >
            <BookmarkPlus />
            템플릿으로 저장
          </DropdownMenuItem>
        )}
        {narrow && (
          <>
            {hasLinkOrTemplate && <DropdownMenuSeparator />}
            <DropdownMenuItem
              data-testid="menu-watch"
              disabled={watch.pending}
              onSelect={watch.onToggle}
            >
              <WatchIcon aria-hidden="true" /> {watch.label}
            </DropdownMenuItem>
            {onDelete && (
              <DropdownMenuItem
                variant="destructive"
                data-testid="menu-delete"
                disabled={deletePending}
                onSelect={() => setTimeout(onDelete, 0)}
              >
                <Trash2 aria-hidden="true" /> 삭제
              </DropdownMenuItem>
            )}
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  )

  // key 로 ⋯·채팅의 자리를 고정한다 — 좁음이 바뀌어도 다시 마운트되지 않아 열린 메뉴와 채팅의 안 읽음 수가 남는다.
  const more = <Fragment key="menu">{menu}</Fragment>
  const chat = <Fragment key="chat">{chatButton}</Fragment>
  if (narrow) return [chat, more]
  return [
    <Fragment key="copy">{shareTarget && <CopyLinkButton target={shareTarget} />}</Fragment>,
    more,
    chat,
    <Fragment key="inline">{inlineActions}</Fragment>,
  ]
}
