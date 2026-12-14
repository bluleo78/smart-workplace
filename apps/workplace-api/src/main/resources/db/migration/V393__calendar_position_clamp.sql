-- WP-2830: 말미 배치가 API 계약 상한(0~10000)을 넘어 10001+ 가 저장됐다 — 계약 안으로 정리한다.
-- WP-747 전에 저장된 음수 행도 하단(0)으로 올린다 — 그대로 두면 받은 값을 되쓸 때 @Min(0) 으로 400 이 된다.
-- 같은 값은 id 순이라 꼬리 정렬은 그대로다.
UPDATE calendar SET position = LEAST(GREATEST(position, 0), 10000) WHERE position NOT BETWEEN 0 AND 10000;
