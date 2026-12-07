// 이슈 필터 바의 「보고자」 facet(WP-2320, 후보 WP-2493) — 담당자 facet 과 달리 「미지정」이 없다(보고자는 늘 있다).
// 후보는 프로젝트 멤버가 아니라 서버가 주는 「그 프로젝트 이슈의 보고자」(비멤버·AI 포함, 검색어로 좁힘)이고,
// 「나 (이름)」은 로그인 사용자라 멤버가 아니어도 항상 맨 위에 둔다.

import { useCallback, useMemo, useState } from 'react';

import type { FacetDef, FacetOption, FacetValue } from '@/components/filter';

import type { IssueReporterOption } from '../../../api/issueReporters';
import { REPORTER_OPTION_SIZE, useIssueReporterNames, useIssueReporterOptions } from '../../../hooks/queries/useIssueReporterOptions';
import { useAuth } from '../../../hooks/useAuth';
import { withAvatar } from './assigneeFacet';

/** 로그인 사용자 — 「나」 옵션을 만드는 데 필요한 필드만. */
export type ReporterMe = Pick<IssueReporterOption, 'username' | 'name'> & { id: number };

/** 아바타 + 이름 — 담당자 facet 과 같은 행 모양이고 AI 보고자는 에이전트 표식을 더한다. */
function reporterRender(u: Pick<IssueReporterOption, 'username' | 'name'> & { id: number; agent: boolean }, label: string) {
  return withAvatar({ userId: u.id, username: u.username, name: u.name }, label, u.agent);
}

/** buildReporterOptions 의 추가 입력 — 검색어·선택값·이름표(모두 생략 가능). */
export interface ReporterOptionsContext {
  /** 입력 중인 검색어(서버 검색과 같은 값) — 있으면 「나」를 이름·username 부분일치(대소문자 무시)로 거른다. */
  query?: string;
  /** 필터에 이미 선택된 보고자 id — 현재 서버 결과에 없어도 목록에 남겨 체크를 풀 수 있게 한다. */
  selected?: readonly number[];
  /** 보고자 이름(id → 이름, 선택값 조회 결과) — 후보에 없는 선택값의 라벨용. 모르면 옵션을 두지 않아 칩이 미해결(「(알 수 없음)」)로 보인다. */
  names?: ReadonlyMap<number, string>;
  /** 선택값 조회 결과(id → 보고자) — 있으면 후보 밖 선택값도 후보와 같은 아바타·AI 표식 행으로 그린다. */
  users?: ReadonlyMap<number, IssueReporterOption>;
}

/** 이름·username 에 검색어(소문자)가 들어 있는지 — 「나」 매치와 검색 직후 후보 좁히기가 같은 규칙을 쓴다. */
const matchesKeyword = (u: { name: string; username: string }, keyword: string) => `${u.name} ${u.username}`.toLowerCase().includes(keyword);

/**
 * 보고자 facet 옵션 — 순서: 「나 (이름)」 → 후보에 없는 선택값 → 서버 후보(나 제외·중복 제거, 서버 순서).
 * - 「나」는 검색어가 없으면 항상, 있으면 이름·username 이 맞을 때만(이미 선택돼 있으면 풀 수 있게 항상) 보인다.
 * - 선택값은 검색 중에도 유지한다(검색어와 무관 — 체크 해제 수단을 잃지 않는 단순한 규칙).
 */
export function buildReporterOptions(
  me: ReporterMe | null | undefined,
  candidates: readonly IssueReporterOption[],
  ctx: ReporterOptionsContext = {},
): FacetOption[] {
  const { query = '', selected = [], names, users } = ctx;
  const keyword = query.trim().toLowerCase();
  const options: FacetOption[] = [];
  const seen = new Set<number>();
  if (me) {
    // 서버 후보 목록에 이미 있어도 「나」 한 줄만 두려고 seen 에 넣는다.
    seen.add(me.id);
    const matches = keyword === '' || matchesKeyword(me, keyword) || selected.includes(me.id)
      // 서버가 검색(이메일 등 name·username 밖의 글자)에 맞춰 나를 돌려줬으면 「나」로 보인다 — 서버 행은 아래서 중복으로 건너뛴다.
      || candidates.some((c) => c.userId === me.id);
    if (matches) {
      const label = `나 (${me.name})`;
      options.push({ value: me.id, label, searchText: me.username, render: reporterRender({ ...me, agent: false }, label) });
    }
  }
  const candidateIds = new Set(candidates.map((c) => c.userId));
  for (const id of selected) {
    if (seen.has(id) || candidateIds.has(id)) continue;
    seen.add(id);
    // 이름을 모르는 선택값은 옵션으로 만들지 않는다 — 다른 facet 처럼 칩이 「(알 수 없음)」 미해결로 표시하게 둔다(facetSummary).
    const label = names?.get(id);
    if (label === undefined) continue;
    const u = users?.get(id);
    options.push({
      value: id,
      label,
      searchText: u?.username,
      render: u ? reporterRender({ id, username: u.username, name: u.name, agent: u.kind === 'AGENT' }, label) : <span className="truncate">{label}</span>,
    });
  }
  for (const c of candidates) {
    if (seen.has(c.userId)) continue;
    seen.add(c.userId);
    options.push({
      value: c.userId,
      label: c.name,
      searchText: c.username,
      render: reporterRender({ id: c.userId, username: c.username, name: c.name, agent: c.kind === 'AGENT' }, c.name),
    });
  }
  return options;
}

/** 보고자 facet 정의 — remoteSearch 를 주면 검색칸이 서버 검색을 하고, valueLabel 은 후보에 없는 선택값(칩)의 이름을 준다. */
export function buildReporterFacet(
  me: ReporterMe | null | undefined,
  candidates: readonly IssueReporterOption[],
  extra: Pick<FacetDef, 'remoteSearch' | 'valueLabel'> = {},
  ctx: ReporterOptionsContext = {},
): FacetDef {
  return { key: 'reporter', label: '보고자', countUnit: '명', options: buildReporterOptions(me, candidates, ctx), ...extra };
}

/** 선택값 없음 — 기본값이 매 렌더 새 배열이 되지 않게 모듈 상수로 둔다. */
const NO_IDS: readonly number[] = [];

/**
 * 보고자 facet 훅 — 서버 후보 조회·검색어 상태를 쥐고 완성된 facet 을 돌려준다(이슈 목록·타임라인 공용). 「나」는 로그인 사용자(useAuth).
 * 선택된 보고자의 이름은 id 조회(useIssueReporterNames)로 얻어, 검색으로 목록이 좁아지거나 주소로 후보 밖 값이 들어와도 칩 문구가 깨지지 않는다.
 * @param selected 필터에 선택된 보고자 id — 서버 결과에 없어도 목록에 남긴다(참조가 안정적이어야 메모가 유지된다)
 * @param enabled facet 이 화면에 쓰일 때만 true — false 면 조회하지 않는다
 */
export function useReporterFacet(projectKey: string, enabled: boolean, selected: readonly number[] = NO_IDS): FacetDef {
  const { user } = useAuth();
  const [query, setQuery] = useState('');
  const { data, pending } = useIssueReporterOptions(projectKey, query, enabled);
  const selectedUsers = useIssueReporterNames(projectKey, selected, enabled).data;
  // id → 보고자 — 선택값 조회 결과(후보 밖 선택값을 후보와 같게 그리는 데 쓴다).
  const users = useMemo(() => new Map((selectedUsers ?? []).map((c) => [c.userId, c] as const)), [selectedUsers]);
  // id → 이름 — 선택값 조회 결과가 우선이고, 현재 후보에서도 보충한다.
  const names = useMemo(() => {
    const m = new Map<number, string>();
    for (const c of data ?? []) m.set(c.userId, c.name);
    for (const c of selectedUsers ?? []) m.set(c.userId, c.name);
    return m;
  }, [data, selectedUsers]);
  const onQueryChange = setQuery; // useState 의 setter 는 참조가 안정적이라 그대로 쓴다
  const valueLabel = useCallback((v: FacetValue) => (typeof v === 'number' ? names.get(v) : undefined), [names]);
  // 「나」 — user 객체 참조가 바뀌어도 값이 같으면 facet 이 다시 만들어지지 않게 원시값으로 메모한다.
  const meId = user?.id;
  const meName = user?.name;
  const meUsername = user?.username;
  const me = useMemo(() => (meId == null ? null : { id: meId, name: meName ?? '', username: meUsername ?? '' }), [meId, meName, meUsername]);
  return useMemo(() => {
    // 검색어를 바꾼 직후(디바운스·요청 중)에는 이전 검색의 후보가 남아 있으니 이름·username 으로 좁혀 입력과 어긋난 사람을 고르지 않게 한다.
    // 서버 응답이 오면(pending=false) 서버 결과(이메일 일치 포함)를 그대로 쓴다.
    const keyword = query.trim().toLowerCase();
    const shown = pending && keyword !== ''
      ? (data ?? []).filter((c) => matchesKeyword(c, keyword))
      : (data ?? []);
    const facet = buildReporterFacet(me, shown, { valueLabel }, { query, selected, names, users });
    return {
      ...facet,
      // 서버 검색은 options 만 보여 주므로, 검색어가 있는데 보일 옵션이 하나도 없으면 결과 없음 문구(「나」·선택값까지 포함해 판단).
      remoteSearch: { onQueryChange, loading: pending, empty: query.trim() !== '' && facet.options.length === 0, hasMore: (data?.length ?? 0) >= REPORTER_OPTION_SIZE },
    };
  }, [me, data, pending, query, selected, names, users, onQueryChange, valueLabel]);
}
