// AI 의 에이전트 그룹 꼬리표(WP-2917 멘션 목록에서 꺼내 WP-2918 담당자 목록과 공유).
// 같은 그룹끼리 모여 보이는 목록·검색 결과에서 그룹을 알아보게 한다. 놓이는 자리 정렬은 className 으로 넘긴다(예: ml-auto).

import { cn } from '@/lib/utils';

interface AgentGroupTagProps {
  /** 그룹 이름. */
  name: string;
  className?: string;
  'data-testid'?: string;
}

export function AgentGroupTag({ name, className, 'data-testid': testId }: AgentGroupTagProps) {
  return (
    <span
      data-testid={testId}
      className={cn(
        'max-w-[40%] shrink-0 truncate rounded border px-1.5 text-[11px] leading-4 text-muted-foreground',
        className,
      )}
    >
      {name}
    </span>
  );
}
