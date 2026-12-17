// AI 상세 「실행 › AI 계정」 — 작업 공간 실행 방식 AI 의 계정 고르기(WP-1451).
// 작업 공간 AI 는 AI 마다 연결 정보를 넣지 않고 워크스페이스 계정 목록(설정 › 에이전트 › 계정)에서 하나를 고른다.
// 지금 묶인 계정(라벨·종류·5시간/주간 사용률·상태)을 보이고, 「계정 고르기」/「바꾸기」가 이 방식에 맞는 종류(accountFits)의 계정만 고르는 창을 연다.
// 고르면 PUT /admin/agents/{id}/agent-account {accountId} — 실행 중이고 AI 가 쉬는 중(IDLE)이라고 보고하지 않았으면 서버가 쉴 때 새 계정으로
// 다시 띄우고(WP-1515, 작업 설정과 같은 「쉴 때 적용」), 쉬는 중이거나 시작에 실패했는데 하던 일이 없으면 바로 다시 시작한다(꺼져 있으면 다시 시작이 아니라 다음에 켤 때 새 계정으로 뜬다, WP-2000). 창에 어느 쪽인지 안내를 둔다(WP-2020).
// 고른 계정이 없고 예전 방식(AI 별 연결)의 키가 남아 있으면 그 사실을 한 줄로 알린다 — 다시 넣는 UI 는 두지 않고 계정을 고르게 한다.
// 보기 전용(readOnly, 사용 중지된 AI)은 묶인 계정만 보이고 「계정 고르기」/「바꾸기」를 두지 않는다 — 다시 사용으로 바꾼 뒤에 고른다.
// 연결 해제(DELETE)는 두지 않는다 — 풀면 이 AI 는 일할 계정이 없어질 뿐이고, 계정 정리는 다른 계정으로 바꾸거나 실행 방식을 바꾸면 서버가 함께 푼다.

import { useState } from 'react';
import { Link } from 'react-router-dom';
import { toast } from 'sonner';

import { LoadErrorState } from '@/components/LoadErrorState';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { useAgentAccountGroups } from '@/hooks/queries/useAgentAccountGroups';
import { useAgentAccounts, useAgentBoundAccount, useBindAgentAccount } from '@/hooks/queries/useAgentAccounts';
import { useAgentProviderCredentialMeta } from '@/hooks/queries/useAgentProviderCredential';
import { useMinuteNow } from '@/hooks/useMinuteNow';
import { ACCOUNT_SWITCH_NOTICE, ACCOUNT_SWITCHED_TOAST_SUFFIX, accountChangeWhen, accountFits, accountLabel } from '@/lib/agentAccount';
import { handleApiError } from '@/lib/api-error';
import { failedWithoutData } from '@/lib/queryFailure';
import { cn } from '@/lib/utils';
import type { AgentAccountResponse } from '@/types/agentAccount';
import type { CredentialProvider } from '@/types/providerCredential';

import { AccountStatusCell, AccountUsagePair } from '../AgentAccountUsageParts';
import { groupPickerAccounts } from './groupPickerAccounts';

// 안내(ACCOUNT_SWITCH_NOTICE)·토스트 덧말(ACCOUNT_SWITCHED_TOAST_SUFFIX) 문구는 lib/agentAccount 에 한곳에서 둔다(WP-1515·WP-2020).

/** 계정 탭 주소 — 맞는 계정이 없을 때 먼저 추가하러 보낸다. */
const ACCOUNTS_TAB_PATH = '/settings/agents/accounts';

interface Props {
  agentUserId: number;
  /** 이 실행 방식(템플릿)이 쓰는 계정 종류. 보기 전용에서 방식 정의를 모르면 null — 종류 안내·어긋남 안내를 빼고 묶인 계정만 보인다. */
  required: CredentialProvider | null;
  /** 보기 전용 — 사용 중지된 AI. 고르기 단추·창 없이 묶인 계정(없으면 빈 줄)만 보인다. */
  readOnly?: boolean;
  /** 바꾸면 쉴 때 적용되는지(서버 accountChangeAppliesNow 의 반대) — 고르기 창의 안내를 「쉴 때 바뀜」/「바로 다시 시작」/「다음에 시작할 때」 중에서 고른다(WP-1515·WP-2020). */
  appliesAtIdle?: boolean;
  /** desired 가 RUN 이 아닌 상태(꺼짐·종료 중·끄는 중) — 서버가 generation 을 올리지 않아 다음에 시작할 때 새 계정으로 뜬다(WP-2020). */
  stopped?: boolean;
}

/** 작업 공간 AI 의 계정 — 묶인 계정을 보이고, 보기 전용이 아니면 고르는 창을 연다. */
export function AgentAccountPicker({ agentUserId, required, readOnly = false, appliesAtIdle = false, stopped = false }: Props) {
  const bound = useAgentBoundAccount(agentUserId);
  // 예전 방식(AI 마다 넣은 연결, WP-1448 전) — 고른 계정이 없을 때 남아 있으면 알린다. runner 는 고른 계정이 없으면 이 연결로 일한다.
  // 고른 계정이 「없음」으로 확인됐을 때만 받는다 — 계정이 묶여 있으면 옛 연결은 보이지 않으니 부르지 않는다.
  const noBound = bound.isSuccess && bound.data == null;
  const legacy = useAgentProviderCredentialMeta(noBound ? agentUserId : null);
  const [open, setOpen] = useState(false);
  const account = bound.data ?? null;
  const legacyProvider = noBound ? (legacy.data?.provider ?? null) : null;
  // 남은 시간 계산 기준 — 1분마다 바뀌는 화면 시계(계정 탭과 같다).
  const { now } = useMinuteNow('minute');
  // 템플릿이 바뀌면 서버가 맞지 않는 묶음을 풀지만, 그 사이 낡은 응답이면 이 방식으로 일하지 못한다고 알린다.
  const mismatch = account != null && required != null && !fitsTemplate(account.provider, required);

  // 첫 조회 실패는 다시 시도하는 동안에도 안내를 둔다(failedWithoutData) — 그래서 「불러오는 중」보다 먼저 본다.
  if (failedWithoutData(bound)) {
    return <LoadErrorState variant="inline" title="고른 계정을 불러오지 못했습니다" queries={[bound]} testId="agent-account-picker-error" className="items-start px-0 text-left" />;
  }
  if (bound.isLoading) return <p className="text-sm text-muted-foreground">불러오는 중…</p>;

  return (
    <div className="space-y-3" data-testid="agent-account-picker">
      {account ? (
        <BoundAccount account={account} now={now} />
      ) : legacyProvider ? (
        // 고른 계정은 없지만 예전 방식의 키가 남아 있다 — 「계정 없음」으로 보이면 키가 사라진 줄 안다. 고르면 서버가 그 계정으로 바꾼다.
        <p className="text-sm text-muted-foreground" data-testid="agent-account-picker-legacy">
          예전 방식 {accountLabel(legacyProvider)} 키 연결됨
        </p>
      ) : (
        <p className="text-sm text-muted-foreground" data-testid="agent-account-picker-empty">
          {required != null && `${accountLabel(required)} 계정 필요 — `}고른 계정 없음
        </p>
      )}
      {mismatch && required != null && (
        <p className="rounded-md bg-warning-subtle px-3 py-2 text-xs text-warning" data-testid="agent-account-picker-mismatch">
          {accountLabel(required)} 계정으로 바꿔야 함
        </p>
      )}
      {/* 보기 전용·방식 정의 모름이면 고르지 않는다 — 고를 종류(required)를 모르면 창이 맞는 계정을 거를 수 없다. */}
      {!readOnly && required != null && (
        <Button size="sm" variant={account && !mismatch ? 'outline' : 'default'} onClick={() => setOpen(true)} data-testid="agent-account-pick">
          {account ? '바꾸기' : '계정 고르기'}
        </Button>
      )}
      {/* 창을 열 때만 목록을 받는다 — 상세 화면에 머무는 동안 계정 목록을 60초마다 다시 받지 않게. */}
      {open && !readOnly && required != null && (
        <ChooseAccountDialog agentUserId={agentUserId} required={required} currentId={account?.id ?? null} appliesAtIdle={appliesAtIdle} stopped={stopped} now={now} onClose={() => setOpen(false)} />
      )}
    </div>
  );
}

/** 작업 공간 템플릿이 이 종류로 일하는지 — 공용 규칙 하나(accountFits)로 본다. */
function fitsTemplate(provider: CredentialProvider, required: CredentialProvider): boolean {
  return accountFits(provider, { mode: 'WORKSPACE', template: { account: required } });
}

/** 지금 묶인 계정 — 라벨·종류 배지·상태, 그 아래 5시간·주간 사용률(계정 탭과 같은 막대). */
function BoundAccount({ account, now }: { account: AgentAccountResponse; now: Date }) {
  return (
    <div className="space-y-2 rounded-md border p-3" data-testid="agent-account-bound">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-medium break-all" data-testid="agent-account-bound-label">
          {account.label}
        </span>
        <Badge variant="secondary">{accountLabel(account.provider)}</Badge>
        <AccountStatusCell account={account} />
      </div>
      {account.accountEmail && <p className="text-xs break-all text-muted-foreground">{account.accountEmail}</p>}
      <AccountUsagePair account={account} now={now} testIdOf={(part) => `agent-account-bound-${part}`} className="max-w-md" />
    </div>
  );
}

/**
 * 계정 고르는 창 — 이 방식에 맞는 종류의 계정만 줄로 보인다(각 줄에 5시간·주간 사용률, 상태, 이 계정을 쓰는 다른 AI 수).
 * now 는 부르는 쪽(AgentAccountPicker)의 화면 시계를 그대로 받는다 — 시계 하나로 지금 계정과 줄들의 남은 시간이 함께 움직이게.
 * 지금 계정과 다른 것을 골라야 「이 계정으로 바꾸기」가 열린다. 실패(409 작업 공간 아님·400 종류 안 맞음 등)는 서버 문구를 알리고 창은 남긴다.
 */
function ChooseAccountDialog({
  agentUserId,
  required,
  currentId,
  appliesAtIdle,
  stopped,
  now,
  onClose,
}: {
  agentUserId: number;
  required: CredentialProvider;
  currentId: number | null;
  appliesAtIdle: boolean;
  stopped: boolean;
  now: Date;
  onClose: () => void;
}) {
  const accounts = useAgentAccounts();
  const bind = useBindAgentAccount(agentUserId);
  const [picked, setPicked] = useState<number | null>(currentId);
  const fitting = (accounts.data ?? []).filter((a) => fitsTemplate(a.provider, required));
  // 계정 탭과 같은 그룹 순서로 소제목을 단다(WP-2905). 그룹 목록은 보조 정보라 못 받거나 받는 중이면 그룹 없는 평평한 목록으로 보인다 — 고르는 일을 막지 않는다.
  const groups = useAgentAccountGroups().data;
  const sections = groupPickerAccounts(fitting, groups ?? []);
  const kind = `${accountLabel(required)} 계정`;
  // 안내와 토스트가 같은 갈래를 고르게 한 번만 정한다(WP-1515·WP-2020).
  const switchWhen = accountChangeWhen(appliesAtIdle, stopped);

  const confirm = () => {
    if (picked == null) return;
    bind.mutate(picked, {
      onSuccess: (a) => {
        toast.success(`「${a.label}」 계정으로 바꿨습니다.${ACCOUNT_SWITCHED_TOAST_SUFFIX[switchWhen]}`);
        onClose();
      },
      onError: (e) => handleApiError(e, '계정을 바꾸지 못했습니다'),
    });
  };

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-xl" data-testid="agent-account-choose-dialog" data-help="agent.run.account.pick">
        <DialogHeader>
          <DialogTitle>계정 고르기</DialogTitle>
          <DialogDescription>
            {kind} 선택
          </DialogDescription>
        </DialogHeader>

        {/* 쉴 때 적용은 경고색, 그 밖은 안내색 — 문구는 안내·토스트가 함께 고르는 갈래(switchWhen)로 가져온다(WP-1515·WP-2020). */}
        <p
          className={cn('rounded-md px-3 py-2 text-xs', switchWhen === 'atIdle' ? 'bg-warning-subtle text-warning' : 'border border-info/30 bg-info/10 text-foreground')}
          data-testid="agent-account-switch-notice"
        >
          {ACCOUNT_SWITCH_NOTICE[switchWhen]}
        </p>

        {failedWithoutData(accounts) ? (
          <LoadErrorState variant="inline" title="계정 목록을 불러오지 못했습니다" queries={[accounts]} testId="agent-account-choose-error" />
        ) : accounts.isLoading ? (
          <p className="text-sm text-muted-foreground">불러오는 중…</p>
        ) : fitting.length === 0 ? (
          <div className="space-y-2 text-sm" data-testid="agent-account-choose-empty">
            <p className="text-muted-foreground">고를 수 있는 {kind} 없음</p>
            <Link to={ACCOUNTS_TAB_PATH} className="text-primary hover:underline" data-testid="agent-account-choose-add-link">
              계정 탭에서 먼저 추가
            </Link>
          </div>
        ) : (
          <RadioGroup
            value={picked != null ? String(picked) : ''}
            onValueChange={(v) => setPicked(Number(v))}
            aria-label="쓸 계정"
            className="max-h-[50vh] gap-2 overflow-y-auto"
          >
            {sections.map((section) => (
              <div key={section.groupId ?? 'none'} className="space-y-2">
                {section.name != null && (
                  <p className="text-xs font-semibold text-muted-foreground" data-testid={`agent-account-choose-group-${section.groupId ?? 'none'}`}>
                    {section.name}
                  </p>
                )}
                {section.accounts.map((a) => (
                  <AccountOption key={a.id} account={a} agentUserId={agentUserId} current={a.id === currentId} now={now} />
                ))}
              </div>
            ))}
          </RadioGroup>
        )}

        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            취소
          </Button>
          <Button onClick={confirm} disabled={picked == null || picked === currentId || bind.isPending} data-testid="agent-account-choose-confirm">
            {bind.isPending ? '바꾸는 중…' : '이 계정으로 바꾸기'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** 고르는 줄 하나 — 라벨·종류·상태, 5시간·주간 사용률(한도 없는 계정은 「한도 없음」), 이 계정을 쓰는 다른 AI 수. */
function AccountOption({
  account: a,
  agentUserId,
  current,
  now,
}: {
  account: AgentAccountResponse;
  agentUserId: number;
  current: boolean;
  now: Date;
}) {
  const others = a.agents.filter((ag) => ag.userId !== agentUserId).length;
  const id = `agent-account-option-${a.id}`;
  return (
    <label
      htmlFor={id}
      className="flex cursor-pointer items-start gap-3 rounded-md border p-3 text-sm has-[[data-state=checked]]:border-primary"
      data-testid={`agent-account-option-row-${a.id}`}
    >
      <RadioGroupItem id={id} value={String(a.id)} className="mt-0.5" data-testid={id} />
      <div className="min-w-0 flex-1 space-y-2">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-medium break-all">{a.label}</span>
          <Badge variant="secondary">{accountLabel(a.provider)}</Badge>
          {current && <span className="text-xs text-muted-foreground">지금</span>}
          <AccountStatusCell account={a} />
        </div>
        <AccountUsagePair account={a} now={now} testIdOf={(part) => `agent-account-option-${part}-${a.id}`} />
        <p className="text-xs text-muted-foreground" data-testid={`agent-account-option-others-${a.id}`}>
          {others > 0 ? `다른 AI ${others}명이 씁니다` : '다른 AI는 쓰지 않습니다'}
        </p>
      </div>
    </label>
  );
}
