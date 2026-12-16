// 에이전트 실행 방식(WP-1273·1278·1281) 화면 판정 — 방식 카드·방식 바꾸기 요약·실행 전 확인. 화면과 분리해 vitest 로 지킨다.
// 실행 방식은 서버가 판정한 AgentResponse.runMode(SERVER·WORKSPACE·EXTERNAL)를 그대로 쓴다 — 화면이 runtime 과 실행 설정 유무로 다시 추론하지 않는다.

import type { AgentRunMode } from '../types/agent';
import type { AgentTemplate } from '../types/agentRuntime';
import type { CredentialProvider } from '../types/providerCredential';
import { accountFits, accountLabel } from './agentAccount';
import { euroRo, objectParticle } from './utils';

/** 방식 카드 하나 — 「기본」·작업 공간 방식(템플릿마다 한 장)·「외부」. */
export interface RunModeCard {
  /** 카드 식별자 — SERVER · EXTERNAL · 작업 공간 방식은 그 이름. */
  id: string;
  mode: AgentRunMode;
  title: string;
  description: string;
  /** 작업 공간 방식이면 그 정의, 아니면 null. */
  template: AgentTemplate | null;
}

/**
 * 카드 목록 — 기본 / (작업 공간 방식들) / 외부. 작업 공간 방식의 제목·설명은 서버가 준 정의에서 가져와 화면이 방식 이름을 모르게 한다.
 * 정의 목록을 아직 못 받았으면 기본·외부 두 장만.
 */
export function runModeCards(templates: AgentTemplate[] | undefined): RunModeCard[] {
  const worksRun = (templates ?? [])
    .filter((t) => t.kind === 'WORKSPACE')
    .map<RunModeCard>((t) => ({
      id: t.name,
      mode: 'WORKSPACE',
      title: t.card.title,
      description: `Works 가 실행 · ${t.card.description}`,
      template: t,
    }));
  return [
    { id: 'SERVER', mode: 'SERVER', title: '기본', description: 'Works 가 실행 · 이슈·멘션에 바로 답합니다', template: null },
    ...worksRun,
    { id: 'EXTERNAL', mode: 'EXTERNAL', title: '외부', description: '직접 띄운 AI 도구가 키로 접속합니다', template: null },
  ];
}

/**
 * 저장된 작업 공간 방식이 카드에 없을 때(정의를 아직 못 받았거나 릴리스에서 빠짐) 그 방식 카드를 「외부」 앞에 더한다 — 지금 방식이 늘 카드 한 장으로
 * 보이고, 다른 방식으로 바꿀 때 출발 방식을 작업 공간으로 판단해 실행 설정을 지우게 한다(기본으로 잘못 보면 설정이 남는다).
 * 빠진 방식이면(templatesLoaded) 제목에 「(지원 끝남)」을 붙인다 — 목록의 실행 배지와 같은 표기.
 */
export function withSavedWorkspaceCard(
  cards: RunModeCard[],
  mode: AgentRunMode,
  templateName: string | null | undefined,
  templatesLoaded: boolean,
): RunModeCard[] {
  if (mode !== 'WORKSPACE' || !templateName || cards.some((c) => c.id === templateName)) return cards;
  const saved: RunModeCard = {
    id: templateName,
    mode: 'WORKSPACE',
    title: templatesLoaded ? `${templateName} (지원 끝남)` : templateName,
    description: 'Works 가 실행',
    template: null,
  };
  return [...cards.slice(0, -1), saved, cards[cards.length - 1]];
}

/** 지금 방식의 카드 id — 작업 공간이면 저장된 방식 이름(없으면 첫 작업 공간 카드). */
export function currentCardId(mode: AgentRunMode, templateName: string | null | undefined, cards: RunModeCard[]): string {
  if (mode !== 'WORKSPACE') return mode;
  return templateName ?? cards.find((c) => c.mode === 'WORKSPACE')?.id ?? 'WORKSPACE';
}

/** 「실행 방식을 외부로 바꿀까요?」 — 확인 창 제목. */
export function modeChangeTitle(to: RunModeCard): string {
  return `실행 방식을 ${to.title}${euroRo(to.title)} 바꿀까요?`;
}

/** 작업 설정 칸 이름 묶음 — 「모델·추론 강도·대기열 라벨·실행 환경」. */
function workSettingNames(t: AgentTemplate | null): string {
  return [...(t?.config.map((f) => f.label) ?? []), '실행 환경'].join('·');
}

/**
 * 방식을 바꾸면 무엇이 달라지는지 — 확인 창 ②(WP-1278)의 항목. 「기본」 카드도 바로 저장하지 않고 이 요약을 거친다.
 * from 이 작업 공간이면 그 정의(fromTemplate)로 지워질 칸 이름을 적는다.
 * account 는 지금 연결된 AI 계정 종류 — 새 방식이 그 계정으로 일하지 못하면 바꿀 때 함께 끊긴다고 알린다(WP-1296: 맞지 않는 계정을 남기지 않는다).
 * bound 는 작업 공간 AI 가 계정 목록에서 고른 계정(WP-1451) — 서버는 작업 공간을 떠나면 늘, 다른 작업 공간 방식으로 바꾸면 맞지 않을 때 그 묶음을
 * 푼다(AgentAccountFit.leaveWorkspace·unbindUnfit). 그때는 고른 계정의 라벨로 알린다.
 * 옛 연결 줄은 서버를 그대로 따른다:
 * - 작업 공간을 떠나며 묶음이 풀리면 서버(leaveWorkspace)가 옛 연결도 맞든 안 맞든 함께 끊는다 — 같은 일이라 고른 계정 줄 하나로 말하고 옛 줄은 뺀다.
 * - 작업 공간 → 다른 작업 공간 방식은 묶음 풀기(unbindUnfit)와 옛 연결 끊기(revokeUnfit)를 따로 판정한다 — 옛 줄은 묶음과 상관없이 지금 규칙대로.
 */
export function modeChangeSummary(
  from: RunModeCard,
  to: RunModeCard,
  fromTemplate: AgentTemplate | null,
  account: CredentialProvider | null = null,
  bound: { label: string; provider: CredentialProvider } | null = null,
): string[] {
  const lines: string[] = [];
  // 지금 작업 공간 방식에서 다른 카드로 옮기는가 — 고른 계정 풀기와 작업 설정 지우기가 같은 조건에서 출발한다.
  const leavingWorks = from.mode === 'WORKSPACE' && to.id !== from.id;
  const unbinds = bound != null && leavingWorks && (to.mode !== 'WORKSPACE' || !accountFits(bound.provider, to));
  if (unbinds) lines.push(`고른 계정 「${bound.label}」(${accountLabel(bound.provider)}) 연결이 풀립니다.`);
  const leavesWithBound = unbinds && to.mode !== 'WORKSPACE';
  if (!leavesWithBound && account && !accountFits(account, to)) lines.push(`AI 계정(${accountLabel(account)}) 연결이 해제됩니다.`);
  if (leavingWorks) {
    lines.push(`${fromTemplate?.card.title ?? from.title} 작업 설정(${workSettingNames(fromTemplate)})이 지워집니다.`);
    if (to.mode !== 'WORKSPACE') lines.push('Works 가 관리하던 접속 키는 폐기됩니다.');
  }
  // 지시는 실행 방식과 상관없이 따르므로(WP-1368) 방식을 바꿔도 지시에 관한 안내는 없다.
  if (to.mode === 'SERVER' && from.mode !== 'SERVER') {
    lines.push('Works 가 이 AI 의 이슈·멘션에 바로 답합니다. AI 계정을 연결해야 일할 수 있습니다.');
  }
  if (to.mode === 'EXTERNAL') {
    if (from.mode === 'SERVER') lines.push('Works 는 이 AI 의 이슈·멘션에 더는 바로 답하지 않습니다.');
    lines.push('직접 띄운 AI 도구가 이 AI 의 키로 접속해 일합니다. 바꾼 뒤 연결 방법을 따라 키를 발급해 주세요.');
    if (from.mode === 'WORKSPACE') lines.push('코드는 그 도구를 띄운 컴퓨터의 GitHub 로그인으로 받습니다.');
  }
  if (to.mode === 'WORKSPACE') {
    if (from.mode === 'SERVER') lines.push('Works 는 이 AI 의 이슈·멘션에 더는 바로 답하지 않고, 작업 공간을 띄워 일하게 합니다.');
    if (from.mode === 'EXTERNAL') lines.push('접속 키는 Works 가 만들어 관리합니다. 직접 발급한 키는 그대로 남으니 쓰지 않으면 폐기해 주세요.');
    lines.push('펼친 작업 설정으로 저장됩니다. 실행은 저장한 뒤 상태에서 시작합니다.');
  }
  return lines;
}

/** 계정 확인을 아직 판정하지 못한 까닭 — 고른 계정을 받는 중(loading)·못 받음(error). 판정했으면 null. */
export type AccountCheck = 'loading' | 'error' | null;

/** 실행 전 확인 결과 — 화면은 이 값으로 ✓/✗ 와 시작을 막는 이유를 그린다. */
export interface StartChecks {
  /** 이 방식이 쓰는 AI 계정 종류(템플릿의 account) — 필요 없으면 null 이고 항목을 그리지 않는다. */
  account: CredentialProvider | null;
  /** 그 종류의 AI 계정이 연결돼 있는지. */
  accountOk: boolean;
  /** 계정 확인을 판정하지 못했으면 그 까닭 — 이때는 「먼저 연결해 주세요」 대신 확인 중·못 불러옴을 이유로 든다. */
  accountCheck?: AccountCheck;
  /** 저장소 토큰이 필요한 방식인지(템플릿 requires 에 repo, WP-1268) — 필요 없으면 항목을 그리지 않는다. */
  needsRepos: boolean;
  /** 맡는 프로젝트 저장소 호스트 중 토큰이 없는 것. */
  missingRepoHosts: string[];
  projectCount: number;
  /** 실행 환경이 하나라도 있는지. */
  hasLocation: boolean;
  /** 고른(또는 기본) 실행 환경에 자리가 있는지. */
  seatOk: boolean;
  /** 작업 설정의 필수 칸이 비었는지. */
  missingRequired: boolean;
  /** 사용 중지된 AI 인지 — 사용 중지면 실행할 수 없다. */
  inactive: boolean;
}

/** 시작을 막는 첫 이유 — 막히지 않으면 null. 위에서부터 고칠 순서대로 고른다. */
export function startBlockReason(c: StartChecks): string | null {
  if (c.inactive) return '사용 중지된 AI 는 실행할 수 없습니다';
  if (c.account && c.accountCheck === 'loading') return '계정 정보를 확인하고 있습니다';
  if (c.account && c.accountCheck === 'error') return '계정 정보를 불러오지 못했습니다';
  if (c.account && !c.accountOk) return `${accountLabel(c.account)}${objectParticle(accountLabel(c.account))} 먼저 연결해 주세요`;
  if (c.needsRepos && c.missingRepoHosts.length > 0) return '저장소를 먼저 연결해 주세요';
  if (c.projectCount === 0) return '맡는 프로젝트를 먼저 정해 주세요';
  if (!c.hasLocation) return '실행 환경을 먼저 추가해 주세요';
  if (!c.seatOk) return '실행 환경에 여유가 없습니다';
  if (c.missingRequired) return '작업 설정의 빈 칸을 채워 주세요';
  return null;
}
