// WP-2636 개인 보드 위 「AI 위임 작업」 띠 — 보드 컬럼에서 빠진(aiDelegation=exclude) 위임 작업을 상자 쿼리(only)로 받아 한 줄 카드 띠로 보인다.
// 데스크톱은 가로 스크롤 카드 띠(variant strip), 모바일은 접힌 한 줄 머리(펼치면 행)다. 0건이면 아무것도 그리지 않아 보드가 그대로다.
// 카드 클릭은 보드 카드와 같은 cardTo(?task=N&view=board)로 상세 모달을 연다.
import { LoadErrorState } from '@/components/LoadErrorState';
import { useIssueSearch } from '@/hooks/queries/useIssueSearch';
import { useIsMobile } from '@/hooks/useIsMobile';
import { failedWithoutData } from '@/lib/queryFailure';
import type { IssueFilters, IssueResponse } from '@/types/issue';

import { AI_BOX_OPEN_KEY, AiDelegationBox } from './AiDelegationBox';

export function PersonalBoardAiBox({
  projectKey,
  filters,
  cardTo,
}: {
  projectKey: string;
  filters: IssueFilters;
  cardTo: (issue: IssueResponse) => string;
}) {
  const isMobile = useIsMobile();
  // 보드 쿼리와 같은 filters 에 only 를 얹는다 — 두 쿼리의 합이 전체라 건수가 어긋나지 않는다.
  const q = useIssueSearch(projectKey, { ...filters, aiDelegation: 'only' }, 100);
  const items = q.data?.pages.flatMap((p) => p.items ?? []).filter((x) => x != null) ?? [];
  // 불러오는 동안(isPending)은 아무것도 그리지 않는다 — items 가 비어 AiDelegationBox 가 null 을 돌려주므로 자리를 예약하지 않고, 도착하면 보드가 한 번 밀린다(의도).
  if (failedWithoutData(q))
    return (
      <LoadErrorState
        variant="inline"
        title="AI 위임 작업을 불러오지 못했습니다"
        queries={[q]}
        className="rounded-lg border"
        testId="ai-box-error"
      />
    );
  return (
    <AiDelegationBox
      // storageKey 를 key 로 — 브레이크포인트를 넘나들면 새로 마운트해 새 키의 저장값을 다시 읽는다(usePersistentToggle 은 첫 값만 읽어, 옛 키 상태가 새 키에 써지는 것을 막는다).
      key={isMobile ? `${AI_BOX_OPEN_KEY}.mobileBoard` : AI_BOX_OPEN_KEY}
      projectKey={projectKey}
      items={items}
      hasMore={q.hasNextPage}
      cardTo={cardTo}
      // 모바일은 접힌 한 줄로 시작하고 펼쳐도 높이 상한을 둔다(보드 탭·컬럼이 밀려나지 않게). 데스크톱은 가로 스크롤 띠.
      variant={isMobile ? 'list' : 'strip'}
      defaultOpen={!isMobile}
      // 모바일 보드 띠만 따로 기억한다 — 체크리스트·데스크톱 보드가 공유하는 키에 '1' 이 있어도 모바일 보드는 접혀 시작한다.
      storageKey={isMobile ? `${AI_BOX_OPEN_KEY}.mobileBoard` : AI_BOX_OPEN_KEY}
      bodyClassName={isMobile ? 'max-h-48 overflow-y-auto' : undefined}
    />
  );
}
