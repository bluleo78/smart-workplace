-- WP-2655: 표·머리글·바닥글·그룹 도형 글자가 빠진 채 추출된 DOCX·PPTX 를 한 번 다시 추출 대기열에 넣는다(데이터 전용 — 스키마 변경 없음).
--
-- 왜: 워커 추출기가 DOCX 는 본문 문단만, PPTX 는 최상위 도형만 읽어 표·머리글/바닥글·그룹 도형 안 글자가 텍스트·요약·임베딩에서 빠져 있었다.
--   추출기를 고쳤으니 이미 추출된 행을 PENDING 으로 되돌려 FileExtractionScheduler 가 다시 줍게 한다(V125·V184 와 같은 방식).
--   재추출은 텍스트를 덮어쓰고, FULL 프로파일(드라이브) 행은 추출 뒤 요약을 다시 만든다. 임베딩은 요약 뒤 DONE 이 되면 만들어지는데,
--   applyEmbedResult 는 embedding IS NULL 인 행만 갱신하고 findEmbeddable 도 embedding IS NULL 을 요구하므로 아래 UPDATE 가 embedding 도 NULL 로
--   비워야 새 임베딩이 실제로 덮인다(안 비우면 옛 벡터가 그대로 남는다).
--   - DONE · TEXT_READY · FAILED(요약 상한 소진 — 텍스트는 있으나 표 글자가 빠졌다) — 이미 추출된 텍스트가 불완전하다.
--   - SKIPPED 중 빈 텍스트 사유(empty / empty-text:…)·error NULL — 표만 있는 문서라 예전엔 빈 텍스트로 굳었을 수 있다.
-- 제외와 이유:
--   - PENDING · EXTRACTING · SUMMARIZING — 이미 대기 중이거나 처리 중이라 새 추출기가 곧 처리한다(lease 를 건드리지 않는다).
--   - file.category = 'MAIL_EXTRACT' — 메일 첨부 평문 사본은 추출 확정 직후 바이너리를 지운다(WP-358). 재추출하면 FileNotFound.
--     category NULL 인 레거시 행은 대상에 포함한다(IS DISTINCT FROM).
--   - SKIPPED 중 oversize · image: · non-extractable: · unsupported-mime: · extract-error 등 — 추출기 개선과 무관하게 같은 결과.
-- RLS: file_extraction 은 FORCE RLS 이지만 Flyway 유저는 superuser(BYPASSRLS)라 GUC 없이 전 테넌트 행을 갱신한다(V112·V184 선례).
-- 운영 주의(솔직히):
--   - 배포 순서 worker → api 는 같은 helm 릴리스라 보장되지 않는다. 구 워커가 잠시 남은 채 재큐 행을 처리하면 불완전 추출이 되풀이될 수 있다.
--   - FAILED 재큐는 요약 재시도를 소진한 행에만 해당한다(텍스트는 있었으나 표 글자가 빠진 행).
--   - FULL 행은 LLM 요약을 다시 타므로 비용 = 대상 FULL 건수 × 요약 1회. 재큐 행은 스케줄러가 틱당 resume-batch-size 씩 소진한다.
--   - 재처리가 끝나 다시 DONE 이 되기 전까지(그리고 새 임베딩이 붙기 전까지) 그 파일은 드라이브 내용 검색에서 빠진다(DONE 행만 노출).
-- 멱등: 되돌린 행은 PENDING 이라 다시 실행해도 WHERE 에 걸리지 않는다.
UPDATE file_extraction fe
SET status = 'PENDING', error = NULL, attempts = 0, leased_until = NULL, embedding = NULL
FROM file f
WHERE fe.file_id = f.id
  AND f.mime_type IN (
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'application/vnd.openxmlformats-officedocument.presentationml.presentation'
  )
  AND f.category IS DISTINCT FROM 'MAIL_EXTRACT'
  AND (
    fe.status IN ('DONE', 'TEXT_READY', 'FAILED')
    OR (
      fe.status = 'SKIPPED'
      AND (fe.error IS NULL OR fe.error = 'empty' OR fe.error LIKE 'empty-text:%')
    )
  );
