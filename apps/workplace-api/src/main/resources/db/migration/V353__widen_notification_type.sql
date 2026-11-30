-- WP-2175 개인 비서 Gen:iA 로그인 만료 알림 — 알림 종류(type) 컬럼 넓히기.
-- 새 값 PERSONAL_ASSISTANT_LOGIN_EXPIRING 은 33 글자라 VARCHAR(32) 에는 insert 가 value too long 으로 막힌다
-- (설계는 CHECK 제약만 보고 마이그레이션이 필요 없다고 본다 — 컬럼 길이 제약은 별도다).
-- 32 글자 이하로만 넓히는 것이 아니라 64 로 넓힌다 — 다음 길이 초과 알림 종류가 또 같은 벽에 부딪히지 않게.
-- 넓히기만 하는 변경이라 구·신 버전이 섞여 돌아도 안전하다(expand) — 기존에 저장된 값은 모두 32 글자 이하다.
ALTER TABLE notification ALTER COLUMN type TYPE VARCHAR(64);
