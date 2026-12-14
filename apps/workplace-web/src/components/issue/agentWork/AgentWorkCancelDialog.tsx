// 끊긴 AI 작업 기록 「정리」 확인 창(WP-2690, WP-2834 에서 공용으로 꺼냄) — 확인 문구 + 정리 요청 + 연타·진행 중 닫힘 막기를 한 묶음으로 둔다.
// 왜: 상세 카드의 「정리」 단추(AgentWorkCancelButton)와 목록 행 ⋯ 메뉴(AgentWorkRowMenu)가 같은 창·같은 요청을 쓴다.
// 열림 상태는 부른 쪽이 가진다 — 단추는 자기 state, 행 메뉴는 고른 작업자 state 로 연다.
import { Loader2 } from 'lucide-react';
import { useRef } from 'react';

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { useCancelAgentWork } from '@/hooks/queries/useIssues';
import { AGENT_STATE_LABEL } from '@/lib/agentWork';
import type { AgentWorkState } from '@/types/issue';
import type { UserSummary } from '@/types/user';

interface Props {
  projectKey: string;
  issueNumber: number;
  worker: UserSummary;
  /** 정리할 행의 상태 — 확인 창 문구에 상태 이름(「작업 중」·「다음 회차 대기」)으로 쓴다. */
  state: AgentWorkState;
  open: boolean;
  /** 열림 변경 — 닫을 때(닫기·Esc·정리 끝남) onOpenChange(false) 를 부른다. 부른 쪽이 고른 행 비우기·초점 되돌리기를 여기서 한다. */
  onOpenChange: (open: boolean) => void;
}

export function AgentWorkCancelDialog({ projectKey, issueNumber, worker, state, open, onOpenChange }: Props) {
  // 같은 틱의 연타 방지 — isPending 은 다시 그려져야 갱신돼 두 번째 클릭이 낡은 값을 보므로 ref 로 즉시 막는다.
  const inFlight = useRef(false);
  const cancel = useCancelAgentWork(projectKey, issueNumber);

  const confirm = () => {
    if (inFlight.current) return;
    inFlight.current = true;
    // 실패 토스트·칸 새로 읽기는 훅이 맡는다. 성공·실패 모두 확인 창을 닫고 연타 막음을 푼다.
    cancel.mutate(worker.id, {
      onSettled: () => {
        inFlight.current = false;
        onOpenChange(false);
      },
    });
  };

  return (
    <AlertDialog
      open={open}
      onOpenChange={(next) => {
        // 요청 중에는 Esc·바깥 클릭으로 닫지 않는다 — 끝나면(onSettled) 스스로 닫는다.
        if (!next && inFlight.current) return;
        onOpenChange(next);
      }}
    >
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>작업 기록을 정리할까요?</AlertDialogTitle>
          <AlertDialogDescription>
            {`${worker.name} 의 「${AGENT_STATE_LABEL[state]}」 기록을 취소로 끝냅니다. 이슈 상태와 다른 작업 기록은 그대로입니다. 정리한 사실은 작업 이력에 남습니다.`}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>닫기</AlertDialogCancel>
          <AlertDialogAction
            variant="destructive"
            disabled={cancel.isPending}
            onClick={(e) => {
              // 요청이 끝나면 스스로 닫는다 — Radix 의 즉시 닫기를 막아 진행 중 표시를 보인다.
              e.preventDefault();
              confirm();
            }}
            data-testid={`agent-work-${worker.id}-cancel-confirm`}
          >
            {cancel.isPending && <Loader2 aria-hidden className="animate-spin" />}
            정리
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
