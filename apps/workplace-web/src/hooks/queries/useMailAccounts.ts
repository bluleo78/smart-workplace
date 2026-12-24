// 메일 계정 목록 조회 + 생성/수정/삭제/연결 테스트 mutation. queryKey 는 ['mail-accounts'] 단일.

import { type QueryClient, queryOptions, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';

import {
  createMailAccount,
  deleteMailAccount,
  getM365MailStatus,
  listMailAccounts,
  setMailAiEnabled,
  setMailNotifyMode,
  testMailConnection,
  testMailConnectionForAccount,
  updateMailAccount,
} from '../../api/mailAccounts';
import { handleApiError } from '../../lib/api-error';
import type { MailAccountRequest, MailAccountResponse, MailNotifyMode } from '../../types/mailAccount';

export const mailAccountKeys = {
  all: ['mail-accounts'] as const,
};

/**
 * 메일 계정 목록 쿼리 정의 — 화면 훅(useMailAccounts)과 첫 진입 미리 받기(startInitialMailPrefetch)가 같은 키·조회 함수를 쓰도록 한 곳에 둔다.
 * 미리 받기가 같은 키를 채워야 화면이 마운트할 때 두 번째 요청 없이 캐시를 바로 쓴다.
 */
export function mailAccountsQuery() {
  return queryOptions({
    queryKey: mailAccountKeys.all,
    queryFn: listMailAccounts,
  });
}

export function useMailAccounts(options?: { enabled?: boolean }) {
  return useQuery({
    ...mailAccountsQuery(),
    enabled: options?.enabled ?? true,
  });
}

/**
 * 메일 계정 추가 시 Outlook(Microsoft 365)을 기본으로 고를지(WP-879). 워크스페이스 설정이라 거의 바뀌지 않는다.
 * 실패하면 기본값(IMAP)을 그대로 쓰면 되므로 재시도하지 않는다.
 */
export function useM365MailStatus() {
  return useQuery({
    // 계정 목록 키(['mail-accounts']) 밖에 둔다 — 계정 추가·수정 무효화 때마다 다시 조회할 필요가 없다.
    queryKey: ['mail-m365-status'],
    queryFn: getM365MailStatus,
    staleTime: 5 * 60_000,
    retry: false,
  });
}

export function useCreateMailAccount() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: MailAccountRequest) => createMailAccount(body),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: mailAccountKeys.all });
      toast.success('메일 계정을 추가했습니다');
    },
    onError: (e) => handleApiError(e, '메일 계정 추가에 실패했습니다'),
  });
}

export function useUpdateMailAccount() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, body }: { id: number; body: MailAccountRequest }) =>
      updateMailAccount(id, body),
    onSuccess: (saved) => {
      // 저장된 값을 목록에 바로 넣는다 — 다시 받는 동안 연 수정 창이 저장 전 값으로 또 저장하지 않게(WP-3386).
      // 합쳐 넣는다 — 분류 켜짐(classificationActive)은 목록 응답에만 있어, 통째로 바꾸면 분류가 켜진 것으로 보인다.
      qc.setQueryData<MailAccountResponse[]>(mailAccountKeys.all, (old) =>
        old?.map((a) => (a.id === saved.id ? { ...a, ...saved } : a)),
      );
      qc.invalidateQueries({ queryKey: mailAccountKeys.all });
      toast.success('메일 계정을 수정했습니다');
    },
    onError: (e) => handleApiError(e, '메일 계정 수정에 실패했습니다'),
  });
}

export function useDeleteMailAccount() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: number) => deleteMailAccount(id),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: mailAccountKeys.all });
      toast.success('메일 계정을 삭제했습니다');
    },
    onError: (e) => handleApiError(e, '메일 계정 삭제에 실패했습니다'),
  });
}

// 연결 테스트는 캐시 무효화 없이 결과만 반환(폼 인라인 표시).
export function useTestMailConnection() {
  return useMutation({
    mutationFn: (body: MailAccountRequest) => testMailConnection(body),
    onError: (e) => handleApiError(e, '연결 테스트에 실패했습니다'),
  });
}

/** 모든 활성 메일 계정의 개인 비서 사용 여부를 일괄 변경한다(전역 토글). */
export function useSetMailAiEnabled() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (aiEnabled: boolean) => setMailAiEnabled(aiEnabled),
    onSuccess: (_data, aiEnabled) => {
      qc.invalidateQueries({ queryKey: mailAccountKeys.all });
      toast.success(aiEnabled ? '개인 비서를 켰습니다' : '개인 비서를 껐습니다');
    },
    onError: (e) => handleApiError(e, '개인 비서 설정에 실패했습니다'),
  });
}

// 기존 계정 연결 테스트(수정 폼) — 비밀번호 미입력 시 저장된 비밀번호로 폴백(#448).
export function useTestMailConnectionForAccount() {
  return useMutation({
    mutationFn: ({ id, body }: { id: number; body: MailAccountRequest }) =>
      testMailConnectionForAccount(id, body),
    onError: (e) => handleApiError(e, '연결 테스트에 실패했습니다'),
  });
}

/** 알림 범위 저장 뮤테이션 키 — 진행 중인 저장을 계정별로 모아 볼 때 쓴다. */
export const setMailNotifyModeKey = ['mail-accounts', 'notify-mode'] as const;

/** 캐시된 계정 목록에서 한 계정의 알림 범위만 바꾼다 — 낙관적 반영과 실패 되돌리기가 함께 쓴다. */
function patchNotifyMode(qc: QueryClient, id: number, notifyMode: MailNotifyMode) {
  qc.setQueryData<MailAccountResponse[]>(mailAccountKeys.all, (old) =>
    old?.map((a) => (a.id === id ? { ...a, notifyMode } : a)),
  );
}

/**
 * 계정 하나의 새 메일 알림 범위를 바꾼다(WP-1740). 라디오가 즉시 반응하도록 캐시를 먼저 바꾸고(낙관적),
 * 실패하면 그 계정의 이전 값만 되돌리며 토스트로 알린다. 성공 토스트는 없다 — 라디오 선택이 곧 피드백이다.
 */
export function useSetMailNotifyMode() {
  const qc = useQueryClient();
  return useMutation({
    // 계정별 저장 중 여부를 useMutationState 로 읽을 수 있게 하는 키(MailNotifySection 의 라디오 잠금).
    mutationKey: setMailNotifyModeKey,
    mutationFn: ({ id, notifyMode }: { id: number; notifyMode: MailNotifyMode }) =>
      setMailNotifyMode(id, notifyMode),
    onMutate: async ({ id, notifyMode }) => {
      // 진행 중인 목록 조회가 낙관적 값을 덮어쓰지 않게 먼저 취소한다.
      await qc.cancelQueries({ queryKey: mailAccountKeys.all });
      // 되돌릴 값은 이 계정의 이전 알림 범위뿐 — 목록 전체를 되돌리면 동시에 저장 중인 다른 계정의 낙관적 값을 덮는다.
      const previous = qc
        .getQueryData<MailAccountResponse[]>(mailAccountKeys.all)
        ?.find((a) => a.id === id)?.notifyMode;
      patchNotifyMode(qc, id, notifyMode);
      return { previous };
    },
    // 성공하면 고른 값을 캐시에 다시 적는다 — 저장 중 다른 경로의 다시 받기가 옛 값을 캐시에 넣었어도,
    // 저장이 끝나 라디오 덧씌우기가 풀리는 순간 옛 값으로 튀지 않게(WP-1789).
    // 먼저 이미 나간 목록 요청을 거둔다 — 저장 전에 시작된 요청이 pending 을 벗어난 뒤 늦게 도착해 방금 적은 값을
    // 옛 값으로 덮을 수 있고, 겹친 저장이면 onSettled 가 다시 받기를 건너뛰어 다음 저장이 끝날 때까지 되돌아가 있게 된다.
    onSuccess: async (_data, { id, notifyMode }) => {
      await qc.cancelQueries({ queryKey: mailAccountKeys.all });
      patchNotifyMode(qc, id, notifyMode);
    },
    onError: (e, { id }, ctx) => {
      const prev = ctx?.previous;
      if (prev) patchNotifyMode(qc, id, prev);
      handleApiError(e, '메일 알림 범위를 바꾸지 못했습니다');
    },
    // 다시 받기는 마지막 저장이 끝날 때 한 번만 — 겹친 저장 중 먼저 끝난 쪽이 목록을 받아 오면 아직 저장 중인
    // 다른 계정의 낙관적 값을 서버의 옛 값으로 덮어 라디오가 되돌아간다. onSettled 시점에는 이 뮤테이션도 아직
    // pending 으로 세어지므로 1 이면 자기만 남은 것이다.
    onSettled: () => {
      if (qc.isMutating({ mutationKey: setMailNotifyModeKey }) > 1) return;
      return qc.invalidateQueries({ queryKey: mailAccountKeys.all });
    },
  });
}
