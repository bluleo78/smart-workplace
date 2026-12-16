-- V396: 에이전트 목록 순서 행을 멤버십과 함께 지운다(WP-2915 리뷰 후속).
--
-- V395 의 위치 행(agent_list_position)은 "user" 하드 삭제(CASCADE)로만 지워져, 멤버십만 빠졌다가 다시 들어온 에이전트가
-- 맨 끝이 아니라 옛 sort_order 자리로 돌아왔다. 「다시 들어온 에이전트 = 새 에이전트 = 맨 끝」을 지키려고, 멤버십 행이
-- 생기거나(INSERT) 지워질(DELETE) 때 그 (워크스페이스, 에이전트) 위치 행을 지운다.
--  - DELETE: 빠질 때 지운다 — 남은 행이 다음에 들어올 때 되살아나지 않게.
--  - INSERT: 들어올 때도 지운다 — 이 트리거 전에 빠진 행·트리거를 거치지 않은 정리(소유자 롤의 직접 SQL 등)가 남긴 행까지 막는다.
-- 멤버십 정지(status 변경)는 해당하지 않는다 — 사용 중지 에이전트도 목록·순서 집합에 그대로 남는다(V395).
--
-- 멤버십 쓰기는 다른 워크스페이스 GUC 로도 일어나므로(초대·운영 콘솔), 위치 표의 FORCE RLS 에 걸려 조용히 안 지워지지 않게
-- 소유자 app(BYPASSRLS) 소유 SECURITY DEFINER 함수로 지운다(V294 관례). 지우는 대상은 바뀐 멤버십 행의 (tenant_id, user_id) 하나뿐이다.
-- 사람 멤버십도 트리거를 지나지만 사람은 위치 행이 없어 지울 것이 없다(PK 조회 한 번).
-- 롤링 배포: 표·컬럼을 바꾸지 않는 추가뿐이라 옛 코드와 함께 돈다.

CREATE FUNCTION agent_list_position_on_membership_change() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  -- INSERT 면 NEW, DELETE 면 OLD 만 값이 있다(다른 쪽은 NULL) — 한 문장으로 둘 다 다룬다. AFTER 트리거라 반환값은 쓰이지 않는다.
  DELETE FROM agent_list_position
   WHERE tenant_id = COALESCE(NEW.tenant_id, OLD.tenant_id)
     AND agent_user_id = COALESCE(NEW.user_id, OLD.user_id);
  RETURN NULL;
END;
$$;
-- 트리거 함수는 트리거로만 불린다 — 직접 부를 수 없게 PUBLIC 의 EXECUTE 를 거둔다(V163 관례). 트리거 실행은 EXECUTE 권한을 보지 않는다.
REVOKE ALL ON FUNCTION agent_list_position_on_membership_change() FROM PUBLIC;

CREATE TRIGGER trg_membership_agent_list_position
  AFTER INSERT OR DELETE ON membership
  FOR EACH ROW EXECUTE FUNCTION agent_list_position_on_membership_change();

-- 이미 멤버십 없이 남은 위치 행을 지운다(V395 이후 빠진 에이전트). 목록 조회는 멤버십으로 걸러 보이지 않던 행이다.
DELETE FROM agent_list_position p
 WHERE NOT EXISTS (
   SELECT 1 FROM membership m WHERE m.tenant_id = p.tenant_id AND m.user_id = p.agent_user_id);
