-- V429 (WP-3169): 게시판 글 초안 — AI 가 제안하고 사람이 글쓰기 화면에서 고쳐 게시한다.
-- 초안을 글 표의 상태 칸으로 두지 않는다 — 글 번호·알림·목록·필독 집계마다 초안을 걸러야 해 새는 자리가 많다.
--
-- expand-only: 새 표, 기본값 있는 열, NULL 허용 열만 추가한다(옛 파드는 모른다).
-- tenant_id·RLS·GRANT: V424(board_post_confirmation)와 같은 형, 시퀀스 GRANT 는 V418(board)과 같은 형.

CREATE TABLE board_post_draft (
  id             BIGSERIAL    PRIMARY KEY,
  tenant_id      BIGINT       NOT NULL DEFAULT NULLIF(current_setting('app.tenant_id', true), '')::bigint
                              REFERENCES tenant(id),
  board_id       BIGINT       NOT NULL REFERENCES board(id) ON DELETE CASCADE,
  -- 확인할 사람 — 이 초안을 보는 유일한 사람.
  reviewer_id    BIGINT       NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  created_by     BIGINT       NULL REFERENCES "user"(id) ON DELETE SET NULL,
  title          VARCHAR(200) NOT NULL,
  body           TEXT         NOT NULL,
  created_at     TIMESTAMPTZ  NOT NULL DEFAULT now()
);
COMMENT ON TABLE board_post_draft IS '게시글 초안 — 확인할 사람이 고쳐 게시하거나 버린다 (WP-3169)';
CREATE INDEX idx_board_post_draft_tenant ON board_post_draft (tenant_id);
CREATE INDEX idx_board_post_draft_board ON board_post_draft (board_id);
CREATE INDEX idx_board_post_draft_reviewer ON board_post_draft (reviewer_id, created_at DESC, id DESC);
CREATE INDEX idx_board_post_draft_created_by ON board_post_draft (created_by);
ALTER TABLE board_post_draft ENABLE ROW LEVEL SECURITY;
ALTER TABLE board_post_draft FORCE ROW LEVEL SECURITY;
CREATE POLICY board_post_draft_tenant_isolation ON board_post_draft
  USING      (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::bigint)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::bigint);
GRANT SELECT, INSERT, UPDATE, DELETE ON board_post_draft TO app_tenant;
GRANT USAGE, SELECT ON SEQUENCE board_post_draft_id_seq TO app_tenant;

-- AI 초안에서 게시한 글 표식 — 글을 고쳐도 남는다.
ALTER TABLE board_post ADD COLUMN ai_drafted BOOLEAN NOT NULL DEFAULT false;

-- 초안 확인 요청 알림의 대상 — 초안이 게시·버려지면 알림도 지운다(V418 board_post_id 와 같은 형).
ALTER TABLE notification ADD COLUMN board_post_draft_id BIGINT NULL REFERENCES board_post_draft(id) ON DELETE CASCADE;
CREATE INDEX idx_notification_board_post_draft ON notification (board_post_draft_id) WHERE board_post_draft_id IS NOT NULL;
