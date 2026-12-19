-- WP-3032: 대한민국 공휴일 전역 표.
-- 공휴일은 모든 테넌트에 같은 값이라 tenant_id 도 RLS 도 없는 전역 표로 둔다.
-- 같은 날 공휴일이 둘일 수 있어(어린이날·부처님오신날) PK 는 (날짜, 이름).
-- 노동절(5/1)·제헌절(7/17)은 2026-04 「관공서의 공휴일에 관한 규정」 개정으로 2026년부터 공휴일이고 대체공휴일도 적용돼 기본 표에 넣었다.
CREATE TABLE public_holiday (
  holiday_date DATE NOT NULL,
  name TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('PUBLIC', 'SUBSTITUTE', 'TEMPORARY')),
  source TEXT NOT NULL CHECK (source IN ('DEFAULT', 'KASI')),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (holiday_date, name)
);

COMMENT ON TABLE public_holiday IS '대한민국 공휴일(전역 표). 모든 테넌트가 같은 값을 공유하므로 tenant_id·RLS 가 없다. 기본 표(DEFAULT)로 시작해 특일 정보 API(KASI) 갱신이 연도 단위로 교체한다.';
COMMENT ON COLUMN public_holiday.holiday_date IS '공휴일 날짜';
COMMENT ON COLUMN public_holiday.name IS '공휴일 이름. 같은 날 둘 이상일 수 있어 PK 에 포함';
COMMENT ON COLUMN public_holiday.kind IS '종류: PUBLIC(법정 공휴일)·SUBSTITUTE(대체공휴일)·TEMPORARY(임시공휴일)';
COMMENT ON COLUMN public_holiday.source IS '출처: DEFAULT(마이그레이션 기본 표)·KASI(특일 정보 API 갱신)';
COMMENT ON COLUMN public_holiday.updated_at IS '행을 넣은 시각';

GRANT SELECT, INSERT, UPDATE, DELETE ON public_holiday TO app_tenant;

INSERT INTO public_holiday (holiday_date, name, kind, source) VALUES
  (DATE '2026-01-01', '신정', 'PUBLIC', 'DEFAULT'),
  (DATE '2026-02-16', '설날', 'PUBLIC', 'DEFAULT'),
  (DATE '2026-02-17', '설날', 'PUBLIC', 'DEFAULT'),
  (DATE '2026-02-18', '설날', 'PUBLIC', 'DEFAULT'),
  (DATE '2026-03-01', '삼일절', 'PUBLIC', 'DEFAULT'),
  (DATE '2026-03-02', '대체공휴일(삼일절)', 'SUBSTITUTE', 'DEFAULT'),
  (DATE '2026-05-01', '노동절', 'PUBLIC', 'DEFAULT'),
  (DATE '2026-05-05', '어린이날', 'PUBLIC', 'DEFAULT'),
  (DATE '2026-05-24', '부처님오신날', 'PUBLIC', 'DEFAULT'),
  (DATE '2026-05-25', '대체공휴일(부처님오신날)', 'SUBSTITUTE', 'DEFAULT'),
  (DATE '2026-06-03', '전국동시지방선거', 'PUBLIC', 'DEFAULT'),
  (DATE '2026-06-06', '현충일', 'PUBLIC', 'DEFAULT'),
  (DATE '2026-07-17', '제헌절', 'PUBLIC', 'DEFAULT'),
  (DATE '2026-08-15', '광복절', 'PUBLIC', 'DEFAULT'),
  (DATE '2026-08-17', '대체공휴일(광복절)', 'SUBSTITUTE', 'DEFAULT'),
  (DATE '2026-09-24', '추석', 'PUBLIC', 'DEFAULT'),
  (DATE '2026-09-25', '추석', 'PUBLIC', 'DEFAULT'),
  (DATE '2026-09-26', '추석', 'PUBLIC', 'DEFAULT'),
  (DATE '2026-10-03', '개천절', 'PUBLIC', 'DEFAULT'),
  (DATE '2026-10-05', '대체공휴일(개천절)', 'SUBSTITUTE', 'DEFAULT'),
  (DATE '2026-10-09', '한글날', 'PUBLIC', 'DEFAULT'),
  (DATE '2026-12-25', '성탄절', 'PUBLIC', 'DEFAULT'),
  (DATE '2027-01-01', '신정', 'PUBLIC', 'DEFAULT'),
  (DATE '2027-02-06', '설날', 'PUBLIC', 'DEFAULT'),
  (DATE '2027-02-07', '설날', 'PUBLIC', 'DEFAULT'),
  (DATE '2027-02-08', '설날', 'PUBLIC', 'DEFAULT'),
  (DATE '2027-02-09', '대체공휴일(설날)', 'SUBSTITUTE', 'DEFAULT'),
  (DATE '2027-03-01', '삼일절', 'PUBLIC', 'DEFAULT'),
  (DATE '2027-05-01', '노동절', 'PUBLIC', 'DEFAULT'),
  (DATE '2027-05-03', '대체공휴일(노동절)', 'SUBSTITUTE', 'DEFAULT'),
  (DATE '2027-05-05', '어린이날', 'PUBLIC', 'DEFAULT'),
  (DATE '2027-05-13', '부처님오신날', 'PUBLIC', 'DEFAULT'),
  (DATE '2027-06-06', '현충일', 'PUBLIC', 'DEFAULT'),
  (DATE '2027-07-17', '제헌절', 'PUBLIC', 'DEFAULT'),
  (DATE '2027-07-19', '대체공휴일(제헌절)', 'SUBSTITUTE', 'DEFAULT'),
  (DATE '2027-08-15', '광복절', 'PUBLIC', 'DEFAULT'),
  (DATE '2027-08-16', '대체공휴일(광복절)', 'SUBSTITUTE', 'DEFAULT'),
  (DATE '2027-09-14', '추석', 'PUBLIC', 'DEFAULT'),
  (DATE '2027-09-15', '추석', 'PUBLIC', 'DEFAULT'),
  (DATE '2027-09-16', '추석', 'PUBLIC', 'DEFAULT'),
  (DATE '2027-10-03', '개천절', 'PUBLIC', 'DEFAULT'),
  (DATE '2027-10-04', '대체공휴일(개천절)', 'SUBSTITUTE', 'DEFAULT'),
  (DATE '2027-10-09', '한글날', 'PUBLIC', 'DEFAULT'),
  (DATE '2027-10-11', '대체공휴일(한글날)', 'SUBSTITUTE', 'DEFAULT'),
  (DATE '2027-12-25', '성탄절', 'PUBLIC', 'DEFAULT'),
  (DATE '2027-12-27', '대체공휴일(성탄절)', 'SUBSTITUTE', 'DEFAULT');
