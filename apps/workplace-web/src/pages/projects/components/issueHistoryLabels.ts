// 이슈 변경 이력(STATUS_CHANGED·PRIORITY_CHANGED·PARENT_CHANGED)의 원시 enum 값을 한국어 표시명으로 바꾼다(WP-412).
// 표시명·원문 폴백은 issueGrouping 의 statusLabel/priorityLabel 을 그대로 써서 목록·보드와 같은 단어가 나오게 하고(드리프트 방지),
// 이력 행 고유 규칙(값 없음 → '없음')만 여기서 더한다.
import { priorityLabel, statusLabel } from '@/lib/issueGrouping';
import { HIDDEN_ISSUE_LABEL, relatedIssueKey } from '@/lib/issueRelations';
import { HIDDEN_PARENT_LABEL } from '@/lib/parentRef';
import { formatMinutes } from '@/lib/timeTracking';
import { directionParticle } from '@/lib/utils';
import type { IssueHistoryEventType } from '@/types/issue';

/**
 * 이력 종류 → 한국어 이름 — 백엔드 enum 과 1:1. 이슈 상세 활동 기록(IssueActivityTimeline)과 프로젝트 개요 「최근 활동」(WP-1478)·
 * 홈 「최근 활동」 위젯(WP-1593)이 같은 표를 써 같은 이력이 화면마다 다른 말로 보이지 않게 한다.
 * 프론트 IssueHistoryEventType 은 손으로 쓴 타입이라 백엔드에 종류가 생겨도 컴파일러는 모른다 — 키가 자바 enum 상수와 정확히 같은지는
 * issueHistoryLabels.backend.test.ts 가 enum 소스를 읽어 지킨다(WP-1593).
 */
export const HISTORY_EVENT_LABEL: Record<IssueHistoryEventType, string> = {
  TITLE_CHANGED: '제목 변경',
  STATUS_CHANGED: '상태 변경',
  PRIORITY_CHANGED: '우선순위 변경',
  ASSIGNEE_CHANGED: '담당자 변경',
  ASSIGNEES_CHANGED: '담당자 변경',
  DUE_DATE_CHANGED: '마감일 변경',
  LABELS_CHANGED: '라벨 변경',
  ATTACHMENTS_CHANGED: '첨부 변경',
  TYPE_CHANGED: '유형 변경',
  PARENT_CHANGED: '부모 변경',
  DEPENDENCY_ADDED: '의존성 추가',
  DEPENDENCY_REMOVED: '의존성 제거',
  CUSTOM_FIELD_CHANGED: '필드',
  START_DATE_CHANGED: '시작일 변경',
  MILESTONE_CHANGED: '마일스톤 변경',
  STATUS_MIGRATED: '상태 이전',
  REPORTER_CHANGED: '보고자 변경',
  RELATION_ADDED: '관계 추가',
  RELATION_REMOVED: '관계 삭제',
  EXTERNAL_LINK_ADDED: '외부 링크 추가',
  EXTERNAL_LINK_UPDATED: '외부 링크 수정',
  EXTERNAL_LINK_REMOVED: '외부 링크 삭제',
  COMPONENTS_CHANGED: '구성요소 변경',
  FIX_VERSIONS_CHANGED: '수정 버전 변경',
  AFFECTS_VERSIONS_CHANGED: '영향 버전 변경',
  ESTIMATE_CHANGED: '예상 시간 변경',
  WORKLOG_ADDED: '작업 기록 추가',
  WORKLOG_UPDATED: '작업 기록 수정',
  WORKLOG_DELETED: '작업 기록 삭제',
  MR_OPENED: 'MR 열림',
  MR_MERGED: 'MR 머지됨',
  MR_CLOSED: 'MR 닫힘',
  AGENT_WORK_CANCELED: '작업 기록 정리',
};

/**
 * 한 줄 활동 문구에서만 바꿔 쓰는 종류 이름 — 활동 기록 표의 이름이 명사 하나라 한 줄로 읽히지 않는 종류만 둔다.
 * 활동 기록은 「필드」 옆에 바뀐 값을 함께 보이지만, 한 줄 문구는 종류만 보여 「이슈 2건 필드」가 된다.
 */
const ACTIVITY_PHRASE_OVERRIDE: Partial<Record<IssueHistoryEventType, string>> = {
  CUSTOM_FIELD_CHANGED: '필드 변경',
  // 한 줄 활동에서는 「작업 기록 추가·수정·삭제」(시간 기록, WP-2306)와 헷갈리지 않게 AI 작업임을 밝힌다(WP-2690).
  AGENT_WORK_CANCELED: 'AI 작업 기록 정리',
};

/**
 * 이력 종류 → 한 줄 활동 문구(WP-1593). 프로젝트 개요 「최근 활동」(WP-1478)과 홈 「최근 활동」 위젯이 같은 규칙을 쓰게 한 곳에 둔다 —
 * 위젯이 따로 표를 두다 시작일·마일스톤 변경이 영문 원본으로 보였다. 한 줄용 바꿔 쓰기 → 활동 기록 표 → 모르는 종류는 「수정」.
 */
export function historyEventPhrase(type: string): string {
  // 홈 활동 피드에만 오는 이슈 생성(WP-3531) — 이력 enum 에 없는 종류라 표에 넣지 않고 먼저 가른다.
  if (type === 'CREATED') return '생성';
  const t = type as IssueHistoryEventType;
  return ACTIVITY_PHRASE_OVERRIDE[t] ?? HISTORY_EVENT_LABEL[t] ?? '수정';
}

/** 분 문자열 이력 값 → '5시간 30분'. 비었거나 숫자가 아니면 '없음'(옛 값 보호). */
function minutesText(v: string | null): string {
  if (v == null || v === '') return '없음';
  const n = Number(v);
  return Number.isFinite(n) ? formatMinutes(n) : v;
}

/**
 * 시간 이력(ESTIMATE_CHANGED·WORKLOG_*) 문구(WP-2306) — 값은 분 문자열. 예상 변경·기록 수정은 「이전 → 이후」,
 * 기록 추가는 새 분, 삭제는 지운 분만 보인다. 분이 그대로인 기록 수정(날짜·메모만 고침)은 「1시간 → 1시간」 대신 「1시간 (날짜·메모)」.
 */
export function formatTimeHistory(type: IssueHistoryEventType, from: string | null, to: string | null): string {
  if (type === 'WORKLOG_ADDED') return minutesText(to);
  if (type === 'WORKLOG_DELETED') return minutesText(from);
  if (type === 'WORKLOG_UPDATED' && from === to) return `${minutesText(to)} (날짜·메모)`;
  return `${minutesText(from)} → ${minutesText(to)}`;
}

/**
 * MR_OPENED/MR_MERGED/MR_CLOSED 이력 문구(WP-2340) — toValue 는 {iid,title,url,source,target} JSON. 「MR !128 열림」·「MR !128 머지됨」·「MR !128 닫힘」.
 * iid 를 못 읽으면(빈 값·깨진 JSON) 「MR 열림」처럼 번호 없이 보인다.
 */
export function formatMrChanged(type: IssueHistoryEventType, toValue: string | null): string {
  // 기본 문구는 이력 종류 표의 「MR 열림」·「MR 머지됨」·「MR 닫힘」 — iid 를 읽으면 「MR 」 뒤에 「!번호 」를 끼운다.
  const label = HISTORY_EVENT_LABEL[type]?.startsWith('MR ') ? HISTORY_EVENT_LABEL[type] : 'MR 변경';
  if (!toValue) return label;
  try {
    const p = JSON.parse(toValue) as { iid?: unknown } | null;
    const iid = p && typeof p === 'object' ? p.iid : undefined;
    return typeof iid === 'number' || (typeof iid === 'string' && iid !== '') ? label.replace('MR ', `MR !${iid} `) : label;
  } catch {
    return label;
  }
}

/**
 * AGENT_WORK_CANCELED 이력 문구(WP-2690) — toValue 는 {workerUsername, workerName, fromState} JSON. 「클로드 의 작업 기록을 정리했습니다」.
 * 이름이 없으면 username 으로, 둘 다 못 읽으면(빈 값·깨진 JSON) 종류 이름 「작업 기록 정리」만 보인다.
 * 「의」 앞 공백은 이름 끝 글자와 무관하게 조사를 붙이는 다른 문구(「MR !1 열림」 등)와 같은 단순 표기다.
 */
export function formatAgentWorkCanceled(toValue: string | null): string {
  const label = HISTORY_EVENT_LABEL.AGENT_WORK_CANCELED;
  if (!toValue) return label;
  try {
    const p = JSON.parse(toValue) as { workerName?: unknown; workerUsername?: unknown } | null;
    const pick = (v: unknown) => (typeof v === 'string' && v !== '' ? v : null);
    const who = p && typeof p === 'object' ? (pick(p.workerName) ?? pick(p.workerUsername)) : null;
    return who ? `${who} 의 작업 기록을 정리했습니다` : label;
  } catch {
    return label;
  }
}

/** 상태 이력 값 → 표시명. null/빈 값은 '없음'. */
export function historyStatusLabel(v: string | null): string {
  return v ? statusLabel(v) : '없음';
}

/**
 * 상태 삭제로 옮겨진 이력(STATUS_MIGRATED, WP-809) 문구 — fromValue 는 지운 상태 이름, toValue 는 옮겨 간 상태 이름.
 * 사용자의 상태 변경과 구분되게 「상태 삭제로 '코드 리뷰 중' → '진행 중'」. 값이 비면 '없음'.
 */
export function formatStatusMigrated(from: string | null, to: string | null): string {
  return `상태 삭제로 '${from || '없음'}' → '${to || '없음'}'`;
}

/** 우선순위 이력 값 → 표시명. null/빈 값은 '없음'. */
export function historyPriorityLabel(v: string | null): string {
  return v ? priorityLabel(v) : '없음';
}

/**
 * PARENT_CHANGED 페이로드의 부모 한쪽 — 번호·제목, 다른 프로젝트 에픽이면 프로젝트 키(WP-1038). 조회자가 그 프로젝트를 읽을 수 없으면 서버가
 * {hidden:true} 로 가린다.
 */
type ParentRef = { number?: number; title?: string | null; projectKey?: string | null; hidden?: boolean } | null | undefined;

/** 부모 키 — 이력의 프로젝트 키(다른 프로젝트 에픽), 없으면(같은 프로젝트·옛 이력) 이 프로젝트 키. 가려졌으면 null. */
function parentKeyOf(ref: NonNullable<ParentRef>, projectKey: string): string | null {
  if (ref.hidden) return null;
  return `${ref.projectKey ?? projectKey}-${ref.number}`;
}

/**
 * 부모 이슈 표기 — 「제목」(키). 제목에 띄어쓰기가 있어도 문장과 구분되게 따옴표로 감싸고 키를 붙인다(WP-862).
 * 키는 부모의 프로젝트 키로 만든다(WP-1038 — 다른 프로젝트 에픽). 가려진 부모는 「볼 수 없는 에픽」, 제목이 비면 키만.
 */
function parentLabel(ref: NonNullable<ParentRef>, projectKey: string): string {
  const key = parentKeyOf(ref, projectKey);
  if (key == null) return HIDDEN_PARENT_LABEL;
  return ref.title ? `「${ref.title}」(${key})` : key;
}

/**
 * PARENT_CHANGED 이력 문구(WP-862) — toValue 는 {from:{number,title,projectKey?}|{hidden:true}|null, to:…} JSON.
 * 설정 「부모를 「A」(RX-1)으로 설정」·해제 「부모 「A」(RX-1) 해제」·변경 「「A」(RX-1) → 「B」(RX-2)」.
 * 조사는 괄호 앞 제목(없으면 키·가린 문구)의 받침으로 고른다. 파싱 실패 시 원문.
 */
export function formatParentChanged(toValue: string | null, projectKey: string): string {
  if (!toValue) return '부모 변경';
  try {
    const p = JSON.parse(toValue) as { from?: ParentRef; to?: ParentRef };
    const from = p.from ?? null;
    const to = p.to ?? null;
    if (to == null && from == null) return '부모 변경';
    if (to == null) return `부모 ${parentLabel(from!, projectKey)} 해제`;
    if (from == null) {
      const particle = directionParticle((!to.hidden && to.title) || parentKeyOf(to, projectKey) || HIDDEN_PARENT_LABEL);
      return `부모를 ${parentLabel(to, projectKey)}${particle} 설정`;
    }
    return `${parentLabel(from, projectKey)} → ${parentLabel(to, projectKey)}`;
  } catch {
    return toValue;
  }
}

/** 관계 이력의 상대(WP-887) — 조회자가 상대 프로젝트를 읽을 수 없으면 서버가 {hidden:true} 로 가린다. */
type RelationOther = { projectKey?: string; number?: number; title?: string; hidden?: boolean } | null | undefined;

/**
 * RELATION_ADDED/REMOVED 이력 문구(WP-887) — toValue 는 {typeId, label, other} JSON. 「관련 「제목」(#12)」, 다른 프로젝트면 키(WPV-28).
 * 가려진 상대는 「볼 수 없는 이슈」 — 키·제목을 드러내지 않는다. 파싱 실패·빈 값은 「관계 변경」.
 */
export function formatRelationChanged(toValue: string | null, projectKey: string): string {
  const fallback = '관계 변경';
  if (!toValue) return fallback;
  try {
    const p = JSON.parse(toValue) as { label?: string; other?: RelationOther };
    const label = p.label ?? '관계';
    const other = p.other;
    if (!other || other.hidden || !other.projectKey || other.number == null) return `${label} ${HIDDEN_ISSUE_LABEL}`;
    const key = relatedIssueKey(other.projectKey, projectKey, other.number);
    return other.title ? `${label} 「${other.title}」(${key})` : `${label} ${key}`;
  } catch {
    return fallback;
  }
}

/**
 * DEPENDENCY_ADDED/REMOVED 이력 문구 — toValue 는 {other:{number,title,projectKey?,hidden?}, direction} JSON(WP-2509).
 * 번호가 없는 상대(hidden, 번호·프로젝트 정보가 없는 옛 기록, projectKey 만 있는 기록)는 「볼 수 없는 이슈」 — 키·제목을 드러내지 않는다.
 * projectKey 가 있으면 「제목」(키)(같은 프로젝트 #N, 다르면 KEY-N). projectKey 없이 번호가 있는 옛 payload 는 종전 출력(제목 또는 #번호)을 유지한다.
 */
export function formatDependencyChanged(
  toValue: string | null,
  eventType: 'DEPENDENCY_ADDED' | 'DEPENDENCY_REMOVED',
  projectKey: string,
): string {
  const verb = eventType === 'DEPENDENCY_ADDED' ? '추가' : '제거';
  if (!toValue) return verb;
  try {
    const p = JSON.parse(toValue) as {
      other?: { number?: number; title?: string | null; projectKey?: string | null; hidden?: boolean };
      direction?: string;
    };
    const dirLabel = p.direction === 'blockedBy' ? '차단됨' : '차단 중';
    const other = p.other;
    let otherText: string;
    // 번호가 없으면 키를 만들 수 없어 「# (차단 중)」 같은 빈 키가 나온다 — 가린 것과 같이 보인다(WP-2509 리뷰).
    if (!other || other.hidden || other.number == null) {
      otherText = HIDDEN_ISSUE_LABEL;
    } else if (other.projectKey) {
      const key = relatedIssueKey(other.projectKey, projectKey, other.number);
      otherText = other.title ? `「${other.title}」(${key})` : key;
    } else {
      otherText = other.title ?? `#${other.number}`;
    }
    return `${otherText} (${dirLabel}) ${verb}`;
  } catch {
    return toValue;
  }
}

/** 외부 링크 이력 값 한쪽 — {label, key, title, url}. */
function externalLinkText(value: string): string | null {
  const p = JSON.parse(value) as { label?: string; key?: string | null; title?: string } | null;
  if (!p || typeof p !== 'object' || !p.title) return null;
  const title = `「${p.title}」${p.key ? `(${p.key})` : ''}`;
  return p.label ? `${p.label} ${title}` : title;
}

/**
 * EXTERNAL_LINK_ADDED/UPDATED/REMOVED 이력 문구(WP-887) — 「에픽에 속함 「제목」(CL-1867)」, 수정은 「이전 → 이후」.
 * 외부 주소는 프로젝트 권한과 무관해 가리지 않는다. 파싱 실패·빈 값은 「외부 링크 변경」.
 */
export function formatExternalLinkChanged(fromValue: string | null, toValue: string | null): string {
  const fallback = '외부 링크 변경';
  if (!toValue) return fallback;
  try {
    const to = externalLinkText(toValue);
    if (!to) return fallback;
    const from = fromValue ? externalLinkText(fromValue) : null;
    return from ? `${from} → ${to}` : to;
  } catch {
    return fallback;
  }
}

/** 추가·제거 목록을 「+ A, B / - C」로 — 라벨·첨부·담당자·구성요소 이력이 같은 모양을 쓴다. 둘 다 비면 「변경 없음」. */
function addedRemoved(added: string[], removed: string[]): string {
  const parts: string[] = [];
  if (added.length) parts.push(`+ ${added.join(', ')}`);
  if (removed.length) parts.push(`- ${removed.join(', ')}`);
  return parts.length ? parts.join(' / ') : '변경 없음';
}

/**
 * {added:[{<nameKey>}], removed:[{<nameKey>}]} JSON 이력 값 → 「+ A / - B」 — 라벨·첨부·구성요소 이력이 같은 파싱·표기를 쓴다.
 * 빈 값은 emptyText, 파싱 실패는 원문. 이름이 비면 그 항목은 건너뛴다.
 */
function formatAddedRemoved(toValue: string | null, nameKey: 'name' | 'originalName', emptyText: string): string {
  if (!toValue) return emptyText;
  try {
    const p = JSON.parse(toValue) as { added?: Record<string, unknown>[]; removed?: Record<string, unknown>[] };
    const names = (list?: Record<string, unknown>[]) =>
      (list ?? []).map((x) => (typeof x[nameKey] === 'string' ? (x[nameKey] as string) : '')).filter(Boolean);
    return addedRemoved(names(p.added), names(p.removed));
  } catch {
    return toValue;
  }
}

/** LABELS_CHANGED 이력 문구 — toValue 는 {added:[{name,...}], removed:[{name,...}]} JSON. 빈 값은 「없음」, 파싱 실패는 원문. */
export function formatLabelsChanged(toValue: string | null): string {
  return formatAddedRemoved(toValue, 'name', '없음');
}

/** ATTACHMENTS_CHANGED 이력 문구 — toValue 는 {added:[{fileId,originalName}], removed:[...]} JSON. 빈 값은 「첨부 변경」. */
export function formatAttachmentsChanged(toValue: string | null): string {
  return formatAddedRemoved(toValue, 'originalName', '첨부 변경');
}

/**
 * COMPONENTS_CHANGED 이력 문구(WP-933) — toValue 는 {added:[{id,name}], removed:[{id,name}]} JSON.
 * 이름은 기록 당시 값 그대로 보인다(나중에 이름을 바꾸거나 지워도 지난 기록은 그대로). 빈 값은 「구성요소 변경」, 파싱 실패는 원문.
 */
export function formatComponentsChanged(toValue: string | null): string {
  return formatAddedRemoved(toValue, 'name', '구성요소 변경');
}

/**
 * FIX_VERSIONS_CHANGED·AFFECTS_VERSIONS_CHANGED 이력 문구(WP-888) — toValue 는 {added:[{id,name}], removed:[{id,name}]} JSON.
 * 구성요소와 같이 기록 당시 이름 그대로 「+ A / - B」로 보인다. 빈 값은 「버전 변경」, 파싱 실패는 원문.
 */
export function formatVersionsChanged(toValue: string | null): string {
  return formatAddedRemoved(toValue, 'name', '버전 변경');
}

/**
 * ASSIGNEES_CHANGED 이력 문구 — toValue 는 {added:[{id,name}], removed:[{id,name}]} JSON(이름이 비면 #id).
 * 구성요소 담당자 자동 지정(WP-933, reason=COMPONENT_DEFAULT)이면 「구성요소 Compute 담당자로 자동 지정 — 박순」으로,
 * 사람이 담당자를 바꾼 기록과 구분한다. 파싱 실패는 원문.
 */
export function formatAssigneesChanged(toValue: string | null): string {
  if (!toValue) return '담당자 변경';
  try {
    const p = JSON.parse(toValue) as {
      added?: { id: number; name?: string | null }[];
      removed?: { id: number; name?: string | null }[];
      reason?: string;
      componentName?: string;
    };
    const names = (list?: { id: number; name?: string | null }[]) => (list ?? []).map((x) => x.name ?? `#${x.id}`);
    const added = names(p.added);
    if (p.reason === 'COMPONENT_DEFAULT') {
      const who = added.length ? ` — ${added.join(', ')}` : '';
      // 이름이 없으면(옛 기록 등) 공백이 두 칸 남지 않게 이름 자리를 통째로 뺀다.
      const comp = p.componentName ? `구성요소 ${p.componentName}` : '구성요소';
      return `${comp} 담당자로 자동 지정${who}`;
    }
    return addedRemoved(added, names(p.removed));
  } catch {
    return toValue;
  }
}
