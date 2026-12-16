// VersionsPage(WP-888) 권한·빈 상태·접기 분기 — 서버 플래그 viewerCanManageVersions(WP-2264) true 면 만들기·⋯ 메뉴, 아니면 읽기 전용, 삭제는 보관된 행만, 비면 안내 문구.
// 훅을 vi.mock 으로 끊고 분기만 본다(WP-413). 실제 API(MSW)를 지나는 권한·출시 요청은 versionManage.test.tsx, 화면 배선은 E2E(issue-versions.spec.ts)가 맡는다.
import { fireEvent, screen } from '@testing-library/react';
import { Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { renderWithProviders } from '@/test/renderWithProviders';

import type { ProjectResponse } from '../../../types/project';
import type { VersionResponse, VersionStatus } from '../../../types/version';
import { ProjectTabsContext } from '../tabs/ProjectTabsContext';
import VersionsPage from './VersionsPage';

const state = vi.hoisted(() => ({
  versions: [] as unknown[],
  canManage: true,
  type: 'TEAM',
}));

vi.mock('@/hooks/queries/useVersions', () => {
  const mutation = { mutate: vi.fn(), mutateAsync: vi.fn(), isPending: false };
  return {
    useVersions: () => ({ isLoading: false, data: state.versions }),
    useVersionIssueCount: () => ({ isLoading: false, data: { fix: 0, affects: 0, unresolvedFix: 0 } }),
    useCreateVersion: () => mutation,
    useUpdateVersion: () => mutation,
    useReleaseVersion: () => mutation,
    useUnreleaseVersion: () => mutation,
    useDeleteVersion: () => mutation,
  };
});

const ver = (id: number, name: string, status: VersionStatus, extra: Partial<VersionResponse> = {}): VersionResponse => ({
  id, name, description: null, startDate: null, releaseDate: null, status, releasedAt: null,
  progress: { done: 1, inProgress: 0, todo: 1 }, affectsCount: 0, ...extra,
});

function renderPage() {
  return renderWithProviders(
    <Routes>
      <Route
        path="/"
        element={
          // 버전 탭은 탭 레이아웃이 넘기는 프로젝트(컨텍스트)를 읽는다 — 레이아웃 대신 같은 값을 직접 준다(WP-1477).
          <ProjectTabsContext.Provider
            value={{ project: { key: 'WP', name: '워크플레이스', type: state.type, viewerCanManageVersions: state.canManage } as ProjectResponse, openCreate: () => {} }}
          >
            <VersionsPage />
          </ProjectTabsContext.Provider>
        }
      />
    </Routes>,
  );
}

describe('VersionsPage', () => {
  beforeEach(() => {
    state.versions = [];
    state.canManage = true;
    state.type = 'TEAM';
  });

  it('버전이 없으면 안내 문구를 보인다', () => {
    renderPage();
    expect(
      screen.getByText('출시 단위로 이슈를 모으고 진행을 봅니다. 버전을 만들면 이슈에 수정 버전·영향 버전 칸이 생깁니다.'),
    ).toBeInTheDocument();
  });

  it('관리 가능하면 만들기와 행 ⋯ 메뉴가 보이고 요약에 미출시·출시됨 수가 나온다', () => {
    state.versions = [ver(1, 'v1.0', 'RELEASED'), ver(2, 'v1.1', 'UNRELEASED'), ver(3, 'v1.2', 'UNRELEASED')];
    renderPage();
    expect(screen.getByTestId('version-new')).toBeInTheDocument();
    expect(screen.getByTestId('version-menu-2')).toBeInTheDocument();
    expect(screen.getByTestId('version-summary')).toHaveTextContent('미출시 2 · 출시됨 1');
  });

  it('서버 플래그가 false 면 읽기 전용 — 만들기·⋯ 메뉴가 없다', () => {
    state.canManage = false;
    state.versions = [ver(1, 'v1.0', 'UNRELEASED')];
    renderPage();
    expect(screen.queryByTestId('version-new')).not.toBeInTheDocument();
    expect(screen.queryByTestId('version-menu-1')).not.toBeInTheDocument();
    expect(screen.getByText('v1.0')).toBeInTheDocument();
  });

  it('플래그가 없는(구버전 서버) 응답은 읽기 전용으로 본다', () => {
    state.canManage = undefined as unknown as boolean;
    state.versions = [ver(1, 'v1.0', 'UNRELEASED')];
    renderPage();
    expect(screen.queryByTestId('version-new')).not.toBeInTheDocument();
  });

  it('보관한 버전은 접혀 있다가 펼치면 보이고, 삭제는 보관된 행에만 있다', async () => {
    state.versions = [ver(1, 'v1.1', 'UNRELEASED'), ver(2, 'v0.9', 'ARCHIVED')];
    renderPage();
    expect(screen.queryByText('v0.9')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /보관한 버전 1개 보기/ }));
    expect(screen.getByText('v0.9')).toBeInTheDocument();

    // 보관 안 된 행 메뉴 — 삭제 없음.
    fireEvent.pointerDown(screen.getByTestId('version-menu-1'), { button: 0, ctrlKey: false });
    expect(await screen.findByTestId('version-action-archive')).toBeInTheDocument();
    expect(screen.queryByTestId('version-action-delete')).not.toBeInTheDocument();
  });

  it('보관된 행 메뉴에는 복원·삭제가 있다', async () => {
    state.versions = [ver(2, 'v0.9', 'ARCHIVED')];
    renderPage();
    fireEvent.click(screen.getByRole('button', { name: /보관한 버전 1개 보기/ }));
    fireEvent.pointerDown(screen.getByTestId('version-menu-2'), { button: 0, ctrlKey: false });
    expect(await screen.findByTestId('version-action-delete')).toBeInTheDocument();
    expect(screen.getByTestId('version-action-restore')).toBeInTheDocument();
  });

  it('미출시인데 출시일이 지났으면 「지남」을 붉게 표시한다', () => {
    state.versions = [ver(1, 'v1.0', 'UNRELEASED', { releaseDate: '2000-01-01' }), ver(2, 'v1.1', 'RELEASED', { releaseDate: '2000-01-01' })];
    renderPage();
    expect(screen.getAllByText('지남')).toHaveLength(1);
  });

  // WP-2866: 마지막 동작 열 머리는 보이지 않는 「작업」 이름을 가진다(스크린 리더가 그 열의 뜻을 읽는다).
  it('동작 열 머리는 「작업」으로 읽힌다 (WP-2866)', () => {
    state.versions = [ver(1, 'v1.0', 'UNRELEASED')];
    renderPage();
    expect(screen.getByRole('columnheader', { name: '작업' })).toBeInTheDocument();
  });
});
