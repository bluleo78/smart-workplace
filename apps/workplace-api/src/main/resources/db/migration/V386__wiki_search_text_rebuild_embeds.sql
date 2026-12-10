-- WP-2632: 검색·요약 평문(search_text)이 HTML 블록(html-embed)의 보이는 글자와 이미지 대체 글(alt)을 담도록 규칙이 바뀌었다.
-- 옛 규칙으로 채운 행은 이런 글자가 빠져 있어(HTML 블록만 있는 노트가 「본문 짧음」으로 요약 불가가 되던 문제) 새 규칙으로 다시 계산해야 한다.
-- 해당 행(NOTE 중 html-embed 또는 대체 글이 있는 이미지가 든 것 — 대체 글 없는 이미지는 옛·새 규칙 결과가 같다)만 NULL 로 되돌리면 WikiSearchTextBackfillScheduler 가 새 규칙(Java 추출기)으로 다시 채운다 —
-- 마크다운·HTML 해석은 SQL 로 같게 만들 수 없다. 채워지기 전(NULL)에는 검색이 본문 원문으로 찾는다(V247 과 같은 동작).
-- 롤링 배포 주의: 배포 중 옛 파드가 저장하면 옛 규칙으로 평문을 채울 수 있다. 이런 행은 다음 저장 때 새 규칙으로 바로잡힌다.
-- version·updated_at 은 건드리지 않는다(평문은 파생 값). Flyway 는 테이블 소유자 권한이라 RLS 와 무관하게 모든 테넌트 행에 적용된다.
UPDATE wiki_page
   SET search_text = NULL
 WHERE kind <> 'HTML'
   AND search_text IS NOT NULL
   AND (body LIKE '%html-embed%' OR body ~ '!\[[^]\n]+\]\(');
