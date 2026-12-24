// WP-1777: 이슈 탭의 필터·검색 결과 건수를 스크린리더에 알리는 화면 밖(sr-only) live region.
// 목록이 바뀌어도 낭독기는 자동으로 읽지 않으므로, 조건이 바뀐 뒤 서버 총계가 오면 건수를 문장으로 넣어 읽게 한다.
import { useEffect, useState } from 'react';

import { useIssueTotal } from '../../../hooks/queries/useIssueGroupCounts';
import { withDefaultIssueScope, withoutViewOrder } from '../../../lib/issueFilters';
import { issueResultAnnouncement } from '../../../lib/issueResultAnnouncement';
import type { IssueFilters, IssueStatus } from '../../../types/issue';

/** 상태 범주 전체 — 필터가 비어 있으면(=모든 범주) 제외 범주를 뺀 나머지를 명시하려고 쓴다. */
const ALL_STATUS_CATEGORIES: IssueStatus[] = ['TODO', 'IN_PROGRESS', 'DONE', 'CANCELED'];

/**
 * 결과 건수 안내 영역. 화면에는 보이지 않는다.
 * - 처음 렌더의 조건은 안내하지 않고 총계도 요청하지 않는다(첫 진입에 요청이 늘지 않게). 조건이 한 번이라도 바뀐 뒤부터 요청·안내한다.
 * - 정렬·「끝난 이슈 아래로」(WP-2103)는 건수와 무관하므로 조건 키에서 뺀다.
 * - 조건이 바뀌면 문구를 먼저 비우고, 새 조건의 총계가 오면 다시 채운다 — 같은 건수여도 낭독기가 변화를 알아채게 한다.
 * - 같은 조건에서 이미 알린 뒤 건수가 달라지면 문구는 새 건수로 맞추되 그 갱신만 aria-live="off" 로 한다(WP-3381).
 *   낭독기로 훑으면 맞는 건수가 읽히고, 편집 중에 불쑥 읽히지는 않는다. 조건이 바뀌면 polite 로 돌아온다.
 */
export function IssueResultStatus({
  projectKey,
  filters,
  applyDefaultScope = true,
  excludeStatuses,
}: {
  projectKey: string;
  filters: IssueFilters;
  /** 기본 범위(끝난 이슈 숨김·에픽 제외)를 씌울지. 개인 프로젝트 목록은 그 범위를 쓰지 않아 false 로 넘긴다(WP-2515). */
  applyDefaultScope?: boolean;
  /** 화면이 보여 주지 않는 상태 범주(상태 필터에 취소가 없는 개인 보드의 취소, WP-2515·WP-3383). 총계에서 빼고, 고른 필터가 전부 제외 범주면 요청 없이 0건으로 안내한다. */
  excludeStatuses?: IssueStatus[];
}) {
  // 화면이 실제로 보여 주는 범위와 같은 조건으로 센다 — 개인 화면은 filters 를 그대로 쓰므로 기본 범위를 덧씌우지 않는다.
  const defaultScoped = applyDefaultScope ? withDefaultIssueScope(filters) : filters;
  // 보이지 않는 범주는 세지 않는다 — 안 그러면 낭독 건수가 보이는 행 수와 어긋난다. 필터가 비면 전체 범주에서 제외분을 뺀 나머지를 명시한다.
  const base = defaultScoped.statuses.length ? defaultScoped.statuses : ALL_STATUS_CATEGORIES;
  const kept = excludeStatuses?.length ? base.filter((s) => !excludeStatuses.includes(s as IssueStatus)) : base;
  // 고른 범주가 전부 제외 범주면 화면은 빈 상태라 서버에 묻지 않고 0건으로 안내한다. 지금 호출처(개인 보드)는 취소를 고르면 제외를 넘기지 않아 생기지 않는 방어 분기다(WP-3383).
  const emptyByExclusion = !!excludeStatuses?.length && kept.length === 0;
  const scoped = excludeStatuses?.length && !emptyByExclusion ? { ...defaultScoped, statuses: kept } : defaultScoped;
  const key = JSON.stringify(withoutViewOrder(scoped));

  // key 비교는 조건이 바뀌는 순간 늦게 돈 옛 타이머의 문구를 거른다. quiet 는 문구와 같은 상태에 두어 aria-live 가 같은 렌더에서 바뀌게 한다.
  const [filled, setFilled] = useState<{ key: string; text: string; quiet: boolean } | null>(null);
  const current = filled?.key === key ? filled : null;
  const filledText = current?.text ?? null;

  // 렌더 중 상태 보정 패턴(effect 대신) — 조건 키가 처음 바뀐 순간부터 총계를 요청·안내한다(한 번 바뀌면 계속 켜 둔다).
  // 프로젝트 전환은 부모가 key={projectKey} 로 다시 마운트해 새 프로젝트 첫 진입으로 다룬다(여기서 따로 보정하지 않는다).
  const [prevKey, setPrevKey] = useState(key);
  const [changed, setChanged] = useState(false);
  if (prevKey !== key) {
    setPrevKey(key);
    setChanged(true);
    // 비우지 않으면, 다른 조건이 채워지기 전에 돌아왔을 때 옛 문구가 quiet 인 채 되살아난다(WP-3381).
    setFilled(null);
  }
  const total = useIssueTotal(projectKey, scoped, changed && !emptyByExclusion);
  // 다시 받는 중이면 기다린다 — 예전에 본 조건으로 돌아오면 캐시의 옛 총계가 먼저 와, 새 응답이 오기 전에 옛 건수를 읽어 버리기 때문이다.
  const ready = changed && (emptyByExclusion || (total.isSuccess && !total.isFetching));

  // 총계 도착 시 한 틱 뒤에 채운다 — 비워진 상태가 먼저 렌더돼 같은 문구도 다시 낭독된다. 타이머는 정리한다.
  // 이 조건에서 이미 알린 문구가 있으면 quiet 로 바꾼다. 문구가 같으면 아무것도 하지 않아 낭독 설정도 그대로 둔다.
  useEffect(() => {
    if (!ready) return;
    const next = issueResultAnnouncement(emptyByExclusion ? 0 : total.data);
    if (next === filledText) return;
    const timer = setTimeout(() => setFilled({ key, text: next, quiet: filledText !== null }), 0);
    return () => clearTimeout(timer);
  }, [ready, filledText, key, total.data, emptyByExclusion]);

  return (
    <div role="status" aria-live={current?.quiet ? 'off' : 'polite'} aria-atomic="true" className="sr-only" data-testid="issue-result-status">
      {filledText}
    </div>
  );
}
