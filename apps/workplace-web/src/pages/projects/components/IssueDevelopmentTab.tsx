// 이슈 상세 「개발」 탭 목록(WP-2341) — 이슈 키가 든 GitLab 머지 리퀘스트·브랜치·커밋을 섹션별로 보인다.
//
// 데스크톱·모바일을 한 컴포넌트가 클래스로 함께 맡는다: 줄 컨테이너가 min-w-0 + flex-wrap 이라 폭이 좁아지면 2줄째가 스스로 접히고,
// 긴 제목·브랜치 이름은 break-words/break-all 로 줄을 바꿔 가로 넘침이 없다 — 화면 폭 분기(훅·조건부 렌더)가 필요 없다.
// 항목 전체가 하나의 외부 링크(새 창)이고, 주소가 http/https 가 아니면 링크 없이 글자만 보인다.

import { type ReactNode, useId } from 'react';

import { Badge } from '@/components/ui/badge';

import type { ActivityOrder } from '../../../lib/activityOrder';
import { formatDateTimeMinute } from '../../../lib/formatters';
import type { DevBranch, DevCommit, DevMergeRequest, IssueDevelopment } from '../../../types/issueDevelopment';
import {
  developmentCount,
  mrStateBadgeVariant,
  mrStateLabel,
  orderByTime,
  pipelineBadgeVariant,
  pipelineLabel,
  safeExternalUrl,
  shortSha,
} from './issueDevelopmentLabels';

/** 항목 한 줄(li) 안쪽 래퍼 — 안전한 주소가 있으면 새 창 링크, 없으면 div. 링크 이름에 제목이 그대로 들어간다. */
function ItemBox({ url, children }: { url: string | null; children: ReactNode }) {
  const href = safeExternalUrl(url);
  const cls = 'block min-w-0 space-y-1 rounded-md px-2 py-1.5';
  if (href) {
    return (
      <a href={href} target="_blank" rel="noopener noreferrer" className={`${cls} hover:bg-muted focus-visible:ring-ring outline-none focus-visible:ring-2`}>
        {children}
      </a>
    );
  }
  return <div className={cls}>{children}</div>;
}

/** 시각 칸 — 시각이 없거나(null) 파싱할 수 없어 '-' 로 나오는 값이면 칸 자체를 그리지 않는다. */
function Time({ value }: { value: string | null }) {
  const text = formatDateTimeMinute(value);
  if (text === '-') return null;
  return <span className="text-muted-foreground">{text}</span>;
}

/** 항목 아래 메타 줄(해시·작성자·시각 등) 공통 클래스 — 좁은 폭에서 스스로 접힌다. */
const META_ROW = 'flex min-w-0 flex-wrap gap-x-2 gap-y-1';

/**
 * 섹션 틀 — 제목(이름 + 건수)과 항목 목록. 항목이 없으면 그리지 않는다.
 * 접근 이름은 section 의 aria-label 하나만 직접 붙이고, ul 은 제목 글자(건수 제외)를 aria-labelledby 로 가리켜 목록 이름도 같게 둔다.
 */
function Section<T>({ label, testId, items, render }: { label: string; testId: string; items: T[]; render: (item: T) => ReactNode }) {
  const labelId = useId();
  if (items.length === 0) return null;
  return (
    <section aria-label={label} className="space-y-1">
      <h3 className="text-muted-foreground text-sm font-medium">
        <span id={labelId}>{label}</span> {items.length}
      </h3>
      <ul aria-labelledby={labelId} data-testid={testId} className="space-y-1 text-sm">
        {items.map(render)}
      </ul>
    </section>
  );
}

function MergeRequestItem({ mr }: { mr: DevMergeRequest }) {
  const variant = pipelineBadgeVariant(mr.pipelineStatus);
  const pipeline = pipelineLabel(mr.pipelineStatus);
  return (
    <li>
      <ItemBox url={mr.url}>
        <div data-testid="issue-development-mr-title-row" className="flex min-w-0 items-start gap-2">
          <Badge variant={mrStateBadgeVariant(mr.state)} className="shrink-0">
            {mrStateLabel(mr.state)}
          </Badge>
          <span className="text-muted-foreground shrink-0">!{mr.iid}</span>
          <span data-testid="issue-development-mr-title" className="min-w-0 break-words">{mr.title}</span>
        </div>
        <div data-testid="issue-development-mr-meta-row" className={META_ROW}>
          <span data-testid="issue-development-mr-branches" className="text-muted-foreground min-w-0 break-all font-mono">
            {mr.targetBranch} ← {mr.sourceBranch}
          </span>
          {variant ? <Badge variant={variant}>{pipeline}</Badge> : <span className="text-muted-foreground">{pipeline}</span>}
          <Time value={mr.updatedAt} />
        </div>
      </ItemBox>
    </li>
  );
}

function BranchItem({ branch }: { branch: DevBranch }) {
  return (
    <li>
      <ItemBox url={branch.url}>
        <div className={META_ROW}>
          <span className="min-w-0 break-all font-mono">{branch.name}</span>
          <Time value={branch.committedAt} />
        </div>
      </ItemBox>
    </li>
  );
}

function CommitItem({ commit }: { commit: DevCommit }) {
  return (
    <li>
      <ItemBox url={commit.url}>
        <div className="min-w-0 break-words">{commit.title}</div>
        <div className={META_ROW}>
          <span className="text-muted-foreground font-mono">{shortSha(commit.sha)}</span>
          {commit.author && <span className="text-muted-foreground min-w-0 break-words">{commit.author}</span>}
          <Time value={commit.committedAt} />
        </div>
      </ItemBox>
    </li>
  );
}

/**
 * 「개발」 탭 본문 — MR → 브랜치 → 커밋 순, 항목이 있는 섹션만. 셋 다 비면 빈 상태 한 줄.
 * 각 목록은 고른 활동 순서(order)로 시각 정렬한다(시각이 없는 항목은 맨 뒤).
 */
export function IssueDevelopmentTab({ data, order }: { data: IssueDevelopment; order: ActivityOrder }) {
  if (developmentCount(data) === 0) {
    return (
      <p data-testid="issue-development-empty" className="text-muted-foreground text-sm">
        연결된 브랜치·커밋·MR 없음
      </p>
    );
  }
  const mrs = orderByTime(data.mergeRequests, (m) => m.updatedAt, order);
  const branches = orderByTime(data.branches, (b) => b.committedAt, order);
  const commits = orderByTime(data.commits, (c) => c.committedAt, order);
  return (
    <div className="space-y-4">
      <Section label="머지 리퀘스트" testId="issue-development-mrs" items={mrs} render={(m) => <MergeRequestItem key={m.iid} mr={m} />} />
      <Section label="브랜치" testId="issue-development-branches" items={branches} render={(b) => <BranchItem key={b.name} branch={b} />} />
      <Section label="커밋" testId="issue-development-commits" items={commits} render={(c) => <CommitItem key={c.sha} commit={c} />} />
    </div>
  );
}
