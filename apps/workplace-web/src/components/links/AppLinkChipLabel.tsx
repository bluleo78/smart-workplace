import { Lock } from 'lucide-react';

import { APP_LINK_KIND_ICON } from '@/components/links/appLinkKindIcon';
import { APP_LINK_KIND_LABEL, type AppLink } from '@/lib/appLinks';

interface AppLinkChipLabelProps {
  /** 아이콘을 정하는 종류 — 폴더 공유 링크는 부르는 쪽이 FOLDER 로 넘긴다. */
  kind: AppLink['kind'];
  issueKey?: string;
  title: string;
  /** 자물쇠 설명 — 없으면 자물쇠를 그리지 않는다. */
  lockTitle?: string;
}

/**
 * 앱 링크 칩의 표시 부분(WP-3173) — 「아이콘 · (이슈 키) 제목 · 자물쇠」 한 줄. 이동·선택·카드 조회는 쓰는 쪽이 맡는다.
 * 긴 제목만 줄임표로 줄고 아이콘·이슈 키·자물쇠는 늘 보인다. 잘린 제목은 title 속성으로, 아이콘이 뜻하는 종류는 화면 읽기용 글자로 알린다.
 */
export function AppLinkChipLabel({ kind, issueKey, title, lockTitle }: AppLinkChipLabelProps) {
  const Icon = APP_LINK_KIND_ICON[kind];
  const kindLabel = APP_LINK_KIND_LABEL[kind];
  return (
    <span
      title={[kindLabel, issueKey, title].filter(Boolean).join(' ')}
      className="relative inline-flex max-w-full items-center gap-1 rounded bg-muted px-1 align-bottom text-primary">
      <Icon aria-hidden className="size-3.5 shrink-0" />
      <span className="sr-only">{kindLabel}</span>
      {issueKey && <span className="shrink-0">{issueKey}</span>}
      <span className="min-w-0 truncate">{title}</span>
      {lockTitle && (
        // svg 의 title 속성은 툴팁이 뜨지 않아 감싼 span 에 단다.
        <span role="img" title={lockTitle} aria-label={lockTitle} className="shrink-0 text-muted-foreground">
          <Lock aria-hidden className="size-3" />
        </span>
      )}
    </span>
  );
}
