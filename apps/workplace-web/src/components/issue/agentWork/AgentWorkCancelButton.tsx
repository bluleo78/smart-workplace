// 이슈 상세 「AI 진행」 칸의 끊긴 작업 기록 「정리」 단추(WP-2690) — 단추 + 확인 창 + 정리 요청을 한 묶음으로 둔다.
// 왜: AI 가 죽거나 일정이 밀려 영영 보고하지 않는 행이 칸에 계속 남는다. 사람이 그 행 하나만 취소로 끝낼 수 있게 한다
// (이슈 상태·다른 작업자 행은 그대로). 어떤 행에 보일지(stale·overdue·권한)는 호출하는 카드가 정하고, 서버가 다시 판정한다(409·403).
import { useState } from 'react';

import { Button } from '@/components/ui/button';
import type { AgentWorkState } from '@/types/issue';
import type { UserSummary } from '@/types/user';

import { AgentWorkCancelDialog } from './AgentWorkCancelDialog';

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
  // 요청·확인 창은 AgentWorkCancelDialog 가 가진다. 요청 중에는 창이 닫히지 않으므로 open 이 곧 「창이 떠 있거나 요청 중」이다.
  if (!canCancel && !open) return null;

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
      <AgentWorkCancelDialog
        projectKey={projectKey}
        issueNumber={issueNumber}
        worker={worker}
        state={state}
        open={open}
        onOpenChange={setOpen}
      />
    </>
  );
}
