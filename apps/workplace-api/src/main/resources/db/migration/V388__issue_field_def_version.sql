-- WP-2645: 필드 정의 수정의 낙관적 락 — 낡은 기준으로 저장하면 409. 수정마다 +1.
ALTER TABLE issue_field_def ADD COLUMN version INTEGER NOT NULL DEFAULT 1;
