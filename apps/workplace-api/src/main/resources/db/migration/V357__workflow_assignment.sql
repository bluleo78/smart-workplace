-- WP-2230: 워크플로우 담당 지정 분리 — YAML 의 roles.<키>.members 를 정의(workflow) 밖의 표로 옮긴다.
-- 정의(YAML)는 구조만 갖고, "누가 맡는가"는 이 표가 갖는다. kind=ROLE 은 역할 키, kind=NODE 는 노드 키별 지정이다.
-- 새 표를 더하는 expand 단계라 옛 코드는 이 표를 몰라도 그대로 돈다(YAML members 는 지우지 않는다).
CREATE TABLE workflow_assignment (
  id          BIGSERIAL PRIMARY KEY,
  tenant_id   BIGINT       NOT NULL
                DEFAULT NULLIF(current_setting('app.tenant_id', true), '')::bigint
                REFERENCES tenant(id),
  workflow_id BIGINT       NOT NULL REFERENCES workflow(id) ON DELETE CASCADE,
  kind        TEXT         NOT NULL CHECK (kind IN ('ROLE', 'NODE')),
  key         TEXT         NOT NULL,
  user_id     BIGINT       NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  created_at  TIMESTAMPTZ  NOT NULL DEFAULT now(),
  CONSTRAINT uq_workflow_assignment UNIQUE (workflow_id, kind, key, user_id)
);

CREATE INDEX idx_workflow_assignment_tenant ON workflow_assignment (tenant_id);
-- user 가 지워질 때(CASCADE) 표 전체를 훑지 않도록.
CREATE INDEX idx_workflow_assignment_user ON workflow_assignment (user_id);

COMMENT ON TABLE  workflow_assignment IS '워크플로우 담당 지정 — 역할 키(ROLE)·노드 키(NODE)별로 맡는 사용자';
COMMENT ON COLUMN workflow_assignment.id IS '행 ID';
COMMENT ON COLUMN workflow_assignment.tenant_id IS '테넌트(RLS 기준, 세션 GUC 기본값)';
COMMENT ON COLUMN workflow_assignment.workflow_id IS '소속 워크플로우 정의(정의가 지워지면 함께 지워짐)';
COMMENT ON COLUMN workflow_assignment.kind IS '지정 종류(ROLE 역할 키, NODE 노드 키)';
COMMENT ON COLUMN workflow_assignment.key IS '역할 또는 노드 키';
COMMENT ON COLUMN workflow_assignment.user_id IS '맡은 사용자(탈퇴하면 함께 지워짐)';
COMMENT ON COLUMN workflow_assignment.created_at IS '지정한 시각';

-- RLS: V332 와 같은 형(NULLIF fail-closed). app_tenant 런타임에 FORCE, 소유자 app 은 BYPASSRLS.
ALTER TABLE workflow_assignment ENABLE ROW LEVEL SECURITY;
ALTER TABLE workflow_assignment FORCE ROW LEVEL SECURITY;
CREATE POLICY workflow_assignment_tenant_isolation ON workflow_assignment
  USING      (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::bigint)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::bigint);
-- 테넌트 영구 삭제(TenantPurgePlan)가 DELETE 를 요구하므로 DELETE 도 준다.
GRANT SELECT, INSERT, UPDATE, DELETE ON workflow_assignment TO app_tenant;
GRANT USAGE, SELECT ON SEQUENCE workflow_assignment_id_seq TO app_tenant;

-- 기존 YAML members 이전: 정의마다 (1) 지금 쓰는 게시본(없으면 최신 게시본)의 model JSON roles[].memberUsernames,
-- (1b) 진행 중 실행이 고정한 옛 게시본의 같은 값(그 키에 행이 아직 없을 때만), 초안 YAML 의 roles.<키>.members 를(행이 없는 키만) 읽어 username → 사용자 id 로 옮긴다. 못 찾는 username 은 건너뛰고 중복은 무시한다.
-- 초안은 SQL 로 YAML 을 완전히 파싱할 수 없어 roles 블록의 흔한 두 모양(흐름식 [a, b] / 블록식 - a)만 읽는다. 여러 번 돌려도 같다(멱등).
-- DATA-MIGRATION-BEGIN
-- username → 사용자 id: 그 워크플로우의 테넌트(활성 소속)로 한정한다. 정확히 같은 username 이 있으면 그 사용자, 없으면 대소문자만 다른 사용자가 딱 한 명일 때 그 사용자다
-- (옛 검증 ProjectMembers.find 가 대소문자를 무시해 `kim`→`Kim` 을 받아 줬다). 여럿이면 모호하므로 건너뛴다.
CREATE OR REPLACE FUNCTION pg_temp.wf_assign_user(t bigint, n text) RETURNS bigint LANGUAGE sql AS $f$
  SELECT COALESCE(
    (SELECT u.id FROM "user" u JOIN membership m ON m.user_id = u.id AND m.tenant_id = t AND m.status = 'ACTIVE'
      WHERE u.username = n),
    (SELECT min(u.id) FROM "user" u JOIN membership m ON m.user_id = u.id AND m.tenant_id = t AND m.status = 'ACTIVE'
      WHERE lower(u.username) = lower(n) HAVING count(*) = 1))
$f$;

DO $$
DECLARE
  w          record;
  ln         text;
  in_roles   boolean;
  role_ind   int;
  cur_key    text;
  in_members boolean;
  flow       text;
  item       text;
  pairs      text[];
  ind        int;
BEGIN
  -- (1) 게시본
  INSERT INTO workflow_assignment (tenant_id, workflow_id, kind, key, user_id)
  SELECT w2.tenant_id, w2.id, 'ROLE', r.elem->>'key', u.id
  FROM workflow w2
  JOIN workflow_version v ON v.id = COALESCE(
         w2.active_version_id,
         (SELECT v2.id FROM workflow_version v2 WHERE v2.workflow_id = w2.id ORDER BY v2.version_no DESC LIMIT 1))
  CROSS JOIN LATERAL jsonb_array_elements(
         CASE WHEN jsonb_typeof(v.model->'roles') = 'array' THEN v.model->'roles' ELSE '[]'::jsonb END) AS r(elem)
  CROSS JOIN LATERAL jsonb_array_elements_text(
         CASE WHEN jsonb_typeof(r.elem->'memberUsernames') = 'array' THEN r.elem->'memberUsernames' ELSE '[]'::jsonb END) AS mu(name)
  JOIN "user" u ON u.id = pg_temp.wf_assign_user(w2.tenant_id, mu.name)
  WHERE r.elem->>'key' IS NOT NULL
  ON CONFLICT DO NOTHING;

  -- (1b) 진행 중(RUNNING·WAITING·SUSPENDED) 실행이 고정한 옛 게시본 — 활성·최신 버전에서 키가 바뀌거나 사라졌어도 그 실행이 담당을 찾도록,
  --      (정의, 역할 키)에 아직 행이 없을 때만 그 키를 가진 가장 새 고정 버전에서 옮긴다.
  INSERT INTO workflow_assignment (tenant_id, workflow_id, kind, key, user_id)
  SELECT w2.tenant_id, w2.id, 'ROLE', pick.role_key, u.id
  FROM (
    SELECT DISTINCT ON (v.workflow_id, r.elem->>'key')
           v.workflow_id, r.elem->>'key' AS role_key, r.elem AS role_elem
    FROM workflow_version v
    CROSS JOIN LATERAL jsonb_array_elements(
           CASE WHEN jsonb_typeof(v.model->'roles') = 'array' THEN v.model->'roles' ELSE '[]'::jsonb END) AS r(elem)
    WHERE r.elem->>'key' IS NOT NULL
      AND EXISTS (SELECT 1 FROM workflow_run run
                  WHERE run.workflow_version_id = v.id AND run.status IN ('RUNNING', 'WAITING', 'SUSPENDED'))
    ORDER BY v.workflow_id, r.elem->>'key', v.version_no DESC
  ) AS pick
  JOIN workflow w2 ON w2.id = pick.workflow_id
  CROSS JOIN LATERAL jsonb_array_elements_text(
         CASE WHEN jsonb_typeof(pick.role_elem->'memberUsernames') = 'array' THEN pick.role_elem->'memberUsernames' ELSE '[]'::jsonb END) AS mu(name)
  JOIN "user" u ON u.id = pg_temp.wf_assign_user(w2.tenant_id, mu.name)
  WHERE NOT EXISTS (SELECT 1 FROM workflow_assignment x
                    WHERE x.workflow_id = w2.id AND x.kind = 'ROLE' AND x.key = pick.role_key)
  ON CONFLICT DO NOTHING;

  -- (2) 초안 YAML
  FOR w IN SELECT id, tenant_id, draft_yaml FROM workflow LOOP
    in_roles := false; role_ind := NULL; cur_key := NULL; in_members := false; pairs := ARRAY[]::text[];
    FOREACH ln IN ARRAY string_to_array(replace(w.draft_yaml, E'\r', ''), E'\n') LOOP
      IF ln ~ '^roles:\s*(#.*)?$' THEN
        in_roles := true; role_ind := NULL; cur_key := NULL; in_members := false;
        CONTINUE;
      END IF;
      IF NOT in_roles THEN CONTINUE; END IF;
      IF ln ~ '^\s*(#.*)?$' THEN CONTINUE; END IF;
      IF ln ~ '^\S' THEN in_roles := false; CONTINUE; END IF;
      ind := length(ln) - length(ltrim(ln));
      IF role_ind IS NULL THEN role_ind := ind; END IF;
      IF ind = role_ind AND ln ~ '^\s*[A-Za-z0-9_-]+\s*:' THEN
        cur_key := substring(ln from '^\s*([A-Za-z0-9_-]+)\s*:');
        in_members := false;
      END IF;
      IF cur_key IS NULL THEN CONTINUE; END IF;
      flow := substring(ln from 'members:\s*\[([^\]]*)\]');
      IF flow IS NOT NULL THEN
        FOREACH item IN ARRAY string_to_array(flow, ',') LOOP
          item := regexp_replace(btrim(item), '^["'']|["'']$', '', 'g');
          IF item <> '' THEN pairs := pairs || (cur_key || chr(1) || item); END IF;
        END LOOP;
        in_members := false;
      ELSIF ln ~ '^\s*members:\s*(#.*)?$' THEN
        in_members := true;
      ELSIF in_members AND ln ~ '^\s*-\s*\S' THEN
        item := regexp_replace(btrim(regexp_replace(regexp_replace(ln, '^\s*-\s*', ''), '\s+#.*$', '')), '^["'']|["'']$', '', 'g');
        IF item <> '' THEN pairs := pairs || (cur_key || chr(1) || item); END IF;
      ELSIF ind > role_ind AND ln ~ '^\s*[A-Za-z0-9_-]+\s*:' THEN
        in_members := false;
      END IF;
    END LOOP;

    INSERT INTO workflow_assignment (tenant_id, workflow_id, kind, key, user_id)
    SELECT w.tenant_id, w.id, 'ROLE', split_part(p, chr(1), 1), u.id
    FROM unnest(pairs) AS p
    JOIN "user" u ON u.id = pg_temp.wf_assign_user(w.tenant_id, split_part(p, chr(1), 2))
    -- 게시본·고정 버전에서 이미 담당을 옮긴 역할 키는 건드리지 않는다 — 아직 게시하지 않은 초안 담당이 게시본 실행에 새지 않게.
    WHERE NOT EXISTS (SELECT 1 FROM workflow_assignment x
                      WHERE x.workflow_id = w.id AND x.kind = 'ROLE' AND x.key = split_part(p, chr(1), 1))
    ON CONFLICT DO NOTHING;
  END LOOP;
END
$$;
-- DATA-MIGRATION-END
