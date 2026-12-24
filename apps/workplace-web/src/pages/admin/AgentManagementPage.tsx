// ADMIN — 「에이전트」 화면(WP-1281). 한 화면에 탭 [목록 | 실행 환경 | 계정(WP-1451) | 설정(WP-3397)].
// 주소가 곧 탭이다 — /settings/agents = 목록, /settings/agents/locations = 실행 환경(옛 /settings/agent-locations 는 라우트가 이리로 넘긴다),
// /settings/agents/accounts = AI 계정 목록, /settings/agents/settings = 에이전트 전체 설정(AI 비서 웹 검색 — 머리 단추 없음).
// 머리 주 단추와 AI 화면 참고(매뉴얼 17장의 탭 대표 도움말 절 요약)는 탭을 따라 바뀐다. 에이전트 상세는 시트가 아니라 별도 페이지(/settings/agents/:id, AgentDetailPage).
// 도움말 문맥(WP-1507): 탭·칸·대화상자에 data-help 를 달아 도움말 패널이 17장의 맞는 절(agents 층)을 저절로 보이게 한다.
// 값은 글자 그대로 둔다 — 매뉴얼 정적 검사(manual:check, docs/manual/scripts/lib/help-screen.mjs)는 속성에 따옴표 글자로 적은 값만
// 짝 검사하고, 객체·변수로 넘긴 값은 「동적」 으로 세기만 한다. 머리 단추를 TABS 표로 한 번만 그리면 agents.locations.create·
// agents.accounts.add 는 다른 곳에 글자 꼴이 없어(대화상자는 조건식) 짝 검사에서 빠진다 — 그래서 머리 단추는 탭별 JSX 로 나눠 둔다.

import { Plus } from 'lucide-react';
import { useLayoutEffect, useRef, useState } from 'react';
import { Navigate, useLocation } from 'react-router-dom';

import { useAiDialogTarget } from '@/components/ai/dialogTargets/AiDialogTargets';
import { pageSettingsWidthClass } from '@/components/layout/Page';
import { SettingsPage } from '@/components/layout/SettingsPage';
import { HeaderIconAction } from '@/components/mobile/HeaderIconAction';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useTabNavigate } from '@/hooks/useTabNavigate';
import { parseId } from '@/lib/historyParam';
import { HIT_AREA_COARSE_TIGHT } from '@/lib/hitArea';
import { revealInScrollX } from '@/lib/revealInScrollX';

import { AgentAccountsTab } from './components/AgentAccountsTab';
import { AgentListTab } from './components/AgentListTab';
import { AgentLocationsTab } from './components/AgentLocationsTab';
import { WorkspaceAiSettingsSection } from './components/WorkspaceAiSettingsSection';

type AgentTab = 'list' | 'locations' | 'accounts' | 'settings';

/**
 * 탭별 주소(탭을 바꾸면 이 주소로 이동 — 뒤로 가기로 앞 탭에 돌아온다)와 AI 화면 참고(help: 탭 대표 도움말 id·화면 이름).
 * 화면 이름은 옛 설정 가이드 제목(「설정 · 에이전트」 등)과 같게 둬 AI 칩 문구가 바뀌지 않게 한다.
 */
const TABS: Record<AgentTab, { path: string; help: { id: string; name: string } }> = {
  list: { path: '/settings/agents', help: { id: 'agents.list', name: '에이전트' } },
  locations: { path: '/settings/agents/locations', help: { id: 'agents.locations', name: '실행 환경' } },
  accounts: { path: '/settings/agents/accounts', help: { id: 'agents.accounts', name: '계정' } },
  settings: { path: '/settings/agents/settings', help: { id: 'agents.settings', name: '에이전트 설정' } },
};

/** 주소 → 탭. TABS 의 주소와 같은 탭을 고르고(끝 슬래시는 무시), 없으면 목록이다. */
function tabOf(pathname: string): AgentTab {
  const path = pathname.replace(/\/$/, '');
  return (Object.keys(TABS) as AgentTab[]).find((tab) => TABS[tab].path === path) ?? 'list';
}

/**
 * 탭과 그 3px 초점 테두리까지 보이게 탭 줄 칸의 scrollLeft 만 움직인다(scrollIntoView 는 페이지까지 굴릴 수 있다).
 * 탭 상자를 4px 넓혀 재는 것은, 브라우저의 초점 스크롤이 탭 상자만 맞춰 테두리가 잘린 채 남을 수 있어서다(WP-3434).
 */
function revealTab(strip: HTMLElement, tab: Element) {
  const { left, right } = tab.getBoundingClientRect();
  revealInScrollX(strip, { getBoundingClientRect: () => ({ left: left - 4, right: right + 4 }) }, 0);
}

/** 탭 본문 — 간격과, 본문에 키보드 초점이 왔을 때 보이는 테두리(Radix 가 본문도 Tab 정지점으로 만든다). */
const PANEL_CLASS = 'space-y-6 rounded-md focus-visible:ring-[3px] focus-visible:ring-ring';

export default function AgentManagementPage() {
  const { pathname, search } = useLocation();
  const goTab = useTabNavigate();
  const tab = tabOf(pathname);
  // 머리 「+ 새 에이전트」·「+ 실행 환경 추가」가 여는 창 — 창 자체는 각 탭이 그린다.
  const [createOpen, setCreateOpen] = useState(false);
  // 탭이 바뀌면 창을 닫는다. 탭 누름뿐 아니라 뒤로·앞으로 가기처럼 주소로 바뀐 때도 닫아야 다른 탭의 창이 열리지 않는다(WP-3434, 렌더 중 상태 조정).
  const [prevTab, setPrevTab] = useState(tab);
  if (prevTab !== tab) {
    setPrevTab(tab);
    setCreateOpen(false);
  }
  // 계정 탭 머리 「+ 그룹」을 누른 횟수(WP-2905) — 탭이 값이 바뀔 때마다 새 그룹 이름 입력을 연다(입력은 탭 안, 단추는 머리라 횟수로 알린다).
  const [newGroupRequest, setNewGroupRequest] = useState(0);
  // 목록 탭 머리 「+ 그룹」을 누른 횟수(WP-2955) — 계정 탭과 따로 센다(탭을 오가도 서로의 입력을 열지 않게).
  const [listGroupRequest, setListGroupRequest] = useState(0);
  // 개인 비서(자동 생성 AGENT) 표시 여부 — 기본 숨김, 켜면 개인 비서까지 보인다(WP-1361). 단추는 탭 줄에 있고 목록 탭이 값을 쓴다.
  const [includePersonal, setIncludePersonal] = useState(false);
  // WP-1511: AI 답의 「계정 추가 창 열기」 — 계정 탭일 때만 머리 「+ 계정 추가」 창을 열 수 있다고 등록한다.
  const accountAddRef = useRef<HTMLButtonElement>(null);
  useAiDialogTarget('agents.accounts.add', tab === 'accounts' ? { open: () => setCreateOpen(true), isOpen: () => createOpen, anchor: accountAddRef } : null);
  // 탭 줄의 가로 스크롤 칸(WP-3434) — state ref 라 칸이 달린 뒤 아래 effect 가 다시 돈다(?agent= 넘김을 거치는 경우 포함, MyTasksPage 와 같은 방식).
  const [tabStrip, setTabStrip] = useState<HTMLDivElement | null>(null);
  // 좁은 폭에서 주소로 뒤쪽 탭에 바로 들어오면 칸이 scrollLeft 0 이라 고른 탭이 잘린다. 첫 paint 전에 맞추려 layout effect 다.
  useLayoutEffect(() => {
    const trigger = tabStrip?.querySelector<HTMLElement>('[role="tab"][data-state="active"]');
    if (tabStrip && trigger) revealTab(tabStrip, trigger);
  }, [tabStrip, tab]);
  // 옛 상세 딥링크(?agent=<id>, 시트 시절 WP-209)는 상세 페이지로 넘긴다 — 알림·문서에 남은 링크가 계속 열리게.
  const legacyAgentId = parseId(new URLSearchParams(search).get('agent'));
  if (legacyAgentId != null) return <Navigate to={`/settings/agents/${legacyAgentId}`} replace />;

  // 「+ 그룹」 단추 — 계정 탭(WP-2905: 데스크톱 머리와 모바일 머리 ⋯ 메뉴에 같은 단추)과 목록 탭(WP-2955)이 같은 꼴·크기로 쓴다. 눌러 그 탭 표 안에 새 그룹 줄을 연다.
  const groupButton = (setRequest: (update: (n: number) => number) => void, testId: string) => (
    <Button type="button" variant="outline" onClick={() => setRequest((n) => n + 1)} data-testid={testId}>
      + 그룹
    </Button>
  );
  const addGroupButton = groupButton(setNewGroupRequest, 'agent-account-group-add');
  const listGroupButton = groupButton(setListGroupRequest, 'agent-group-add');

  return (
    <SettingsPage
      title="에이전트"
      help={TABS[tab].help}
      // 계정 탭 모바일(WP-2905): 주 액션 「+ 계정 추가」는 머리에 인라인(아이콘), 「+ 그룹」은 ⋯ 메뉴로 — 두 단추의 testid 가 데스크톱 머리와 겹쳐 두 번 그려지지 않는다(폭으로 하나만).
      // 다른 탭은 기존대로 actions 하나가 모바일 ⋯ 로 접힌다(생략).
      mobilePrimaryAction={
        tab === 'accounts' ? (
          <span data-help="agents.accounts.add" className="contents">
            <HeaderIconAction ref={accountAddRef} label="계정 추가" onClick={() => setCreateOpen(true)} data-testid="agent-account-new">
              <Plus />
            </HeaderIconAction>
          </span>
        ) : tab === 'list' ? (
          <span data-help="agents.list.create" className="contents">
            <HeaderIconAction label="새 에이전트" onClick={() => setCreateOpen(true)} data-testid="new-agent-trigger">
              <Plus />
            </HeaderIconAction>
          </span>
        ) : undefined
      }
      mobileActions={
        tab === 'accounts' ? addGroupButton : tab === 'list' ? listGroupButton : undefined
      }
      actions={
        /* 헤더 주 액션 — size 미지정(default). 04-components §E 규정(#744/#747). 탭마다 다른 도움말 절로 잇는다(글자 data-help — 파일 머리 주석). */
        tab === 'list' ? (
          <>
            {/* 「+ 그룹」 — 「+ 새 에이전트」 왼쪽의 테두리 단추(계정 탭과 같다). 눌러 목록 표의 새 그룹 줄을 연다(WP-2955). */}
            {listGroupButton}
            <Button onClick={() => setCreateOpen(true)} data-testid="new-agent-trigger" data-help="agents.list.create">
              + 새 에이전트
            </Button>
          </>
        ) : tab === 'locations' ? (
          <Button onClick={() => setCreateOpen(true)} data-testid="agent-location-new" data-help="agents.locations.create">
            + 실행 환경 추가
          </Button>
        ) : tab === 'accounts' ? (
          <>
            {/* 「+ 그룹」 — 「+ 계정 추가」 왼쪽의 테두리 단추. 눌러 계정 탭의 새 그룹 이름 입력을 연다(WP-2905). */}
            {addGroupButton}
            <Button ref={accountAddRef} onClick={() => setCreateOpen(true)} data-testid="agent-account-new" data-help="agents.accounts.add">
              + 계정 추가
            </Button>
          </>
        ) : undefined /* 설정 탭은 머리 단추가 없다. */
      }
    >
      {/* 탭과 본문을 한 Tabs 로 묶는다 — 본문이 TabsContent(role=tabpanel) 안에 있어야 탭의 aria-controls 가 가리킬 대상이 생긴다(WP-3434).
          gap-6·space-y-6 은 본문 스크롤 칸의 간격(space-y-6)과 같다. */}
      <Tabs
        className="gap-6"
        value={tab}
        onValueChange={(v) => goTab(TABS[v as AgentTab].path)}
      >
        {/* 탭 줄 — 오른쪽 끝에 「개인 비서 표시」(목록 탭만). 탭 목록과 같은 줄에 둬 표 위 도구 줄을 없앤다(WP-2955).
            도움말 층 agents 는 이 줄에만 단다 — Tabs 에 달면 본문까지 덮는다. 본문은 탭별 절을 각 TabsContent 에 단다. */}
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2" data-help="agents">
        {/* 좁은 화면에서 탭 넷이 넘치면 이 칸 안에서 가로로 민다. overflow 는 세로도 자르므로 p-1 -m-1 로 배치를 바꾸지 않고
            3px 초점 테두리가 잘리지 않을 여유를 둔다. 음수 여백만큼 최대 폭도 넓혀야(+0.5rem) 탭이 쓰는 폭이 줄지 않는다. */}
        <div
          ref={setTabStrip}
          onFocus={(e) => revealTab(e.currentTarget, e.target)}
          className="-m-1 max-w-[calc(100%+0.5rem)] min-w-0 overflow-x-auto p-1"
          data-testid="agent-tab-strip"
        >
          <TabsList aria-label="에이전트 화면">
            <TabsTrigger value="list" className="flex-none" data-testid="agent-tab-list" data-help="agents.list">
              목록
            </TabsTrigger>
            <TabsTrigger value="locations" className="flex-none" data-testid="agent-tab-locations" data-help="agents.locations">
              실행 환경
            </TabsTrigger>
            <TabsTrigger value="accounts" className="flex-none" data-testid="agent-tab-accounts" data-help="agents.accounts">
              계정
            </TabsTrigger>
            <TabsTrigger value="settings" className="flex-none" data-testid="agent-tab-settings" data-help="agents.settings">
              설정
            </TabsTrigger>
          </TabsList>
        </div>
        {tab === 'list' ? (
          <div className="flex h-8 items-center gap-2" data-help="agents.list.personal">
            <Switch
              id="include-personal"
              checked={includePersonal}
              onCheckedChange={setIncludePersonal}
              // 32×18 스위치 — 터치에서는 눌림 영역을 넓힌다(WP-734).
              className={HIT_AREA_COARSE_TIGHT}
              data-testid="include-personal-toggle"
            />
            <Label htmlFor="include-personal" className="text-sm text-muted-foreground">
              개인 비서 표시
            </Label>
          </div>
        ) : null}
        </div>
        {/* 고른 탭의 본문만 그려진다(Radix 기본). */}
        <TabsContent value="list" className={PANEL_CLASS} data-help="agents.list">
          <AgentListTab createOpen={createOpen} onCreateOpenChange={setCreateOpen} includePersonal={includePersonal} newGroupRequest={listGroupRequest} />
        </TabsContent>
        <TabsContent value="locations" className={PANEL_CLASS} data-help="agents.locations">
          <AgentLocationsTab createOpen={createOpen} onCreateOpenChange={setCreateOpen} />
        </TabsContent>
        <TabsContent value="accounts" className={PANEL_CLASS} data-help="agents.accounts">
          <AgentAccountsTab createOpen={createOpen} onCreateOpenChange={setCreateOpen} newGroupRequest={newGroupRequest} />
        </TabsContent>
        <TabsContent value="settings" className={PANEL_CLASS} data-help="agents.settings">
          {/* 설정 폭 래퍼가 컨테이너 쿼리 기준(@container)이라 절이 넓을 때 2단으로 놓인다. */}
          <div className={pageSettingsWidthClass}>
            <WorkspaceAiSettingsSection />
          </div>
        </TabsContent>
      </Tabs>
    </SettingsPage>
  );
}
