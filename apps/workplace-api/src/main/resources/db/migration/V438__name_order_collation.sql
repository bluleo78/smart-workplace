-- WP-3449: 이름순 목록의 공용 정렬 규칙. 「기호 → 숫자 → 한글 가나다 → 영문」으로 서며, 쓰는 곳은 자바 NameOrder 한 곳이다.
-- DB 기본 규칙(en_US, libc)은 한글을 글자 수 순으로 세우고 영문을 먼저 둔다. ICU 의 한국어 규칙은 한글을 영문 앞으로 당긴다.
-- 새 객체만 더하므로 구 버전 코드는 영향이 없다(표·색인은 바꾸지 않는다).
CREATE COLLATION public.name_order (provider = icu, locale = 'ko');

-- ICU 판본·빌드에 따라 한글이 뒤에 서면 목록 차례가 조용히 틀어지므로, 여기서 까닭을 적고 멈춘다.
DO $$
BEGIN
    IF NOT ('가' < 'a' COLLATE public.name_order
        AND '(' < '1' COLLATE public.name_order
        AND '1' < '가' COLLATE public.name_order
        AND '강민서' < '하준' COLLATE public.name_order) THEN
        RAISE EXCEPTION '정렬 규칙 public.name_order 가 기호 → 숫자 → 한글 → 영문 차례가 아닙니다. DB 의 ICU 지원(한국어 로캘)을 확인하세요.';
    END IF;
END
$$;
