-- WP-2894: 파일 이동과 휴지통 이동이 경합하면, 이미 휴지통으로 간 파일의 folder_id 가 살아 있는 폴더(또는 루트)로 바뀐 채
-- trash_root=false 로 남을 수 있었다. 이 파일은 휴지통 목록에 최상위로 나오지 않고(trash_root=false),
-- 자기 op 의 최상위 폴더를 복원해도 그 폴더 밑에 있지 않아 닿을 수 없다 — 복원도 영구삭제도 못 하는 고아다.
-- 코드 쪽 원인은 DriveFileRepository.updateFolder 가 휴지통 행을 건드리지 않게 막아 두었고(WP-2894),
-- 여기서는 이미 생긴 고아를 휴지통 최상위로 바로잡는다.
--
-- 고아 조건: 휴지통에 있고(trashed_at IS NOT NULL) 최상위가 아니며(trash_root=false), 지금 폴더가
-- '같은 op 로 휴지통에 간 폴더'가 아니다 — 같은 op 의 폴더 밑에 있으면 그 폴더 복원에 딸려 가는 정상 하위이므로 건드리지 않는다.
-- 이 NOT EXISTS 조건이 정상 휴지통 행을 보호하므로 다시 실행해도(멱등) 다른 행을 바꾸지 않는다.
--
-- 새 op 를 주는 까닭: 고아가 옛 op 를 그대로 가지면, 같은 op 의 폴더를 복원할 때 restoreByOp 가 고아까지 한꺼번에
-- 되살려 버린다(사용자가 고른 적 없는 파일). 행마다 새 op 를 주어 독립된 복원 단위(휴지통 최상위)로 만든다.
-- trashed_at 은 그대로 둬서 보관 기간 기산이 바뀌지 않는다. 마이그레이션 사용자(소유자)는 RLS 를 거치지 않으므로 전 테넌트에 적용된다.
--
-- 폴더도 같다: 상위 폴더 삭제가 공간 구조 잠금을 쥔 채 하위 폴더 S 를 같은 op 의 하위(trash_root=false)로 표시·커밋하면, 그 잠금을
-- 기다리던 S 의 이동이 parent_id 를 살아 있는 폴더(또는 루트)로 바꿔 S 와 그 서브트리 전체가 닿을 수 없게 됐다
-- (코드는 DriveFolderRepository.updateParent 로 막았다). 아래 1단계가 이런 고아 폴더를 서브트리째 새 op 의 휴지통 최상위로 바로잡는다.
-- 1단계를 파일 UPDATE(2단계)보다 먼저 두는 까닭: 고아 폴더 밑의 휴지통 파일은 1단계에서 폴더와 같은 새 op 를 받아, 2단계에서
-- '같은 op 폴더 밑의 정상 하위'로 보이고 건드려지지 않는다(먼저 돌리면 그 파일들이 하나씩 따로 떨어져 나온다).
--
-- 롤링 배포 주의: 롤아웃이 끝나기 전까지는 옛 버전 파드가 여전히 고아를 만들 수 있다. 이 마이그레이션은 정상 휴지통 행을 바꾸지 않는
-- 멱등 문이므로, 롤아웃이 끝난 뒤 같은 SQL 을 다시 실행하면 그 사이 생긴 고아도 바로잡힌다.

-- 1단계(폴더): 휴지통에 있고 최상위가 아니며, 부모가 '같은 op 로 휴지통에 간 폴더'가 아닌 폴더가 고아다(부모가 살아 있거나 루트이거나
-- 다른 op). 고아마다 새 op 를 하나 받아, 옛 op 로 함께 휴지통에 간 서브트리(폴더·파일)를 새 op 로 옮기고 고아 자신은 최상위로 만든다.
-- 고아 판정을 반복마다 다시 하는 까닭: 앞선 고아의 서브트리 처리로 상태가 바뀐 행을 옛 판정으로 또 건드리지 않기 위함이다.
-- 서브트리는 UNION(중복 제거)으로 모아 손상된 순환 데이터에서도 끝난다. trashed_at 은 그대로 둔다.
DO $$
DECLARE
  orphan_id BIGINT;
  old_op BIGINT;
  new_op BIGINT;
  subtree BIGINT[];
BEGIN
  -- 고아를 하나씩 찾아 처리한다. 한 번 돌 때마다 고아 하나가 최상위(trash_root=true)가 되고 그 서브트리는 새 op 의 정상 하위가 되므로
  -- 고아 수가 줄어 반드시 끝난다. 판정을 매번 새로 하므로 앞선 처리로 바뀐 행을 옛 판정으로 또 건드리지 않는다.
  LOOP
    SELECT o.id, o.trash_op_id INTO orphan_id, old_op
      FROM drive_folder o
     WHERE o.trashed_at IS NOT NULL
       AND o.trash_root = false
       AND NOT EXISTS (
             SELECT 1
               FROM drive_folder p
              WHERE p.id = o.parent_id
                AND p.trashed_at IS NOT NULL
                AND p.trash_op_id = o.trash_op_id)
     LIMIT 1;
    EXIT WHEN NOT FOUND;

    new_op := nextval('drive_trash_op_seq');

    WITH RECURSIVE sub(id) AS (
      SELECT orphan_id
      UNION
      SELECT c.id
        FROM drive_folder c
        JOIN sub ON c.parent_id = sub.id
       WHERE c.trashed_at IS NOT NULL
         AND c.trash_op_id = old_op)
    SELECT array_agg(id) INTO subtree FROM sub;

    UPDATE drive_file
       SET trash_op_id = new_op
     WHERE folder_id = ANY (subtree)
       AND trashed_at IS NOT NULL
       AND trash_op_id = old_op;

    UPDATE drive_folder
       SET trash_op_id = new_op,
           trash_root = (id = orphan_id)
     WHERE id = ANY (subtree);
  END LOOP;
END
$$;

-- 2단계(파일): 휴지통에 있고 최상위가 아니며, 지금 폴더가 '같은 op 로 휴지통에 간 폴더'가 아닌 파일이 고아다(경합 이동으로 살아 있는
-- 폴더·루트에 놓였거나 다른 op 폴더 밑). 고아마다 새 op 를 주고 휴지통 최상위로 만든다. trashed_at 은 그대로 둔다.
UPDATE drive_file
   SET trash_root = true,
       trash_op_id = nextval('drive_trash_op_seq')
 WHERE trashed_at IS NOT NULL
   AND trash_root = false
   AND NOT EXISTS (
         SELECT 1
           FROM drive_folder f
          WHERE f.id = drive_file.folder_id
            AND f.trashed_at IS NOT NULL
            AND f.trash_op_id = drive_file.trash_op_id);
