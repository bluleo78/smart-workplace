-- 노트 페이지 「수정 잠금」(WP-3210) — 잠그면 제목·본문·전체 폭·버전 복원·HTML 편집/원본 저장·AI 작성을 서버가 거절한다.
-- expand-only: 칼럼 추가와 새 표뿐이라 구버전 앱과 공존한다. edit_locked_by 가 NULL 이면 풀린 페이지.
-- wiki_revision 은 건드리지 않는다 — 잠금 토글은 본문 version 을 올리지 않아 (page_id, version) 키와 맞지 않으므로 켬/끔 기록은 별도 로그 표에 둔다.
ALTER TABLE wiki_page
    ADD COLUMN edit_locked_by BIGINT      NULL,
    ADD COLUMN edit_locked_at TIMESTAMPTZ NULL;

-- 수정 잠금 켬/끔 기록 — 버전 기록 목록에 「{이름} 님이 수정 잠금을 켬/끔」 행으로 섞여 보인다(복원 대상 아님).
-- tenant_id·RLS·GRANT: 다른 wiki 표(V68)·V414 와 같은 형 — 기본값은 GUC, FK, ENABLE+FORCE, USING+WITH CHECK, DELETE 포함.
CREATE TABLE wiki_page_edit_lock_log (
    id           BIGSERIAL PRIMARY KEY,
    tenant_id    BIGINT      NOT NULL DEFAULT NULLIF(current_setting('app.tenant_id', true), '')::bigint
                             REFERENCES tenant(id),
    page_id      BIGINT      NOT NULL REFERENCES wiki_page(id) ON DELETE CASCADE,
    actor_id     BIGINT      NOT NULL,
    locked       BOOLEAN     NOT NULL,
    page_version INT         NOT NULL,
    created_at   TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX idx_wiki_page_edit_lock_log_page_created ON wiki_page_edit_lock_log (page_id, created_at DESC);
CREATE INDEX idx_wiki_page_edit_lock_log_tenant ON wiki_page_edit_lock_log (tenant_id);

COMMENT ON TABLE  wiki_page_edit_lock_log IS '노트 수정 잠금 켬/끔 기록(WP-3210) — 버전 기록 목록에 섞어 보인다';
COMMENT ON COLUMN wiki_page_edit_lock_log.actor_id IS '토글한 사람';
COMMENT ON COLUMN wiki_page_edit_lock_log.locked IS 'true=켬, false=끔';
COMMENT ON COLUMN wiki_page_edit_lock_log.page_version IS '토글 시점의 본문 version';

ALTER TABLE wiki_page_edit_lock_log ENABLE ROW LEVEL SECURITY;
ALTER TABLE wiki_page_edit_lock_log FORCE ROW LEVEL SECURITY;
CREATE POLICY wiki_page_edit_lock_log_tenant_isolation ON wiki_page_edit_lock_log
  USING      (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::bigint)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::bigint);
GRANT SELECT, INSERT, UPDATE, DELETE ON wiki_page_edit_lock_log TO app_tenant;
GRANT USAGE, SELECT ON SEQUENCE wiki_page_edit_lock_log_id_seq TO app_tenant;
