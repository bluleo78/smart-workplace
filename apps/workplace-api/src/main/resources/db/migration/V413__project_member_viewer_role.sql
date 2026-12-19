-- 프로젝트 멤버 역할에 보기 전용(VIEWER)을 더한다(WP-3065). V5 의 이름 없는 CHECK(role IN ('OWNER','MEMBER'))는
-- project_member_role_check 로 자동 명명돼 있으므로 그 제약을 풀고 VIEWER 를 허용하는 같은 이름의 제약으로 다시 건다.
ALTER TABLE project_member DROP CONSTRAINT IF EXISTS project_member_role_check;
ALTER TABLE project_member
  ADD CONSTRAINT project_member_role_check CHECK (role IN ('OWNER', 'MEMBER', 'VIEWER'));
