-- V362 (WP-2264): 권한 version:manage — 버전 만들기·수정·출시를 프로젝트 소유자가 아닌 멤버에게도 연다.
--
-- 버전 변경은 프로젝트 OWNER(회사 역할 project:manage) 만 할 수 있었다. 릴리스 담당처럼 소유자가 아니면서 버전만
-- 다루는 멤버(사람·AI)에게 이 권한 하나만 따로 줄 수 있게 카탈로그에 더한다. 판정은 ProjectAccessGuard 가 한다.
-- 기존 시스템 ADMIN 역할에만 부여한다(V214 패턴 — 모든 테넌트). USER·AGENT 에는 주지 않는다: 기본값으로 모든 멤버·AI 에게
-- 열리면 「소유자만」 규칙이 무너지므로 관리자가 역할을 만들어 명시적으로 준다. 신규 테넌트의 ADMIN 은
-- TenantProvisioningService 의 grantAllPermissions 가 전체 권한을 주므로 자동으로 받는다(시드 상수 변경 없음).
INSERT INTO permission (code, description, category)
VALUES ('version:manage', '버전 만들기·수정·출시', 'project')
ON CONFLICT (code) DO NOTHING;

-- role/role_permission 은 RLS ENABLE(미-FORCE) — Flyway 소유자 롤은 BYPASSRLS. tenant_id 는 role 에서 가져와 명시.
INSERT INTO role_permission (role_id, permission_id, tenant_id)
SELECT r.id, p.id, r.tenant_id
FROM role r
JOIN permission p ON p.code = 'version:manage'
WHERE r.name = 'ADMIN'
  AND r.is_system = true
  AND NOT EXISTS (
    SELECT 1 FROM role_permission rp WHERE rp.role_id = r.id AND rp.permission_id = p.id
  );
