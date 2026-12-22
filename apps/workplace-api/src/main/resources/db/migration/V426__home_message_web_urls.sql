-- WP-3238: AI 비서 답(ASSISTANT)이 쓴 웹 주소 저장.
-- ai-agent 의 WebFetch 가드가 확인한 주소를 [{url, kind: user|search|redirect|fetched}] 로 남겨 두었다가,
-- 다음 요청의 WebFetch 허용 주소 시드로 되돌려 보낸다(답 글에서 주소를 다시 긁지 않는다).
-- expand-only: nullable 컬럼 추가라 구 버전 코드와 공존한다. null = 저장한 주소 없음(구 ai-agent·USER 행 포함).
ALTER TABLE home_message ADD COLUMN web_urls JSONB;
