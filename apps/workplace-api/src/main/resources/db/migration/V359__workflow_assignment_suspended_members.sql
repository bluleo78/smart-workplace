-- WP-2230 후속: V358 이 못 옮긴 정지(SUSPENDED) 구성원을 보충한다.
-- V358 은 활성 소속 사용자만 옮겨, 지금은 정지된(곧 풀릴 수 있는) 구성원의 담당이 지정표에서 빠졌다. 정지는 활성 구성원 집합에서만 빠질 뿐 지정은 남아야 하므로
-- 같은 출처(게시본 > 진행 중 실행이 고정한 옛 게시본 > 초안 YAML — 역할 키마다 앞선 출처만)의 담당을 정지 구성원까지 넣어 다시 옮긴다. 이미 있는 행은 건드리지 않는다(멱등).
-- DATA-MIGRATION-BEGIN
-- username → 사용자 id: 그 테넌트에 소속이 있으면(상태 무관 — ACTIVE·SUSPENDED) 옮긴다. 대소문자 규칙은 V358 과 같다.
CREATE OR REPLACE FUNCTION pg_temp.wf_assign_user_any(t bigint, n text) RETURNS bigint LANGUAGE sql AS $f$
  SELECT COALESCE(
    (SELECT u.id FROM "user" u JOIN membership m ON m.user_id = u.id AND m.tenant_id = t
      WHERE u.username = n),
    (SELECT min(u.id) FROM "user" u JOIN membership m ON m.user_id = u.id AND m.tenant_id = t
      WHERE lower(u.username) = lower(n) HAVING count(*) = 1))
$f$;

-- 출처별 후보(우선순위 1 게시본, 2 진행 중 실행의 고정 버전, 3 초안)를 모은 뒤 (정의, 역할 키)마다 가장 앞선 출처만 넣는다.
CREATE TEMP TABLE wf_assign_src (
  workflow_id bigint NOT NULL, tenant_id bigint NOT NULL, key text NOT NULL, user_id bigint NOT NULL, prio int NOT NULL
) ON COMMIT DROP;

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
  INSERT INTO wf_assign_src
  SELECT w2.id, w2.tenant_id, r.elem->>'key', pg_temp.wf_assign_user_any(w2.tenant_id, mu.name), 1
  FROM workflow w2
  JOIN workflow_version v ON v.id = COALESCE(
         w2.active_version_id,
         (SELECT v2.id FROM workflow_version v2 WHERE v2.workflow_id = w2.id ORDER BY v2.version_no DESC LIMIT 1))
  CROSS JOIN LATERAL jsonb_array_elements(
         CASE WHEN jsonb_typeof(v.model->'roles') = 'array' THEN v.model->'roles' ELSE '[]'::jsonb END) AS r(elem)
  CROSS JOIN LATERAL jsonb_array_elements_text(
         CASE WHEN jsonb_typeof(r.elem->'memberUsernames') = 'array' THEN r.elem->'memberUsernames' ELSE '[]'::jsonb END) AS mu(name)
  WHERE r.elem->>'key' IS NOT NULL;

  -- (1b) 진행 중(RUNNING·WAITING·SUSPENDED) 실행이 고정한 옛 게시본 — 키마다 그 키를 가진 가장 새 고정 버전
  INSERT INTO wf_assign_src
  SELECT w2.id, w2.tenant_id, pick.role_key, pg_temp.wf_assign_user_any(w2.tenant_id, mu.name), 2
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
         CASE WHEN jsonb_typeof(pick.role_elem->'memberUsernames') = 'array' THEN pick.role_elem->'memberUsernames' ELSE '[]'::jsonb END) AS mu(name);

  -- (2) 초안 YAML — V358 과 같은 줄 단위 읽기(roles 블록의 흐름식 [a, b] / 블록식 - a)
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

    INSERT INTO wf_assign_src
    SELECT w.id, w.tenant_id, split_part(p, chr(1), 1), pg_temp.wf_assign_user_any(w.tenant_id, split_part(p, chr(1), 2)), 3
    FROM unnest(pairs) AS p;
  END LOOP;

  -- 역할 키마다 V358 이 고른 출처만 쓴다 — V358 은 활성 구성원이 한 명이라도 있는 가장 앞선 출처를 골랐으므로 같은 기준(활성 구성원이 있는 가장 앞선 출처)으로
  -- 고르고, 그 출처의 정지 구성원만 보충한다. 어느 출처에도 활성 구성원이 없으면 V358 이 넣은 것이 없으니 가장 앞선 출처를 쓴다(두 출처가 섞이지 않게).
  -- 이미 있는 행은 그대로다(멱등).
  WITH cand AS (
    SELECT s.workflow_id, s.tenant_id, s.key, s.user_id, s.prio,
           EXISTS (SELECT 1 FROM membership m
                   WHERE m.user_id = s.user_id AND m.tenant_id = s.tenant_id AND m.status = 'ACTIVE') AS act
    FROM wf_assign_src s
    WHERE s.user_id IS NOT NULL
  ), pick AS (
    SELECT workflow_id, key, COALESCE(min(prio) FILTER (WHERE act), min(prio)) AS prio
    FROM cand GROUP BY workflow_id, key
  )
  INSERT INTO workflow_assignment (tenant_id, workflow_id, kind, key, user_id)
  SELECT c.tenant_id, c.workflow_id, 'ROLE', c.key, c.user_id
  FROM cand c
  JOIN pick p ON p.workflow_id = c.workflow_id AND p.key = c.key AND p.prio = c.prio
  ON CONFLICT DO NOTHING;
END
$$;
-- DATA-MIGRATION-END
