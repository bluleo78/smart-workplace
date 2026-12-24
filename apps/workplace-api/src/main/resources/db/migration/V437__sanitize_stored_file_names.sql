-- WP-3465: 이름 정리 규칙 전에 저장된 파일 이름의 금지 문자를 '_' 로 바꾼다(데이터 전용).
-- 왜: 업로드는 이름을 정리해 저장하지만(SafeFileNames), 그 전에 저장된 file.original_name·drive_file.name 에는 경로 구분자·제어 문자·
--   양방향 제어 문자(확장자를 뒤집어 보이게 한다)가 남아 있다.
-- 규칙: 금지 문자는 SafeFileNames.FORBIDDEN_CLASS 와 같고, 바꾼 뒤 앞뒤의 일반 공백(U+0020)만 지운다(btrim) — Java strip() 이 지우는 유니코드 공백은 남긴다.
-- 번호: drive_file 은 같은 폴더의 활성 파일 이름이 유일해야 해(uq_drive_file_active_name), 겹치면 확장자 앞에 ' (n)' 을 붙인다(n 은 1부터,
--   전체 255자 이내). 이미 있던 정상 이름은 그대로 두고 정리하는 쪽에 번호를 붙인다. file.original_name 은 유일 제약이 없어 번호가 없다.
-- 휴지통: 휴지통 파일은 유일 제약 밖이라 살아 있는 파일과 겹쳐도 번호를 붙이지 않는다(복원할 때 앱이 이름을 고른다). 다만 한 번에 지운 파일끼리
--   (같은 폴더·같은 trash_op_id)는 겹치면 번호를 붙인다 — 폴더 복원은 안의 파일을 한꺼번에 되살리며 이름을 고르지 않아, 같은 이름이 둘이면 복원이 실패한다.
-- 동시 쓰기: 롤링 배포 중 옛 서버가 파일을 계속 바꾼다. 대상 행을 잠그고 읽어 옛 값으로 덮지 않고, 고른 이름을 다른 쓰기가 먼저 차지하면 다시 고른다.
-- 폴더: drive_folder.name 은 내려받는 파일의 확장자를 속이지 않아 다루지 않는다.
-- RLS: 두 테이블 모두 tenant RLS 대상이나 Flyway 유저(app)는 BYPASSRLS 라 GUC 없이 전 테넌트에 적용된다.
-- 멱등: 정리한 이름에는 금지 문자가 없어 다시 돌려도 바뀌지 않는다.
DO $$
DECLARE
  forbidden CONSTANT text := '[/\\\u0001-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]';
  r record;
  clean text;
  ext text;
  stem text;
  suffix text;
  candidate text;
  n int;
BEGIN
  UPDATE file
     SET original_name = btrim(regexp_replace(original_name, forbidden, '_', 'g'))
   WHERE original_name ~ forbidden;

  -- 번호는 앞에서 정리한 행까지 보고 정해야 해서 한 행씩 id 순으로 바꾼다.
  FOR r IN
    SELECT id, space_id, folder_id, name, trashed_at, trash_op_id
      FROM drive_file WHERE name ~ forbidden ORDER BY id FOR UPDATE
  LOOP
    clean := btrim(regexp_replace(r.name, forbidden, '_', 'g'));
    candidate := clean;
    -- 확장자 = 마지막 점부터(점 포함 16자까지) — SafeFileNames.fitLength 와 같은 기준
    ext := COALESCE(substring(clean from '^.+(\.[^.]{0,15})$'), '');
    stem := left(clean, length(clean) - length(ext));
    n := 0;
    LOOP
      -- 살아 있는 파일은 살아 있는 파일과, 휴지통 파일은 함께 지운 파일과 견준다(살아 있으면 trash_op_id 가 NULL).
      WHILE EXISTS (
        SELECT 1 FROM drive_file d
         WHERE d.space_id = r.space_id
           AND COALESCE(d.folder_id, 0) = COALESCE(r.folder_id, 0)
           AND d.name = candidate
           AND (d.trashed_at IS NULL) = (r.trashed_at IS NULL)
           AND d.trash_op_id IS NOT DISTINCT FROM r.trash_op_id
           AND d.id <> r.id
      ) LOOP
        n := n + 1;
        suffix := ' (' || n || ')';
        candidate := left(stem, 255 - length(ext) - length(suffix)) || suffix || ext;
      END LOOP;
      BEGIN
        UPDATE drive_file SET name = candidate WHERE id = r.id;
        EXIT;
      EXCEPTION WHEN unique_violation THEN
        NULL; -- 이름을 고른 뒤 옛 서버가 같은 이름을 커밋했다 — 이제 보이므로 다시 고른다.
      END;
    END LOOP;
  END LOOP;
END $$;
