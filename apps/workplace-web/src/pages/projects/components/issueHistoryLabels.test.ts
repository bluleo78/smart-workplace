// historyStatusLabel/historyPriorityLabel(WP-412) — 활동 타임라인 이력 값 매핑 단위 테스트.
// enum → 한국어·원문 폴백은 issueGrouping.test 의 statusLabel/priorityLabel 이 검증하고, 여기선 이력 고유 규칙('없음')과 위임만 본다.
import { describe, expect, it } from 'vitest';

import {
  formatAgentWorkCanceled,
  formatAssigneesChanged,
  formatAttachmentsChanged,
  formatComponentsChanged,
  formatDependencyChanged,
  formatExternalLinkChanged,
  formatLabelsChanged,
  formatMrChanged,
  formatParentChanged,
  formatRelationChanged,
  formatStatusMigrated,
  formatTimeHistory,
  formatVersionsChanged,
  historyEventPhrase,
  historyPriorityLabel,
  historyStatusLabel,
} from './issueHistoryLabels';

describe('historyStatusLabel / historyPriorityLabel', () => {
  it('값이 있으면 공용 표시명으로 바꾼다', () => {
    expect(historyStatusLabel('DONE')).toBe('완료');
    expect(historyPriorityLabel('MID')).toBe('보통');
  });

  it('값이 없으면 "없음"이다', () => {
    expect(historyStatusLabel(null)).toBe('없음');
    expect(historyStatusLabel('')).toBe('없음');
    expect(historyPriorityLabel(null)).toBe('없음');
    expect(historyPriorityLabel('')).toBe('없음');
  });
});

// WP-862: 「부모 r76 에픽 로 설정」처럼 조사가 고정되고 제목이 문장과 구분되지 않았다.
describe('formatParentChanged', () => {
  const json = (from: unknown, to: unknown) => JSON.stringify({ from, to });

  // WP-1038 다른 프로젝트 에픽은 이력의 projectKey 로 키를 만들고, 가려진 부모는 「볼 수 없는 에픽」.
  it('다른 프로젝트 부모는 이력의 프로젝트 키로, 가려진 부모는 「볼 수 없는 에픽」으로 쓴다', () => {
    expect(formatParentChanged(json(null, { number: 3, title: '기획', projectKey: 'PLAN' }), 'RX')).toBe('부모를 「기획」(PLAN-3)으로 설정');
    expect(formatParentChanged(json({ hidden: true }, null), 'RX')).toBe('부모 볼 수 없는 에픽 해제');
    expect(formatParentChanged(json({ hidden: true }, { number: 2, title: '로그인', projectKey: 'RX' }), 'RX')).toBe(
      '볼 수 없는 에픽 → 「로그인」(RX-2)',
    );
    expect(formatParentChanged(json(null, { hidden: true }), 'RX')).toBe('부모를 볼 수 없는 에픽으로 설정');
  });

  it('설정은 받침에 맞는 조사와 따옴표·키로 쓴다', () => {
    expect(formatParentChanged(json(null, { number: 68, title: 'r76 에픽' }), 'RX')).toBe('부모를 「r76 에픽」(RX-68)으로 설정');
    expect(formatParentChanged(json(null, { number: 3, title: '로그인 개선' }), 'RX')).toBe('부모를 「로그인 개선」(RX-3)으로 설정');
    expect(formatParentChanged(json(null, { number: 4, title: '결제 모듈' }), 'RX')).toBe('부모를 「결제 모듈」(RX-4)로 설정');
    expect(formatParentChanged(json(null, { number: 5, title: '검색 기능' }), 'RX')).toBe('부모를 「검색 기능」(RX-5)으로 설정');
    expect(formatParentChanged(json(null, { number: 6, title: '메일 필터' }), 'RX')).toBe('부모를 「메일 필터」(RX-6)로 설정');
  });

  it('받침을 알 수 없는 제목(영문·숫자 끝)은 「(으)로」, 제목이 없으면 키만', () => {
    expect(formatParentChanged(json(null, { number: 7, title: 'Release v2' }), 'RX')).toBe('부모를 「Release v2」(RX-7)(으)로 설정');
    expect(formatParentChanged(json(null, { number: 8, title: '' }), 'RX')).toBe('부모를 RX-8(으)로 설정');
  });

  it('해제·변경도 같은 표기다', () => {
    expect(formatParentChanged(json({ number: 68, title: 'r76 에픽' }, null), 'RX')).toBe('부모 「r76 에픽」(RX-68) 해제');
    expect(formatParentChanged(json({ number: 1, title: 'A 에픽' }, { number: 2, title: 'B 에픽' }), 'RX')).toBe(
      '「A 에픽」(RX-1) → 「B 에픽」(RX-2)',
    );
  });

  it('값이 없거나 깨졌으면 기본 문구·원문', () => {
    expect(formatParentChanged(null, 'RX')).toBe('부모 변경');
    expect(formatParentChanged(json(null, null), 'RX')).toBe('부모 변경');
    expect(formatParentChanged('{oops', 'RX')).toBe('{oops');
  });
});

// WP-809: 상태 삭제로 이슈가 다른 상태로 옮겨진 이력(STATUS_MIGRATED) — fromValue 는 지운 상태 이름, toValue 는 옮겨 간 상태 이름.
describe('formatStatusMigrated', () => {
  it('지운 상태와 옮겨 간 상태를 따옴표로 보인다', () => {
    expect(formatStatusMigrated('코드 리뷰 중', '진행 중')).toBe("상태 삭제로 '코드 리뷰 중' → '진행 중'");
  });

  it('값이 비면 「없음」', () => {
    expect(formatStatusMigrated(null, '진행 중')).toBe("상태 삭제로 '없음' → '진행 중'");
  });
});

// WP-887 — 관계·외부 링크 이력. 상대를 읽을 수 없는 조회자에겐 서버가 other 를 {hidden:true} 로 가려 보낸다.
describe('formatRelationChanged', () => {
  const payload = (other: unknown) => JSON.stringify({ typeId: 2, label: '관련', other });

  it('같은 프로젝트 상대는 #번호, 다른 프로젝트는 키로 보인다', () => {
    expect(formatRelationChanged(payload({ projectKey: 'WP', number: 12, title: 'SSO 로그인' }), 'WP')).toBe(
      '관련 「SSO 로그인」(#12)',
    );
    expect(formatRelationChanged(payload({ projectKey: 'WPV', number: 28, title: '관계 유형' }), 'WP')).toBe(
      '관련 「관계 유형」(WPV-28)',
    );
  });

  it('가려진 상대는 「볼 수 없는 이슈」 — 키·제목을 드러내지 않는다', () => {
    expect(formatRelationChanged(payload({ hidden: true }), 'WP')).toBe('관련 볼 수 없는 이슈');
  });

  it('값이 없거나 깨졌으면 안전한 폴백', () => {
    expect(formatRelationChanged(null, 'WP')).toBe('관계 변경');
    expect(formatRelationChanged('{', 'WP')).toBe('관계 변경');
  });
});

describe('formatExternalLinkChanged', () => {
  const v = (label: string, key: string | null, title: string) =>
    JSON.stringify({ label, key, title, url: 'https://iacloud.atlassian.net/browse/CL-1' });

  it('추가·삭제는 말 「제목」(키), 키가 없으면 제목만', () => {
    expect(formatExternalLinkChanged(null, v('에픽에 속함', 'CL-1867', 'v1.7.0 버그 픽스'))).toBe(
      '에픽에 속함 「v1.7.0 버그 픽스」(CL-1867)',
    );
    expect(formatExternalLinkChanged(null, v('관련', null, '커널 표준안'))).toBe('관련 「커널 표준안」');
  });

  it('수정은 이전 → 이후', () => {
    expect(formatExternalLinkChanged(v('관련', 'CL-1', '옛 제목'), v('원인임', 'CL-1', '새 제목'))).toBe(
      '관련 「옛 제목」(CL-1) → 원인임 「새 제목」(CL-1)',
    );
  });

  it('값이 없거나 깨졌으면 안전한 폴백', () => {
    expect(formatExternalLinkChanged(null, null)).toBe('외부 링크 변경');
    expect(formatExternalLinkChanged(null, 'x')).toBe('외부 링크 변경');
  });
});

// WP-933: 구성요소 추가·제거 기록(당시 이름)과 구성요소 담당자 자동 지정 문구.
describe('formatComponentsChanged', () => {
  it('추가·제거를 + / - 로, 저장된(당시) 이름 그대로', () => {
    expect(formatComponentsChanged(JSON.stringify({ added: [{ id: 1, name: 'Compute' }], removed: [] }))).toBe('+ Compute');
    expect(formatComponentsChanged(JSON.stringify({ added: [], removed: [{ id: 2, name: '옛 이름' }] }))).toBe('- 옛 이름');
    expect(
      formatComponentsChanged(JSON.stringify({ added: [{ id: 1, name: 'A' }, { id: 3, name: 'B' }], removed: [{ id: 2, name: 'C' }] })),
    ).toBe('+ A, B / - C');
  });
  it('빈 값은 「구성요소 변경」, 깨진 JSON 은 원문', () => {
    expect(formatComponentsChanged(null)).toBe('구성요소 변경');
    expect(formatComponentsChanged('{oops')).toBe('{oops');
  });
});

describe('formatAssigneesChanged', () => {
  it('일반 담당자 변경은 + / -', () => {
    expect(formatAssigneesChanged(JSON.stringify({ added: [{ id: 1, name: '박순' }], removed: [{ id: 2, name: null }] }))).toBe(
      '+ 박순 / - #2',
    );
  });
  it('구성요소 담당자 자동 지정은 「구성요소 {이름} 담당자로 자동 지정 — {담당자}」', () => {
    const v = JSON.stringify({
      added: [{ id: 10, username: 'soon.park', name: '박순', kind: 'HUMAN' }],
      removed: [],
      reason: 'COMPONENT_DEFAULT',
      componentId: 3,
      componentName: 'Compute',
    });
    expect(formatAssigneesChanged(v)).toBe('구성요소 Compute 담당자로 자동 지정 — 박순');
  });
  it('구성요소 이름이 없어도 공백이 겹치지 않는다', () => {
    const v = JSON.stringify({ added: [{ id: 10, name: '박순' }], removed: [], reason: 'COMPONENT_DEFAULT' });
    expect(formatAssigneesChanged(v)).toBe('구성요소 담당자로 자동 지정 — 박순');
    expect(formatAssigneesChanged(JSON.stringify({ added: [], removed: [], reason: 'COMPONENT_DEFAULT' }))).toBe('구성요소 담당자로 자동 지정');
  });
});

// 라벨·첨부 이력은 구성요소와 같은 + / - 표기 도우미를 쓴다 — 기존 문구가 그대로인지 고정한다.
describe('formatLabelsChanged / formatAttachmentsChanged', () => {
  it('라벨: 추가·제거를 + / -, 빈 값은 「없음」, 변화 없음은 「변경 없음」, 깨진 JSON 은 원문', () => {
    expect(formatLabelsChanged(JSON.stringify({ added: [{ name: 'bug' }, { name: 'ui' }], removed: [{ name: 'old' }] }))).toBe(
      '+ bug, ui / - old',
    );
    expect(formatLabelsChanged(JSON.stringify({ added: [], removed: [{ name: 'old' }] }))).toBe('- old');
    expect(formatLabelsChanged(JSON.stringify({ added: [], removed: [] }))).toBe('변경 없음');
    expect(formatLabelsChanged(null)).toBe('없음');
    expect(formatLabelsChanged('{oops')).toBe('{oops');
  });
  it('첨부: 파일 이름을 + / -, 빈 값은 「첨부 변경」, 변화 없음은 「변경 없음」, 깨진 JSON 은 원문', () => {
    expect(
      formatAttachmentsChanged(
        JSON.stringify({ added: [{ fileId: 1, originalName: 'a.png' }], removed: [{ fileId: 2, originalName: 'b.pdf' }] }),
      ),
    ).toBe('+ a.png / - b.pdf');
    expect(formatAttachmentsChanged(JSON.stringify({ added: [], removed: [] }))).toBe('변경 없음');
    expect(formatAttachmentsChanged(null)).toBe('첨부 변경');
    expect(formatAttachmentsChanged('{oops')).toBe('{oops');
  });
});

describe('formatVersionsChanged', () => {
  it('추가·제거를 + / - 로, 저장된(당시) 이름 그대로', () => {
    expect(formatVersionsChanged(JSON.stringify({ added: [{ id: 1, name: '1.2' }], removed: [] }))).toBe('+ 1.2');
    expect(formatVersionsChanged(JSON.stringify({ added: [], removed: [{ id: 2, name: '옛 이름' }] }))).toBe('- 옛 이름');
    expect(
      formatVersionsChanged(JSON.stringify({ added: [{ id: 1, name: 'A' }], removed: [{ id: 2, name: 'B' }, { id: 3, name: 'C' }] })),
    ).toBe('+ A / - B, C');
  });
  it('빈 값은 「버전 변경」, 깨진 JSON 은 원문', () => {
    expect(formatVersionsChanged(null)).toBe('버전 변경');
    expect(formatVersionsChanged('{oops')).toBe('{oops');
  });
});

describe('formatTimeHistory (WP-2306)', () => {
  it('기록 수정은 「이전 → 이후」, 분이 그대로면(날짜·메모만 고침) 「1시간 (날짜·메모)」', () => {
    expect(formatTimeHistory('WORKLOG_UPDATED', '60', '90')).toBe('1시간 → 1시간 30분');
    expect(formatTimeHistory('WORKLOG_UPDATED', '60', '60')).toBe('1시간 (날짜·메모)');
  });
  it('추가는 새 분, 삭제는 지운 분, 예상 변경은 「이전 → 이후」', () => {
    expect(formatTimeHistory('WORKLOG_ADDED', null, '30')).toBe('30분');
    expect(formatTimeHistory('WORKLOG_DELETED', '30', null)).toBe('30분');
    expect(formatTimeHistory('ESTIMATE_CHANGED', null, '240')).toBe('없음 → 4시간');
  });
});

// WP-2340: GitLab MR 이력 — toValue 의 JSON 원문 대신 「MR !128 열림」 한 줄로 보인다.
describe('formatMrChanged', () => {
  const v = JSON.stringify({ iid: 128, title: 'WP-1 기능', url: 'https://gl/mr/128', source: 'feat/a', target: 'main' });

  it('MR !번호 와 상태 말을 한 줄로 보인다', () => {
    expect(formatMrChanged('MR_OPENED', v)).toBe('MR !128 열림');
    expect(formatMrChanged('MR_MERGED', v)).toBe('MR !128 머지됨');
    expect(formatMrChanged('MR_CLOSED', v)).toBe('MR !128 닫힘');
  });

  it('값이 없거나 깨졌거나 iid 가 없으면 번호 없이 「MR 열림」', () => {
    expect(formatMrChanged('MR_OPENED', null)).toBe('MR 열림');
    expect(formatMrChanged('MR_MERGED', '{oops')).toBe('MR 머지됨');
    expect(formatMrChanged('MR_CLOSED', JSON.stringify({ title: 'x' }))).toBe('MR 닫힘');
  });
});

// WP-2509 — 차단(의존성) 이력. 다른 프로젝트 상대는 키로, 읽을 수 없거나 번호가 없으면 가려서, 번호가 있는 옛 payload 는 지금 출력 그대로.
describe('formatDependencyChanged', () => {
  const payload = (other: unknown, direction = 'blocks') => JSON.stringify({ other, direction });

  it('가려진 상대는 「볼 수 없는 이슈」 — 키·제목을 드러내지 않는다', () => {
    expect(formatDependencyChanged(payload({ hidden: true }), 'DEPENDENCY_ADDED', 'WP')).toContain('볼 수 없는 이슈');
  });

  it('projectKey 가 있으면 「제목」(키) — 다른 프로젝트는 KEY-N', () => {
    expect(formatDependencyChanged(payload({ number: 7, title: 't', projectKey: 'OTH' }), 'DEPENDENCY_ADDED', 'WP')).toContain(
      '「t」(OTH-7)',
    );
    expect(formatDependencyChanged(payload({ number: 7, title: 't', projectKey: 'WP' }), 'DEPENDENCY_REMOVED', 'WP')).toContain(
      '「t」(#7)',
    );
  });

  it('번호가 없으면(projectKey 만 있음·번호·키 모두 없음) 「볼 수 없는 이슈」 — 빈 키 「#」를 내지 않는다', () => {
    expect(formatDependencyChanged(payload({ projectKey: 'OTH', title: 't' }), 'DEPENDENCY_ADDED', 'WP')).toBe(
      '볼 수 없는 이슈 (차단 중) 추가',
    );
    expect(formatDependencyChanged(payload({ title: 't' }), 'DEPENDENCY_ADDED', 'WP')).toBe('볼 수 없는 이슈 (차단 중) 추가');
  });

  it('번호가 있는 옛 형식(projectKey 없음)은 지금처럼 제목/번호로 보인다', () => {
    expect(formatDependencyChanged(payload({ number: 3, title: 't' }), 'DEPENDENCY_ADDED', 'WP')).toBe('t (차단 중) 추가');
    expect(formatDependencyChanged(payload({ number: 3 }, 'blockedBy'), 'DEPENDENCY_REMOVED', 'WP')).toBe('#3 (차단됨) 제거');
  });
});

// WP-2690: 끊긴 AI 작업 기록을 사람이 정리했을 때의 이력 — toValue 는 {workerUsername, workerName, fromState} JSON.
describe('formatAgentWorkCanceled', () => {
  it('작업자 이름을 넣은 문구를 만든다', () => {
    expect(formatAgentWorkCanceled('{"workerUsername":"a@x","workerName":"클로드","fromState":"WORKING"}')).toBe(
      '클로드 의 작업 기록을 정리했습니다',
    );
  });

  it('이름이 없으면 username 으로 대신한다', () => {
    expect(formatAgentWorkCanceled('{"workerUsername":"a@x","fromState":"WORKING"}')).toBe('a@x 의 작업 기록을 정리했습니다');
  });

  it('값이 비었거나 깨진 JSON·이름 없는 값이면 「작업 기록 정리」만 보인다', () => {
    expect(formatAgentWorkCanceled(null)).toBe('작업 기록 정리');
    expect(formatAgentWorkCanceled('{깨짐')).toBe('작업 기록 정리');
    expect(formatAgentWorkCanceled('{"fromState":"WORKING"}')).toBe('작업 기록 정리');
    expect(formatAgentWorkCanceled('null')).toBe('작업 기록 정리');
  });
});

describe('historyEventPhrase (WP-2690)', () => {
  it('작업 기록 정리는 시간 기록(작업 기록 추가·수정·삭제)과 구분되게 AI 작업이라고 밝힌다', () => {
    expect(historyEventPhrase('AGENT_WORK_CANCELED')).toBe('AI 작업 기록 정리');
  });

  // WP-3531: 홈 활동 피드에만 오는 이슈 생성(이력 enum 에 없는 종류).
  it('이슈 생성(CREATED)은 「생성」이다', () => {
    expect(historyEventPhrase('CREATED')).toBe('생성');
  });
});
