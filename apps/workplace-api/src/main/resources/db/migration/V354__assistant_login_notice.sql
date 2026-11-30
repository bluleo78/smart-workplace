-- WP-2175 개인 비서 Gen:iA 로그인 만료 알림 — 발송 이력 표.
-- 스케줄러는 「이력 없을 때만」 발송하므로 같은 회차(자격·만료 시각·종류)는 한 번만 간다 — 유일성은 이 표의 PK 가 지킨다.
-- 소속은 N:M 이라 한 사람이 두 워크스페이스에 속할 수 있다 — 발송은 ACTIVE 소속 테넌트마다 한 건이라
-- 키에 tenant_id 가 들어간다(빼면 두 번째 발송이 PK 충돌로 삼켜 「첫 테넌트에만」 도착한다. 설계 §5.2).
-- 같은 저장소의 최근 알림 계열 표인 assistant_limit_wait(V346) 패턴을 따른다. 새 표만 더한다(expand 호환).
CREATE TABLE assistant_login_notice (
  tenant_id        BIGINT      NOT NULL
                     DEFAULT NULLIF(current_setting('app.tenant_id', true), '')::bigint
                     REFERENCES tenant(id),
  credential_id    BIGINT      NOT NULL REFERENCES ai_agent_credential(id) ON DELETE CASCADE,
  user_id          BIGINT      NOT NULL,
  login_expires_at TIMESTAMPTZ NOT NULL,
  kind             VARCHAR(16) NOT NULL,
  sent_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, credential_id, login_expires_at, kind)
);

COMMENT ON TABLE  assistant_login_notice IS '개인 비서 Gen:iA 로그인 만료 알림 발송 이력 — 같은 테넌트·자격증명·만료 시각·종류는 한 번만 보낸다(WP-2175)';
COMMENT ON COLUMN assistant_login_notice.tenant_id IS '알림을 받는 테넌트(RLS 기준, 세션 GUC 기본값) — ACTIVE 소속마다 한 건이라 키에 넣는다';
COMMENT ON COLUMN assistant_login_notice.credential_id IS '알림의 기준이 된 개인 비서 자격증명(자격이 지워지면 함께 지워짐 — V346 과 같음)';
COMMENT ON COLUMN assistant_login_notice.user_id IS '수신자(자격증명 주인)';
COMMENT ON COLUMN assistant_login_notice.login_expires_at IS '알림 기준이 된 로그인 만료 시각 — 다시 로그인해 만료가 바뀌면 새 회차';
COMMENT ON COLUMN assistant_login_notice.kind IS '알림 종류 — EXPIRING(만료 7일 전) | EXPIRED(만료)';
COMMENT ON COLUMN assistant_login_notice.sent_at IS '발송 이력이 기록된 시각';

-- RLS: V346·V55 과 같은 테넌트 격리 정책(NULLIF fail-closed — GUC 미설정/빈 문자열이면 어떤 행과도 매칭 안 됨).
-- FORCE 는 비특권 런타임 롤(app_tenant)에만, 소유자 app 은 BYPASSRLS 라 마이그레이션·코드젠은 그대로 돈다.
ALTER TABLE assistant_login_notice ENABLE ROW LEVEL SECURITY;
ALTER TABLE assistant_login_notice FORCE ROW LEVEL SECURITY;
CREATE POLICY assistant_login_notice_tenant_isolation ON assistant_login_notice
  USING      (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::bigint)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::bigint);

-- 테넌트 영구 삭제(TenantPurgePlan)가 DELETE 를 요구하므로 DELETE 도 준다.
GRANT SELECT, INSERT, UPDATE, DELETE ON assistant_login_notice TO app_tenant;