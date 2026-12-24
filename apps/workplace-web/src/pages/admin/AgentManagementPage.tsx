// ADMIN — 「에이전트」 화면(WP-1281). 한 화면에 탭 [목록 | 실행 환경 | 계정(WP-1451) | 설정(WP-3397)].
// 주소가 곧 탭이다 — /settings/agents = 목록, /settings/agents/locations = 실행 환경(옛 /settings/agent-locations 는 라우트가 이리로 넘긴다),
// /settings/agents/accounts = AI 계정 목록, /settings/agents/settings = 에이전트 전체 설정(AI 비서 웹 검색 — 머리 단추 없음).
// 머리 주 단추와 AI 화면 참고(매뉴얼 17장의 탭 대표 도움말 절 요약)는 탭을 따라 바뀐다. 에이전트 상세는 시트가 아니라 별도 페이지(/settings/agents/:id, AgentDetailPage).
// 도움말 문맥(WP-1507): 탭·칸·대화상자에 data-help 를 달아 도움말 패널이 17장의 맞는 절(agents 층)을 저절로 보이게 한다.
// 값은 글자 그대로 둔다 — 매뉴얼 정적 검사(manual:check, docs/manual/scripts/lib/help-screen.mjs)는 속성에 따옴표 글자로 적은 값만
// 짝 검사하고, 객체·변수로 넘긴 값은 「동적」 으로 세기만 한다. 머리 단추를 TABS 표로 한 번만 그리면 agents.locations.create·
// agents.accounts.add 는 다른 곳에 글자 꼴이 없어(대화상자는 조건식) 짝 검사에서 빠진다 — 그래서 머리 단추는 탭별 JSX 로 나눠 둔다.

import { Plus } from 'lucide-react';
import { useRef, useState } from 'react';
import { Navigate, useLocation } from 'react-router-dom';

import { useAiDialogTarget } from '@/components/ai/dialogTargets/AiDialogTargets';
import { pageSettingsWidthClass } from '@/components/layout/Page';
import { SettingsPage } from '@/components/layout/SettingsPage';
import { HeaderIconAction } from '@/components/mobile/HeaderIconAction';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useTabNavigate } from '@/hooks/useTabNavigate';
import { parseId } from '@/lib/historyParam';
import { HIT_AREA_COARSE_TIGHT } from '@/lib/hitArea';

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

export default function AgentManagementPage() {
  const { pathname, search } = useLocation();
  const goTab = useTabNavigate();
  const tab = tabOf(pathname);
  // 머리 「+ 새 에이전트」·「+ 실행 환경 추가」가 여는 창 — 창 자체는 각 탭이 그린다. 탭을 바꾸면 닫는다(onValueChange).
  const [createOpen, setCreateOpen] = useState(false);
  // 계정 탭 머리 「+ 그룹」을 누른 횟수(WP-2905) — 탭이 값이 바뀔 때마다 새 그룹 이름 입력을 연다(입력은 탭 안, 단추는 머리라 횟수로 알린다).
  const [newGroupRequest, setNewGroupRequest] = useState(0);
  // 목록 탭 머리 「+ 그룹」을 누른 횟수(WP-2955) — 계정 탭과 따로 센다(탭을 오가도 서로의 입력을 열지 않게).
  const [listGroupRequest, setListGroupRequest] = useState(0);
  // 개인 비서(자동 생성 AGENT) 표시 여부 — 기본 숨김, 켜면 개인 비서까지 보인다(WP-1361). 단추는 탭 줄에 있고 목록 탭이 값을 쓴다.
  const [includePersonal, setIncludePersonal] = useState(false);
  // WP-1511: AI 답의 「계정 추가 창 열기」 — 계정 탭일 때만 머리 「+ 계정 추가」 창을 열 수 있다고 등록한다.
  const accountAddRef = useRef<HTMLButtonElement>(null);
  useAiDialogTarget('agents.accounts.add', tab === 'accounts' ? { open: () => setCreateOpen(true), isOpen: () => createOpen, anchor: accountAddRef } : null);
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
      <Tabs
        data-help="agents"
        value={tab}
        onValueChange={(v) => {
          setCreateOpen(false);
          goTab(TABS[v as AgentTab].path);
        }}
      >
        {/* 탭 줄 — 오른쪽 끝에 「개인 비서 표시」(목록 탭만). 탭 목록과 같은 줄에 둬 표 위 도구 줄을 없앤다(WP-2955). */}
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        {/* 좁은 화면에서 탭 넷이 넘치면 줄 안에서 가로로 민다. */}
        <TabsList aria-label="에이전트 화면" className="max-w-full justify-start overflow-x-auto">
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
      </Tabs>
      {tab === 'list' ? (
        <AgentListTab createOpen={createOpen} onCreateOpenChange={setCreateOpen} includePersonal={includePersonal} newGroupRequest={listGroupRequest} />
      ) : tab === 'locations' ? (
        <AgentLocationsTab createOpen={createOpen} onCreateOpenChange={setCreateOpen} />
      ) : tab === 'accounts' ? (
        <AgentAccountsTab createOpen={createOpen} onCreateOpenChange={setCreateOpen} newGroupRequest={newGroupRequest} />
      ) : (
        // 설정 폭 래퍼가 컨테이너 쿼리 기준(@container)이라 절이 넓을 때 2단으로 놓인다.
        <div className={pageSettingsWidthClass}>
          <WorkspaceAiSettingsSection />
        </div>
      )}
    </SettingsPage>
  );
}
