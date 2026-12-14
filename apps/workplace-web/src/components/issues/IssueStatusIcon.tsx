// 이슈 상태 아이콘 — 할일/진행/완료/취소를 모양으로, 상태 색으로 구분(팀·개인 공통).
// 아이콘 전용이라 접근성 위해 한글 라벨을 aria-label 로 노출(role=img). tooltip 이면 마우스를 올렸을 때 같은 라벨이 툴팁으로 보인다.
// 모양은 범주(status)로 정하고, 색은 상태 색(color, WP-809 — 범주 기본 색·없음이면 범주 시맨틱 색)으로 정한다.
// 읽어 주는 이름은 프로젝트 상태 이름(name, WP-808)이 있으면 그것을 쓴다.
import { Circle, CircleCheckBig, CircleDashed, CircleX, type LucideProps } from 'lucide-react';

import { statusLabel } from '@/lib/issueGrouping';
import { statusIconClass } from '@/lib/projectStatuses';
import { cn } from '@/lib/utils';
import type { IssueStatus } from '@/types/issue';

export function IssueStatusIcon({
  status,
  className,
  decorative,
  name,
  color,
  tooltip,
}: {
  status: IssueStatus;
  /** 프로젝트 상태 이름(응답 statusName) — 없으면 범주 라벨을 읽는다. */
  name?: string;
  /** 상태 색 토큰(ProjectStatus.color·응답 statusColor) — 없으면 범주 색. */
  color?: string | null;
  className?: string;
  // 인접 텍스트(필터 칩/드롭다운 옵션 라벨)와 중복 announce 방지 — true 면 aria-label 대신
  // aria-hidden 만 설정해 순수 장식으로 처리한다 (#657).
  decorative?: boolean;
  /**
   * 마우스를 올리면 「상태: …」 툴팁을 보인다(WP-2825 리뷰 후속 — 하위 줄처럼 상태를 글자 없이 아이콘으로만 보이는 곳).
   * svg 의 title 속성은 브라우저 툴팁이 뜨지 않아 감싸는 span 에 title 을 달고, 화면 낭독기가 두 번 읽지 않게
   * 이름(role=img·aria-label)도 span 이 가지며 아이콘은 장식으로 둔다.
   */
  tooltip?: boolean;
}) {
  const cls = cn('h-[18px] w-[18px] shrink-0', className, statusIconClass(status, color));
  const label = `상태: ${statusLabel(status, name)}`;
  if (tooltip && !decorative) {
    return (
      <span role="img" aria-label={label} title={label} className="inline-flex shrink-0">
        <StatusShape status={status} className={cls} aria-hidden />
      </span>
    );
  }
  const a11yProps = decorative
    ? { 'aria-hidden': true as const }
    : { role: 'img' as const, 'aria-label': label };
  return <StatusShape status={status} className={cls} {...a11yProps} />;
}

/** 범주별 모양 — 할일 빈 원·진행 점선 원·완료 체크·취소 X. 나머지 props(접근성 속성)는 그대로 svg 에 넘긴다. */
function StatusShape({ status, ...props }: { status: IssueStatus } & LucideProps) {
  switch (status) {
    case 'DONE':
      return <CircleCheckBig {...props} />;
    case 'IN_PROGRESS':
      return <CircleDashed {...props} />;
    case 'CANCELED':
      return <CircleX {...props} />;
    default:
      return <Circle {...props} />;
  }
}
