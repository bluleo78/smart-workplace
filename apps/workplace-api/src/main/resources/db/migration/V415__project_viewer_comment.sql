-- WP-3067: 보기 전용(VIEWER) 멤버가 이슈 댓글·반응을 쓸 수 있는지 정하는 프로젝트 설정.
-- 기본 끔(false) — 기존 프로젝트의 동작은 그대로. 구 버전 코드는 이 칸을 읽지 않으므로 롤링 배포에 안전하다.
alter table project add column viewer_comment boolean not null default false;
