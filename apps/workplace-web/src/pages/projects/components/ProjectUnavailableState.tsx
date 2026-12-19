import { FolderX } from 'lucide-react';
import { useNavigate } from 'react-router-dom';

import { ResourceErrorState } from '@/components/layout/ResourceErrorState';
import { LoadErrorState, type RetryableQuery } from '@/components/LoadErrorState';
import { Button } from '@/components/ui/button';
import { isNotFoundOrForbiddenError } from '@/lib/api-error';
import { useFailureKindWithoutData } from '@/lib/queryFailure';

/** 프로젝트 조회 결과 — useQuery 결과 그대로 넘긴다. */
type ProjectQuery = RetryableQuery & { error: unknown; isError: boolean; data?: unknown; errorUpdateCount: number };

/**
 * 프로젝트를 불러올 수 없을 때의 전체 화면 — 실패 종류로 안내를 가른다(WP-3049).
 * - 404·403: 「존재하지 않거나 접근 권한이 없습니다」(프로젝트 목록·이슈 상세와 같은 문구, WP-480). 다시 시도는 없다.
 * - 그 밖(5xx·연결 끊김): 일시 장애일 수 있으므로 「불러오지 못했습니다」+ 다시 시도. 없음·권한 없음으로 단정하지 않는다.
 * 다시 부르는 동안에도 종류를 잇는다(useFailureKindWithoutData) — 안내가 번쩍 바뀌지 않게.
 */
export function ProjectUnavailableState({ query, projectKey }: { query: ProjectQuery; projectKey: string }) {
  const navigate = useNavigate();
  const notFoundOrForbidden = useFailureKindWithoutData(query, projectKey, isNotFoundOrForbiddenError);
  // 종류를 아직 모르면(실패한 적 없이 멈춘 조회 — 오프라인 등, 또는 이전 화면에서 실패한 캐시를 새로 띄운 화면이 다시 부르는 중) 어느 안내로도 단정하지 않고
  // 로딩을 보인다 — 권한 없는 프로젝트에서 「다시 시도」가 잠깐 떴다가 바뀌거나, 멈춘 조회에 소용없는 다시 시도를 내밀지 않게(WP-3049 리뷰).
  if (notFoundOrForbidden === undefined) return <p className="w-full p-6 text-muted-foreground">로딩 중…</p>;
  if (notFoundOrForbidden === true) {
    return (
      <ResourceErrorState
        icon={FolderX}
        title="프로젝트를 불러올 수 없습니다"
        titleAs="h1"
        description="요청한 프로젝트가 존재하지 않거나 접근 권한이 없습니다."
        actionLabel="프로젝트 목록으로"
        onAction={() => navigate('/projects')}
      />
    );
  }
  return (
    <LoadErrorState
      title="프로젝트를 불러오지 못했습니다"
      queries={[query]}
      testId="project-load-error"
      // 전체 화면이라 다른 제목이 없다 — 404·403 안내와 같이 h1 을 준다(WP-3049)
      titleAs="h1"
      action={
        <Button type="button" variant="outline" size="sm" onClick={() => navigate('/projects')}>
          프로젝트 목록으로
        </Button>
      }
    />
  );
}
