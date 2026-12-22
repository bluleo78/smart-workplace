-- 프로젝트 조직(부서) 멤버 행에 보기 전용(VIEWER) 역할을 더한다(WP-3225). 조직으로 걸린 사람의 실효 역할은 직접 행이 있으면 그 역할, 없으면 걸린
-- 조직 행 중 높은 것(MEMBER 하나라도 → MEMBER, 모두 VIEWER → VIEWER)이다 — 판정은 서버(ProjectMembership)가 한다.
-- V233 의 이름 없는 CHECK(role IN ('MEMBER'))는 Postgres 규칙대로 project_member_group_role_check 로 자동 명명돼 있으므로 그 제약을 풀고
-- VIEWER 를 허용하는 같은 이름의 제약으로 다시 건다(V413 의 project_member 와 같은 방식). 조직에는 OWNER 를 주지 않는다.
-- 롤링 배포 호환(expand): 허용 값을 넓히기만 한다 — 기존 행은 모두 MEMBER 라 그대로 통과하고, 구 코드는 MEMBER 만 넣으므로 새 제약에서도 동작한다.
ALTER TABLE project_member_group DROP CONSTRAINT IF EXISTS project_member_group_role_check;
ALTER TABLE project_member_group
  ADD CONSTRAINT project_member_group_role_check CHECK (role IN ('MEMBER', 'VIEWER'));
