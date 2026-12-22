-- V424 (WP-3167): 게시판 필독·상단 고정·확인.
-- 필독·고정은 글에 끝 날짜만 두고 지났는지는 조회할 때 판정한다(스케줄러 없음). 대상 명단은 저장하지 않는다 — 조회 때 범위로 센다.
--
-- expand-only: 기본값 있는 열·NULL 허용 열·새 표만 추가한다(옛 파드는 모른다). 있던 게시판은 세 기능이 꺼진 채다.

ALTER TABLE board
  ADD COLUMN must_read_enabled   BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN read_status_enabled BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN pin_enabled         BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE board_post
  ADD COLUMN must_read_until  DATE NULL,
  ADD COLUMN pinned_until     DATE NULL,
  -- 「다시 알림」을 마지막으로 보낸 날(KST) — 글마다 하루 한 번.
  ADD COLUMN last_reminded_on DATE NULL;
-- 필독 목록·배지 — 끝 날짜가 있는 글만 훑는다.
CREATE INDEX idx_board_post_must_read ON board_post (tenant_id, must_read_until)
  WHERE must_read_until IS NOT NULL;

CREATE TABLE board_post_confirmation (
  post_id        BIGINT       NOT NULL REFERENCES board_post(id) ON DELETE CASCADE,
  user_id        BIGINT       NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  tenant_id      BIGINT       NOT NULL DEFAULT NULLIF(current_setting('app.tenant_id', true), '')::bigint
                              REFERENCES tenant(id),
  confirmed_at   TIMESTAMPTZ  NOT NULL DEFAULT now(),
  PRIMARY KEY (post_id, user_id)
);
COMMENT ON TABLE board_post_confirmation IS '필독 글 「확인」(사람별) (WP-3167)';
CREATE INDEX idx_board_post_confirmation_tenant ON board_post_confirmation (tenant_id);
CREATE INDEX idx_board_post_confirmation_user ON board_post_confirmation (user_id);
ALTER TABLE board_post_confirmation ENABLE ROW LEVEL SECURITY;
ALTER TABLE board_post_confirmation FORCE ROW LEVEL SECURITY;
CREATE POLICY board_post_confirmation_tenant_isolation ON board_post_confirmation
  USING      (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::bigint)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::bigint);
GRANT SELECT, INSERT, UPDATE, DELETE ON board_post_confirmation TO app_tenant;
