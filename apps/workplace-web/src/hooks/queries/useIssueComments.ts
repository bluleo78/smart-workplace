// 이슈 댓글 mutation 훅 — 성공 시 이슈 detail 쿼리를 무효화해 코멘트 목록 갱신.

import { useIsMutating, useMutation, useQueryClient } from '@tanstack/react-query';

import { issueCommentsApi } from '../../api/issueComments';
import type { CreateCommentRequest, IssueDetailResponse, UpdateCommentRequest } from '../../types/issue';
import { issueKeys } from './useIssues';

export function useCreateComment(projectKey: string, issueNumber: number, issueId: number) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (data: CreateCommentRequest) =>
      issueCommentsApi.create(issueId, data).then(r => r.data),
    onSuccess: () => { qc.invalidateQueries({ queryKey: issueKeys.detail(projectKey, issueNumber) }); },
  });
}

type UpdateCommentParams = { commentId: number; data: UpdateCommentRequest };

const UPDATE_COMMENT_KEY = ['issue-comment-update'];

export function useUpdateComment(projectKey: string, issueNumber: number, issueId: number) {
  const qc = useQueryClient();
  return useMutation({
    mutationKey: UPDATE_COMMENT_KEY,
    mutationFn: (params: UpdateCommentParams) =>
      issueCommentsApi.update(issueId, params.commentId, params.data).then(r => r.data),
    // 저장된 글을 상세 캐시에 넣은 뒤 끝낸다(WP-3472) — 다시 받기 전에 「수정」을 열어도 저장 전 글로 시작하지 않게.
    onSuccess: (saved) => {
      const queryKey = issueKeys.detail(projectKey, issueNumber);
      qc.setQueryData<IssueDetailResponse>(queryKey, (old) =>
        old
          ? {
              ...old,
              comments: old.comments.map((c) =>
                c.id === saved.id ? { ...c, body: saved.body, updatedAt: saved.updatedAt, mentions: saved.mentions ?? c.mentions } : c,
              ),
            }
          : old,
      );
      // 저장 전에 시작한 조회는 이 다시 받기가 갈아 끼워 옛 글로 덮지 않는다. 따로 멈추면 충돌 확인용 조회(useVersionedPatch)가 옛 값을 받는다.
      void qc.invalidateQueries({ queryKey });
    },
  });
}

/** 이 코멘트의 수정 저장이 아직 끝나지 않았는지 — 저장을 시작한 화면을 떠났다 돌아와도 안다(WP-3472). */
export function useIsCommentSaving(commentId: number): boolean {
  return (
    useIsMutating({
      mutationKey: UPDATE_COMMENT_KEY,
      predicate: (mutation) => (mutation.state.variables as UpdateCommentParams | undefined)?.commentId === commentId,
    }) > 0
  );
}

export function useDeleteComment(projectKey: string, issueNumber: number, issueId: number) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (commentId: number) => issueCommentsApi.remove(issueId, commentId),
    onSuccess: () => { qc.invalidateQueries({ queryKey: issueKeys.detail(projectKey, issueNumber) }); },
  });
}
