// 서버 검색 facet(FacetDef.remoteSearch, WP-2493) — 검색칸 입력이 호출부로 가고, 클라이언트 필터 없이 결과가 그대로 보이며, 로딩·결과 없음 문구가 뜬다.
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import { AddFilterButton } from './AddFilterButton';
import { FacetValueList } from './FacetValueList';
import { FilterChip } from './FilterChip';
import { QuickFilterBar } from './QuickFilterBar';
import type { FacetDef } from './types';

const opts = [
  { value: 1, label: '김서준' },
  { value: 2, label: '이도윤' },
];

describe('FacetValueList remoteSearch', () => {
  it('query 가 있어도 클라이언트 필터를 건너뛰고 옵션을 모두 보인다', () => {
    const facet: FacetDef = { key: 'reporter', label: '보고자', options: opts, remoteSearch: { onQueryChange: () => {} } };
    render(<FacetValueList facet={facet} selected={[]} onToggle={() => {}} query="zzz" />);
    expect(screen.getByLabelText('김서준')).toBeTruthy();
    expect(screen.getByLabelText('이도윤')).toBeTruthy();
  });

  it('remoteSearch 가 없는 facet 은 기존대로 클라이언트에서 거른다', () => {
    const facet: FacetDef = { key: 'x', label: 'X', options: opts };
    render(<FacetValueList facet={facet} selected={[]} onToggle={() => {}} query="김" />);
    expect(screen.queryByLabelText('이도윤')).toBeNull();
  });

  it('loading 이면 「검색 중…」, empty 이면 「일치하는 항목이 없습니다」', () => {
    const base: FacetDef = { key: 'reporter', label: '보고자', options: [] };
    const { rerender } = render(
      <FacetValueList facet={{ ...base, remoteSearch: { onQueryChange: () => {}, loading: true } }} selected={[]} onToggle={() => {}} />,
    );
    expect(screen.getByText('검색 중…')).toBeTruthy();
    rerender(<FacetValueList facet={{ ...base, remoteSearch: { onQueryChange: () => {}, empty: true } }} selected={[]} onToggle={() => {}} />);
    expect(screen.getByText('일치하는 항목이 없습니다')).toBeTruthy();
    expect(screen.queryByText('옵션이 없습니다')).toBeNull();
  });
});

describe('QuickFilterBar 서버 검색 facet', () => {
  it('검색칸 입력이 onQueryChange 로 가고, 팝오버가 닫히면 비워진다', async () => {
    const onQueryChange = vi.fn();
    const facet: FacetDef = { key: 'reporter', label: '보고자', options: opts, remoteSearch: { onQueryChange } };
    const user = userEvent.setup();
    render(<QuickFilterBar facets={[facet]} value={{}} onChange={() => {}} defaultChips={['reporter']} />);
    await user.click(screen.getByTestId('quick-filter-reporter-trigger'));
    await user.type(screen.getByTestId('quick-filter-search-reporter'), '김');
    expect(onQueryChange).toHaveBeenLastCalledWith('김');
    // 서버가 이미 좁힌 결과로 보고 옵션은 그대로 둔다.
    expect(screen.getByLabelText('이도윤')).toBeTruthy();
    await user.keyboard('{Escape}');
    expect(onQueryChange).toHaveBeenLastCalledWith('');
  });
});

describe('「＋ 필터」·칩 팝오버의 서버 검색 facet (타임라인)', () => {
  it('칩 팝오버에 검색칸이 있고 입력이 onQueryChange 로 가며, 닫히면 비워진다', async () => {
    const onQueryChange = vi.fn();
    const facet: FacetDef = { key: 'reporter', label: '보고자', options: opts, remoteSearch: { onQueryChange } };
    const user = userEvent.setup();
    render(<FilterChip facet={facet} selected={[1]} onToggle={() => {}} onClear={() => {}} />);
    await user.click(screen.getByText('보고자:'));
    await user.type(screen.getByLabelText('보고자 검색'), '이');
    expect(onQueryChange).toHaveBeenLastCalledWith('이');
    await user.keyboard('{Escape}');
    expect(onQueryChange).toHaveBeenLastCalledWith('');
  });

  it('「＋ 필터」 → 보고자 단계에 검색칸이 있고 입력이 onQueryChange 로 간다', async () => {
    const onQueryChange = vi.fn();
    const facet: FacetDef = { key: 'reporter', label: '보고자', options: opts, remoteSearch: { onQueryChange } };
    const user = userEvent.setup();
    render(<AddFilterButton facets={[facet]} value={{}} onToggle={() => {}} />);
    await user.click(screen.getByTestId('add-filter-trigger'));
    await user.click(screen.getByTestId('add-filter-facet-reporter'));
    await user.type(screen.getByLabelText('보고자 검색'), '김');
    expect(onQueryChange).toHaveBeenLastCalledWith('김');
  });

  it('검색칸이 없는 로컬 facet 은 칩 팝오버에 검색칸을 두지 않는다(기존 그대로)', async () => {
    const facet: FacetDef = { key: 'x', label: 'X', options: opts };
    const user = userEvent.setup();
    render(<FilterChip facet={facet} selected={[1]} onToggle={() => {}} onClear={() => {}} />);
    await user.click(screen.getByText('X:'));
    expect(screen.queryByLabelText('X 검색')).toBeNull();
  });
});

describe('FacetValueList remoteSearch 빈 상태', () => {
  it('검색어 없이 후보가 0건이면 빈 상태 문구, 로딩 중이면 문구 대신 「검색 중…」', () => {
    const facet: FacetDef = { key: 'reporter', label: '보고자', options: [], remoteSearch: { onQueryChange: () => {} } };
    const { rerender } = render(<FacetValueList facet={facet} selected={[]} onToggle={() => {}} />);
    expect(screen.getByText('옵션이 없습니다')).toBeTruthy();
    rerender(<FacetValueList facet={{ ...facet, remoteSearch: { onQueryChange: () => {}, loading: true } }} selected={[]} onToggle={() => {}} />);
    expect(screen.queryByText('옵션이 없습니다')).toBeNull();
  });
});

describe('FacetValueList remoteSearch.hasMore', () => {
  it('hasMore 면 「더 있을 수 있습니다」 안내, 아니면 없다', () => {
    const base: FacetDef = { key: 'reporter', label: '보고자', options: opts };
    const { rerender } = render(<FacetValueList facet={{ ...base, remoteSearch: { onQueryChange: () => {}, hasMore: true } }} selected={[]} onToggle={() => {}} />);
    expect(screen.getByText('더 있을 수 있습니다 — 검색으로 찾아 보세요')).toBeTruthy();
    rerender(<FacetValueList facet={{ ...base, remoteSearch: { onQueryChange: () => {} } }} selected={[]} onToggle={() => {}} />);
    expect(screen.queryByText('더 있을 수 있습니다 — 검색으로 찾아 보세요')).toBeNull();
  });
});
