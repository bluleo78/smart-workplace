// 저장된 뷰 쿼리키 (키 전용 — resourceInvalidation 이 훅 모듈을 끌어오지 않게 분리).

/** 모든 이슈 뷰 목록 쿼리 키(WP-2318) — 프로젝트 키 자리에 예약어 __all__ 을 둬 ['savedViews', 키] 계열에 묶는다. */
export const ALL_ISSUES_VIEWS_KEY = ['savedViews', '__all__'] as const;

/** 볼 수 있는 저장 뷰 목록 쿼리 키(WP-2319) — 예약어 __accessible__ 로 ['savedViews', 키] 계열에 묶는다. */
export const ACCESSIBLE_VIEWS_KEY = ['savedViews', '__accessible__'] as const;
