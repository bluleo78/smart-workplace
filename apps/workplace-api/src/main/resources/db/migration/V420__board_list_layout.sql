-- V420 (WP-3168): 게시판 목록 모양 — 표(TABLE, 기본) 또는 카드(CARD).
-- expand-only: 기본값이 있는 열 추가라 옛 파드의 INSERT 도 그대로 동작한다.
ALTER TABLE board ADD COLUMN list_layout VARCHAR(8) NOT NULL DEFAULT 'TABLE' CHECK (list_layout IN ('TABLE','CARD'));
