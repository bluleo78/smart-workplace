// 이슈 상세 「AI 진행」 칸의 끊긴 작업 기록 「정리」 단추(WP-2690) — 단추 + 확인 창 + 정리 요청을 한 묶음으로 둔다.
// 왜: AI 가 죽거나 일정이 밀려 영영 보고하지 않는 행이 칸에 계속 남는다. 사람이 그 행 하나만 취소로 끝낼 수 있게 한다
// (이슈 상태·다른 작업자 행은 그대로). 어떤 행에 보일지(stale·overdue·권한)는 호출하는 카드가 정하고, 서버가 다시 판정한다(409·403).
import { Loader2 } from 'lucide-react';
import { useRef, useState } from 'react';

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
import { Button } from '@/components/ui/button';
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
  /**
   * 지금 단추를 보일지(기본 참). 거짓이어도 확인 창이 열려 있거나 요청 중이면 언마운트하지 않는다 —
   * 그 사이 상세 재조회로 판정이 바뀌어도 확인 창·진행 상태가 갑자기 사라지지 않게(PersonalTaskDeleteAction 과 같은 이유). 단추만 숨긴다.
   */
  canCancel?: boolean;
}

export function AgentWorkCancelButton({ projectKey, issueNumber, worker, state, canCancel = true }: Props) {
  const [open, setOpen] = useState(false);
  // 같은 틱의 연타 방지 — isPending 은 다시 그려져야 갱신돼 두 번째 클릭이 낡은 값을 보므로 ref 로 즉시 막는다.
  const inFlight = useRef(false);
  const cancel = useCancelAgentWork(projectKey, issueNumber);

  if (!canCancel && !open && !cancel.isPending) return null;

  const confirm = () => {
    if (inFlight.current) return;
    inFlight.current = true;
    // 실패 토스트·칸 새로 읽기는 훅이 맡는다. 성공·실패 모두 확인 창을 닫고 연타 막음을 푼다.
    cancel.mutate(worker.id, {
      onSettled: () => {
        setOpen(false);
        inFlight.current = false;
      },
    });
  };

  return (
    <>
      {canCancel && (
        <Button
          type="button"
          variant="outline"
          size="xs"
          className="shrink-0"
          data-testid={`agent-work-${worker.id}-cancel`}
          aria-label={`${worker.name} 작업 기록 정리`}
          onClick={() => setOpen(true)}
        >
          정리
        </Button>
      )}
      <AlertDialog open={open} onOpenChange={setOpen}>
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
    </>
  );
}
