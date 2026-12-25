# 05. 페이지 레이아웃 패턴

Smart Workplace 프론트엔드(`apps/workplace-web`)에서 실제로 반복되는 페이지 레이아웃 구조를 정리한다.
새 페이지를 만들 때 아래 템플릿 중 가장 가까운 것을 기반으로 작성한다.

이 문서의 모든 스켈레톤은 워크플레이스 실제 코드에서 추출한 것이다. 가상의 컴포넌트는 쓰지 않았으며,
패턴이 아직 일관되지 않은 부분은 "As-Is 주의" 로 명시했다.

연관 문서:

- 간격·레이아웃 토큰 — [03-spacing-layout.md](./03-spacing-layout.md)
- 공통 컴포넌트(Table, FormField, Card, Badge 등) — [04-components.md](./04-components.md)
- 로딩/에러/빈 상태 처리 — [06-feedback-states.md](./06-feedback-states.md)

---

## 셸(Shell) 구조 — 모든 페이지의 공통 컨테이너

워크플레이스는 **상단 GNB 가 없다.** 대신 좌측 앱 레일(`AppRail`)이 모듈을 전환하고,
각 페이지는 `AppLayout` 의 `<main>` 안에 렌더된다.

```tsx
// components/layout/AppLayout.tsx
<div className="flex h-screen overflow-hidden bg-background text-foreground">
  <AppRail />
  <main className="relative flex min-w-0 flex-1 flex-col overflow-hidden pt-12 lg:pt-0">
    <Outlet />        {/* ← 여기에 페이지(또는 모듈 레이아웃)가 들어온다 */}
    <GlobalChatDock />
  </main>
</div>
```

핵심 제약:

- `<main>` 은 `flex flex-col overflow-hidden` — 즉 **부모 높이가 고정**되어 있다.
  따라서 마스터-디테일·채팅처럼 내부에서 스크롤을 나눠야 하는 페이지는 `h-full min-h-0` 로 높이를 이어받는다.
- 페이지 최상위 컨테이너는 두 갈래로 나뉜다(아래 As-Is 참고):
  - **콘텐츠 폭 제한형**: `container mx-auto p-6` (projects / issues) / 설정 폼은 `Page width="settings"` + 주석 섹션(WP-397)
  - **풀-블리드 분할형**: `flex h-full min-h-0` (메일 / 채팅 / 모듈 레이아웃)

> **As-Is 주의 — 최상위 컨테이너 불일치**
> `ProjectListPage`·`IssueDetailPage` 는 `container mx-auto p-6`,
> `UserListPage` 는 `space-y-6`(패딩 없음, 모듈 레이아웃이 스크롤 담당),
> 설정 폼은 `Page width="settings"`(왼쪽 정렬 `max-w-5xl`) + `SettingsSection` 으로 이전됐다(WP-397).
> 신규 페이지는 "리스트/상세 = `Page`", "설정 폼 = `Page width="settings"` + 주석 섹션" 규칙으로 통일한다.

### 페이지 틀(Page) — 헤더 + 본문이 여백·폭을 공유

페이지 상단의 컨텐츠 헤더는 **필수가 아니라 옵션**이다. 두는 경우 공용 `Page`(`src/components/layout/Page.tsx`)로 헤더·본문을 한 틀에 묶어, 화면마다 여백·폭을 따로 정해 좌우 축이 어긋나던 문제(이슈 상세 등)를 없앤다.

```tsx
// 풀폭 목록/상세 — 헤더 + 스크롤 본문
<Page>
  <Page.Header title="프로젝트" actions={<Button>새 프로젝트</Button>} />
  <Page.Body>{/* px-4 py-4 */}</Page.Body>
</Page>

// 읽기 폭(문서·폼) — 본문만 왼쪽 정렬 768px
<Page width="reading">
  <Page.Header title="…" />
  <Page.Body>…</Page.Body>
</Page>

// 자체 레이아웃(마스터-디테일·그리드·채팅) — 스크롤·여백은 화면이 소유
<Page>
  <Page.Header leading={<Breadcrumb />} actions={…} />  {/* 경로 규칙: §B-1 */}
  <Page.Body padded={false}>…</Page.Body>
</Page>
```

- **여백은 16px 단일 값**: 헤더·본문·자체 레이아웃 행 모두 `pageGutterClass`(`px-4`). 본문 시작 x 는 콘텐츠 기준으로 헤더와 맞고, `Page.Body` 안쪽 `page-body-content` 래퍼가 `px-4 py-4` 를 갖는다.
- **폭은 full / reading / settings / home(홈 전용) 4종**: reading 은 왼쪽 정렬 `max-w-3xl`(768px), settings 는 왼쪽 정렬 `max-w-5xl`(1024px)+`@container`, home 은 제목 줄과 본문을 함께 가운데 1440px — 가운데 정렬(`mx-auto`)은 쓰지 않는다(헤더 시작선과 맞추기 위해 — 노트 본문과 홈만 예외, [03 Content Area 최대 너비](./03-spacing-layout.md#content-area-최대-너비)). 설정 폼 규칙은 [03-spacing-layout.md](./03-spacing-layout.md#설정-폼--주석-섹션-wp-397).
- **헤더 바는 직접 만들지 않는다**: `h-14` + `border-b` 조합은 ESLint `headerBarRule` 이 막는다(예외는 layout·mobile 구현부). 사이드바 헤더(`sidebarTitleClass`)와 같은 `h-14` 로 한 선 정렬된다.
- **본문 안 보조 칸**(채널 스레드 칼럼·개인 작업 패널 등)은 페이지 헤더 **아래**에 놓이므로 56px 헤더를 또 두지 않고 `subPaneHeaderClass`(`h-[34px]`·옅은 `border-border/60`·`text-xs font-semibold`) 소제목 줄을 쓴다. **앱 공통 패널(AI 옆 패널)만** `PanelHeader`(`h-14`)를 쓴다.
- **AI 칩 클램프는 헤더가 처리**한다: AI 칩(fixed)은 레일 폭·AI 옆 패널 폭에 따라 움직이므로 `Page.Header` 가 칩의 실제 좌측 경계를 재서(`useAiChipClamp`) 좌측 그룹 max-width 를 `칩 좌측 − 그룹 좌측 − 16px`(최소 120px)로 둔다. 제목·위치 표시가 먼저 잘리고 icon 슬롯은 줄지 않는다 — 화면별 우회 코드를 두지 않는다.
- **헤더 바를 두지 않을 때**(문서/설정·가운데 컬럼형): 인-플로우 `<h1>` 제목을 `pageTitleClass`(`text-[28px] leading-[36px] font-semibold tracking-tight`)로 통일한다.
- 모바일(`lg` 미만) 헤더 동작은 바뀌지 않았다. 내 작업·AI 위임 작업·드라이브 첨부는 `Page.Header` 를 데스크톱에서만 쓰고 모바일은 기존 렌더를 유지한다.
- props 상세는 [04-components.md](./04-components.md) §A-3, 토큰은 [03-spacing-layout.md](./03-spacing-layout.md) Zone 3 참조.

---

## A. 리스트/테이블 페이지

검색 + 테이블 + 페이지네이션으로 구성되는 가장 일반적인 패턴이다.
워크플레이스에는 **(A-1) 정식 테이블형** 과 **(A-2) 카드 리스트형** 두 변형이 공존한다.

### A-1. 테이블형

**실제 적용 페이지**: `UserListPage`, `RoleListPage`, `AuditLogListPage` (모두 `settings/*` 하위)

shadcn `Table` + 공통 상태 컴포넌트(`TableSkeletonRows` / `TableEmptyRow`) + `SimplePagination` 을 조합한다.

```tsx
export default function XxxListPage() {
  const [search, setSearch] = useState('');
  const debouncedSearch = useDebounceValue(search, 300);
  const [page, setPage] = useState(0);
  const pageSize = 10;

  const { data, isLoading, isError } = useXxx({
    search: debouncedSearch || undefined,
    page,
    size: pageSize,
  });

  return (
    <div className="space-y-6">
      <h1 className="text-[28px] leading-[36px] font-semibold tracking-tight">목록 제목</h1>

      <FilterInput
        placeholder="이름·이메일"
        value={search}
        onChange={(v) => { setSearch(v); setPage(0); }}
      />

      <div className="rounded-md border">
        <Table aria-label="목록">
          <TableHeader>
            <TableRow>
              <TableHead>컬럼 A</TableHead>
              <TableHead>컬럼 B</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {isLoading ? (
              <TableSkeletonRows columns={2} rows={5} />
            ) : isError ? (
              <TableRow>
                <TableCell colSpan={2} className="text-center text-destructive">
                  데이터를 불러오는데 실패했습니다.
                </TableCell>
              </TableRow>
            ) : data && data.content.length > 0 ? (
              data.content.map((row) => (
                <TableRow
                  key={row.id}
                  className="cursor-pointer hover:bg-muted/50 transition-colors row-hover"
                  // 행은 마우스 클릭만 받는다 — 키보드·스크린 리더 진입점은 이름 링크
                  onClick={() => navigate(`/settings/xxx/${row.id}`)}
                >
                  <TableCell className="font-medium">
                    <Link
                      to={`/settings/xxx/${row.id}`}
                      onClick={(e) => e.stopPropagation()}
                      className={ROW_ENTRY_LINK_CLASS}
                    >
                      {row.name}
                    </Link>
                  </TableCell>
                  <TableCell>
                    <Badge variant={row.active ? 'default' : 'secondary'}>
                      {row.active ? '활성' : '비활성'}
                    </Badge>
                  </TableCell>
                </TableRow>
              ))
            ) : (
              <TableEmptyRow
                colSpan={2}
                message="항목이 없습니다."
                searchKeyword={debouncedSearch || undefined}
                onResetSearch={search ? () => { setSearch(''); setPage(0); } : undefined}
              />
            )}
          </TableBody>
        </Table>
      </div>

      {data && (
        <SimplePagination
          page={page}
          totalPages={data.totalPages}
          onPageChange={setPage}
          totalElements={data.totalElements}
        />
      )}
    </div>
  );
}
```

구조/간격 노트:

- 컨테이너 간격은 `space-y-6` (제목 → 검색 → 테이블 → 페이지네이션).
- 행 클릭은 `cursor-pointer hover:bg-muted/50` 로 마우스 편의만 주고, **키보드 접근성은 행이 아니라 진입점 요소가 맡는다** — 이름 `<Link>`(상세가 대화상자면 액션 `<button>`)에 `e.stopPropagation()`(행 onClick 과 두 번 이동 방지)과 공용 클래스 `ROW_ENTRY_LINK_CLASS`(`@/lib/rowEntryLink`) 를 둔다(RoleListPage WP-1555, WP-2529). `<tr>` 에 `role="button"`·tabIndex 는 붙이지 않는다 — button 은 자손을 접근성 트리에서 지워 칸(cell)·행(row)이 사라진다(WP-2525). 링크가 `overflow-hidden`/`truncate` 컨테이너 안이면 `truncate` 를 링크 자신에 둔다(`inline-block max-w-full truncate`) — 아니면 포커스 링(box-shadow)이 잘린다.
- 검색은 `useDebounceValue(value, 300)` 로 디바운스하고, 검색이 바뀌면 `page` 를 0 으로 리셋.
- 로딩=`TableSkeletonRows`, 빈/검색 0건=`TableEmptyRow` 로 통일(자세한 상태 처리는 [06-feedback-states.md](./06-feedback-states.md)).
- 제목 타이포는 어드민/설정 영역에서 `text-[28px] leading-[36px] font-semibold tracking-tight` 를 쓴다.

### A-2. 카드 리스트형

**실제 적용 페이지**: `ProjectListPage`

테이블이 과한 가벼운 목록은 `<ul role="list">` + 카드(`Link`)로 표현한다.

```tsx
export default function ProjectListPage() {
  const [open, setOpen] = useState(false);
  const { data, isLoading } = useProjects();

  return (
    <div className="container mx-auto p-6 space-y-4">
      <div className="flex justify-between items-center">
        <h1 className="text-2xl font-semibold">프로젝트</h1>
        <Button onClick={() => setOpen(true)}>+ 새 프로젝트</Button>
      </div>

      {isLoading ? (
        <p className="text-muted-foreground">로딩 중…</p>
      ) : data && data.content.length === 0 ? (
        <p className="text-muted-foreground">아직 프로젝트가 없습니다. 우상단 버튼으로 시작하세요.</p>
      ) : (
        <ul className="space-y-2" role="list">
          {data?.content.map((p) => (
            <li key={p.id}>
              <Link
                to={`/projects/${p.key}`}
                className="block p-4 border rounded hover:bg-accent transition-colors"
              >
                <div className="font-medium">
                  {p.name} <span className="text-muted-foreground">({p.key})</span>
                </div>
                {p.description && (
                  <p className="text-sm text-muted-foreground mt-1">{p.description}</p>
                )}
              </Link>
            </li>
          ))}
        </ul>
      )}

      <ProjectCreateDialog open={open} onOpenChange={setOpen} />
    </div>
  );
}
```

구조/간격 노트:

- 생성은 **별도 페이지가 아니라 Dialog**(`ProjectCreateDialog` / `IssueCreateDialog`)로 띄운다 — 워크플레이스의 지배적 생성 패턴. F. 폼 페이지 참고.
- 카드 항목 간격 `space-y-2`, 카드 내부 패딩 `p-4`.
- 헤더: 풀폭 목록은 제목+우측 버튼을 `<Page.Header title="프로젝트" actions={<Button …/>} />`(`h-14` 정렬)로 두는 것을 권장한다. 헤더 바를 쓰지 않으면 인-플로우 제목은 `pageTitleClass` 로 통일(위 "페이지 틀(Page)" 절). 프로젝트 목록/상세는 이미 적용됨.

> **As-Is 주의**: A-1(테이블)은 `space-y-6` + 패딩 없음, A-2(카드)는 `container mx-auto p-6 space-y-4` 로 간격 스케일이 다르다.
> 같은 "리스트" 의미인데 토큰이 갈리므로 신규 페이지는 한쪽으로 맞추는 것을 권장한다.

### A-3. 긴 목록 — 인피니트 스크롤

길어질 수 있는 목록은 **스크롤 끝에서 자동으로 다음 묶음을 불러온다**(인피니트 스크롤). 「N개 더 보기」 버튼은 쓰지 않는다.

- 목록 끝에 높이 1px sentinel 을 두고 `useLoadMoreSentinel(query, scrollRoot)` 를 단다. 목록이 자기 스크롤 안에 있으면(설정 본문·대화상자·바텀시트) 그 스크롤 요소를 `root` 로 넘긴다 — 뷰포트로 두면 끝에 닿아야 불러온다.
- 불러오는 중에는 목록 아래 「불러오는 중…」(muted, 가운데), 다음 묶음이 실패하면 「다시 시도」 버튼 한 줄(sentinel 은 실패 뒤 멈춘다). 끝에 닿으면 아무것도 붙이지 않는다.
- 검색 중에는 서버가 맞는 것 전부를 한 묶음으로 줄 수 있다(`nextCursor` 없음) — 같은 sentinel 이 그대로 멈춘다.
- **예외 — 구간을 여러 개 쌓은 목록**(이슈 목록 사이클 그룹: 진행 중 → 예정 → 백로그): 자동 로드는 **마지막 구간만**. 그 위 구간은 끝에 「더 보기」 버튼(`LoadMoreFooter manualLabel`)을 두고 눌러야 다음 묶음을 불러온다 — 중간 구간이 스크롤로 자라면 이미 보이는 아래 구간 앞에 행이 끼어들어 순서가 섞인다(WP-876).
- 예: 설정 › AI 비서 › 메모리 — 개인 메모리 행(`AiMemoryCard`, 그릴 행 수 늘리기), 공용 메모리 목록(`SharedMemoryList`, 커서 무한 쿼리), AI가 정리한 기록(`AiMemoryCleanupLog`, 대화상자 스크롤 root).

---

## B. 모듈 셸 + 2차 사이드바

메일·채팅·드라이브·설정처럼 **하나의 앱(모듈) 안에서 여러 하위 페이지를 오가는** 영역은
`*ModuleLayout` 컴포넌트가 좌측 2차 사이드바를 고정하고 `<Outlet />` 으로 하위 페이지를 갈아끼운다.

**실제 적용**: `SettingsModuleLayout`, `MailModuleLayout`, `ChatModuleLayout`, `DriveModuleLayout`

```tsx
// 공통 골격 (예: SettingsModuleLayout)
export function XxxModuleLayout() {
  return (
    <div className="flex h-full min-h-0 flex-1">
      <XxxSidebar />
      <div className="min-w-0 flex-1 overflow-y-auto">  {/* 메일/채팅은 overflow-hidden */}
        <Outlet />
      </div>
    </div>
  );
}
```

사이드바 자체는 `sidebar-link.tsx` 의 공통 클래스를 쓴다.

```tsx
// components/layout/SettingsSidebar.tsx
<aside className="flex w-56 shrink-0 flex-col border-r bg-sidebar/40">
  {/* 앱 타이틀 헤더 — 레일 마크와 높이(h-14) 정렬. 메뉴 접기·고정 버튼이 함께 붙는다(B-0) */}
  <SidebarTitle icon={<Settings className="h-[18px] w-[18px] shrink-0 text-muted-foreground" />}>설정</SidebarTitle>
  <div className="flex-1 overflow-y-auto p-3">
    <GroupLabel>개인 설정</GroupLabel>
    <nav className="space-y-1">
      {PERSONAL_ITEMS.map(({ label, href, icon: Icon }) => (
        <NavLink key={href} to={href} className={sidebarLinkClass}>
          <Icon className="h-4 w-4" /> {label}
        </NavLink>
      ))}
    </nav>
    {isAdmin && (/* 워크스페이스 관리 그룹 — 어드민 전용 */ null)}
  </div>
</aside>
```

구조/간격 노트:

- 사이드바 폭은 `w-56`(설정) — `shrink-0 border-r bg-sidebar/40` 로 고정.
- 사이드바 최상단 타이틀 헤더는 `<aside>` 의 첫 자식 `SidebarTitle`(`sidebarTitleClass` = `h-14 border-b ...`)로 **레일 앱 마크/홈 헤더와 가로 정렬**한다. 신규 모듈 사이드바도 이 높이를 맞춘다.
- 네비 링크는 반드시 `sidebarLinkClass`(활성=`SELECTED_NAV_CLASS` — [01 §1-8](./01-design-tokens.md#1-8-선택-상태-표시-규칙))와 `NavLink` 사용. 직접 스타일링하지 말 것.
- `flex h-full min-h-0` 가 핵심: 셸의 고정 높이를 이어받아 사이드바와 콘텐츠가 각자 스크롤한다.
- `MailModuleLayout` 처럼 모듈 전역 상태(작성 도크 Provider, `MailComposeDock`)가 필요하면 레이아웃에서 Provider 로 감싼다.

### B-0. 왼쪽 메뉴 숨기기와 잠깐 열기 (WP-3398)

데스크톱의 모든 앱 메뉴는 완전히 숨길 수 있고, 숨긴 채로도 본문에서 겹쳐 열 수 있다. 모듈 레이아웃(`ResponsiveModuleLayout`·`MobileSidebarSheet`)이 상태를 갖는다. 모바일·앱 레일·본문 안의 패널(에픽 패널, 프로젝트 「노트」 탭의 목록)은 대상이 아니다.

| 규칙 | 내용 |
|------|------|
| 버튼 자리 | 접기(`PanelLeftClose`)·고정(`Pin`)은 메뉴 제목 줄 오른쪽 끝(`SidebarTitle`), 열기(`PanelLeftOpen`)는 본문 헤더의 제목 왼쪽(`Page.Header` 가 그린다). 화면이 직접 그리지 않는다 |
| 이름 | 「<앱 이름> 메뉴 접기·열기·고정」. 툴팁에 단축키(Ctrl+\\, Mac 은 ⌘+\\)를 함께 적는다 |
| 크기 | 누르는 영역 32px, 터치 44px |
| 숨김 | 메뉴 폭 0 — 띠나 아이콘 줄을 남기지 않는다. 앱마다 기억하고, 창 폭에 따라 저절로 접지 않는다 |
| 잠깐 열기 | 버튼을 눌러야 열린다(호버로 열지 않는다). 본문 위에 겹치고 본문 폭·위치는 그대로다. 저장하지 않는다. 층은 `z-[46]` — 페이지 헤더(45) 위, 대화상자·팝오버(50) 아래 |
| 닫히는 때 | 메뉴 안의 링크나 `data-sheet-dismiss` 버튼, 다른 화면으로 이동, Esc, 바깥 누르기(메일 본문·노트 HTML 같은 본문의 격리 iframe 안도 바깥이다), 초점이 메뉴 밖으로 감(Tab 으로 메뉴 끝을 지나거나 단축키로 AI 를 엶 — 초점은 간 곳에 둔다). 메뉴가 연 ⋯ 메뉴·대화상자는 안쪽으로 본다. 이미 보고 있는 항목을 다시 골라도 닫힌다 — 링크가 아닌 항목은 주소가 안 바뀌면 이동으로 닫히지 않으므로 고른 순간 `useCloseSidebarPeek()` 를, ⋯·계정 같은 드롭다운 항목은 `useCloseSheetAfterMenu()` 를 쓴다. 펼치기·체크박스·⋯ 메뉴를 여닫는 것·메뉴가 직접 그린 대화상자·새 탭으로 여는 클릭·다른 창으로 간 것은 닫지 않는다. 이동하지만 메뉴에서 이어 고를 것이 있으면 `navigate(to, { state: { keepSidebarPeek: true } })` |
| 끌기 | 메뉴 안에 끌기가 있으면 끄는 동안 그 영역에 `data-sidebar-dragging` 을 단다 — 그때의 Esc 는 끌기만 취소한다 |
| 초점 | 열면 메뉴로, 닫으면 여는 버튼으로. 바깥의 입력칸을 눌러 닫았으면 그 입력칸에 둔다. 메뉴의 ⋯ 에서 연 대화상자가 메뉴보다 늦게 닫히면 그때도 여는 버튼으로 온다 |
| 헤더가 없는 화면 | 불러오는 중·오류·빈 화면에는 레이아웃이 본문 위에 `h-14` 줄과 여는 버튼을 대신 그린다. 화면이 따로 할 일은 없다 |
| 헤더가 둘인 화면 | 여는 버튼은 한 화면에 하나다. 안쪽 헤더를 `SidebarOpenerScope` 로 감싼다 |
| 새 항목 점 | 메뉴가 `useSidebarAttention(boolean)` 으로 알린다. **내가 확인하거나 처리할 새 항목**만 대상이다 — 메일 받은편지함 안 읽음, 대화 채널·DM·스레드 안 읽음, 결재 대기, 확인 안 한 필독. 임시 저장·진행 중·즐겨찾기 수는 넣지 않고, 수를 아직 못 읽었으면 점이 없다. 버튼 이름은 「<앱 이름> 메뉴 열기, 새 항목 있음」이 된다 |

---

## B-1. 앱 간 공통 탐색 규칙 (WP-975)

메일·드라이브·노트·이슈·연락처·채팅·캘린더가 「지금 어디인가」·「어디서 찾는가」·「무엇을 골랐는가」를 같은 방식으로 보이게 하는 규칙이다. 2026-10-26 조사(앱별 차이)와 사람 확인을 거쳐 확정했다. 지금 코드와 다른 곳은 To-Be 이며, 맞추는 일은 아래 「적용 현황」 이슈로 나뉘어 있다.

### 브레드크럼

| 규칙 | 내용 |
|------|------|
| 위치 | 데스크톱은 `Page.Header` 의 `leading`(제목 자리). **경로가 곧 제목**이라 `title` 을 따로 두지 않는다. 헤더 아래 별도 줄은 두지 않는다 |
| 구분자 | `ChevronRight`(14px, `text-muted-foreground`) 하나. `›`·`/` 글자는 쓰지 않는다 |
| 시작점 | 앱 안의 최상위 단위 — 프로젝트(이슈), 공간(노트·드라이브), 메일함(메일), 조직 루트(연락처 조직도). 앱 이름은 넣지 않는다(2차 사이드바 앱 타이틀이 이미 보인다). 사이드바 구역 이름(메일 「내 메일함」)도 열 수 있는 장소가 아니라 넣지 않는다 — `프로젝트 › 견적` |
| 항목 | 마지막(현재) 항목만 텍스트(`text-foreground font-semibold` — 제목 무게), 나머지는 모두 이동 링크(`text-muted-foreground hover:text-foreground`). 지금 위치를 모를 때(폴더를 옮긴 직후·경로 조회 실패)는 `currentMissing` 으로 마지막 항목도 `aria-current` 없이 상위 단계 링크로 그린다(WP-3589). 주소 링크(`to`)가 아니라 동작(`onSelect`)으로 옮기는 경로는 현재 항목도 같은 모양의 단추(`aria-current`, 눌러도 이동 없음)로 그려 키보드 초점을 지킨다 |
| 접기 | 4단계를 넘거나 폭이 모자라면 시작점·마지막은 남기고 가운데를 `…` 메뉴로 접는다. 그래도 현재 항목이 몇 글자(56px)도 못 받을 만큼 좁으면 시작점까지 접어 `… › 현재` 만 남긴다(WP-979) |
| 모드 | 검색·휴지통처럼 위치가 아닌 모드에서도 숨기지 않고, 모드 이름을 마지막 항목으로 둔다. 검색 범위가 지금 위치면 위치를 남기고 뒤에 붙이고(메일 `프로젝트 › 견적 › 검색 결과`), 범위가 공간 전체면 공간 뒤에 바로 붙인다(드라이브 `디자인 공간 › 검색 결과`·`디자인 공간 › 휴지통`). 앞 항목을 누르면 모드를 나간다 |
| 끌어다 놓기 | 경로 항목이 놓을 곳(드라이브 폴더 이동 등)이면 헤더 경로 항목에 그대로 붙인다 — `Breadcrumb` 의 `renderItem` 으로 항목을 앱이 그린다 |
| 주소 없는 이동 | 주소가 아닌 상태로 옮겨 다니는 화면(드라이브)은 항목에 `onSelect` 를 준다 — 링크 대신 버튼이 되고 `…` 메뉴에서도 같은 동작을 부른다 |
| 컴포넌트 | 공용 `Breadcrumb`(`components/layout/`)을 쓴다 — 연락처(WP-977)에서 만들고 다른 앱(WP-979)으로 넓힌다. 앱마다 경로를 직접 그리지 않는다 |

### 모바일 헤더와 ‹(뒤로)

- 헤더는 「‹ 현재 이름」 한 줄이다 — 경로 전체는 넣지 않는다.
- 예외: 드라이브는 모바일·채널 서랍(헤더 없는 임베드)에서 목록 위 작은 경로 줄(`드라이브 › … › 2026`)을 둔다. 줄은 공용 `Breadcrumb variant="row"` 로 그리고 접기 규칙은 헤더 경로와 같다(4개를 넘거나 폭이 모자라면 중간 단계를 「…」 메뉴로 접는다, WP-3536) — ‹ 는 기록상 뒤로라 상위 폴더로 바로 가는 길이 이 줄뿐이고, 서랍은 헤더가 없다(WP-979 확인).
- ‹ 는 **기록상 뒤로** 간다(시스템 뒤로 제스처와 같은 곳). 링크로 바로 들어와 돌아갈 기록이 없을 때만 **경로상 한 단계 위**(상위 폴더·상위 조직·공간 등)로 간다. 기록 판정은 `useMobileBack`·`lib/mobile/routes.ts` 를 쓴다.

### 검색과 필터

목록을 **좁히는** 입력(필터)과 어디 있는지 모르는 것을 **찾는** 입력(검색)은 하는 일이 달라 모양·말·자리로 나눈다(WP-1352). 한 화면에서 둘이 같은 돋보기·「검색」으로 보이면 사용자는 지금 목록을 좁히는지 전체에서 찾는지 알 수 없다.

| | 필터 | 검색 |
|---|---|---|
| 하는 일 | 지금 보는 목록을 좁힌다 | 어디 있는지 모르는 것을 앱 전체(또는 여러 앱)에서 찾는다 |
| 자리 | **목록 바로 위** 필터 칸. 필터 줄이 있는 목록(이슈)은 필터 줄 첫 칸 | 상단 검색(앱 셸) |
| 모양 | 깔때기 `Funnel` — `FilterInput`(`components/ui/filter-input.tsx`) | 돋보기 `Search` — `SearchInput`(`components/ui/search-input.tsx`), 상단 검색 쪽에만 |
| 말 | 자리표시는 **기준만** 쓴다(예: 「이름·이메일」·「제목」) — 동사를 붙이지 않는다. 좁힌다는 뜻은 깔때기가 맡는다. 기준을 말하기 어려우면 「필터」. 키워드 칸의 × 는 「입력 지우기」(줄 전체를 푸는 「필터 지우기」와 이름이 겹치지 않게). 필터에 「찾기」·「검색」 말을 쓰지 않는다 | 「검색」·「검색어 지우기」 |
| 결과 | 같은 목록이 그 자리에서 줄어든다(화면을 옮기지 않는다) | 결과 화면·목록으로 옮겨 간다 |

**필터 칸 규칙**

| 규칙 | 내용 |
|------|------|
| 자리 | 목록 바로 위(`Page.Body` 첫 줄). 폭은 `FilterLine` 이 정한다(규칙 4). **2차 사이드바에는 두지 않는다** — 사이드바는 「어디를 볼지」, 필터는 「그 안에서 좁히기」 |
| 범위 | 그룹·폴더·라벨 같은 보기를 연 채 필터하면 **그 보기 안에서** 좁힌다. 필터 칸 앞에 범위 칩(`재경팀 ×`)을 두고, 칩 × 나 결과 아래 「전체에서 찾기」로 범위를 푼다 |
| 입력 | 로컬 draft + `useDebounceValue(value, 300)` → URL `?q`(history replace). 바깥에서 `q` 가 바뀌면(뒤로 가기) draft 를 맞춘다. URL 에 직접 묶으면 한글 조합이 끊긴다(WP-974) |
| 컴포넌트 | `FilterInput`. `<input type="search">` 를 직접 쓰지 않는다. 길이 상한은 검색어와 같다(`SEARCH_QUERY_MAX_LENGTH`, WP-732 — 필터 값도 서버로 간다) |
| 모바일 | 목록 바로 위에 **늘 보이는** 필터 칸을 둔다(헤더 뒤에 숨기지 않는다). 좁은 폭에서는 자리표시가 잘리므로 기준을 짧게 쓴다(예: 「이름·이메일·회사·부서」보다 「이름·이메일」). 헤더 돋보기는 전체 검색으로 간다. ⋯ 메뉴나 ☰ 시트 안에 넣지 않는다 |

**검색 도메인**: 검색은 도메인으로 나눈다 — 앱 분리까지는 아니지만 나중에 떼어 낼 수 있게 웹은 `components/search/`, 서버를 만들면 `search` 패키지에 둔다. 다른 앱 코드는 검색 내부에 직접 기대지 않는다.

> 목록 화면의 `SearchInput` → `FilterInput` 전환은 아래 「적용 현황」 WP-1351 하위 스토리에서 한다(메일·연락처·작업 WP-1355, 드라이브 WP-1356, 모바일 헤더 돋보기 WP-1354). 그 전까지는 옛 규칙으로 만든 화면이 남아 있다 — 헤더 오른쪽 `SearchInput`, 모바일 「헤더 🔍 → 입력 펼침 + 취소」(연락처 WP-976 등). 새 화면은 이 규칙을 따르고, 옛 화면을 선례로 삼지 않는다.
>
> 모바일 헤더 돋보기(WP-1354): 탭 첫 화면 헤더의 알림 벨 왼쪽 🔍(`MobileSearchButton`)는 `openSearchPalette()` 로 통합 검색을 **전체 화면**으로 연다(그리는 곳은 휴대폰 셸의 `SearchPaletteHost` 하나). 맨 위 입력 + 「취소」, 아래 종류 탭(넘치면 가로로 밂)·결과. 열림은 히스토리 항목 하나에 묶여 뒤로 가기로 검색만 닫히고, 결과로 이동하면 그 항목을 대체해 이동한 화면에서 뒤로 가면 검색 전 화면이다. 벨이 없는 화면(알림·탭 편집)에는 두지 않는다.

### 필터 줄 (WP-1355)

목록 위 필터는 화면마다 짜지 않고 공통 `FilterLine`(`components/filter/FilterLine.tsx`)으로 놓는다. 호출부는 슬롯(`keyword`·`chips`·`clear`·`end`)만 채운다. **지금 화면에 있는 컨트롤만 옮긴다 — 도입하려고 새 필터를 만들지 않는다.**

| # | 규칙 | 내용 |
|---|------|------|
| 1 | 한 줄 | 페이지 헤더와 목록 사이에 필터 줄은 **하나**. 줄이 둘이 되면 「어느 줄이 뭐지」가 된다. 같은 줄 높이(줄 `h-9`, 칩 `h-8`). 예외: 키워드·칩·끝 묶음이 한 줄에 안 들어가면 끝 묶음(보기·정렬·그룹·필터 지우기)만 둘째 줄 오른쪽으로 내려간다(규칙 5) |
| 2 | 순서 | `[키워드] [칩…]  ····  [끝 묶음]`. 왼쪽은 「무엇을 좁히나」, 오른쪽 끝은 「어떻게 보나」(정렬·그룹·보기 전환·동기화 상태). 좁히는 것과 보는 방식을 섞지 않는다 |
| 3 | 키워드가 맨 앞 | 늘 보이는 `FilterInput`(깔때기)이 **항상 첫 칸**이다. 범위 칩(`재경팀 ×`)도 키워드 뒤. 자리표시는 **대상 필드만**(「제목·보낸사람」) — 동사(검색·거르기)를 쓰지 않는다. 돋보기는 상단 검색 전용 |
| 4 | 폭 | 키워드 칸은 데스크톱 기본 `w-64`, 좁으면 `min-w-40`(160px)까지만 줄어든다 — 줄의 남는 폭을 먹지 않고 칩도 밀려나지 않게. 폭은 `FilterLine` 이 정하며 호출부가 바꾸지 않는다. 줄이 672px 미만이면(모바일·좁은 칸) 전폭 |
| 5 | 넘침 | **칩은 늘 다 보인다.** 줄이 모자라면 키워드 칸이 먼저 줄고(256→160px), 그래도 모자라면 **끝 묶음(보기·정렬·그룹·필터 지우기)만 둘째 줄 오른쪽으로 내려간다**(칩을 가리지 않는다). 칩 묶음이 줄 폭 자체보다 넓을 때만 줄바꿈하지 않고 **칩 묶음만** 가로 스크롤한다. 스크롤바는 숨기므로 **넘쳐 더 있으면 오른쪽 끝에 페이드**를 띄우고 끝에 닿으면 없앤다. 오른쪽 끝 묶음 자체는 줄지 않는다 |
| 6 | 적용 중 | 걸린 칩은 강조색 + 값 요약, ×는 그 칩만 해제. 키워드·칩이 하나라도 걸리면 「필터 지우기」를 보이고, 없으면 숨긴다(정렬·보기는 유지). 「필터 지우기」는 `clear` 슬롯에 두어 칩 스크롤 밖, 줄 맨 끝(정렬·보기 뒤)에 고정한다 — 스크롤로 사라지지 않는다 |
| 7 | 빈 결과 | 필터가 걸린 빈 목록은 「조건에 맞는 항목이 없습니다」 + **[필터 지우기]**. 걸린 필터가 없는 빈 목록은 일반 빈 상태 문구 |
| 8 | 좁은 줄(<672px) | 분기는 뷰포트가 아니라 **필터 줄 자신의 폭**(컨테이너 쿼리 `@2xl`, 672px)이다 — 모바일뿐 아니라 데스크톱의 좁은 칸(메일 목록 448px 등)도 같다. **두 층 한 덩어리**: ① 키워드 **전폭 한 줄** ② 그 아래 칩 + 끝 묶음을 **한 줄 가로 스크롤**(스크롤바 숨김, 줄바꿈 없음). 칩을 시트로 보내지 않는다. 칩·끝 묶음이 없으면 ②를 그리지 않는다. 키워드 칸을 헤더 🔍·⋯ 메뉴 안에 숨기지 않는다 |
| 9 | 입력·URL | 키워드는 로컬 draft + 300ms 디바운스 → URL `?q`(replace), 한글 조합 중에는 URL 에 직접 묶지 않는다(WP-974). 적용은 즉시(적용 버튼 없음). **URL 에 담는 것은 `?q` 하나**가 기본이다. 칩 값(`?status=a,b`)까지 URL 에 두면 새로고침·공유·뒤로 가기에서 유지되므로 **권장**하나 화면별 파라미터 설계가 필요해 필수는 아니다 |
| 10 | 하나의 컴포넌트 | 줄은 `FilterLine` 으로 만든다. 슬롯 밖 요소를 줄에 직접 끼우지 않는다 |

접근성: 줄 루트는 `role="toolbar"`·`aria-label="필터"`. 결과 개수가 바뀌면 `role="status"` 로 읽어 주는 것을 권장한다.

```tsx
<FilterLine
  keyword={<FilterInput placeholder="제목·보낸사람" value={q} onChange={setQ} />}
  chips={<QuickFilterBar ... />}
  end={<SortMenu ... />}
/>
```

**근거(출처)**
- GitHub Primer — [Filter 시나리오 패턴](https://primer.style/product/scenario-patterns/filter): 필터는 걸러지는 내용 바로 위, 상태는 URL 에, 빈 결과에서 되돌리기를 분명히, 개수 변화는 `role="status"`.
- Carbon — [Filtering 패턴](https://carbondesignsystem.com/patterns/filtering/): 칩이 적은 목록은 즉시 적용, 적용 개수 표시, 전체 지우기, 여러 범주를 메뉴 안에 숨기지 않기.
- Carbon — [데이터 표 도구줄](https://carbondesignsystem.com/components/data-table/guidelines/): 도구줄 동작은 5개 이하, 넘치면 오버플로.
- Shopify Polaris — [IndexFilters](https://shopify.dev/docs/apps/build/app-home/migrate-from-polaris-react/index-filters): 검색·필터·정렬을 한 컴포넌트·한 줄로.
- Jira 보드 필터(우리 이슈 화면 `QuickFilterBar`, WP-1020)가 이미 같은 모양: 키워드 → 빠른 필터 칩 → 오른쪽 그룹·보기.

### 사이드바 선택

- 사이드바 항목은 **누르면 이동**하고 이전 선택은 저절로 풀린다(`aria-current="page"`, `SELECTED_NAV_CLASS`). 같은 항목을 다시 눌러 해제하는 토글로 만들지 않는다.
- 한 항목을 골랐다고 **다른 항목·검색을 잠그지 않는다**. 같은 사이드바의 유형 필터와 그룹(예: 연락처 전체·멤버·외부·즐겨찾기 / 조직도·내 그룹)은 하나의 「보기」 목록으로 보고, 하나를 누르면 그것만 선택된다.
- 예외: 여러 개를 동시에 보이고 숨기는 목록(캘린더 표시)은 체크박스로 하고 선택 표시를 쓰지 않는다.

### 관리 동작(추가·수정·삭제)

| 입력 | 규칙 |
|------|------|
| 데스크톱(마우스) | 행 동작은 hover 때 나타나는 **⋯ 메뉴 하나**로 모은다. 자주 쓰는 1~2개만 아이콘으로 꺼낼 수 있다(메일 보관·삭제). 섹션에 항목을 더하는 ＋ 는 섹션 제목 줄 오른쪽 |
| 터치(coarse pointer, 태블릿 포함) | `TouchRowActionsMenu` 로 ⋯ 를 **늘 보인다**. CSS 로만 상시 노출하거나 hover 전용으로 두지 않는다 |
| 휴대폰 | ⋯ → `MobileActionSheet`. 길게 누르기는 다중 선택 같은 보조 수단이고, 유일한 진입점으로 두지 않는다 |

### 모바일 사이드바

사이드바의 성격으로 고른다(겉모양 통일보다 「탭을 눌러 자주 하는 일까지의 탭 수」가 우선).

| 사이드바가 | 방식 | 앱 |
|-----------|------|----|
| **들어갈 곳 목록**(채널·폴더·페이지·프로젝트) | `ResponsiveModuleLayout` — 탭 첫 화면이 목록 | 채팅·노트·드라이브·이슈 |
| **같은 목록의 보기·필터 전환**(폴더·유형·그룹·표시) | ☰ `MobileSidebarSheet` — 탭 첫 화면이 기본 보기의 내용 | 메일·연락처·캘린더 |

시트는 모듈 레이아웃(`*ModuleLayout`)이 감싼다 — 페이지가 직접 감싸지 않는다.

### 적용 현황

| 이슈 | 범위 |
|------|------|
| WP-976 | 연락처 — 그룹 토글·잠금 제거, 검색창 헤더 이동·범위 칩, 모바일 🔍 |
| WP-977 | 연락처 — 조직도 팀 화면 브레드크럼, 공용 `Breadcrumb` |
| WP-978 | 연락처 — 조직도 카드 정리·⋯ 메뉴 |
| WP-979 | 메일·드라이브·노트·이슈 브레드크럼(메일 클릭·구분자, 드라이브 위치·모드, 노트 공간 시작점) |
| WP-1351 | 통합 검색 개선 — 검색과 필터 구분 규칙·`FilterInput`(WP-1352), 목록 화면 필터 칸 전환·상단 검색(하위 WP-1352~1360) |
| WP-1355 | 필터 줄 `FilterLine` 규칙 + 메일·연락처·작업 목록의 목록 검색을 늘 보이는 키워드 필터로 전환 |
| [13-migration-backlog](./13-migration-backlog.md) P1 | 드라이브 검색 URL 반영, 터치 ⋯ 정리(이슈·캘린더·드라이브 공간·메일), 노트 ‹ 대체 경로 |

---

## C. 마스터-디테일 페이지

좌측 목록(마스터) + 우측 상세(디테일)를 한 화면에서 동시에 보는 패턴이다.
모듈 셸(B)의 `<Outlet />` 안쪽에 들어가며, 셸 높이를 `h-full min-h-0` 로 이어받아 좌/우가 독립 스크롤한다.

**실제 적용 페이지**: `MailInboxPage`(목록↔본문), `ContactsPage`(목록↔상세), `DrivePage`(목록↔파일 상세), `ChannelPage`(메시지↔스레드 패널)

### C-1. 목록 ↔ 본문 (메일)

```tsx
export function MailInboxPage() {
  const [selectedId, setSelectedId] = useState<number | null>(null);
  // ...accountId / folder / search 는 URL SearchParams 가 source of truth

  return (
    <div className="flex h-full min-h-0">
      {/* 목록 (마스터) — 모바일에선 전체폭, lg 이상에서 최대 max-w-md */}
      <div className="flex min-w-0 flex-1 flex-col border-r lg:max-w-md" data-testid="mail-list">
        {/* 툴바: 폴더 토글 + 새 메일 + 동기화 + 검색 */}
        <div className="flex flex-col gap-2 border-b p-3">
          {/* ... */}
        </div>

        {/* 목록 본체 — 자체 스크롤 */}
        <div className="flex-1 overflow-y-auto">
          {messages.map((m) => (
            <MessageRow key={m.id} m={m} active={selectedId === m.id} onSelect={() => setSelectedId(m.id)} />
          ))}
        </div>
      </div>

      {/* 본문 (디테일) — lg 미만에서는 숨김(목록만 노출) */}
      <div className="hidden min-w-0 flex-1 lg:block" data-testid="mail-detail-pane">
        <MessageDetailPanel messageId={selectedId} /* ... */ />
      </div>
    </div>
  );
}
```

**안 읽음 표시 (WP-155)** — 목록 행은 굵기(보낸사람 `font-semibold`·제목 `font-medium`) + 행 왼쪽 3px `bg-primary` 막대(`absolute inset-y-0 left-0`, `aria-hidden`)로 구분한다. 홈 위젯처럼 좁은 행은 같은 색의 `bg-primary` 점을 쓴다. 글자색은 바꾸지 않는다 — 행 안의 AI 배지(`ai-accent`)와 색이 경쟁하지 않게 하기 위함이고, `ai-accent` 는 AI 의미 전용이라 안 읽음 표식에 쓰지 않는다.

### C-2. 본문 ↔ 보조 패널 (채팅 스레드)

```tsx
export default function ChannelPage() {
  const [openThreadId, setOpenThreadId] = useState<number | null>(null);

  return (
    <div className="flex h-full min-h-0">
      {/* 채널 본문 컬럼 — 헤더 / 스크롤 영역 / 작성기 수직 스택 */}
      <div className="flex h-full min-h-0 flex-1 flex-col">
        <ChannelHeader channel={channel} /* ... */ />
        <MessageScrollArea depKey={/* ... */}>
          <MessageList messages={messages} onOpenThread={setOpenThreadId} /* ... */ />
        </MessageScrollArea>
        <MessageComposer disabled={channel.archived} onSend={/* ... */} />
      </div>

      {/* 스레드 패널 — 선택 시에만 우측에 렌더 */}
      {openThreadParent && (
        <ThreadPanel parent={openThreadParent} onClose={() => setOpenThreadId(null)} /* ... */ />
      )}
    </div>
  );
}
```

구조/간격 노트:

- 최상위는 항상 `flex h-full min-h-0`. 자식 패널은 `min-w-0 flex-1` 로 폭을 나누고, **스크롤은 안쪽 영역**(`flex-1 overflow-y-auto`)이 담당한다. `min-w-0` 누락 시 긴 텍스트가 flex 컬럼을 밀어내므로 필수.
- 마스터 목록 폭 제한: 메일은 `lg:max-w-md`. 디테일은 `flex-1`(나머지 전부).
- **선택 상태는 로컬 `useState`**(`selectedId`/`openThreadId`)로, 필터/계정/폴더 같은 공유 상태는 **URL SearchParams**로 둔다(메일의 `?folder`, `?q`).
- 반응형: 좁은 화면(`lg` 미만)에선 디테일 패널을 `hidden` 처리하고 목록만 보인다. 보조 패널(스레드)은 조건부 렌더(없으면 본문이 전체폭).
  - 메일·연락처·드라이브의 마스터-디테일은 **`lg` 미만에서 제자리 전환**(목록 표시 중 항목 선택 → 목록 숨김 + 상세 전체폭, 상세 헤더는 「‹ 이름」 한 줄)을 추가로 적용한다. ‹ 동작은 §B-1 「모바일 헤더와 ‹」.
- 선택 없음/로딩/에러 빈 상태는 디테일 패널 내부에서 안내 문구로 처리(메일 "메일을 선택하세요"). [06-feedback-states.md](./06-feedback-states.md) 참고.
- 풀폭 페이지이므로 페이지 헤더는 `Page.Header`(`h-14`·`border-b`)로 두면 사이드바 헤더와 한 선 정렬된다(위 "페이지 틀(Page)" 절). **메일·연락처·드라이브·채팅 헤더 표준화 완료**(#113, 2026-06-06).
  - 드라이브: 전폭 `Page.Header`(**title 없음** — 경로가 위치 표시자 역할, actions=통합 검색·새 폴더·업로드·휴지통)의 `leading` 에 **공간부터의 폴더 경로**를 둔다(`GET /drive/folders/{id}/path`로 폴더 경로 조회, 공용 `Breadcrumb` 접기). 검색·휴지통에서도 숨기지 않고 `공간 › 검색 결과`·`공간 › 휴지통` 으로 보인다(§B-1, WP-979). 모바일·채널 서랍은 헤더 아래 작은 경로 줄을 그대로 둔다(§B-1 「모바일 헤더」 예외). 검색 입력 1개가 파일명 검색(space-scoped)과 콘텐츠 검색(하이브리드, 동일하게 현재 공간으로 스코프)을 동시 실행하고, 결과를 "파일명 일치"/"내용 일치" 두 그룹으로 나눠 보여준다(그룹 소제목은 `text-xs font-semibold text-muted-foreground`). AI Overview 진입 버튼(`bg-ai-accent-subtle text-ai-accent`)은 콘텐츠 일치가 있을 때만, 풀페이지에서만 노출(embedded 드로워는 공간 협소로 숨김).
  - 채팅 `ChannelHeader`/`DmHeader`: `Page.Header` 로 이전 — 본문 안 스레드 칼럼은 `subPaneHeaderClass`(34px) 소제목 줄을 쓴다. 메시지 입력창(composer) 좌우 여백은 데스크톱 16px, 모바일은 기존 12px 유지.
  - 위키: 경로는 `Page.Header` 의 `leading` 으로 두고, AI 칩 클램프는 헤더가 처리한다(위키 개별 우회 제거).

---

## D. 상세 페이지 (사이드바형)

단일 리소스의 본문(메인) + 메타데이터/인라인 편집(우측 aside)을 2열 그리드로 배치하는 패턴이다.
워크플레이스의 대표 상세 화면인 **이슈 상세**가 이 형태다(탭 기반이 아니라 그리드 기반).

**실제 적용 페이지**: `IssueDetailPage`

```tsx
export default function IssueDetailPage() {
  const { key = '', number = '' } = useParams();
  const { data, isLoading } = useIssue(key, Number(number));

  if (isLoading) return <p className="container mx-auto p-6 text-muted-foreground">로딩 중…</p>;
  if (!data) return <p className="container mx-auto p-6 text-destructive">이슈를 찾을 수 없습니다</p>;

  return (
    <div className="container mx-auto p-6 grid grid-cols-1 lg:grid-cols-[1fr_280px] gap-6">
      {/* 메인 컬럼 — 헤더 / 본문 / 자식 / 코멘트 / 챗 */}
      <div className="space-y-4">
        <div>
          <p className="text-sm font-mono text-muted-foreground">{summary.projectKey}-{summary.number}</p>
          <div className="flex items-center gap-3 flex-wrap">
            <IssueTypeSelectPopover /* ... */ />
            <h1 className="text-2xl font-semibold">{summary.title}</h1>
            {/* 헤더 우측 액션: 구독 토글 / 삭제 */}
            <Button variant="outline" size="sm" /* watch toggle */>구독</Button>
            <Button variant="outline" size="sm" onClick={onDelete}>
              <Trash2 className="h-4 w-4 mr-1" /> 삭제
            </Button>
          </div>
        </div>
        <article className="prose dark:prose-invert max-w-none whitespace-pre-wrap">{body}</article>
        <IssueChildrenSection /* ... */ />
        <IssueCommentList /* ... */ />
        <IssueChatSection /* ... */ />
      </div>

      {/* 우측 aside — 인라인 편집 메타 패널 */}
      <aside className="space-y-4">
        <div className="space-y-1">
          <label className="text-sm text-muted-foreground">상태</label>
          <IssueStatusSelect value={summary.status} onChange={(v) => patch({ status: v })} />
        </div>
        <div className="space-y-1">
          <label className="text-sm text-muted-foreground">우선순위</label>
          <IssuePrioritySelect value={summary.priority} onChange={(v) => patch({ priority: v })} />
        </div>
        {/* 담당자 / 라벨 / 사이클 / 첨부 / 의존성 / 커스텀필드 / 활동 ... 각 섹션 */}
      </aside>
    </div>
  );
}
```

구조/간격 노트:

- 레이아웃: `grid grid-cols-1 lg:grid-cols-[1fr_280px] gap-6` — 메인 가변폭 + **고정 280px aside**. 모바일은 1열로 떨어진다.
- 메인/aside 내부 모두 `space-y-4`.
- aside 의 메타 항목은 `<div className="space-y-1"><label .../> <Control/></div>` 패턴으로 라벨+컨트롤을 1쌍씩 쌓는다.
- **인라인 편집(즉시 저장)**: 필드 변경마다 `patch()`(단일 필드 `mutateAsync`) → 성공 토스트 → invalidate 로 재조회. "저장" 버튼 없는 낙관적 UX.
- 헤더 메타 줄은 `flex items-center gap-3 flex-wrap` 로 제목+배지+액션을 한 줄에 흘려놓는다. 풀폭 상세는 이 헤더를 `Page.Header`(`h-14`·`border-b`, `leading`/`meta`/`actions` 슬롯)로 표준화해 사이드바 헤더와 정렬할 수 있다(위 "페이지 틀(Page)" 절). 이슈 상세는 이미 적용됨.
- 상태 배지(차단됨 등)는 `bg-destructive/15 text-destructive` 형태의 인라인 칩. 공통 Badge 사용은 [04-components.md](./04-components.md) 참고.

> **As-Is 주의 — 삭제 확인**
> `IssueDetailPage`·`ProjectSettingsPage` 는 브라우저 기본 `confirm()` 으로 삭제를 확인한다.
> 디자인 일관성을 위해 공통 확인 다이얼로그(AlertDialog 기반)로 통일하는 것이 To-Be.
>
> **As-Is 주의 — 상세 컨테이너 갈래**
> "상세" 가 한 형태가 아니다. 이슈 상세는 본문+aside 의 **2열 그리드형**(`container mx-auto p-6 grid ...`),
> 어드민 상세(`UserDetailPage`)는 폼에 가까운 **단일 컬럼 Card 형**(`mx-auto max-w-2xl space-y-6` + `Card`)이다.
> 즉 메타 편집이 많은 리소스는 그리드형(D), 정보 표시·소수 편집은 Card 형(E 에 가까움)을 쓴다.
> 탭(`Tabs`)으로 정보를 나누는 상세 패턴은 워크플레이스에 아직 정착하지 않았다.

---

## E. 설정/폼 페이지

리소스 정보를 편집하는 폼 화면. `react-hook-form` + `zod`(`@hookform/resolvers`)로 검증하고,
shadcn `Card` 로 섹션을 나누며, 항목은 공통 `FormField` 로 감싼다.

**실제 적용 페이지**: `ProfileSettingsPage`(인라인 폼), `ProjectSettingsPage`(인라인 폼).
`AssistantSettingsPage` 는 같은 컨테이너 셸(`mx-auto max-w-2xl space-y-6 p-6`)을 쓰되,
폼 본체를 섹션 컴포넌트(`PersonalAssistantSection`)로 분리한다.

> **As-Is 주의 — `MailSettingsPage` 는 이 절 대상이 아님**
> `MailSettingsPage`(`/settings/mail`)는 계정이 N개일 수 있는 **리스트/스캔 목적** 화면이라
> 폼이 아니라 [Content Area 최대 너비 — 설정 하위 페이지 폭 규칙](./03-spacing-layout.md#설정settings-하위-페이지-폭-규칙-674)에 따라
> 풀폭(`SettingsPage width="full"`) + bordered table 로 구현한다(#674). 참조 구현은 아래 D 절의 `TokenSettingsPage`.

```tsx
export default function ProfileSettingsPage() {
  const profileForm = useForm<UpdateProfileFormData>({
    resolver: zodResolver(updateProfileSchema),
    defaultValues: { name: '', email: '' },
  });

  const onSubmit = async (data: UpdateProfileFormData) => {
    try {
      await usersApi.updateMe({ name: data.name, email: data.email || undefined });
      toast.success('프로필이 업데이트되었습니다.');
    } catch (error) {
      profileForm.setError('root', { message: extractApiError(error, '입력값을 확인하세요.') });
    }
  };

  const { isSubmitting } = profileForm.formState;

  // 저장 중의 제출은 handleSubmit 을 부르기 전에 무시한다 — 09-form-patterns.md 「저장 중 제출 단추」
  const submittingRef = useRef(false);
  const submitOnce = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (submittingRef.current) return;
    submittingRef.current = true;
    void profileForm.handleSubmit(onSubmit)(e).finally(() => {
      submittingRef.current = false;
    });
  };

  return (
    <div className="mx-auto max-w-2xl space-y-6 p-6">
      <h1 className="text-[28px] leading-[36px] font-semibold tracking-tight">프로필</h1>

      <Card>
        <CardHeader>
          <CardTitle>프로필 정보</CardTitle>
        </CardHeader>
        <CardContent>
          <form onSubmit={submitOnce} className="space-y-4">
            <FormField label="이름" htmlFor="profile-name" error={profileForm.formState.errors.name?.message}>
              <Input id="profile-name" type="text" maxLength={100} {...profileForm.register('name')} />
            </FormField>
            <FormField label="이메일" htmlFor="profile-email" error={profileForm.formState.errors.email?.message}>
              <Input id="profile-email" type="email" placeholder="email@example.com" {...profileForm.register('email')} />
            </FormField>
            {/* 폼 전역 에러는 root 로 노출 */}
            {profileForm.formState.errors.root && (
              <p className="text-sm text-destructive">{profileForm.formState.errors.root.message}</p>
            )}
            <Button
              type="submit"
              aria-disabled={isSubmitting || undefined}
              aria-busy={isSubmitting || undefined}
              className={cn(isSubmitting && ['cursor-progress', BUSY_PRIMARY_CLASS])}
            >
              {isSubmitting ? '저장 중...' : '저장'}
            </Button>
          </form>
        </CardContent>
      </Card>

      <Separator />

      {/* 독립된 의미 단위(비밀번호 변경 등)는 별도 Card + 별도 useForm 으로 분리 */}
      <Card>
        <CardHeader><CardTitle>비밀번호 변경</CardTitle></CardHeader>
        <CardContent>{/* passwordForm ... */}</CardContent>
      </Card>
    </div>
  );
}
```

구조/간격 노트:

- 컨테이너(설정 영역(후속 이전 전) 현행): 위 예시의 `mx-auto max-w-2xl space-y-6 p-6` 는 설정 영역 기존 코드 기준이다. 새 폼 페이지는 `<Page width="reading">`(왼쪽 정렬 `max-w-3xl`, `mx-auto` 금지)을 쓰고, 설정 영역도 `Page` 로 옮길 예정이다([13-migration-backlog.md](./13-migration-backlog.md)).
- 섹션 단위로 `Card`(`CardHeader > CardTitle` + `CardContent`)를 쓰고, 섹션 사이는 `Separator`.
- **관심사가 다른 폼은 각각 별도 `useForm`** 으로 분리(프로필 폼 / 비밀번호 폼). 한 폼에 섞지 않는다.
- 모든 입력은 `FormField`(`label`/`htmlFor`/`error` props)로 감싼다 — `Input` 옆에 수동으로 에러 `<p>` 를 붙이지 말 것.
- 검증 즉시성이 필요한 폼(비밀번호 확인 등)은 `useForm({ mode: 'onChange' })`.
- 제출 버튼은 저장 중에도 `disabled` 로 끄지 않는다. `aria-disabled`·`aria-busy` + 진행 중 라벨("저장 중...")로 알리고, 저장 중의 제출은 처리 함수에서 무시한다. 옅은 색(`BUSY_PRIMARY_CLASS`)을 포함한 상세는 [09 저장 중 제출 단추](./09-form-patterns.md#저장-중-제출-단추)를 따른다.
- 성공은 Sonner 토스트(`toast.success`), 서버 에러는 `setError('root', ...)` 로 폼 상단 인라인 표시(자세히는 [06-feedback-states.md](./06-feedback-states.md)).

> **생성(Create)은 폼 페이지가 아니라 Dialog 가 기본**
> 프로젝트/이슈 생성은 별도 라우트가 아니라 `ProjectCreateDialog`·`IssueCreateDialog`(모달)로 처리한다.
> 풀-페이지 폼은 주로 **편집/설정**에 쓰인다. 새 리소스 생성은 먼저 Dialog 패턴을 검토할 것.

---

## F. 홈 / 캔버스 페이지

AI Native 홈 — 사이드바가 없는 단일 캔버스. 상단 헤더 + 위젯 그리드 + (멀티페이지) 인디케이터로 구성된다.
전역 챗 도크는 셸(`AppLayout`)이 담당하므로 페이지는 콘텐츠만 그린다.

**실제 적용 페이지**: `HomePage` → `HomeShell` / `HomeCanvas`

```tsx
// HomeShell — 헤더(앱 타이틀 + 세션 스위처) + 캔버스
export function HomeShell() {
  return (
    <div className="flex h-full flex-col overflow-hidden">
      {/* 홈 헤더 — 사이드바가 없으므로 이 헤더가 앱 타이틀 담당. h-14·border-b 로 타 모듈과 정렬 */}
      <header className="flex h-14 shrink-0 items-center justify-between border-b px-4">
        <div className={appTitleTextClass}>Smart Workplace</div>
        <SessionSwitcher /* ... */ />
      </header>
      <div className="relative flex-1 overflow-hidden">
        <HomeCanvas pages={session.pages} activeIndex={session.activeIndex} onSelectPage={session.setActive} />
      </div>
    </div>
  );
}

// HomeCanvas — 위젯 그리드 + 페이지 인디케이터
export function HomeCanvas({ pages, activeIndex, onSelectPage }: Props) {
  const active = pages[activeIndex];
  return (
    <div className="flex h-full flex-col">
      <div className="flex-1 overflow-auto p-6">
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          {active?.widgets.map((w) => {
            const Widget = getWidget(w.spec.type);
            return Widget ? (
              <Suspense key={w.id} fallback={<Skeleton className="h-32 w-full" />}>
                <Widget params={w.spec.params} />
              </Suspense>
            ) : null;
          })}
        </div>
      </div>
      {/* 멀티페이지일 때만 하단 도트 인디케이터 */}
      {pages.length > 1 && (
        <div className="flex justify-center gap-2 py-2">{/* dots, 활성=bg-ai-accent */}</div>
      )}
    </div>
  );
}
```

구조/간격 노트:

- 홈도 셸 높이를 잇기 위해 `flex h-full flex-col overflow-hidden`.
- 헤더는 `h-14 border-b px-4` — 다른 모듈의 2차 사이드바 타이틀 헤더와 **반드시 같은 높이**로 가로 정렬한다(`appTitleTextClass` 공유).
- 위젯 그리드: `grid grid-cols-1 gap-4 md:grid-cols-2`, 캔버스 패딩 `p-6`.
- 위젯은 **레지스트리(`getWidget`)로 동적 로드** + `Suspense` 폴백 `Skeleton`. 위젯을 늘릴 때 페이지를 고치지 말고 레지스트리에 등록한다.
- AI 강조 색은 전용 토큰 `bg-ai-accent`(인디케이터 활성 등) 사용.

---

## 패턴 선택 가이드

| 상황 | 사용할 패턴 | 대표 페이지 |
|------|-------------|-------------|
| 여러 리소스를 검색/페이지네이션과 함께 나열 | **A-1 테이블형** | `UserListPage` |
| 가벼운 목록(설명 카드 위주) | **A-2 카드형** | `ProjectListPage` |
| 한 모듈 안에서 하위 페이지를 오감 | **B 모듈 셸 + 사이드바** | `SettingsModuleLayout` |
| 목록과 상세를 한 화면에서 동시 표시 | **C 마스터-디테일** | `MailInboxPage`, `ChannelPage` |
| 단일 리소스 본문 + 인라인 편집 메타 | **D 상세(사이드바형)** | `IssueDetailPage` |
| 정보/설정을 편집하는 폼 | **E 설정/폼** | `ProfileSettingsPage` |
| 새 리소스 생성 | **Dialog 우선**(E 참고) | `IssueCreateDialog` |
| AI 캔버스 홈 | **F 홈/캔버스** | `HomeShell` |

---

## 현재(As-Is) 공통 문제점 및 개선 방향(To-Be)

| 현재 문제 | 권장 개선 방향 |
|-----------|---------------|
| 최상위 컨테이너가 `container mx-auto p-6` / `space-y-6` / `mx-auto max-w-2xl` 로 갈림 | `Page` 로 통일 — 리스트·보드=`<Page>`(full), 문서·상세·폼=`<Page width="reading">`(왼쪽 정렬 `max-w-3xl`, `mx-auto` 금지), 분할형=`<Page.Body padded={false}>`. 설정 영역은 후속 이전 전까지 `SettingsPage` 현행 |
| 로딩 표현이 `<p>로딩 중…</p>` / `TableSkeletonRows` / `Skeleton` 으로 혼재 | 테이블=`TableSkeletonRows`, 단일 리소스=`Skeleton`, 단순 텍스트 폴백 지양 ([06-feedback-states.md](./06-feedback-states.md)) |
| 제목 타이포가 `text-2xl font-semibold`(projects) vs `text-[28px] leading-[36px] ...`(settings) 로 다름 | 인-플로우 제목 토큰 `pageTitleClass`로 통일(설정·어드민·누락 페이지 적용 완료, #113). 나머지 `text-2xl` 페이지는 기회 있을 때 정리. ([03-spacing-layout.md](./03-spacing-layout.md)) |
| 삭제 확인이 브라우저 `confirm()` (이슈/프로젝트 설정) | 공통 확인 다이얼로그(AlertDialog) 컴포넌트로 통일 |
| 탭형 상세 패턴이 없음(그리드형만 존재) | 탭이 필요한 상세가 생기면 `Tabs` 사용 규약을 별도 정의 |
