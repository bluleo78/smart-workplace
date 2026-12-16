// 상위 고르기(슬롯·피커)의 문구 — 일반 이슈는 「상위 에픽」, 에픽 상세(WP-2511)는 「상위 이니셔티브」로 바뀐다.
// 왜: 모드마다 흩어진 삼항을 한 표로 모아 두 컴포넌트가 같은 문구를 쓰고, 새 문구가 한곳에만 늘게 한다.

import type { ParentCandidateType } from '../hooks/queries/useProjectEpics';

/** 상위 후보 유형별 문구 한 벌. */
export interface ParentCopy {
  /** 후보 이름 — 「에픽 번호 또는 제목」·「상위 에픽 해제」 같은 문구에 끼운다. */
  noun: string;
  /** 슬롯 머리글. */
  slotLabel: string;
  /** 상위가 없을 때 슬롯 버튼. */
  connect: string;
  /** 상위가 없을 때 슬롯 안내. */
  none: string;
  /** 피커 입력 안내 — 같은 프로젝트 번호·제목·다른 프로젝트 키 예시. */
  placeholder: string;
  /** 후보를 불러오는 동안 피커 안내. */
  loadingText: string;
  /** 후보가 하나도 없을 때 피커 안내. */
  emptyText: string;
}

export const PARENT_COPY: Record<ParentCandidateType, ParentCopy> = {
  EPIC: {
    noun: '에픽',
    slotLabel: '상위 에픽',
    connect: '에픽 연결',
    none: '연결된 에픽 없음',
    placeholder: '예: 12, v1.7 또는 PLAN-3 (비우면 해제)',
    loadingText: '에픽을 불러오는 중…',
    emptyText: '맞는 에픽이 없습니다',
  },
  INITIATIVE: {
    noun: '이니셔티브',
    slotLabel: '상위 이니셔티브',
    connect: '이니셔티브 연결',
    none: '연결된 이니셔티브 없음',
    placeholder: '예: 3, 분기 계획 또는 PLAN-1 (비우면 해제)',
    loadingText: '이니셔티브를 불러오는 중…',
    emptyText: '연결할 이니셔티브가 없습니다',
  },
};
