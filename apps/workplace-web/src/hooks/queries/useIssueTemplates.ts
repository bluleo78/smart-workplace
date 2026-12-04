// 이슈 템플릿(WP-2310) 쿼리/뮤테이션 훅 — 목록 + CRUD·순서(추가는 구성원, 고치기·삭제는 OWNER·ADMIN 또는 만든 사람, 순서는 OWNER 전용 — WP-2355).

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';

import {
  createIssueTemplate,
  deleteIssueTemplate,
  listIssueTemplates,
  reorderIssueTemplates,
  updateIssueTemplate,
} from '../../api/issueTemplates';
import { handleApiError } from '../../lib/api-error';
import type { IssueTemplateMutationBody } from '../../types/issueTemplate';

// 프로젝트의 템플릿 전체(유형 순서·유형 안 순서).
// opts.enabled — 접수 전용(비멤버)·개인 프로젝트처럼 템플릿을 쓸 일이 없는 새 이슈 창이 조회를 끌 때(WP-2311).
export function useIssueTemplates(projectKey: string, opts?: { enabled?: boolean }) {
  return useQuery({
    queryKey: ['issueTemplates', projectKey],
    queryFn: () => listIssueTemplates(projectKey),
    enabled: !!projectKey && (opts?.enabled ?? true),
  });
}

// 템플릿이 바뀌면 목록과, 유형 삭제 확인에 쓰는 유형 목록(templateCount)을 함께 다시 받는다.
function useInvalidate(projectKey: string) {
  const qc = useQueryClient();
  return () => {
    qc.invalidateQueries({ queryKey: ['issueTemplates', projectKey] });
    qc.invalidateQueries({ queryKey: ['issueTypes', projectKey] });
  };
}

// 구성원 이상 — 추가. 실패 문구(이름 중복 409 등)는 편집 창이 안에 보인다 — 토스트까지 띄우지 않는다.
export function useCreateIssueTemplate(projectKey: string) {
  const invalidate = useInvalidate(projectKey);
  return useMutation({
    mutationFn: (body: IssueTemplateMutationBody) => createIssueTemplate(projectKey, body),
    onSuccess: () => {
      invalidate();
      toast.success('템플릿을 추가했습니다');
    },
  });
}

// OWNER·ADMIN 또는 만든 구성원 — 고치기. 실패 문구는 창 안에 보인다.
export function useUpdateIssueTemplate(projectKey: string) {
  const invalidate = useInvalidate(projectKey);
  return useMutation({
    mutationFn: (v: { id: number; body: IssueTemplateMutationBody }) =>
      updateIssueTemplate(projectKey, v.id, v.body),
    onSuccess: () => {
      invalidate();
      toast.success('템플릿을 고쳤습니다');
    },
  });
}

// OWNER·ADMIN 또는 만든 구성원 — 삭제.
export function useDeleteIssueTemplate(projectKey: string) {
  const invalidate = useInvalidate(projectKey);
  return useMutation({
    mutationFn: (id: number) => deleteIssueTemplate(projectKey, id),
    onSuccess: () => {
      invalidate();
      toast.success('템플릿을 삭제했습니다');
    },
    onError: (e) => handleApiError(e, '템플릿 삭제에 실패했습니다'),
  });
}

// OWNER — 한 유형 안의 순서 저장.
export function useReorderIssueTemplates(projectKey: string) {
  const invalidate = useInvalidate(projectKey);
  return useMutation({
    mutationFn: (v: { typeId: number; ids: number[] }) =>
      reorderIssueTemplates(projectKey, v.typeId, v.ids),
    onSuccess: invalidate,
    onError: (e) => handleApiError(e, '순서를 바꾸지 못했습니다'),
  });
}
