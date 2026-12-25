// 타임라인 데이터 모델 — timelineData.ts(변환 로직)와 TimelineGantt.tsx(렌더러) 양쪽이
// 소비하는 공용 인터페이스. 두 파일이 서로의 타입을 직접 import 하면 순환 import 가
// 발생하므로(#649) 데이터 모델만 이 파일로 분리했다.
import type { IssueResponse, IssueStatus } from '@/types/issue';

/** 간트에 표시할 이슈 1건 — start 가 null 이면 마감일만 있는 이슈(1일 폭 막대로 렌더). */
export interface TimelineBar {
  issueNumber: number;
  issueKey: string;
  title: string;
  start: string | null;
  due: string;
  status: IssueStatus;
  /** 취소된 에픽에서 「에픽 없음」으로 옮겨진 이슈의 원래 에픽 제목(WP-247). */
  formerEpicTitle?: string;
}

/** 프로젝트 마일스톤 — 상단 고정 레인의 칩/점선으로 렌더된다(#648, 더 이상 SVAR task 가 아니다). */
export interface TimelineMilestoneMarker {
  id: number;
  name: string;
  dueDate: string;
}

/** 프로젝트 버전 출시일(WP-888) — 마일스톤 레인 아래 「버전」 레인의 ▲ 칩/점선으로 렌더된다. 출시일이 있는 미출시·출시됨만. */
export interface TimelineVersionMarker {
  id: number;
  name: string;
  /** 출시일 yyyy-MM-dd. */
  date: string;
  status: 'UNRELEASED' | 'RELEASED';
}

/** 사이클(스프린트) 구간 — 눈금 셀 배경(highlightTime)으로 표시. */
export interface TimelineCycleBand {
  id: number;
  name: string;
  startDate: string;
  endDate: string;
}

/** 이슈 간 의존 관계 — 표시 전용(SVAR link 생성 편집 UI는 비활성). */
export interface TimelineDependencyEdge {
  fromIssueNumber: number;
  toIssueNumber: number;
}

/** yyyy-MM-dd 날짜 구간(양끝 포함). */
export interface DateSpan {
  start: string;
  due: string;
}

/** 에픽 그룹 1개 — 간트 트리의 부모 행. no-epic 은 에픽 없는 이슈들의 가상 그룹. */
export interface TimelineEpicGroup {
  key: string;
  epicNumber: number | null;
  /** 다른 프로젝트 에픽 묶음(WP-1039)의 프로젝트 키 — 그룹 행을 누르면 그 프로젝트 에픽으로 간다. 이 프로젝트 에픽·no-epic 은 없음. */
  epicProjectKey?: string;
  title: string;
  /** 에픽 상태 — 완료·취소 막대 표시용(WP-247). 응답에 에픽이 없는 합성 그룹·no-epic 은 null. */
  status: IssueStatus | null;
  /** 에픽 색 토큰(WP-1017) — 간트 에픽 막대 색. 에픽 행의 epicColor(없으면 유형 색), 합성 그룹은 하위가 실어 온 부모 요약 색. no-epic 은 없음. */
  colorToken?: string;
  done: number;
  total: number;
  /** 에픽 막대 범위 — 에픽 자체 기간 우선, 없으면 하위 막대 min-start~max-due 롤업(#662·WP-248, no-epic 은 롤업). 둘 다 없으면 null. 간트 영역의 막대 표시 여부는 이 값과 무관(no-epic 은 group id 기준 CSS 로 항상 숨김). */
  range: DateSpan | null;
  /** 하위 막대 롤업 — range 가 에픽 자체 기간일 때만 값이 있고, 에픽 막대 아래 얇은 막대(실제 범위·초과 구간)로 그린다(WP-249).
      range 가 이미 하위 롤업이거나 날짜 있는 하위가 없으면 null. */
  rollup: DateSpan | null;
  bars: TimelineBar[];
  /** 날짜(마감일) 없는 하위 이슈 — 에픽 아래 행으로 표시(간트 막대 없음, 시작일/기간 "미정").
      "일정 미정" 섹션 대신 소속 에픽 아래에 노출한다(중복 없음). no-epic 그룹은 항상 빈 배열. */
  undatedChildren: IssueResponse[];
}

/** 간트 보기 단위 — 일(WP-889)·주·월. */
export type TimelineZoom = 'day' | 'week' | 'month';

/** URL `period` 값(WP-247) — 조회 기간 선택지. active 가 기본(URL 생략). no-cycle = 「사이클 없음」(WP-1330, 기간 제한 없음). */
export type PeriodParam =
  | { kind: 'active' }
  | { kind: 'cycle'; id: number }
  | { kind: 'no-cycle' }
  | { kind: 'quarter' }
  | { kind: 'rolling' }
  | { kind: 'range'; from: string; to: string }
  | { kind: 'all' };

/**
 * 풀린 조회 기간(양끝 포함, yyyy-MM-dd). fallbackNote 는 요청한 기간을 못 써서 다른 기간으로 대체했을 때의 안내.
 * labelTail 은 label 끝의 기간 꼬리(「 · 10/1–10/14」) — 좁은 단추가 이름과 기간을 따로 줄이는 데 쓴다. 이름만 있는 라벨이면 없다(WP-3533).
 */
export interface TimelinePeriod {
  from: string;
  to: string;
  label: string;
  labelTail?: string;
  fallbackNote: string | null;
}

/**
 * 사이클 소속 거름(WP-1330) — 사이클 선택지(활성 사이클·특정 사이클)는 날짜 겹침이 아니라 소속으로 거른다.
 * cycles = 이 사이클들 중 하나에 든 이슈만, none = 사이클이 하나도 없는 이슈만(「사이클 없음」).
 */
export type CycleScope = { kind: 'cycles'; ids: number[] } | { kind: 'none' };

/**
 * 타임라인 화면 거름 옵션(WP-247). includeCanceled = 상태 필터에 「취소」가 있음. period 가 null/없음이면 기간으로 거르지 않는다.
 * cycleScope 가 있으면(WP-1330) 기간 겹침 대신 사이클 소속으로 거른다 — period 는 간트 축·스크롤용으로만 쓰인다.
 */
export interface TimelineViewOptions {
  includeCanceled?: boolean;
  period?: TimelinePeriod | null;
  cycleScope?: CycleScope | null;
}
