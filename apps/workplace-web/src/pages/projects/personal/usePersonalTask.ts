// 개인 작업 단건 상태(WP-221) — 데스크톱 넓은 모달(PersonalTaskDetail)과 모바일 전체 화면(PersonalTaskMobile)이 공유한다.
// 조회·수정 mutation·원격 삭제(404) 판정·AI 화면 컨텍스트 등록을 한 곳에 둬 두 화면이 어긋나지 않게 한다.
import { useMemo } from 'react';

import { useRegisterAiScreenContext } from '@/components/ai/screen-context/useAiScreenContext';
import { useRegisterShareTarget } from '@/components/share/useRegisterShareTarget';
import { useIssue, useUpdateIssue } from '@/hooks/queries/useIssue';
import { buildIssueDetailContext } from '@/lib/aiScreenContext/builders/issue';
import { isNotFoundError } from '@/lib/api-error';
import { issueShareTarget, type ShareTarget } from '@/lib/shareTarget';

/** options.quietConflict — 409 토스트를 끈다(useVersionedPatch 가 충돌을 안내하는 화면용, WP-2095). */
export function usePersonalTask(projectKey: string, number: number, options?: { quietConflict?: boolean }) {
  const q = useIssue(projectKey, number);
  const update = useUpdateIssue(projectKey, number, options);
  // 원격 삭제 후 재조회 404 — stale q.data 가 남아도 필드/제목을 숨기고 not-found 만 보여준다.
  const gone = isNotFoundError(q.error);
  const data = gone ? undefined : q.data;
  // WP-54: 열린 개인 태스크를 AI 화면 컨텍스트 대상(focus)으로 등록 — 범위는 '개인 프로젝트'로 덮어쓴다.
  // 화면이 닫혀 언마운트되거나 이슈가 없으면(로딩·404) 해제된다.
  const screenContext = useMemo(
    () =>
      data
        ? { ...buildIssueDetailContext({ projectKey, issue: data.summary }), scope: { label: '개인 프로젝트', refs: { projectKey } } }
        : null,
    [data, projectKey],
  );
  useRegisterAiScreenContext(screenContext);
  // WP-2637 지금 보는 대상 — 🔗·⬆︎·⇧⌘,·⌘. 가 이 개인 작업의 링크·키를 쓴다(팀 이슈는 IssueDetailPage 가 등록).
  // 링크는 팀 이슈와 같은 /projects/<KEY>/issues/<n> 주소다(개인 프로젝트면 열 때 패널로 옮겨 간다).
  // 로딩·404(원격 삭제)로 data 가 없거나, 다시 불러오기가 실패해(500·네트워크) 옛 data 만 남았으면 null 이라 등록이 해제된다.
  // 언마운트(패널 닫힘)에도 해제된다. 제목(문자열)만 의존해 재조회·version 변경에는 같은 대상을 유지한다(다시 등록하지 않게).
  const title = q.isError ? undefined : data?.summary.title;
  const shareTarget = useMemo<ShareTarget | null>(
    () => (title != null ? issueShareTarget(projectKey, number, title) : null),
    [title, number, projectKey],
  );
  // 데스크톱 넓은 모달·모바일 전체 화면 모두 목록 페이지 위에 뜨는 대화상자 — 'overlay' 층으로 올려
  // 아래 목록의 줄 선택(selection)·페이지 등록에 단축키 대상을 뺏기지 않게 한다(lib/shareTarget 규칙).
  useRegisterShareTarget(shareTarget, 'overlay');
  return { q, update, data, shareTarget };
}
