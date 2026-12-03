-- V365 (WP-2306): 이슈 예상·남은 시간과 작업 기록(쓴 시간).
--
-- 1) issue.estimate_minutes  — 예상 작업량(분). NULL = 정하지 않음, 있으면 0 보다 크다.
--    issue.remaining_minutes — 사람이 직접 정한 남은 시간(분). NULL 이면 화면은 max(예상 − 쓴, 0) 으로 계산해 보인다.
--    쓴 시간은 저장하지 않는다 — issue_worklog 합을 조회 때 계산한다(동시 고침·지움에서 어긋나지 않게).
-- 2) issue_worklog — 누가 언제 몇 분 일했는지 한 줄씩. 이슈가 지워지면 함께 지운다.
--    남긴 사람(user_id)은 댓글 작성자(issue_comment.author_id)와 같은 기본 FK(NO ACTION) — 사용자는 지우지 않고 비활성화하므로
--    기록과 남긴 사람이 늘 함께 남는다.
--
-- 새 칸은 NULL 허용, 새 표만 더한다(롤링 배포 호환 — 기존 코드는 모른다).
-- 표는 V89/V219 의 테넌트 패턴(tenant_id 기본값 GUC, FK·인덱스, ENABLE+FORCE RLS, USING+WITH CHECK 정책).
-- app_tenant 런타임 롤 권한은 V44 의 ALTER DEFAULT PRIVILEGES 로 자동 부여된다.

-- ── 1) 이슈 칸 ──────────────────────────────────────────────────────────────────────────────────
ALTER TABLE issue ADD COLUMN estimate_minutes INT;
ALTER TABLE issue ADD COLUMN remaining_minutes INT;
ALTER TABLE issue ADD CONSTRAINT ck_issue_estimate_minutes CHECK (estimate_minutes IS NULL OR estimate_minutes > 0);
ALTER TABLE issue ADD CONSTRAINT ck_issue_remaining_minutes CHECK (remaining_minutes IS NULL OR remaining_minutes >= 0);

-- ── 2) 작업 기록 ────────────────────────────────────────────────────────────────────────────────
CREATE TABLE issue_worklog (
  id          BIGSERIAL    PRIMARY KEY,
  tenant_id   BIGINT       NOT NULL DEFAULT NULLIF(current_setting('app.tenant_id', true), '')::bigint,
  issue_id    BIGINT       NOT NULL REFERENCES issue(id) ON DELETE CASCADE,
  user_id     BIGINT       NOT NULL REFERENCES "user"(id),
  work_date   DATE         NOT NULL,                                          -- 일한 날(사람이 고른 날짜)
  minutes     INT          NOT NULL,                                          -- 쓴 시간(분)
  note        TEXT,                                                           -- 메모(선택)
  created_at  TIMESTAMPTZ  NOT NULL DEFAULT now(),
  updated_at  TIMESTAMPTZ  NOT NULL DEFAULT now(),
  CONSTRAINT fk_issue_worklog_tenant FOREIGN KEY (tenant_id) REFERENCES tenant(id),
  CONSTRAINT ck_issue_worklog_minutes CHECK (minutes > 0)
);
CREATE INDEX idx_issue_worklog_tenant ON issue_worklog(tenant_id);
-- 이슈별 기록 목록(최신 먼저)과 쓴 시간 합(issue_id 앞 컬럼)을 함께 받친다.
CREATE INDEX idx_issue_worklog_issue ON issue_worklog(issue_id, work_date DESC, id DESC);
-- 사용자 FK 참조 쪽 인덱스(사용자 정리 때 순차 탐색을 피한다).
CREATE INDEX idx_issue_worklog_user ON issue_worklog(user_id);

ALTER TABLE issue_worklog ENABLE ROW LEVEL SECURITY;
ALTER TABLE issue_worklog FORCE ROW LEVEL SECURITY;
CREATE POLICY issue_worklog_tenant_isolation ON issue_worklog
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::bigint)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::bigint);
