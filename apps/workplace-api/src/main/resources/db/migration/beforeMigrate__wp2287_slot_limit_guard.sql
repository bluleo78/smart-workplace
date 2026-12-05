-- WP-2287: V361 이 운영 DB 의 slot_limit 체크 제약 상태와 무관하게 통과하도록 전제를 맞추는 beforeMigrate 가드.
--
-- 왜: V361 은 'DROP CONSTRAINT agent_runtime_setting_slot_limit_check' 로 시작하는데, 운영 DB 에는 그 제약이
--     없거나 다른 이름이라 42704 로 실패했다. V361 은 이미 머지·적용된 파일이라 고치면 체크섬이 깨지므로
--     그대로 두고, Flyway 가 마이그레이션 직전에 실행하는 이 콜백으로 전제를 만든다.
-- 무엇을: slot_limit 컬럼 하나만 다루는 체크 제약 중 이름이 다른 것은 지우고, 이름대로의 제약이 없으면 1~20 범위로 만든다.
--         (V361 이 이어서 DROP 후 같은 정의로 다시 ADD 하므로 결과는 항상 제약 하나.)
-- 언제 무해한가: 대상 테이블이나 slot_limit 컬럼(V315)이 없거나(새 DB·V315 이전 DB), 성공한 361 이상의 이력이
--         있으면(V361 적용 뒤·그 뒤 버전으로 baseline) 아무 일도 하지 않는다.
--         스키마·이력 테이블은 Flyway 자리 표시로 한정해 search_path 에 기대지 않는다.
-- 지워도 될 때: 모든 환경(운영·스테이징·개발 DB)이 V361 을 지나면 이 파일은 할 일이 없다. 콜백은 체크섬이 없어
--         지워도 이력 검증에 영향이 없다 — 그때 지운다.
DO $$
DECLARE
  target regclass;
  history regclass;
  slot_att smallint;
  v361_done boolean := false;
  con record;
BEGIN
  target := to_regclass(quote_ident('${flyway:defaultSchema}') || '.agent_runtime_setting');
  IF target IS NULL THEN
    RETURN;
  END IF;

  history := to_regclass(quote_ident('${flyway:defaultSchema}') || '.' || quote_ident('${flyway:table}'));
  IF history IS NOT NULL THEN
    -- V361 행이 없어도 그 뒤 버전으로 baseline 된 DB 는 이미 V361 이후 스키마다. 숫자 버전만 비교한다
    -- (CASE 로 감싸 숫자가 아닌 버전·반복 마이그레이션(NULL)은 캐스트하지 않는다).
    EXECUTE format(
      'SELECT EXISTS (SELECT 1 FROM %s WHERE success AND'
      ' CASE WHEN version ~ ''^[0-9]+$'' THEN version::numeric >= 361 ELSE false END)',
      history)
      INTO v361_done;
    IF v361_done THEN
      RETURN;
    END IF;
  END IF;

  -- slot_limit 컬럼은 V315 가 더한다. 그 전 DB 에서 제약을 만들면 42703 으로 마이그레이션이 막힌다.
  SELECT attnum INTO slot_att
    FROM pg_attribute
   WHERE attrelid = target AND attname = 'slot_limit' AND NOT attisdropped;
  IF slot_att IS NULL THEN
    RETURN;
  END IF;

  -- slot_limit 컬럼 하나만 다루는데 이름이 다른 체크 제약(수동 조치 등)을 지운다.
  -- 다른 컬럼(이름에 slot_limit 이 든 컬럼 포함)·여러 컬럼에 걸친 체크는 건드리지 않는다.
  FOR con IN
    SELECT conname
      FROM pg_constraint
     WHERE conrelid = target
       AND contype = 'c'
       AND conkey = ARRAY[slot_att]
       AND conname <> 'agent_runtime_setting_slot_limit_check'
  LOOP
    EXECUTE format('ALTER TABLE %s DROP CONSTRAINT %I', target, con.conname);
  END LOOP;

  -- V361 의 DROP 이 성공하도록 이름대로의 제약이 없으면 만들어 둔다.
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = target AND conname = 'agent_runtime_setting_slot_limit_check') THEN
    EXECUTE format(
      'ALTER TABLE %s ADD CONSTRAINT agent_runtime_setting_slot_limit_check CHECK (slot_limit BETWEEN 1 AND 20)',
      target);
  END IF;
END
$$;
