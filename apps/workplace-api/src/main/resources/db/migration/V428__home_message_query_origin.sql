-- WP-3249: 홈 AI 요청의 출처(query_origin) — USER 행에 남긴다.
-- TYPED(직접 입력)·SUGGESTION(후속 질문 칩·빈 대화 추천)·RETRY(승인 실패 다시 제안). AI 가 쓴 글로 보낸 요청의 주소가
-- ai-agent 의 WebFetch 허용 시드가 되지 않게, ai-agent 요청(queryOrigin·recentContext[].origin)으로 되돌려 보낸다.
-- expand-only: nullable 컬럼 추가라 구 버전 코드와 공존한다. null = TYPED(구 웹·ASSISTANT 행 포함).
ALTER TABLE home_message ADD COLUMN query_origin VARCHAR(16);
