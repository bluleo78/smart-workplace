-- V417 (WP-3158): 게시판(board) — 게시판·범위 지정·글·첨부·본문 그림·댓글·북마크·알림 끄기.
-- 누가 읽고 쓰는지는 저장하지 않는다: 조회할 때마다 범위로 판정한다(global/share/BoardAccess) — 부서 이동에 맞출 것이 없게.
--
-- expand-only: 새 표, notification 의 NULL 허용 열, 새 권한만 추가한다(옛 파드는 모른다).
-- tenant_id·RLS·GRANT: V414(company_holiday)와 같은 형 — 기본값은 GUC, FK, ENABLE+FORCE, USING+WITH CHECK, DELETE 포함.

CREATE TABLE board (
  id             BIGSERIAL    PRIMARY KEY,
  tenant_id      BIGINT       NOT NULL DEFAULT NULLIF(current_setting('app.tenant_id', true), '')::bigint
                              REFERENCES tenant(id),
  name           VARCHAR(50)  NOT NULL,
  description    VARCHAR(200) NULL,
  scope          VARCHAR(16)  NOT NULL CHECK (scope IN ('COMPANY', 'DEPARTMENT', 'MEMBERS')),
  -- 부서가 지워지면 NULL — 범위가 넓어지지 않고 관리자만 본다. 그래서 「DEPARTMENT 면 NOT NULL」 제약은 두지 않는다.
  department_id  BIGINT       NULL REFERENCES user_group(id) ON DELETE SET NULL,
  write_policy   VARCHAR(8)   NOT NULL CHECK (write_policy IN ('ALL', 'ADMINS')),
  comments_enabled BOOLEAN    NOT NULL DEFAULT true,
  last_post_no   INTEGER      NOT NULL DEFAULT 0,
  version        INTEGER      NOT NULL DEFAULT 0,
  created_by     BIGINT       NULL REFERENCES "user"(id) ON DELETE SET NULL,
  created_at     TIMESTAMPTZ  NOT NULL DEFAULT now(),
  updated_at     TIMESTAMPTZ  NOT NULL DEFAULT now()
);
COMMENT ON TABLE board IS '게시판 — 범위(전사/부서/지정)와 글쓰기 정책 (WP-3158)';
CREATE INDEX idx_board_tenant ON board (tenant_id);
CREATE INDEX idx_board_department ON board (department_id);
CREATE INDEX idx_board_created_by ON board (created_by);
ALTER TABLE board ENABLE ROW LEVEL SECURITY;
ALTER TABLE board FORCE ROW LEVEL SECURITY;
CREATE POLICY board_tenant_isolation ON board
  USING      (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::bigint)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::bigint);
GRANT SELECT, INSERT, UPDATE, DELETE ON board TO app_tenant;
GRANT USAGE, SELECT ON SEQUENCE board_id_seq TO app_tenant;

CREATE TABLE board_admin (
  board_id       BIGINT       NOT NULL REFERENCES board(id) ON DELETE CASCADE,
  user_id        BIGINT       NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  tenant_id      BIGINT       NOT NULL DEFAULT NULLIF(current_setting('app.tenant_id', true), '')::bigint
                              REFERENCES tenant(id),
  PRIMARY KEY (board_id, user_id)
);
COMMENT ON TABLE board_admin IS '게시판 관리자 (WP-3158)';
CREATE INDEX idx_board_admin_tenant ON board_admin (tenant_id);
CREATE INDEX idx_board_admin_user ON board_admin (user_id);
ALTER TABLE board_admin ENABLE ROW LEVEL SECURITY;
ALTER TABLE board_admin FORCE ROW LEVEL SECURITY;
CREATE POLICY board_admin_tenant_isolation ON board_admin
  USING      (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::bigint)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::bigint);
GRANT SELECT, INSERT, UPDATE, DELETE ON board_admin TO app_tenant;

CREATE TABLE board_member (
  board_id       BIGINT       NOT NULL REFERENCES board(id) ON DELETE CASCADE,
  user_id        BIGINT       NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  tenant_id      BIGINT       NOT NULL DEFAULT NULLIF(current_setting('app.tenant_id', true), '')::bigint
                              REFERENCES tenant(id),
  PRIMARY KEY (board_id, user_id)
);
COMMENT ON TABLE board_member IS '지정 범위(MEMBERS)의 직접 지정 사람·AI (WP-3158)';
CREATE INDEX idx_board_member_tenant ON board_member (tenant_id);
CREATE INDEX idx_board_member_user ON board_member (user_id);
ALTER TABLE board_member ENABLE ROW LEVEL SECURITY;
ALTER TABLE board_member FORCE ROW LEVEL SECURITY;
CREATE POLICY board_member_tenant_isolation ON board_member
  USING      (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::bigint)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::bigint);
GRANT SELECT, INSERT, UPDATE, DELETE ON board_member TO app_tenant;

CREATE TABLE board_member_group (
  board_id       BIGINT       NOT NULL REFERENCES board(id) ON DELETE CASCADE,
  group_id       BIGINT       NOT NULL REFERENCES user_group(id) ON DELETE CASCADE,
  tenant_id      BIGINT       NOT NULL DEFAULT NULLIF(current_setting('app.tenant_id', true), '')::bigint
                              REFERENCES tenant(id),
  PRIMARY KEY (board_id, group_id)
);
COMMENT ON TABLE board_member_group IS '지정 범위(MEMBERS)의 부서(하위 포함) (WP-3158)';
CREATE INDEX idx_board_member_group_tenant ON board_member_group (tenant_id);
CREATE INDEX idx_board_member_group_group ON board_member_group (group_id);
ALTER TABLE board_member_group ENABLE ROW LEVEL SECURITY;
ALTER TABLE board_member_group FORCE ROW LEVEL SECURITY;
CREATE POLICY board_member_group_tenant_isolation ON board_member_group
  USING      (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::bigint)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::bigint);
GRANT SELECT, INSERT, UPDATE, DELETE ON board_member_group TO app_tenant;

CREATE TABLE board_post (
  id             BIGSERIAL    PRIMARY KEY,
  tenant_id      BIGINT       NOT NULL DEFAULT NULLIF(current_setting('app.tenant_id', true), '')::bigint
                              REFERENCES tenant(id),
  board_id       BIGINT       NOT NULL REFERENCES board(id) ON DELETE CASCADE,
  post_no        INTEGER      NOT NULL,
  title          VARCHAR(200) NOT NULL,
  body           TEXT         NOT NULL,
  author_id      BIGINT       NULL REFERENCES "user"(id) ON DELETE SET NULL,
  version        BIGINT       NOT NULL DEFAULT 0,
  view_count     INTEGER      NOT NULL DEFAULT 0,
  created_at     TIMESTAMPTZ  NOT NULL DEFAULT now(),
  -- 제목·본문·첨부를 고칠 때만 바꾼다(조회수·댓글은 건드리지 않는다).
  updated_at     TIMESTAMPTZ  NOT NULL DEFAULT now(),
  edited         BOOLEAN      NOT NULL DEFAULT false,
  CONSTRAINT uq_board_post_no UNIQUE (board_id, post_no)
);
COMMENT ON TABLE board_post IS '게시글 — post_no 는 게시판 안 번호 (WP-3158)';
-- 최근 글(/board-posts/recent)의 정렬 순서까지 받친다.
CREATE INDEX idx_board_post_tenant ON board_post (tenant_id, created_at DESC, id DESC);
CREATE INDEX idx_board_post_author ON board_post (author_id);
ALTER TABLE board_post ENABLE ROW LEVEL SECURITY;
ALTER TABLE board_post FORCE ROW LEVEL SECURITY;
CREATE POLICY board_post_tenant_isolation ON board_post
  USING      (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::bigint)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::bigint);
GRANT SELECT, INSERT, UPDATE, DELETE ON board_post TO app_tenant;
GRANT USAGE, SELECT ON SEQUENCE board_post_id_seq TO app_tenant;

CREATE TABLE board_post_attachment (
  file_id        BIGINT       PRIMARY KEY REFERENCES file(id) ON DELETE CASCADE,
  tenant_id      BIGINT       NOT NULL DEFAULT NULLIF(current_setting('app.tenant_id', true), '')::bigint
                              REFERENCES tenant(id),
  post_id        BIGINT       NOT NULL REFERENCES board_post(id) ON DELETE CASCADE,
  position       INTEGER      NOT NULL,
  attached_by    BIGINT       NULL REFERENCES "user"(id) ON DELETE SET NULL,
  attached_at    TIMESTAMPTZ  NOT NULL DEFAULT now()
);
COMMENT ON TABLE board_post_attachment IS '게시글 첨부 파일 (WP-3158)';
CREATE INDEX idx_board_post_attachment_tenant ON board_post_attachment (tenant_id);
CREATE INDEX idx_board_post_attachment_post ON board_post_attachment (post_id);
CREATE INDEX idx_board_post_attachment_attached_by ON board_post_attachment (attached_by);
ALTER TABLE board_post_attachment ENABLE ROW LEVEL SECURITY;
ALTER TABLE board_post_attachment FORCE ROW LEVEL SECURITY;
CREATE POLICY board_post_attachment_tenant_isolation ON board_post_attachment
  USING      (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::bigint)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::bigint);
GRANT SELECT, INSERT, UPDATE, DELETE ON board_post_attachment TO app_tenant;

CREATE TABLE board_post_image (
  file_id        BIGINT       PRIMARY KEY REFERENCES file(id) ON DELETE CASCADE,
  tenant_id      BIGINT       NOT NULL DEFAULT NULLIF(current_setting('app.tenant_id', true), '')::bigint
                              REFERENCES tenant(id),
  board_id       BIGINT       NOT NULL REFERENCES board(id) ON DELETE CASCADE,
  post_id        BIGINT       NULL     REFERENCES board_post(id) ON DELETE CASCADE,
  uploaded_by    BIGINT       NULL REFERENCES "user"(id) ON DELETE SET NULL,
  uploaded_at    TIMESTAMPTZ  NOT NULL DEFAULT now()
);
COMMENT ON TABLE board_post_image IS '본문 그림 — post_id 가 NULL 이면 올렸지만 아직 글에 묶이지 않은 것 (WP-3158)';
CREATE INDEX idx_board_post_image_tenant ON board_post_image (tenant_id);
CREATE INDEX idx_board_post_image_board ON board_post_image (board_id, uploaded_by);
CREATE INDEX idx_board_post_image_post ON board_post_image (post_id);
CREATE INDEX idx_board_post_image_uploaded_by ON board_post_image (uploaded_by);
ALTER TABLE board_post_image ENABLE ROW LEVEL SECURITY;
ALTER TABLE board_post_image FORCE ROW LEVEL SECURITY;
CREATE POLICY board_post_image_tenant_isolation ON board_post_image
  USING      (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::bigint)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::bigint);
GRANT SELECT, INSERT, UPDATE, DELETE ON board_post_image TO app_tenant;

CREATE TABLE board_comment (
  id             BIGSERIAL    PRIMARY KEY,
  tenant_id      BIGINT       NOT NULL DEFAULT NULLIF(current_setting('app.tenant_id', true), '')::bigint
                              REFERENCES tenant(id),
  post_id        BIGINT       NOT NULL REFERENCES board_post(id) ON DELETE CASCADE,
  author_id      BIGINT       NULL REFERENCES "user"(id) ON DELETE SET NULL,
  body           VARCHAR(2000) NOT NULL,
  created_at     TIMESTAMPTZ  NOT NULL DEFAULT now(),
  updated_at     TIMESTAMPTZ  NOT NULL DEFAULT now(),
  edited         BOOLEAN      NOT NULL DEFAULT false
);
COMMENT ON TABLE board_comment IS '게시글 댓글 (WP-3158)';
CREATE INDEX idx_board_comment_tenant ON board_comment (tenant_id);
CREATE INDEX idx_board_comment_post ON board_comment (post_id);
CREATE INDEX idx_board_comment_author ON board_comment (author_id);
ALTER TABLE board_comment ENABLE ROW LEVEL SECURITY;
ALTER TABLE board_comment FORCE ROW LEVEL SECURITY;
CREATE POLICY board_comment_tenant_isolation ON board_comment
  USING      (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::bigint)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::bigint);
GRANT SELECT, INSERT, UPDATE, DELETE ON board_comment TO app_tenant;
GRANT USAGE, SELECT ON SEQUENCE board_comment_id_seq TO app_tenant;

CREATE TABLE board_bookmark (
  post_id        BIGINT       NOT NULL REFERENCES board_post(id) ON DELETE CASCADE,
  user_id        BIGINT       NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  tenant_id      BIGINT       NOT NULL DEFAULT NULLIF(current_setting('app.tenant_id', true), '')::bigint
                              REFERENCES tenant(id),
  created_at     TIMESTAMPTZ  NOT NULL DEFAULT now(),
  PRIMARY KEY (post_id, user_id)
);
COMMENT ON TABLE board_bookmark IS '게시글 북마크(사람별) (WP-3158)';
CREATE INDEX idx_board_bookmark_tenant ON board_bookmark (tenant_id);
CREATE INDEX idx_board_bookmark_user ON board_bookmark (user_id, created_at DESC);
ALTER TABLE board_bookmark ENABLE ROW LEVEL SECURITY;
ALTER TABLE board_bookmark FORCE ROW LEVEL SECURITY;
CREATE POLICY board_bookmark_tenant_isolation ON board_bookmark
  USING      (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::bigint)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::bigint);
GRANT SELECT, INSERT, UPDATE, DELETE ON board_bookmark TO app_tenant;

CREATE TABLE board_mute (
  board_id       BIGINT       NOT NULL REFERENCES board(id) ON DELETE CASCADE,
  user_id        BIGINT       NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  tenant_id      BIGINT       NOT NULL DEFAULT NULLIF(current_setting('app.tenant_id', true), '')::bigint
                              REFERENCES tenant(id),
  PRIMARY KEY (board_id, user_id)
);
COMMENT ON TABLE board_mute IS '새 글 알림을 끈 게시판(사람별) (WP-3158)';
CREATE INDEX idx_board_mute_tenant ON board_mute (tenant_id);
CREATE INDEX idx_board_mute_user ON board_mute (user_id);
ALTER TABLE board_mute ENABLE ROW LEVEL SECURITY;
ALTER TABLE board_mute FORCE ROW LEVEL SECURITY;
CREATE POLICY board_mute_tenant_isolation ON board_mute
  USING      (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::bigint)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::bigint);
GRANT SELECT, INSERT, UPDATE, DELETE ON board_mute TO app_tenant;

-- 새 글 알림의 대상 — 글이 지워지면 알림도 지운다.
ALTER TABLE notification ADD COLUMN board_post_id BIGINT NULL REFERENCES board_post(id) ON DELETE CASCADE;
CREATE INDEX idx_notification_board_post ON notification (board_post_id) WHERE board_post_id IS NOT NULL;

-- ── 권한 board:manage — 모든 테넌트의 시스템 ADMIN 역할에 부여(V214 패턴) ──
INSERT INTO permission (code, description, category)
VALUES ('board:manage', '게시판 만들기·관리', 'board')
ON CONFLICT (code) DO NOTHING;

-- role/role_permission 은 RLS ENABLE(미-FORCE) — Flyway 소유자 롤은 BYPASSRLS. tenant_id 는 role 에서 가져와 명시.
INSERT INTO role_permission (role_id, permission_id, tenant_id)
SELECT r.id, p.id, r.tenant_id
FROM role r
JOIN permission p ON p.code = 'board:manage'
WHERE r.name = 'ADMIN'
  AND r.is_system = true
  AND NOT EXISTS (
    SELECT 1 FROM role_permission rp WHERE rp.role_id = r.id AND rp.permission_id = p.id
  );
