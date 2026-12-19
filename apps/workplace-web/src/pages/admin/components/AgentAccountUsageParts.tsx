// AI 계정 사용량 표시 조각(WP-1451·1465) — 계정 탭의 표와 AI 상세의 계정 고르기가 같은 막대·상태 배지·「한도 없음」을 쓰도록 한곳에 둔다.
// 판정(상태 우선순위·막대 색·초기화 문구)은 lib/agentAccountUsage 의 순수 함수가 하고, 여기는 그 결과를 그리기만 한다.

import { UsageMeter } from '@/components/metrics/UsageMeter';
import { StatusBadge } from '@/components/ui/status-badge';
import { TableCell } from '@/components/ui/table';
import {
  accountStatusPill,
  emptyWindowText,
  formatResetCountdown,
  formatUsedPercent,
  formatWeeklyReset,
  isUnlimitedAccount,
  secondaryUsageTitle,
  usageBarTone,
  WINDOW_RESET_HINT,
  WINDOW_RESET_TEXT,
} from '@/lib/agentAccountUsage';
import { cn } from '@/lib/utils';
import type { AgentAccountResponse } from '@/types/agentAccount';

/** 사용량 창 종류 — 사용량 응답(usage)의 키와 같다. */
type UsageKind = 'fiveHour' | 'weekly';

/** 사용량 칸 종류 → 보일 이름. 막대의 접근성 이름과 짝 칸의 머리말이 같은 말을 쓴다. */
const KIND_NAME: Record<UsageKind, string> = { fiveHour: '5시간', weekly: '주간' };

/** 한도 없는 계정의 사용량 자리 — 5시간·주간을 나누지 않고 한 번만 보인다(넓은 표는 두 칸을 합친 칸, 카드·계정 고르기는 쌍 자리 전체). */
function UnlimitedUsageText() {
  return <span className="text-xs text-muted-foreground">한도 없음</span>;
}

/**
 * 사용량 칸 하나(한도 있는 계정만 — 한도 없음은 AccountUsagePair·AccountUsageTableCells 가 한 번만 그린다). 창 값이 없으면 조회 성공 여부에 따라 「값 없음」/「—」(emptyWindowText),
 * 있으면 % + 막대 + 초기화 문구(5시간은 「N시간 M분 뒤 초기화」, 주간은 「M/D (요일) 오후 2:05 초기화」).
 * 초기화 시각이 지난 창은 % 를 흐리게, 문구는 한 줄로 「초기화됨 · 확인 대기」(줄이면 설명이 잘리니 그 뜻은 title 로 주고, 터치·스크린리더에서 title 이 안 보이므로 같은 뜻을 화면 낭독용 글자로도 함께 낸다).
 * 계정을 통째로 받아 창 값을 여기서 꺼낸다 — 부르는 곳(계정 탭·계정 고르기)마다 같은 꺼내기를 되풀이하지 않게.
 */
function AccountUsageCell({
  account,
  kind,
  now,
}: {
  account: Pick<AgentAccountResponse, 'status' | 'usage'>;
  kind: UsageKind;
  now: Date;
}) {
  const window = account.usage?.[kind] ?? null;
  if (!window) return <span className="text-xs text-muted-foreground">{emptyWindowText(account)}</span>;
  const tone = usageBarTone(window, now);
  const reset = kind === 'fiveHour' ? formatResetCountdown(window.resetsAt, now) : formatWeeklyReset(window.resetsAt, now);
  // 지난 창 — 보이는 % 는 초기화 전 값이다. 지우지 않되(마지막으로 잰 값) 지금 값이 아님을 흐림으로 알린다. 막대 색 판정(muted)과 같은 기준.
  const stale = tone === 'muted';
  // 지난 창 문구인지 — 한 줄 자르기·설명 툴팁·화면 낭독용 설명이 모두 이 하나로 정해진다
  const resetIsStale = reset === WINDOW_RESET_TEXT;
  return (
    // Gemini 창은 Claude·GPT 계열 값을 칸 title 로 준다(막대·색은 Gemini 값 기준)
    <div className="flex flex-col gap-1" title={secondaryUsageTitle(window)}>
      <span className={cn('text-sm tabular-nums', stale && 'text-muted-foreground')} data-stale={stale || undefined}>
        {formatUsedPercent(window.usedPercent)}
      </span>
      <UsageMeter percent={window.usedPercent} tone={tone} label={`${KIND_NAME[kind]} 사용률`} />
      {reset && (
        <>
          {/* 지난 창 문구만 한 줄(truncate)로 묶고 설명 툴팁을 준다 — 그 밖의 초기화 문구(「11/13 (금) 오전 12:00 초기화」 등)는
              잘리면 날짜를 읽을 길이 없어 줄바꿈되게 두고, 보이는 글과 같은 말을 툴팁으로 되풀이하지 않는다. */}
          <span
            className={cn('text-xs text-muted-foreground', resetIsStale && 'truncate')}
            title={resetIsStale ? WINDOW_RESET_HINT : undefined}
          >
            {reset}
          </span>
          {/* title 은 터치·스크린리더에 닿지 않아 지난 창 설명은 화면 낭독용 글자로도 함께 낸다(같은 파일 상태 칸 주석 「title 은 터치에서 안 보이니 둘 다」와 같은 규칙). */}
          {resetIsStale && <span className="sr-only"> {WINDOW_RESET_HINT}</span>}
        </>
      )}
    </div>
  );
}

/** 사용량 쌍 자리의 testId 접미 — 창마다 'five-hour'·'weekly', 한도 없는 계정의 한 줄은 'unlimited'. */
type UsagePairPart = 'five-hour' | 'weekly' | 'unlimited';

/**
 * 5시간·주간 사용량 두 칸을 머리말과 함께 나란히 — 계정 탭의 좁은 폭 카드, AI 상세의 지금 계정, 계정 고르는 창의 줄이 같은 배치를 쓴다.
 * 한도 없는 계정은 두 칸에 같은 말을 되풀이하지 않고 쌍 자리 전체를 「한도 없음」 한 줄로 보인다(WP-1465).
 * testIdOf 를 주면 칸마다 그 이름을 단다 — 부르는 곳마다 이름 모양(접두·접미 위치)이 달라 함수로 받는다.
 */
export function AccountUsagePair({
  account,
  now,
  testIdOf,
  className,
}: {
  account: Pick<AgentAccountResponse, 'provider' | 'status' | 'usage'>;
  now: Date;
  testIdOf?: (part: UsagePairPart) => string;
  className?: string;
}) {
  if (isUnlimitedAccount(account)) {
    return (
      <div className={className} data-testid={testIdOf?.('unlimited')}>
        <UnlimitedUsageText />
      </div>
    );
  }
  return (
    <div className={cn('grid grid-cols-2 gap-3', className)}>
      {(['fiveHour', 'weekly'] as const).map((kind) => (
        // grid 항목의 기본 min-width 는 auto 라 줄바꿈 없는 초기화 문구 전체 폭이 칸 최소 폭이 된다 — min-w-0 을 더해야
        // 칸이 열 칸 폭 안에서 줄어들고 truncate 가 실제로 말줄임이 된다(없으면 좁은 카드·계정 고르기에서 문구가 밖으로 밀려난다).
        <div key={kind} className="min-w-0" data-testid={testIdOf?.(kind === 'fiveHour' ? 'five-hour' : 'weekly')}>
          <p className="text-xs text-muted-foreground">{KIND_NAME[kind]}</p>
          <AccountUsageCell account={account} kind={kind} now={now} />
        </div>
      ))}
    </div>
  );
}

/**
 * 넓은 표의 5시간·주간 칸 — 한도 없는 계정은 두 칸을 합친 칸(colSpan 2) 하나에 「한도 없음」 한 번, 그 밖은 창마다 한 칸.
 * 한도 없음을 언제 한 번만 그릴지를 쌍(AccountUsagePair)과 같은 곳에서 정하려고 여기에 둔다(WP-1465). 좁은 폭에서는 숨는다.
 */
export function AccountUsageTableCells({
  account,
  now,
  testIdOf,
}: {
  account: Pick<AgentAccountResponse, 'provider' | 'status' | 'usage'>;
  now: Date;
  testIdOf: (part: UsagePairPart) => string;
}) {
  if (isUnlimitedAccount(account)) {
    return (
      <TableCell colSpan={2} className="hidden md:table-cell" data-testid={testIdOf('unlimited')}>
        <UnlimitedUsageText />
      </TableCell>
    );
  }
  return (
    <>
      <TableCell className="hidden whitespace-normal md:table-cell" data-testid={testIdOf('five-hour')}>
        <AccountUsageCell account={account} kind="fiveHour" now={now} />
      </TableCell>
      <TableCell className="hidden whitespace-normal md:table-cell" data-testid={testIdOf('weekly')}>
        <AccountUsageCell account={account} kind="weekly" now={now} />
      </TableCell>
    </>
  );
}

/**
 * 상태 칸 — 배지 하나, 마지막 사용량 조회가 실패했으면 그 아래 이유 한 줄(「사용량 확인 실패 · 연결 실패」).
 * 이유는 배지 title 에도 둔다(title 은 터치에서 안 보이니 둘 다). 이유는 이 칸에만 — 다른 칸에 되풀이하지 않는다.
 */
export function AccountStatusCell({ account }: { account: Pick<AgentAccountResponse, 'status' | 'usage'> }) {
  const pill = accountStatusPill(account);
  return (
    <div className="flex flex-col items-start gap-0.5">
      <StatusBadge type={pill.type} title={pill.reason ?? undefined}>
        {pill.label}
      </StatusBadge>
      {pill.reason && <span className="line-clamp-2 text-xs text-muted-foreground">{pill.reason}</span>}
    </div>
  );
}
