// 표 칸 안 글이 오른쪽 이웃 칸을 덮거나 말줄임 없이 잘리는 결함(WP-2997) E2E — jsdom 은 기하를 못 재므로 실제 브라우저에서 잰다(@layout).
// 대상: /settings/agents 「목록」 표(xl 부터 table-fixed, 계정·실행 환경은 xl 이상에서만 보임), /me/ai-tasks 이슈별 표의 「최근 보고」 칸,
// /me/ai-tasks?view=agents AI 명단 표(AiRoster). 폭 1024(auto 배치)·1280(xl, table-fixed)·1440·1600(2xl, 생성일 칸까지)에서 각각 본다.
//
// 판정 — 칸 안에서 사용자가 「보는」 글/아이콘/배지의 오른쪽 끝과 오른쪽 이웃 칸 내용의 왼쪽 끝 사이가 4px 이상이어야 한다.
//  · 칸 내용을 가린 overflow(칸 자신의 overflow-hidden·truncate 요소)는 Range 사각형이 그대로 전체 폭을 돌려주므로,
//    조상 중 overflow != visible 인 상자의 오른쪽 끝으로 잘라(min) 「보이는 오른쪽 끝」을 구한다.
//  · 잘린 글은 반드시 말줄임(text-overflow: ellipsis 인 블록 상자 + scrollWidth > clientWidth)이어야 한다 — 말줄임 없이 뚝 끊기면(hardCut) 실패.
//    말줄임 상자가 너무 좁아(12px 미만) 「…」조차 안 보이면(collapsed) 그것도 실패 — 글이 통째로 사라진 것이다.
//  · 내용이 자기 칸 상자를 넘치는지(spill)도 함께 본다 — table-fixed 는 칸을 늘리지 않고 내용을 칸 밖으로 넘치게 둔다.

import type { Locator, Page } from '@playwright/test';

import { agentWorker as agent, createAgentWork, createAiTaskCounts, minutesAgo } from '../factories/agentWork.factory';
import { createAiAgentsResponse, createAiAgentStatus, createAiAgentWork } from '../factories/aiAgent.factory';
import { createIssue, createIssueSearchResponse } from '../factories/issue.factory';
import { mockAgentDetail, mockAgentRuntimeNone } from '../fixtures/agent-runtime-mock';
import { mockApi } from '../fixtures/api-mock';
import { expect, test } from '../fixtures/auth.fixture';
import { createAccount } from '../../src/test/kits/admin/agentAccounts';
import { createAgent, createSummary } from '../../src/test/kits/admin/agentRuntime';
import type { AgentGroup, AgentResponse } from '../../src/types/agent';
import type { AgentRuntimeSummary } from '../../src/types/agentRuntime';
import type { IssueResponse } from '../../src/types/issue';

/** 이 파일이 도는 폭 — 1024(xl 미만, auto 배치) · 1280(xl 시작, table-fixed) · 1440 · 1600(2xl, 생성일 칸까지). */
const WIDTHS = [1024, 1280, 1440, 1600] as const;
/** 오른쪽 이웃 내용과 최소 간격(px). */
const MIN_GAP = 4;

const json = (body: unknown, status = 200) => ({ status, contentType: 'application/json', body: JSON.stringify(body) });

// ───────────────────────────── 측정 도구 ─────────────────────────────

/** 한 칸의 측정값 — 좌표는 모두 뷰포트 기준 px. */
interface CellMeasure {
  /** 열 머리 글자(sr-only 머리도 그대로). */
  name: string;
  /** 칸 글자(앞 40자) — 로그에서 어느 칸인지 알아보려는 용도. */
  text: string;
  cellLeft: number;
  cellRight: number;
  /** 보이는 내용 중 가장 왼쪽 — 보이는 내용이 없으면 null. */
  contentLeft: number | null;
  /** 보이는 내용 중 가장 오른쪽(조상 overflow 로 자른 값) — 없으면 null. */
  visRight: number | null;
  /** 말줄임 없이 잘린 내용이 있다. */
  hardCut: boolean;
  /** 말줄임 상자가 12px 미만이라 「…」도 안 보인다. */
  collapsed: boolean;
}

/**
 * 줄(tr) 하나의 보이는 칸(display:none 제외)마다 「사용자가 보는 내용」의 범위를 잰다. 브라우저 안에서 도는 순수 계산이다.
 * 내용 = 글자(Range 사각형) · svg 아이콘 · 배경/테두리가 있는 상자(배지·알약). 칸 머리 이름은 같은 표 thead 의 같은 순서 칸에서 가져온다.
 */
async function measureRow(row: Locator): Promise<CellMeasure[]> {
  return row.evaluate((el) => {
    const tr = el.closest('tr') as HTMLTableRowElement;
    const table = tr.closest('table') as HTMLTableElement;
    const shown = (e: Element) => e.getClientRects().length > 0;
    const heads = Array.from(table.tHead!.rows[0].cells)
      .filter(shown)
      .map((h) => (h.textContent ?? '').trim());
    const cells = Array.from(tr.cells).filter(shown);
    // 색의 알파 — 0 이면 투명(배경·테두리로 치지 않는다).
    const alpha = (c: string) => {
      if (c === 'transparent') return 0;
      const slash = /\/\s*([\d.]+)(%?)/.exec(c);
      if (slash) return parseFloat(slash[1]) / (slash[2] ? 100 : 1);
      const rgba = /rgba\([^)]*,\s*([\d.]+)\)$/.exec(c);
      return rgba ? parseFloat(rgba[1]) : 1;
    };

    return cells.map((cell, i) => {
      type Item = { left: number; right: number; start: Element; text: boolean };
      const items: Item[] = [];
      // 글자 — 칸 안 모든 글자 노드의 Range 사각형(말줄임·잘림과 무관하게 전체 폭).
      const walker = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT);
      for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        if (!(n.textContent ?? '').trim()) continue;
        const parent = n.parentElement!;
        if (!shown(parent)) continue;
        const pb = parent.getBoundingClientRect();
        // sr-only(1px 상자) 글자는 눈에 안 보인다.
        if (pb.width <= 1 && pb.height <= 1) continue;
        const range = document.createRange();
        range.selectNodeContents(n);
        const b = range.getBoundingClientRect();
        if (b.width === 0 && b.height === 0) continue;
        items.push({ left: b.left, right: b.right, start: parent, text: true });
      }
      // 아이콘·배지 상자.
      for (const e of Array.from(cell.querySelectorAll('*'))) {
        const b = e.getBoundingClientRect();
        if (!b.width || !b.height || (b.width <= 1 && b.height <= 1)) continue;
        const s = getComputedStyle(e);
        const boxed = alpha(s.backgroundColor) > 0 || (parseFloat(s.borderLeftWidth) > 0 && s.borderLeftStyle !== 'none' && alpha(s.borderLeftColor) > 0);
        if (e.tagName.toLowerCase() === 'svg' || boxed) items.push({ left: b.left, right: b.right, start: e.parentElement!, text: false });
      }

      let hardCut = false;
      let collapsed = false;
      let contentLeft: number | null = null;
      let visRight: number | null = null;
      for (const it of items) {
        // 안쪽 상자부터 칸까지 올라가며 overflow 로 자른다. 한 번 잘린 오른쪽 끝(vr)과 다음 상자를 견줘, 안쪽 말줄임이 이미 자른 글을 바깥 상자가 또 자른 것으로 세지 않는다.
        let vr = it.right;
        // 글과 지금 상자(a) 사이에 inline 아닌 상자(inline-flex·inline-block·block 등)가 끼었는지 — 끼면 그 상자는 a 의 줄 안에서 한 덩어리라
        // a 의 말줄임이 그 안의 글에 그려지지 않고 뚝 잘린다(무소식 「⚠ 시각」 inline-flex 를 바깥 truncate 가 자르던 경우).
        let boxBetween = false;
        for (let a: Element | null = it.start; a; a = a.parentElement) {
          const s = getComputedStyle(a);
          if (s.overflowX !== 'visible') {
            const ab = a.getBoundingClientRect();
            const clipRight = ab.right - parseFloat(s.borderRightWidth);
            const clipLeft = ab.left + parseFloat(s.borderLeftWidth);
            if (vr > clipRight + 0.5) {
              // 말줄임은 글이 블록 수준 상자 안에 직접(inline 상자만 거쳐) 있을 때만 그려진다(flex·grid 컨테이너는 못 그린다).
              const ellipsisDraws = s.textOverflow === 'ellipsis' && it.text && !boxBetween && !/flex|grid/.test(s.display);
              // 말줄임으로 잘린 것은 정상이되, 말줄임 상자가 12px 미만이면 「…」도 안 보여 글이 사라진 것이다.
              if (ellipsisDraws) {
                if (clipRight - clipLeft < 12) collapsed = true;
              } else hardCut = true;
              vr = clipRight;
            }
          }
          if (a === cell) break;
          if (!/^(inline|contents)$/.test(s.display)) boxBetween = true;
        }
        // 잘려서 한 점도 안 보이는 내용은 위치에 넣지 않는다.
        if (vr <= it.left + 0.5) continue;
        contentLeft = contentLeft === null ? it.left : Math.min(contentLeft, it.left);
        visRight = visRight === null ? vr : Math.max(visRight, vr);
      }
      const cb = cell.getBoundingClientRect();
      return {
        name: heads[i] ?? `col${i}`,
        text: (cell.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 40),
        cellLeft: cb.left,
        cellRight: cb.right,
        contentLeft,
        visRight,
        hardCut,
        collapsed,
      };
    });
  });
}

/**
 * 줄을 재 소프트 단언한다(한 줄이 깨져도 나머지 줄·쌍을 끝까지 보고하려고 expect.soft).
 * @param checkNames 오른쪽 이웃과의 간격을 볼 칸 머리 목록 — 나머지 칸은 이웃 판정에서 뺀다(잘림·넘침은 모든 칸).
 */
async function auditRow(label: string, row: Locator, checkNames: string[]): Promise<void> {
  const cells = await measureRow(row);
  cells.forEach((c, i) => {
    const spill = c.visRight === null ? 0 : c.visRight - c.cellRight;
    const where = `${label} · 「${c.name}」(${c.text})`;
    // 말줄임 없이 뚝 끊기면 안 된다.
    expect.soft(c.hardCut, `${where} 말줄임 없이 잘렸다`).toBe(false);
    expect.soft(c.collapsed, `${where} 말줄임 상자가 너무 좁아 글이 통째로 사라졌다`).toBe(false);
    // 내용이 자기 칸 밖으로 넘치면 안 된다.
    expect.soft(spill, `${where} 내용이 칸 오른쪽 끝을 ${spill.toFixed(1)}px 넘쳤다`).toBeLessThanOrEqual(0.5);
    const next = cells[i + 1];
    if (!checkNames.includes(c.name) || c.visRight === null) return;
    // 이웃에 보이는 내용이 없으면 이웃 칸의 왼쪽 안쪽 여백(8px)에서 시작한다고 본다.
    const nextLeft = next ? (next.contentLeft ?? next.cellLeft + 8) : null;
    const gap = nextLeft === null ? null : Math.round((nextLeft - c.visRight) * 10) / 10;
    if (gap !== null) expect.soft(gap, `${label} · 「${c.name}」(${c.text}) → 「${next!.name}」(${next!.text}) 간격 ${gap}px`).toBeGreaterThanOrEqual(MIN_GAP);
  });
}

// ───────────────────────────── 1. /settings/agents 목록 ─────────────────────────────

// 화면 시계를 고정한다 — 「다음 확인」 날짜 표기(오늘이 아니면 날짜 붙음)·상대 시각이 실행 시각과 무관하게 같게. 2026-12-18(금) 12:00 KST.
const FIXED_NOW = '2026-12-18T03:00:00Z';
// 어제(12/17 목) 22:22 KST — 오늘이 아니라서 「다음 확인 12/17(목) 22:22」 로 날짜까지 붙는다.
const NEXT_CHECK_YESTERDAY = '2026-12-17T13:22:00Z';

/** Works 가 실행하는(WORKSPACE) AI — 서버가 runMode=WORKSPACE 로 판정해 내려준다. */
const workspaceAgent = (id: number, name: string): AgentResponse => createAgent(id, { username: `ai-${id}`, name, runtime: 'EXTERNAL', runMode: 'WORKSPACE' });

const AGENTS: AgentResponse[] = [
  // 1 — 계정 「테스트용(RNGD)」 + 다음 확인 날짜 붙음(이슈가 재현한다고 한 행).
  workspaceAgent(1, '계정있음'),
  // 2 — 계정 없음(계정 칸 「—」) + 같은 다음 확인(이슈가 재현 안 된다고 한 행).
  workspaceAgent(2, '계정없음'),
  // 3 — 방식 정의가 빠진 긴 실행 방식 라벨 · 긴 계정 이름 · 긴 실행 환경 이름 · 같은 다음 확인.
  workspaceAgent(3, '긴값'),
  // 4 — 외부 AI + 「업데이트 필요」 배지(보고 0.1.49 < 최신 0.1.51) + 마지막 접속.
  createAgent(4, { username: 'ext-4', name: '외부업데이트', runtime: 'EXTERNAL', runMode: 'EXTERNAL', lastKeyUsedAt: '2026-12-18T02:55:00Z', pluginVersion: '0.1.49', latestPluginVersion: '0.1.51' }),
  // 5 — 오류 + 긴 사유.
  workspaceAgent(5, '오류긴사유'),
  // 6 — 작업 중 + 긴 이슈 키 하나.
  workspaceAgent(6, '긴이슈키'),
  // 7 — 작업 중 + 이슈 키 여럿(「첫 키 외 n건」).
  workspaceAgent(7, '이슈여럿'),
  // 8 — 다음 확인 + 「새 작업 안 받음」 아이콘 + 재시작 경고 아이콘(상태 칸 가로 폭을 가장 많이 쓰는 조합).
  workspaceAgent(8, '아이콘많음'),
];

const GROUPS: AgentGroup[] = [];

/** 요약 — id 마다 달리 준다. */
const SUMMARIES: AgentRuntimeSummary[] = [
  createSummary(1, { status: 'RUNNING', agentState: 'IDLE', agentNextCheckAt: NEXT_CHECK_YESTERDAY, locationName: '기본 클러스터' }),
  createSummary(2, { status: 'RUNNING', agentState: 'IDLE', agentNextCheckAt: NEXT_CHECK_YESTERDAY, locationName: '기본 클러스터' }),
  createSummary(3, {
    // templateTitle null + templateName → 「Claude Code (지원 끝남)」
    templateName: 'Claude Code',
    templateTitle: null,
    status: 'RUNNING',
    agentState: 'IDLE',
    agentNextCheckAt: NEXT_CHECK_YESTERDAY,
    locationName: '서울 리전 보안망 클러스터 A동',
  }),
  createSummary(5, {
    status: 'FAILED',
    locationName: 'PoC',
    message: '이미지를 받지 못했습니다 (ImagePullBackOff): registry.example.com/agents/claude-code:1.2.3 manifest unknown',
  }),
  createSummary(6, { status: 'RUNNING', agentState: 'WORKING', agentIssueKey: 'PROJECTX-12345', agentIssueKeys: ['PROJECTX-12345'], locationName: '기본 클러스터' }),
  createSummary(7, {
    status: 'RUNNING',
    agentState: 'WORKING',
    agentIssueKey: 'HR-2',
    agentIssueKeys: ['HR-2', 'PROJECTX-12345', 'WP-1'],
    locationName: '기본 클러스터',
  }),
  createSummary(8, {
    status: 'RUNNING',
    agentState: 'IDLE',
    agentNextCheckAt: NEXT_CHECK_YESTERDAY,
    acceptNewWork: false,
    message: '메모리 한도 초과(OOMKilled) 로 다시 시작됐습니다',
    locationName: '기본 클러스터',
  }),
];

/** 계정 — 1·2 를 뺀 행들이 묶인다(2 는 일부러 묶지 않는다). */
const ACCOUNTS = [
  createAccount({ id: 1, label: '테스트용(RNGD)', agents: [{ userId: 1, username: 'ai-1', name: '계정있음' }] }),
  createAccount({
    id: 2,
    label: '프로덕션 공용 Claude 구독 계정 (팀 A · 월 정산)',
    agents: [{ userId: 3, username: 'ai-3', name: '긴값' }],
  }),
  createAccount({
    id: 3,
    label: '테스트용(RNGD)',
    agents: [
      { userId: 5, username: 'ai-5', name: '오류긴사유' },
      { userId: 6, username: 'ai-6', name: '긴이슈키' },
      { userId: 7, username: 'ai-7', name: '이슈여럿' },
      { userId: 8, username: 'ai-8', name: '아이콘많음' },
    ],
  }),
];

/** 목록·요약·계정·공통 비서·그룹을 모킹하고 화면을 연다. 시계를 고정한 뒤 이동한다. */
async function openAgentList(page: Page, width: number) {
  await page.setViewportSize({ width, height: 900 });
  await page.clock.setFixedTime(FIXED_NOW);
  await mockAgentRuntimeNone(page);
  await mockAgentDetail(page, () => AGENTS);
  await page.route(/\/api\/v1\/admin\/agents(\?.*)?$/, (r) => (r.request().method() === 'GET' ? r.fulfill(json(AGENTS)) : r.fallback()));
  await page.route('**/api/v1/admin/agent-groups', (r) => (r.request().method() === 'GET' ? r.fulfill(json(GROUPS)) : r.fallback()));
  await page.route('**/api/v1/admin/agent-runtime-summaries', (r) => r.fulfill(json(SUMMARIES)));
  await page.route('**/api/v1/admin/agent-accounts', (r) => (r.request().method() === 'GET' ? r.fulfill(json(ACCOUNTS)) : r.fallback()));
  await page.route('**/api/v1/admin/workspace-assistant', (r) =>
    r.fulfill(json({ agentUserId: null, agentName: null, hasActiveToken: false, model: null, thinkingDepth: null })),
  );
  await page.goto('/settings/agents');
  await expect(page.getByTestId('agent-row-1')).toBeVisible();
  // 요약·계정 응답이 그려진 뒤(상태 알약이 있는 칸이 보이는 폭이면 알약으로) 잰다.
  await expect(page.getByTestId('agent-runtime-status-1')).toBeVisible();
  return page.getByRole('table', { name: '에이전트 목록' });
}

/** 목록 표에서 이웃 간격을 보는 칸 — 실행 방식·계정·상태·실행 환경(·생성일 → 메뉴). */
const AGENT_PAIR_NAMES = ['실행 방식', '계정', '상태', '실행 환경', '생성일'];

for (const width of WIDTHS) {
  test.describe(`/settings/agents 목록 칸 넘침 @${width}px`, { tag: '@layout' }, () => {
    test.use({ timezoneId: 'Asia/Seoul' });

    // 이슈가 재현한 행(1: 계정 「테스트용(RNGD)」 + 다음 확인 「12/17(목) 22:22」)·재현 안 된다고 한 행(2: 계정 「—」)과,
    // 긴 값 — 지원 끝남 실행 방식·긴 계정/실행 환경 이름·「업데이트 필요」·긴 오류 사유·긴 이슈 키·이슈 여럿·아이콘 둘.
    test(`행의 긴 값(실행 방식·계정·실행 환경·상태 설명)이 이웃 칸을 덮지 않고 잘리면 말줄임이다 @${width}`, async ({ adminPage: page }) => {
      await openAgentList(page, width);
      await expect(page.getByTestId('agent-runtime-detail-1')).toHaveText('다음 확인 12/17(목) 22:22');
      await expect(page.getByTestId('agent-runtime-detail-2')).toHaveText('다음 확인 12/17(목) 22:22');
      const probes: [string, string][] = [
        ['계정있음(1)', 'agent-row-1'],
        ['계정없음(2)', 'agent-row-2'],
        ['긴값(3) 지원 끝남·긴 계정·긴 환경', 'agent-row-3'],
        ['외부업데이트(4)', 'agent-row-4'],
        ['오류긴사유(5)', 'agent-row-5'],
        ['긴이슈키(6)', 'agent-row-6'],
        ['이슈여럿(7)', 'agent-row-7'],
        ['아이콘많음(8)', 'agent-row-8'],
      ];
      for (const [label, id] of probes) await auditRow(label, page.getByTestId(id), AGENT_PAIR_NAMES);
    });
  });
}

// ───────────────────────────── 2. /me/ai-tasks 이슈별 표 ─────────────────────────────

const AI_LIST = '/api/v1/me/ai-tasks';
const AI_COUNTS = '/api/v1/me/ai-tasks/counts';

/** 고정 시계(FIXED_NOW) 기준 n분 전 ISO — 이 절은 화면 시계를 FIXED_NOW(KST 12:00)로 고정해 KST 자정 근처에서도 「내일」 라벨·상대 시각이 흔들리지 않게 한다. */
const fixedMinutesAgo = (min: number) => minutesAgo(min, Date.parse(FIXED_NOW));

/** 고정 시계 기준 내일 09:00 KST 의 ISO — 라벨은 「내일 09:00 이후」. */
function tomorrow0900Kst(): string {
  const kst = new Date(Date.parse(FIXED_NOW) + 9 * 3600_000);
  const day = Date.UTC(kst.getUTCFullYear(), kst.getUTCMonth(), kst.getUTCDate() + 1, 9, 0) - 9 * 3600_000;
  return new Date(day).toISOString();
}

/** 다음 회차 대기 이슈 — AI 담당자 + SCHEDULED 작업 + 반복(rrule·time). */
function scheduledIssue(id: number, title: string, rrule: string, time: string, note: string | null): IssueResponse {
  return createIssue({
    id,
    number: id,
    title,
    status: 'IN_PROGRESS',
    assignees: [agent],
    recurrence: { rrule, time, enabled: true },
    agentWork: [createAgentWork({ state: 'SCHEDULED', nextRunAt: tomorrow0900Kst(), note, updatedAt: fixedMinutesAgo(90) })],
  });
}

// 「매일 09~18시 · 2시간마다」 — HOURLY 규칙의 요일이 7개 전부면 「매일」, 시간대 09:00~18:00 이면 「09~18시」.
const HOURLY_DAILY = 'FREQ=HOURLY;INTERVAL=2;BYDAY=MO,TU,WE,TH,FR,SA,SU;UNTILTIME=18:00';

function aiTaskRows(): IssueResponse[] {
  return [
    // 701 — 이슈가 말한 행: 예정 라벨 + 반복 표식 + 보고 없음(「—」).
    scheduledIssue(701, '정기 상태 점검', HOURLY_DAILY, '09:00', null),
    // 702 — 같은 행인데 긴 보고 글.
    scheduledIssue(702, '정기 상태 점검 긴 보고', HOURLY_DAILY, '09:00', '오전 점검에서 발견한 항목을 모두 정리해 두었고 추가 확인이 필요한 내용을 아래에 적어 둡니다'),
    // 703 — 짧은 반복 표식(매주 월·수 08:30) + 보고 없음.
    scheduledIssue(703, '주간 리포트', 'FREQ=WEEKLY;BYDAY=MO,WE', '08:30', null),
    // 704 — 무소식(23시간 전, 「⚠ 23시간 전」) + 긴 보고 + 진행률.
    createIssue({
      id: 704,
      number: 704,
      title: '끊긴 지 오래된 작업',
      status: 'IN_PROGRESS',
      assignees: [agent],
      agentWork: [
        createAgentWork({
          worker: agent,
          state: 'WORKING',
          stale: true,
          viewerCanCancel: true,
          progress: 64,
          note: '결제 승인 연동 모듈의 재시도 정책과 멱등 키 처리를 재설계하는 중입니다 — 보상 트랜잭션까지 포함',
          updatedAt: fixedMinutesAgo(23 * 60 + 20),
        }),
      ],
    }),
    // 705 — 답변 필요 + 긴 질문(진행률 칸 「—」).
    createIssue({
      id: 705,
      number: 705,
      title: '잠금 정책',
      status: 'IN_PROGRESS',
      assignees: [agent],
      agentWork: [createAgentWork({ state: 'INPUT_REQUIRED', note: '잠금 시간을 5분과 30분 중 어느 쪽으로 할까요? 보안팀 정책 문서에는 기준이 두 가지로 적혀 있습니다', updatedAt: fixedMinutesAgo(70) })],
    }),
    // 706 — 다음 회차 대기가 아닌(작업 중) 반복 행, 보고 글 없음 — 반복 표식이 유일한 내용이다(가장 좁은 단계에서도 보여야 한다).
    createIssue({
      id: 706,
      number: 706,
      title: '반복 작업 실행 중',
      status: 'IN_PROGRESS',
      assignees: [agent],
      recurrence: { rrule: 'FREQ=WEEKLY;BYDAY=MO,WE', time: '08:30', enabled: true },
      agentWork: [createAgentWork({ state: 'WORKING', progress: 30, note: null, updatedAt: fixedMinutesAgo(10) })],
    }),
  ];
}

async function openAiTasks(page: Page, width: number) {
  await page.setViewportSize({ width, height: 900 });
  await page.clock.setFixedTime(FIXED_NOW);
  await mockApi(page, 'GET', AI_LIST, createIssueSearchResponse(aiTaskRows()));
  await mockApi(page, 'GET', AI_COUNTS, createAiTaskCounts({ all: 6, scheduled: 3, inputRequired: 1, working: 2 }));
  await page.goto('/me/ai-tasks');
  await expect(page.getByTestId('ai-row-701')).toBeVisible();
  return page.getByTestId('ai-tasks-table');
}

/** 이슈별 표에서 이웃 간격을 보는 칸 — 제목 이후 전부. */
const AI_TASK_PAIR_NAMES = ['제목', 'AI 진행', '최근 보고', '진행률', '담당자', '에이전트 유형'];

for (const width of WIDTHS) {
  test.describe(`/me/ai-tasks 최근 보고 칸 넘침 @${width}px`, { tag: '@layout' }, () => {
    // 시간대를 KST 로 고정한다 — tomorrow0900Kst() 는 KST 기준인데 예정 라벨(nextRunLabel)은 브라우저 로컬 시간대로 그려서, UTC 러너에서는 「내일 09:00 이후」 가 어긋난다.
    test.use({ timezoneId: 'Asia/Seoul' });

    test(`다음 회차 대기 행(매일 09~18시 · 2시간마다)의 최근 보고 칸이 진행률 칸을 덮지 않고 잘림은 말줄임이다 @${width}`, async ({ authenticatedPage: page }) => {
      await openAiTasks(page, width);
      // 반복 표식 문구가 이슈가 말한 「매일 09~18시 · 2시간마다」 로 그려지는지 먼저 확인한다.
      await expect(page.getByTestId('ai-row-701-recurrence')).toHaveText('매일 09~18시 · 2시간마다');
      await expect(page.getByTestId('ai-row-701-next-run')).toContainText('내일 09:00 이후');
      for (const [label, id] of [
        ['예정+반복 보고없음(701)', 'ai-row-701'],
        ['예정+반복 긴 보고(702)', 'ai-row-702'],
        ['예정+짧은 반복(703)', 'ai-row-703'],
      ] as const) {
        await auditRow(label, page.getByTestId(id), AI_TASK_PAIR_NAMES);
      }
    });

    test(`긴 보고 글·무소식 마지막 보고가 이웃 칸을 덮지 않는다 @${width}`, async ({ authenticatedPage: page }) => {
      await openAiTasks(page, width);
      for (const [label, id] of [
        ['무소식+긴 보고+진행률(704)', 'ai-row-704'],
        ['답변 필요 긴 질문(705)', 'ai-row-705'],
      ] as const) {
        await auditRow(label, page.getByTestId(id), AI_TASK_PAIR_NAMES);
      }
    });
  });
}

test.describe('/me/ai-tasks 무소식 마지막 보고 좁아짐', { tag: '@layout' }, () => {
  test.use({ timezoneId: 'Asia/Seoul' });

  // 실제 폭(6.5rem)에서는 「⚠ 23시간 전」이 다 들어가 잘리지 않으므로, 시각 감싸개 폭을 40px 로 묶어 잘리게 만든다.
  // 무소식 갈래는 inline-flex 라, 감싸개가 블록 truncate 면 말줄임 없이 뚝 잘린다(리뷰 후속 1) — 글이 제 상자 안에서 「…」로 줄어야 한다.
  // 표 폭 49.75rem 미만인 가장 좁은 단계(최근 보고 4.5rem)의 반복 표식 규칙(리뷰 후속 5).
  // 리뷰 후속 2 — 보고 글이 없으면(「—」뿐) 예정 라벨에 60% 상한·보고 글 최소 폭을 걸지 않아, 보고 글이 있는 행보다 라벨을 넓게 쓴다.
  test('보고 글 없는 다음 회차 대기 행은 예정 라벨을 보고 글 있는 행보다 넓게 쓴다 @1280', async ({ authenticatedPage: page }) => {
    await openAiTasks(page, 1280);
    const width = (id: string) => page.getByTestId(id).evaluate((e) => e.getBoundingClientRect().width);
    await expect(page.getByTestId('ai-row-701-next-run')).toBeVisible();
    const noNote = await width('ai-row-701-next-run');
    const withNote = await width('ai-row-702-next-run');
    expect(noNote, `보고 글 없는 행 ${noNote}px · 있는 행 ${withNote}px`).toBeGreaterThan(withNote + 8);
  });

  test('가장 좁은 단계에서 예정 라벨 없는 반복 표식은 보이고, 다음 회차 대기 행의 반복 표식은 숨는다 @3단계', async ({ authenticatedPage: page }) => {
    const table = await openAiTasks(page, 1024);
    // 테스트 배치(레일 접힘)에서는 1024 에서도 표가 넓어 3단계에 들지 않으므로, 표 래퍼(@container/ai) 폭을 46rem 으로 묶어 3단계로 만든다.
    await table.evaluate((t) => {
      let el: HTMLElement | null = t as HTMLElement;
      while (el && !el.className.includes('@container/ai')) el = el.parentElement;
      if (!el) throw new Error('@container/ai 래퍼를 못 찾음');
      el.style.width = '46rem';
      el.style.flex = 'none';
    });
    // 3단계 진입 확인 — 반복 표식은 다음 회차 대기 행에서 숨는다.
    await expect(page.getByTestId('ai-row-701-recurrence')).toBeHidden();
    // 706 — 예정 라벨·보고 글 없는 반복 행은 반복 표식이 유일한 내용이라 숨기지 않는다.
    await expect(page.getByTestId('ai-row-706-recurrence')).toBeVisible();
    await auditRow('작업 중 반복(706)', page.getByTestId('ai-row-706'), AI_TASK_PAIR_NAMES);
  });

  test('무소식 마지막 보고가 좁아져도 말줄임으로 준다 @1280', async ({ authenticatedPage: page }) => {
    const table = await openAiTasks(page, 1280);
    await expect(table.getByTestId('ai-row-704-last')).toBeVisible();
    await page.addStyleTag({ content: '[data-testid="ai-row-704-last-wrap"] { max-width: 40px; }' });
    await auditRow('무소식 좁아짐(704)', page.getByTestId('ai-row-704'), []);
  });
});

// ───────────────────────────── 3. AI 명단(AiRoster) 표 ─────────────────────────────

const LONG_TITLE = '결제 승인 연동 모듈의 재시도 정책과 멱등 키 처리를 전면 재설계하고 장애 시 보상 트랜잭션을 추가한다';

function rosterResponse() {
  return createAiAgentsResponse([
    // 21 — 긴 이슈 키 + 긴 제목 + 긴 보고, 자리 5/5(칸 5개 + 숫자가 w-24 열을 가장 많이 쓴다).
    createAiAgentStatus(21, 'AI 결제 개발자', {
      description: '결제 도메인 담당 개발 에이전트 — 백엔드와 인프라 전반을 맡는다',
      works: [
        createAiAgentWork({
          projectKey: 'PROJECTX',
          number: 12345,
          title: LONG_TITLE,
          state: 'WORKING',
          note: '멱등 키 저장소를 Redis 에서 DB 로 옮기는 마이그레이션 스크립트를 작성하는 중입니다',
        }),
      ],
      slotsUsed: 5,
      slotLimit: 5,
    }),
    // 22 — 자리 상한 20(비율 막대 + 두 자리 숫자 「12/20」), 맡은 일 여럿 + 못 보는 작업 + 검토 대기.
    createAiAgentStatus(22, 'AI 리뷰어', {
      works: [
        createAiAgentWork({ projectKey: 'PROJECTX', number: 12345, title: '긴 키 작업', state: 'BLOCKED', note: '키를 기다립니다' }),
        createAiAgentWork({ projectKey: 'WP', number: 2997, title: '표 칸 넘침', state: 'WORKING' }),
        createAiAgentWork({ projectKey: 'WP', number: 1, title: '리뷰 대기', state: 'REVIEW' }),
      ],
      hiddenWorks: 3,
      slotsUsed: 12,
      slotLimit: 20,
    }),
    // 23 — 무소식(마지막 보고 칸 「⚠ n시간 전」) + 아주 긴 이름.
    createAiAgentStatus(23, '아주 긴 이름을 가진 에이전트 이름 테스트', {
      description: '설명 첫 줄도 아주 길게 적어 두어 말줄임이 필요한 경우를 만든다 — 한참 더 길게',
      works: [createAiAgentWork({ projectKey: 'WP', number: 2997, title: '무소식 작업', state: 'WORKING', stale: true, updatedAt: minutesAgo(23 * 60 + 20), stateChangedAt: minutesAgo(23 * 60 + 20) })],
      slotsUsed: 3,
      slotLimit: 3,
    }),
    // 24 — 쉬는 중(맡은 일 없음).
    createAiAgentStatus(24, 'AI 쉬는중', { lastEndedAt: minutesAgo(30) }),
  ]);
}

async function openRoster(page: Page, width: number) {
  await page.setViewportSize({ width, height: 900 });
  await mockApi(page, 'GET', AI_LIST, createIssueSearchResponse([]));
  await mockApi(page, 'GET', AI_COUNTS, createAiTaskCounts());
  await mockApi(page, 'GET', '/api/v1/me/ai-agents', rosterResponse());
  await page.goto('/me/ai-tasks?view=agents');
  await expect(page.getByTestId('ai-agent-21')).toBeVisible();
  return page.getByTestId('ai-roster-table');
}

/** 명단 표에서 이웃 간격을 보는 칸 — 모든 칸. */
const ROSTER_PAIR_NAMES = ['AI', '상태', '지금 하는 일', '맡은 일', '자리', '마지막 보고'];

for (const width of WIDTHS) {
  test.describe(`/me/ai-tasks AI 명단 칸 넘침 @${width}px`, { tag: '@layout' }, () => {
    test(`긴 이슈 키·제목의 지금 하는 일과 자리 막대·마지막 보고가 이웃 칸을 덮지 않는다 @${width}`, async ({ authenticatedPage: page }) => {
      await openRoster(page, width);
      for (const [label, id] of [
        ['긴 키+긴 제목, 자리 5/5(21)', 'ai-agent-21'],
        ['자리 12/20·맡은 일 여럿(22)', 'ai-agent-22'],
        ['긴 이름·무소식(23)', 'ai-agent-23'],
        ['쉬는 중(24)', 'ai-agent-24'],
      ] as const) {
        await auditRow(label, page.getByTestId(id), ROSTER_PAIR_NAMES);
      }
      // 1280 이상에서는 표 최소 폭(min-w)이 명단 칸에 들어가 가로 스크롤이 생기지 않아야 한다 —
      // 지금 하는 일 칸 최소 폭을 올리다 넓은 화면까지 스크롤시키지 않게 지킨다(1024 는 스크롤 허용).
      if (width >= 1280) {
        const wrap = page.getByTestId('ai-roster-table');
        const overflow = await wrap.evaluate((el) => el.scrollWidth - el.clientWidth);
        expect(overflow, `@${width} 명단 표 가로 스크롤`).toBeLessThanOrEqual(0);
      }
    });
  });
}
