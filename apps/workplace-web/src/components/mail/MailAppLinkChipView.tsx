// 메일 앱 링크 칩 노드뷰(WP-3173) — 보는 사람 권한으로 받은 카드로 제목을 그린다. 제목은 이 화면에만 있고 문서·HTML·text 에는 주소만 있다.
import { NodeViewWrapper, type ReactNodeViewProps } from '@tiptap/react';

import { type AppLinkCard, isAppLinkDenied } from '@/api/appLinks';
import { AppLinkChipLabel } from '@/components/links/AppLinkChipLabel';
import { useAppLinkCard, useMailAppHosts } from '@/hooks/queries/useAppLinks';
import { APP_LINK_KIND_LABEL, type AppLink, parseAppLink } from '@/lib/appLinks';
import { cn } from '@/lib/utils';

/** 화면에 보일 종류 — 폴더를 공유한 링크(SHARE)는 아이콘·이름 모두 폴더로 본다. */
function shownKind(link: AppLink, card: AppLinkCard): AppLink['kind'] {
  return link.kind === 'SHARE' && card.shareTarget === 'FOLDER' ? 'FOLDER' : link.kind;
}

/** 제목을 보일 수 없을 때(받는 중·볼 수 없음·조회 실패) — 주소 글자 그대로. */
function AddressText({ href, selected }: { href: string; selected: boolean }) {
  return (
    <NodeViewWrapper as="span" className={cn('rounded break-all text-primary', selected && 'ring-2 ring-ring')}>
      {href}
    </NodeViewWrapper>
  );
}

/** 앱 링크 하나 — 카드를 받으면 칩, 아니면 주소 글자. */
function LinkChip({ link, href, selected }: { link: AppLink; href: string; selected: boolean }) {
  const { data: card, error } = useAppLinkCard(link);
  // 전에 받은 카드가 있어도 이제 볼 수 없는 대상이면 제목을 거둔다. 일시 오류면 받은 카드를 그대로 쓴다.
  if (!card || isAppLinkDenied(error)) return <AddressText href={href} selected={selected} />;
  const kind = shownKind(link, card);
  // 누구나 열 수 있는 공유 링크만 받는 사람에게 이름이 보인다 — 그 밖은 서버가 「<종류> 열기」로 바꿔 보낸다(MailAppLinkRenderer).
  const locked = link.kind !== 'SHARE' || !card.publicShare;
  return (
    <NodeViewWrapper
      as="span"
      data-testid="mail-app-link-chip"
      className={cn('inline-flex max-w-full rounded align-bottom', selected && 'ring-2 ring-ring')}
    >
      <AppLinkChipLabel
        kind={kind}
        issueKey={card.issueKey}
        title={card.title}
        lockTitle={locked ? `받는 사람에게는 「${APP_LINK_KIND_LABEL[kind]} 열기」로만 보냅니다` : undefined}
      />
    </NodeViewWrapper>
  );
}

/** 칩 노드뷰 — 쓰는 중인 글이므로 눌러도 이동하지 않고 노드가 골라진다(Backspace 로 지운다). */
export function MailAppLinkChipView({ node, selected }: ReactNodeViewProps) {
  const href = String(node.attrs.href ?? '');
  const link = parseAppLink(href, useMailAppHosts());
  return link ? <LinkChip link={link} href={href} selected={selected} /> : <AddressText href={href} selected={selected} />;
}
