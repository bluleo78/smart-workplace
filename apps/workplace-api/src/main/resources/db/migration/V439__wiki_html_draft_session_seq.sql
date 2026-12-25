-- WP-3482 — 겹친 편집 중 신호가 보낸 순서와 다르게 닿아도 늦게 온 옛 소스가 새 임시 저장본을 덮지 않게, 저장본을 남긴 편집 세션(token)과
--   그 세션이 소스에 붙인 순번을 함께 둔다. 잠금 줄이 아니라 저장본 줄에 두는 것은 롤링 배포 중 구 버전이 잠금을 넘겨줄 때 순번을 되돌리지 않아
--   새 세션의 저장이 버려지지 않게 하려는 것이다. 둘 다 null 허용 — 순번 없는 신호(구 화면·구 버전)는 전처럼 덮는다.
ALTER TABLE wiki_html_draft
  ADD COLUMN session_token UUID,
  ADD COLUMN session_seq BIGINT;
