// src/components/filter/types.ts
// 범용 facet 필터의 도메인 비결합 타입. 이슈/연락처 등 어떤 상태 모델과도 무관.
import type { ReactNode } from 'react';

// facet 값. 문자열 enum(상태·우선순위) 또는 숫자 id(라벨·사이클·유형) 모두 허용.
export type FacetValue = string | number;

// facet 의 개별 선택 옵션. render 가 있으면 칩/배지/아바타 등 커스텀 표시, 없으면 label 텍스트.
export interface FacetOption {
  value: FacetValue;
  label: string;
  render?: ReactNode;
  // 검색칸이 label 말고 더 맞출 글자(예: 프로젝트 키) — 생략하면 label 만 맞춘다.
  searchText?: string;
  // 묶음 머리글(예: 구성요소의 「보관됨」) — 앞 옵션과 group 이 달라지는 자리에 작은 머리글을 그린다. 생략 = 묶음 없음.
  group?: string;
}

// 하나의 필터 차원(facet) 정의. options 는 호출부가 정적/페치해 전달.
export interface FacetDef {
  key: string; // 'status' | 'priority' | 'label' | 'cycle' | 'type' ...
  label: string; // '상태' '우선순위' ...
  options: FacetOption[];
  // 값 2개 이상 선택 시 결합 방식. 생략(기본) = OR(합집합).
  // 'and' 는 선택한 값을 모두 가진 항목만 매칭(예: 라벨) — 다른 facet과 의미가 달라 UI 에 명시해야 한다 (#626).
  combineMode?: 'and';
  // 단일 선택 facet(예: 완료일 기간) — 값을 고르면 기존 값을 대체하고, 같은 값을 다시 고르면 해제한다. 생략(기본) = 멀티셀렉트.
  single?: boolean;
  // 「＋ 필터」·「더 보기」 목록에는 올리지 않는다 — 값이 걸려 있는 동안 칩으로만 보이는 facet(예: 옵션이 없는 「알 수 없는 담당자」 칩, WP-2403).
  // 목록에 올리면 고를 값이 없는 빈 항목이 생긴다. 생략(기본) = 목록에 올린다.
  menuHidden?: boolean;
  // 「N개 선택」 의 세는 단위 — 사람(담당자)은 '명'. 생략 = '개'(WP-1020 빠른 필터 팝오버 꼬리말).
  countUnit?: '명' | '개';
  // options 에 없는 값의 칩 문구(예: 직접 지정한 기간 「10/1–10/10」). undefined 를 돌려주면 「(알 수 없음)」으로 본다.
  valueLabel?: (v: FacetValue) => string | undefined;
  // 서버 검색 facet(예: 보고자, WP-2493) — 후보가 많아 옵션을 전부 들고 있지 않고 검색어마다 서버에서 좁혀 받는다.
  // 검색칸은 입력을 onQueryChange 로 호출부에 넘기고(비우면 ''), FacetValueList 는 클라이언트 필터를 건너뛰어 options 를 그대로 보인다.
  // hasMore — 서버가 한 번에 주는 상한만큼 왔다(더 있을 수 있음 → 「검색으로 찾아 보세요」 안내).
  // loading — 검색 결과가 오는 중(「검색 중…」), empty — 검색어에 맞는 서버 결과가 없음(「일치하는 항목이 없습니다」).
  remoteSearch?: { onQueryChange: (query: string) => void; loading?: boolean; empty?: boolean; hasMore?: boolean };
  // 옵션 목록 아래 추가 영역(예: 「기간 직접 지정」 달력). select 는 값을 (대체하여) 고른다 — 이미 골라진 값이면 아무것도 하지 않는다.
  // expanded/setExpanded — 추가 영역이 크게 펼쳐졌는가(달력). 펼친 동안 옵션 목록을 접어 팝오버가 화면 높이 안에 들게 한다.
  renderExtra?: (args: {
    selected: FacetValue[];
    select: (v: FacetValue) => void;
    expanded: boolean;
    setExpanded: (expanded: boolean) => void;
  }) => ReactNode;
}

// facetKey → 선택된 값들. 멀티셀렉트(AND/OR 결합 의미는 호출부 책임).
export type FilterValue = Record<string, FacetValue[]>;

/** facet 변경 부가 정보(WP-2148) — cleared 는 「선택 해제」 단추로 그 facet 을 통째로 비웠다는 표시(마지막 값 하나를 끈 토글과 구분). */
export interface FacetChangeMeta {
  cleared?: string;
  /** 이 변경을 만든 기준값 — useFacetToggle 이 보내기 전 latest ref(낙관 상태). 없으면 호출부가 렌더 값을 기준으로 본다. */
  base?: FilterValue;
}
