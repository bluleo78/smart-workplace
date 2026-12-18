// 메일 할 일 제안(WP-2392) 목록 조회 + 담기·할 일 아님 mutation.

import { type QueryClient, useMutation, useMutationState, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';

import {
  acceptMailTodo,
  completeMailTodo,
  confirmMailTodoDone,
  dismissMailTodo,
  keepMailTodoOpen,
  listMailTodos,
  reopenMailTodo,
  undoMailTodoComplete,
} from '../../api/mailTodos';
import { extractApiErrorCode, handleApiError, isConflictError, isNotFoundError } from '../../lib/api-error';
import { likelyDoneConfirmedToast, likelyDoneConfirmFailed } from '../../lib/mailTodo';
import type { MailTodoAcceptRequest, MailTodoLikelyDoneKind, MailTodoList, MailTodoListStatus } from '../../types/mailTodo';
import { issueKeys } from './useIssues';

/** 서버가 열린 이슈를 닫지 못했을 때(완료 확정·완료로 담기) 주는 409 errors.code. */
export const TODO_CONFIRM_NOT_ALLOWED_CODE = 'TODO_CONFIRM_NOT_ALLOWED';

/** 쿼리 키 — all 로 목록·배지를 한 번에 무효화한다. */
export const mailTodoKeys = {
  all: ['mailTodos'] as const,
  list: (s: MailTodoListStatus) => ['mailTodos', 'list', s] as const,
  dismiss: ['mailTodos', 'dismiss'] as const,
  accept: ['mailTodos', 'accept'] as const,
  undo: ['mailTodos', 'undo'] as const,
  confirm: ['mailTodos', 'confirm'] as const,
  keep: ['mailTodos', 'keep'] as const,
  complete: ['mailTodos', 'complete'] as const,
  reopen: ['mailTodos', 'reopen'] as const,
};

/**
 * 상태별 제안 목록. 새 메일 분석이 제안을 더하는 것은 SUGGESTED 뿐이라 그것만 안 읽은 수와 같은 주기(1분)로 다시 받는다.
 * enabled=false 면 받지 않는다(담은 목록은 그 탭을 볼 때만).
 */
export function useMailTodos(status: MailTodoListStatus, options?: { enabled?: boolean }) {
  return useQuery({
    queryKey: mailTodoKeys.list(status),
    queryFn: () => listMailTodos(status),
    refetchInterval: status === 'SUGGESTED' ? 60_000 : false,
    enabled: options?.enabled ?? true,
  });
}

/**
 * 진행 중(pending) mutation 의 제안 id 집합 — 훅 다섯 개가 같은 꼴이라 한 곳에 둔다. mutate() 에 넘긴 콜백은 마지막 호출에만 불려서(TanStack Query v5)
 * 여러 카드를 연달아 누르면 앞 카드의 진행 표시가 풀리지 않는다 — 진행 중 mutation 상태에서 바로 읽는다. 대화상자 밖(뮤테이션 캐시)에서 읽으므로 닫았다
 * 다시 연 폼도 진행 중으로 보인다(WP-2392 리뷰 후속).
 *
 * @param variablesToId mutate 변수에서 제안 id 를 뽑는다
 */
function usePendingIds(
  mutationKey: readonly unknown[],
  variablesToId: (variables: unknown) => number,
): ReadonlySet<number> {
  const ids = useMutationState({
    filters: { mutationKey, status: 'pending' },
    select: (m) => variablesToId(m.state.variables),
  });
  return new Set(ids);
}

/** 이미 처리됐거나(409) 없는(404) 제안에 대한 실패인가 — 그러면 화면의 목록이 낡은 것이다. */
export function isStaleMailTodoError(e: unknown): boolean {
  return isConflictError(e) || isNotFoundError(e);
}

/**
 * 담기 실패가 낡은 목록 때문인가 — 이미 처리됨(409)·없음(404) 이면 참. 단 409 라도 서버 코드가 TODO_CONFIRM_NOT_ALLOWED 면 아니다:
 * 「완료로 담기」에서 이슈를 닫지 못해 서버가 롤백한 것(완료 상태 없는 프로젝트·상태 경합)이라 제안은 그대로 대기 중이다(WP-2973).
 * 담기 창을 닫지 않고 사용자 입력을 지켜 다른 프로젝트·완료로 담기 끄기로 다시 시도하게 한다. 완료 확정 등 다른 호출부의 판정은 그대로 둔다.
 */
export function isStaleMailTodoAcceptError(e: unknown): boolean {
  return isStaleMailTodoError(e) && extractApiErrorCode(e) !== TODO_CONFIRM_NOT_ALLOWED_CODE;
}

/** 제안 담기 — 성공 토스트는 대화상자가 띄운다(여기서는 무효화·실패 토스트만). */
export function useAcceptMailTodo() {
  const qc = useQueryClient();
  return useMutation({
    mutationKey: mailTodoKeys.accept,
    mutationFn: ({ id, body }: { id: number; body: MailTodoAcceptRequest }) => acceptMailTodo(id, body),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: mailTodoKeys.all });
      // 담으면 이슈가 새로 생기므로 이슈 쪽 캐시도 낡는다(WP-2392).
      qc.invalidateQueries({ queryKey: issueKeys.all });
    },
    onError: (e) => {
      handleApiError(e, '할 일을 담지 못했습니다');
      if (isStaleMailTodoAcceptError(e)) qc.invalidateQueries({ queryKey: mailTodoKeys.all });
    },
  });
}

/** 자동 완료 되돌리기 — 이슈를 다시 열고 목록을 다시 받는다(이슈 캐시도 낡는다). 이미 바뀐 건(409)은 목록을 갱신한다. */
export function useUndoMailTodoComplete() {
  const qc = useQueryClient();
  return useMutation({
    mutationKey: mailTodoKeys.undo,
    mutationFn: (id: number) => undoMailTodoComplete(id),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: mailTodoKeys.all });
      qc.invalidateQueries({ queryKey: issueKeys.all });
      toast.success('이슈를 다시 열었습니다');
    },
    onError: (e) => {
      handleApiError(e, '되돌리지 못했습니다');
      if (isStaleMailTodoError(e)) qc.invalidateQueries({ queryKey: mailTodoKeys.all });
    },
  });
}

/** 되돌리기를 보내는 중인 제안 id 집합 — 카드별 연타 방지. */
export function useUndoingMailTodoIds(): ReadonlySet<number> {
  return usePendingIds(mailTodoKeys.undo, (v) => v as number);
}

/**
 * 「완료된 듯」 확정·「아직 남음」의 404 를 가린다(WP-2395 리뷰 후속). 404 는 두 가지다 — 감시 회차 앞 정리(clearStaleLikelyDone)가 이슈가 닫히는 등으로
 * 낡은 표시를 먼저 지운 경우(사용자 잘못이 아니니 조용히 넘긴다)와, 서버가 이슈 프로젝트 멤버가 아니게 된 사용자에게도 404 를 주는 경우(카드가 남은 채
 * 아무 반응이 없으면 안 된다). 그래서 목록을 다시 받아 그 항목이 아직 「완료된 듯」으로 남아 있는지 본다.
 *
 * @return 404 이고 표시가 사라졌으면 true(호출자는 토스트 없이 끝낸다), 404 가 아니거나 표시가 남아 있으면 false(오류 토스트를 보인다)
 */
async function likelyDoneGoneAfter404(qc: QueryClient, e: unknown, id: number): Promise<boolean> {
  if (!isNotFoundError(e)) return false;
  // 활성 목록을 모두 다시 받는다 — 받기에 실패하면 캐시가 그대로라 「남음」으로 보아 토스트를 보인다(조용히 삼키지 않는다)
  await qc.refetchQueries({ queryKey: mailTodoKeys.all, type: 'active' });
  const lists = qc.getQueriesData<MailTodoList>({ queryKey: ['mailTodos', 'list'] });
  const stillMarked = lists.some(([, data]) => data?.items.some((t) => t.id === id && t.likelyDoneKind != null));
  return !stillMarked;
}

/**
 * 「완료된 듯」 확정 — 이슈를 닫고 목록·이슈 캐시를 갱신한다(WP-2395). 판정 종류(kind)는 서버가 닫는 범주(취소된 듯 → 취소)에 맞춰 토스트 문구를
 * 고르는 데만 쓴다. 이미 바뀐 건(409)은 오류 토스트와 함께, 404 는 목록을 다시 받아 표시가 사라졌으면 조용히, 남아 있으면 오류 토스트를 보인다.
 */
export function useConfirmMailTodoDone() {
  const qc = useQueryClient();
  return useMutation({
    mutationKey: mailTodoKeys.confirm,
    mutationFn: ({ id }: { id: number; kind: MailTodoLikelyDoneKind }) => confirmMailTodoDone(id),
    onSuccess: ({ closed }, { kind }) => {
      qc.invalidateQueries({ queryKey: mailTodoKeys.all });
      qc.invalidateQueries({ queryKey: issueKeys.all });
      toast.success(likelyDoneConfirmedToast(kind, closed));
    },
    onError: async (e, { id, kind }) => {
      if (await likelyDoneGoneAfter404(qc, e, id)) return;
      handleApiError(e, likelyDoneConfirmFailed(kind));
      if (isStaleMailTodoError(e)) qc.invalidateQueries({ queryKey: mailTodoKeys.all });
    },
  });
}

/**
 * 「아직 남음」 — 판정을 걷고 담은 할 일로 돌려놓는다(WP-2395). 이슈는 바꾸지 않으므로 이슈 캐시는 두고 목록만 다시 받는다. 404 는 확정과 같이 목록을 다시 받아
 * 표시가 사라졌으면 조용히, 남아 있으면 오류 토스트를 보인다.
 */
export function useKeepMailTodoOpen() {
  const qc = useQueryClient();
  return useMutation({
    mutationKey: mailTodoKeys.keep,
    mutationFn: (id: number) => keepMailTodoOpen(id),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: mailTodoKeys.all });
      toast.success('담은 할 일로 돌려놓았습니다');
    },
    onError: async (e, id) => {
      if (await likelyDoneGoneAfter404(qc, e, id)) return;
      handleApiError(e, '되돌리지 못했습니다');
      if (isStaleMailTodoError(e)) qc.invalidateQueries({ queryKey: mailTodoKeys.all });
    },
  });
}

/** 확정을 보내는 중인 제안 id 집합 — 카드별 연타 방지. */
export function useConfirmingMailTodoIds(): ReadonlySet<number> {
  return usePendingIds(mailTodoKeys.confirm, (v) => (v as { id: number }).id);
}

/** 「아직 남음」을 보내는 중인 제안 id 집합. */
export function useKeepingMailTodoIds(): ReadonlySet<number> {
  return usePendingIds(mailTodoKeys.keep, (v) => v as number);
}

/** 「할 일 아님」 — 목록에서 빠지고 토스트로 알린다. */
export function useDismissMailTodo() {
  const qc = useQueryClient();
  return useMutation({
    mutationKey: mailTodoKeys.dismiss,
    mutationFn: (id: number) => dismissMailTodo(id),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: mailTodoKeys.all });
      toast.success('할 일 아님으로 옮겼습니다');
    },
    onError: (e) => {
      handleApiError(e, '할 일 아님으로 옮기지 못했습니다');
      if (isStaleMailTodoError(e)) qc.invalidateQueries({ queryKey: mailTodoKeys.all });
    },
  });
}

export function useAcceptingMailTodoIds(): ReadonlySet<number> {
  return usePendingIds(mailTodoKeys.accept, (v) => (v as { id: number }).id);
}

/**
 * 「할 일 아님」을 보내는 중인 제안 id 집합 — mutate() 에 넘긴 콜백은 마지막 호출에만 불려서(TanStack Query v5)
 * 여러 카드를 연달아 누르면 앞 카드의 진행 표시가 풀리지 않는다. 진행 중 mutation 상태에서 바로 읽는다.
 */
export function useDismissingMailTodoIds(): ReadonlySet<number> {
  return usePendingIds(mailTodoKeys.dismiss, (v) => v as number);
}

/** 되돌리기 성공 처리 — 목록을 다시 받고, 돌아간 곳(응답 status)에 맞춰 토스트를 띄운다. 서버가 이슈 상태를 건드리지 않으므로 이슈 캐시는 두고 목록만 받는다. */
function onReopenSuccess(qc: QueryClient, { status }: { status: string }) {
  qc.invalidateQueries({ queryKey: mailTodoKeys.all });
  toast.success(status === 'SUGGESTED' ? '제안으로 되돌렸습니다' : '담은 할 일로 옮겼습니다');
}

/** 되돌리기 실패 처리 — 오류 토스트를 띄우고, 이미 바뀐(409·404) 건이면 낡은 목록을 다시 받는다. */
function onReopenError(qc: QueryClient, e: unknown) {
  handleApiError(e, '되돌리지 못했습니다');
  if (isStaleMailTodoError(e)) qc.invalidateQueries({ queryKey: mailTodoKeys.all });
}

/**
 * 「이미 완료」 되돌리기(WP-2973) — 이슈 없이 완료로 옮겼던 제안은 제안으로, 이슈를 담은 제안은 담은 할 일로 돌아온다. 서버가 이슈 상태를 건드리지 않으므로
 * 이슈 캐시는 두고 목록만 다시 받는다. 토스트 문구는 돌아간 곳(응답 status)에 맞춘다.
 */
export function useReopenMailTodo() {
  const qc = useQueryClient();
  return useMutation({
    mutationKey: mailTodoKeys.reopen,
    mutationFn: (id: number) => reopenMailTodo(id),
    onSuccess: (data) => onReopenSuccess(qc, data),
    onError: (e) => onReopenError(qc, e),
  });
}

/**
 * 「이미 완료」 — 제안을 이슈 없이 완료로 옮긴다(WP-2973). 이슈가 생기지 않으므로 이슈 캐시는 두고 목록만 다시 받는다.
 * 성공 토스트에 「되돌리기」 action 을 달아 실수로 누른 것을 바로 되돌릴 수 있게 한다(action 은 reopen API 를 직접 불러 reopen 훅과 같은 성공·실패 처리를
 * 한다 — 훅 수준 콜백이라 화면이 바뀌어도 토스트가 나온다).
 */
export function useCompleteMailTodo() {
  const qc = useQueryClient();
  return useMutation({
    mutationKey: mailTodoKeys.complete,
    mutationFn: (id: number) => completeMailTodo(id),
    onSuccess: (_data, id) => {
      qc.invalidateQueries({ queryKey: mailTodoKeys.all });
      toast('완료로 옮겼습니다', {
        action: {
          label: '되돌리기',
          onClick: () =>
            reopenMailTodo(id).then(
              (data) => onReopenSuccess(qc, data),
              (e) => onReopenError(qc, e),
            ),
        },
      });
    },
    onError: (e) => {
      handleApiError(e, '완료로 옮기지 못했습니다');
      if (isStaleMailTodoError(e)) qc.invalidateQueries({ queryKey: mailTodoKeys.all });
    },
  });
}

/** 「이미 완료」를 보내는 중인 제안 id 집합 — 카드별 연타 방지. */
export function useCompletingMailTodoIds(): ReadonlySet<number> {
  return usePendingIds(mailTodoKeys.complete, (v) => v as number);
}

/** 「되돌리기」(reopen)를 보내는 중인 제안 id 집합 — 완료 탭 「직접 완료」 카드별 연타 방지(WP-2973). */
export function useReopeningMailTodoIds(): ReadonlySet<number> {
  return usePendingIds(mailTodoKeys.reopen, (v) => v as number);
}
