// @vitest-environment jsdom
// fetchAllProjects(WP-863) — 첫 페이지만 받던 프로젝트 목록을 마지막 페이지까지 이어 받는다.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react';
import { createElement, type ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { projectsApi } from '../../api/projects';
import type { ProjectResponse } from '../../types/project';
import { fetchAllProjects, PROJECT_PAGE_MAX, useUpdateProject } from './useProjects';
import { wikiKeys } from './wikiKeys';

const project = (n: number) => ({ id: n, key: `P${n}`, name: `프로젝트 ${n}` }) as unknown as ProjectResponse;
const all = Array.from({ length: 230 }, (_, i) => project(i + 1));
const page = (p: number, size: number) => ({
  content: all.slice(p * size, (p + 1) * size),
  page: p,
  size,
  totalElements: all.length,
  totalPages: Math.ceil(all.length / size),
});

describe('fetchAllProjects', () => {
  it('서버 상한 크기로 마지막 페이지까지 받아 한 목록으로 합친다', async () => {
    const fetchPage = vi.fn(async (p: number, size: number) => page(p, size));
    const res = await fetchAllProjects(fetchPage);
    expect(fetchPage.mock.calls).toEqual([
      [0, PROJECT_PAGE_MAX],
      [1, PROJECT_PAGE_MAX],
      [2, PROJECT_PAGE_MAX],
    ]);
    expect(res.content.map((p) => p.id)).toEqual(all.map((p) => p.id));
    expect(res.totalElements).toBe(230);
  });

  it('받는 사이 순서가 바뀌어 두 페이지에 걸친 프로젝트는 한 번만 남긴다', async () => {
    // 100번째가 다음 페이지 첫째로 다시 온 경우.
    const fetchPage = vi.fn(async (p: number) =>
      p === 0
        ? { content: all.slice(0, 100), page: 0, size: 100, totalElements: 101, totalPages: 2 }
        : { content: [all[99], all[100]], page: 1, size: 100, totalElements: 101, totalPages: 2 },
    );
    const res = await fetchAllProjects(fetchPage);
    expect(res.content.map((p) => p.id)).toEqual(all.slice(0, 101).map((p) => p.id));
    expect(res.totalElements).toBe(101);
  });

  it('page 를 무시하는 응답이어도 상한에서 멈춘다', async () => {
    const fetchPage = vi.fn(async () => ({ content: all.slice(0, 100), page: 0, size: 100, totalElements: 1e9, totalPages: 1e7 }));
    await fetchAllProjects(fetchPage);
    expect(fetchPage).toHaveBeenCalledTimes(100);
  });

  it('한 페이지에 다 들어오면 한 번만 요청한다', async () => {
    const fetchPage = vi.fn(async () => ({ content: [project(1)], page: 0, size: 100, totalElements: 1, totalPages: 1 }));
    expect((await fetchAllProjects(fetchPage)).content).toHaveLength(1);
    expect(fetchPage).toHaveBeenCalledTimes(1);
  });
});

// useUpdateProject(WP-2556) — 이름 저장 뒤 노트 공간 링크(프로젝트 공간 쿼리)가 새 이름을 보이도록 무효화한다.
// projectsApi.update 는 이 describe 안에서만 vi.spyOn 으로 가로챈다(파일 전체 vi.mock 은 fetchAllProjects 테스트에도 걸려서 쓰지 않는다).
describe('useUpdateProject 노트 공간 무효화', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  // 노트 공간 캐시 3종을 채운 QueryClient 와 훅 렌더 도우미.
  const setup = () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
    qc.setQueryData(wikiKeys.projectSpace('T1'), { name: '옛 이름' });
    qc.setQueryData(wikiKeys.projectSpace('T2'), { name: '다른 프로젝트' });
    qc.setQueryData(wikiKeys.spaces(), []);
    const wrapper = ({ children }: { children: ReactNode }) => createElement(QueryClientProvider, { client: qc }, children);
    const { result } = renderHook(() => useUpdateProject('T1'), { wrapper });
    return { qc, result };
  };

  it('useUpdateProject 는 저장하면 노트 공간 쿼리도 무효화한다', async () => {
    vi.spyOn(projectsApi, 'update').mockResolvedValue({ data: {} } as never);
    const { qc, result } = setup();
    result.current.mutate({ name: '새 이름' } as never);
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(qc.getQueryState(wikiKeys.projectSpace('T1'))?.isInvalidated).toBe(true);
    expect(qc.getQueryState(wikiKeys.spaces())?.isInvalidated).toBe(true);
    expect(qc.getQueryState(wikiKeys.projectSpace('T2'))?.isInvalidated).toBe(false);
  });

  it('이름을 보내지 않은 저장(다른 설정)은 노트 공간 쿼리를 무효화하지 않는다', async () => {
    vi.spyOn(projectsApi, 'update').mockResolvedValue({ data: {} } as never);
    const { qc, result } = setup();
    result.current.mutate({ nonMemberComment: true } as never);
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(qc.getQueryState(wikiKeys.projectSpace('T1'))?.isInvalidated).toBe(false);
    expect(qc.getQueryState(wikiKeys.spaces())?.isInvalidated).toBe(false);
  });

  it('update 실패면 무효화하지 않는다', async () => {
    vi.spyOn(projectsApi, 'update').mockRejectedValue(new Error('fail'));
    const { qc, result } = setup();
    result.current.mutate({ name: '새 이름' } as never);
    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(qc.getQueryState(wikiKeys.projectSpace('T1'))?.isInvalidated).toBe(false);
    expect(qc.getQueryState(wikiKeys.spaces())?.isInvalidated).toBe(false);
  });
});
