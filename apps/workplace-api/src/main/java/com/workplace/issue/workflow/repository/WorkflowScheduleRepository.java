package com.workplace.issue.workflow.repository;

import static com.workplace.jooq.Tables.ISSUE;
import static com.workplace.jooq.Tables.WORKFLOW_RUN;
import static com.workplace.jooq.Tables.WORKFLOW_SCHEDULE_OCCURRENCE;

import com.workplace.issue.workflow.domain.WorkflowModel.ScheduledIssueTemplate;
import java.time.LocalDate;
import java.time.LocalTime;
import java.util.List;
import java.util.Optional;
import java.util.Set;
import lombok.RequiredArgsConstructor;
import org.jooq.DSLContext;
import org.jooq.impl.DSL;
import org.springframework.stereotype.Repository;

/**
 * 워크플로우 일정 회차 저장소(WP-2185) — 회차 선점(유일 색인), 제목 #번호 계산, 이슈 → 워크플로우 출처 조회.
 *
 * <p>왜 DB 선점인가: 폴러는 여러 서버에서 돌 수 있고 재시작될 수 있다. (정의, KST 날짜, KST 시각) 유일 색인에 먼저 행을 넣은 트랜잭션만 그 회차를
 * 처리하고, 같은 회차를 노린 다른 트랜잭션은 커밋을 기다렸다가 충돌로 빈손이 된다. 처리 트랜잭션이 실패해 되돌아가면 선점도 함께 사라져 같은 분 안의 다음 폴(폴러는 분마다
 * 여러 번 돈다)이 다시 시도한다. 표는 RLS 테이블이라 테넌트 GUC 가 선 트랜잭션 안에서만 부른다.
 */
@Repository
@RequiredArgsConstructor
public class WorkflowScheduleRepository {

  /** 선점만 한 상태 — 같은 트랜잭션에서 CREATED·SKIPPED 로 바뀐다. */
  public static final String CLAIMED = "CLAIMED";

  /** 이슈를 만들고 실행을 시작했다. */
  public static final String CREATED = "CREATED";

  /** 이슈를 만들지 않았다 — 시작 경로가 「시작하지 않음」이거나 설정 문제(참조 없음·생성 규칙 위반). 까닭은 skip_reason. */
  public static final String SKIPPED = "SKIPPED";

  /**
   * #번호 계산 직렬화 잠금의 classId — 「classId = 이슈 번호」 관례(WorkflowRepository.acquireProjectEnableLock 과
   * 같음).
   */
  private static final int NUMBERING_LOCK_CLASS = 2185;

  private final DSLContext dsl;

  /**
   * 회차를 선점한다 — (정의, 날짜, 시각) 행을 넣고 그 id 를 돌려준다. 이미 있으면(다른 서버·이전 폴이 처리했거나 처리 중) 빈 값이다. 다른 트랜잭션이 같은
   * 회차를 넣고 아직 커밋하지 않았으면 그 끝을 기다린다(유일 색인 대기).
   *
   * @param titleTemplate 치환 전 제목 틀(#번호 범위 열쇠)
   */
  public Optional<Long> claim(
      long projectId,
      long workflowId,
      String workflowName,
      long versionId,
      LocalDate localDate,
      LocalTime localTime,
      String titleTemplate) {
    return dsl.insertInto(WORKFLOW_SCHEDULE_OCCURRENCE)
        .set(WORKFLOW_SCHEDULE_OCCURRENCE.PROJECT_ID, projectId)
        .set(WORKFLOW_SCHEDULE_OCCURRENCE.WORKFLOW_ID, workflowId)
        .set(WORKFLOW_SCHEDULE_OCCURRENCE.WORKFLOW_NAME, workflowName)
        .set(WORKFLOW_SCHEDULE_OCCURRENCE.VERSION_ID, versionId)
        .set(WORKFLOW_SCHEDULE_OCCURRENCE.LOCAL_DATE, localDate)
        .set(WORKFLOW_SCHEDULE_OCCURRENCE.LOCAL_TIME, localTime)
        .set(WORKFLOW_SCHEDULE_OCCURRENCE.OUTCOME, CLAIMED)
        .set(WORKFLOW_SCHEDULE_OCCURRENCE.TITLE_TEMPLATE, titleTemplate)
        .onConflictDoNothing()
        .returning(WORKFLOW_SCHEDULE_OCCURRENCE.ID)
        .fetchOptional(WORKFLOW_SCHEDULE_OCCURRENCE.ID);
  }

  /**
   * 이 KST 날짜·시각의 회차 행이 이미 있는(커밋된 — 처리를 마친) 정의 id. 후보 조회가 처리를 마친 회차를 다시 선점하려 들지 않게 거른다. 되돌아간 회차는 행이
   * 없으므로 들지 않는다. 정의가 지워져 정의 id 가 비워진 행은 뺀다.
   */
  public Set<Long> findOccurredWorkflowIds(LocalDate localDate, LocalTime localTime) {
    return dsl.select(WORKFLOW_SCHEDULE_OCCURRENCE.WORKFLOW_ID)
        .from(WORKFLOW_SCHEDULE_OCCURRENCE)
        .where(WORKFLOW_SCHEDULE_OCCURRENCE.LOCAL_DATE.eq(localDate))
        .and(WORKFLOW_SCHEDULE_OCCURRENCE.LOCAL_TIME.eq(localTime))
        .and(WORKFLOW_SCHEDULE_OCCURRENCE.WORKFLOW_ID.isNotNull())
        .fetchSet(WORKFLOW_SCHEDULE_OCCURRENCE.WORKFLOW_ID);
  }

  /**
   * 프로젝트 하나의 #번호 계산을 트랜잭션 끝까지 줄 세운다 — 같은 제목 틀·상위의 두 정의가 같은 분에 돌아도 같은 번호를 읽지 않게. 2-인자
   * pg_advisory_xact_lock(classId=2185, projectId).
   */
  public void acquireNumberingLock(long projectId) {
    dsl.execute("SELECT pg_advisory_xact_lock(?, ?)", NUMBERING_LOCK_CLASS, (int) projectId);
  }

  /**
   * 다음 #번호 — max(회차 기록의 가장 큰 번호, 같은 프로젝트·같은 상위(없음은 상위 없는 이슈만)에서 이 틀에 맞는 기존 이슈 제목의 가장 큰 번호) + 1(처음이면
   * 1). 손으로 만들었거나 회차 기록이 사라진 이슈도 이어 세려는 것이라 완료·취소·휴지통 이슈도 센다. 틀에 #번호가 없으면 이슈는 조회하지 않는다. 9자리를 넘는 번호는
   * int 로 못 담으므로 무시한다(틀 정규식이 9자리까지만 맞춘다). {@link #acquireNumberingLock} 뒤에 부른다(READ COMMITTED 라 잠금을
   * 얻은 뒤의 문장은 앞선 커밋을 본다).
   */
  public int nextSeq(long projectId, String titleTemplate, Long parentIssueId) {
    Integer max =
        dsl.select(DSL.max(WORKFLOW_SCHEDULE_OCCURRENCE.SEQ_NO))
            .from(WORKFLOW_SCHEDULE_OCCURRENCE)
            .where(WORKFLOW_SCHEDULE_OCCURRENCE.PROJECT_ID.eq(projectId))
            .and(WORKFLOW_SCHEDULE_OCCURRENCE.TITLE_TEMPLATE.eq(titleTemplate))
            .and(WORKFLOW_SCHEDULE_OCCURRENCE.PARENT_ISSUE_ID.isNotDistinctFrom(parentIssueId))
            .fetchOne(0, Integer.class);
    int best = max == null ? 0 : max;
    Optional<String> regex = ScheduledIssueTemplate.titlePattern(titleTemplate);
    if (regex.isPresent()) {
      // 틀에 맞는 제목의 번호(캡처 그룹 1)의 최댓값을 DB 한 번으로 구한다 — 제목을 모두 읽어 오지 않는다. 번호는 최대 9자리([0-9]{1,9})라 int
      // 변환이 넘치지 않는다.
      Integer titleMax =
          dsl.select(
                  DSL.field(
                      "max(cast(substring({0} from {1}) as integer))",
                      Integer.class, ISSUE.TITLE, DSL.val(regex.get())))
              .from(ISSUE)
              .where(ISSUE.PROJECT_ID.eq(projectId))
              .and(ISSUE.PARENT_ISSUE_ID.isNotDistinctFrom(parentIssueId))
              .and(DSL.condition("{0} ~ {1}", ISSUE.TITLE, DSL.val(regex.get())))
              .fetchOne(0, Integer.class);
      if (titleMax != null) {
        best = Math.max(best, titleMax);
      }
    }
    return best + 1;
  }

  /** 선점한 회차를 「이슈를 만들었다」로 바꾸고 만든 이슈·상위·번호를 남긴다. */
  public void markCreated(long occurrenceId, long issueId, Long parentIssueId, int seqNo) {
    dsl.update(WORKFLOW_SCHEDULE_OCCURRENCE)
        .set(WORKFLOW_SCHEDULE_OCCURRENCE.OUTCOME, CREATED)
        .set(WORKFLOW_SCHEDULE_OCCURRENCE.ISSUE_ID, issueId)
        .set(WORKFLOW_SCHEDULE_OCCURRENCE.PARENT_ISSUE_ID, parentIssueId)
        .set(WORKFLOW_SCHEDULE_OCCURRENCE.SEQ_NO, seqNo)
        .where(WORKFLOW_SCHEDULE_OCCURRENCE.ID.eq(occurrenceId))
        .execute();
  }

  /**
   * 선점한 회차를 「이슈를 만들지 않음」으로 남긴다 — 같은 회차를 다시 판정하지 않는다.
   *
   * @param reason 건너뛴 까닭(시작 조건 불일치·참조 없음·이슈 생성 규칙 위반 등, 사람이 읽는 문구)
   */
  public void markSkipped(long occurrenceId, String reason) {
    dsl.update(WORKFLOW_SCHEDULE_OCCURRENCE)
        .set(WORKFLOW_SCHEDULE_OCCURRENCE.OUTCOME, SKIPPED)
        .set(WORKFLOW_SCHEDULE_OCCURRENCE.SKIP_REASON, reason)
        .where(WORKFLOW_SCHEDULE_OCCURRENCE.ID.eq(occurrenceId))
        .execute();
  }

  /** 이슈를 만든 일정의 출처 — 정의 id(지워졌으면 null)와 처리 당시 이름 사본. 일정이 만든 이슈가 아니면 빈 값. */
  public Optional<ScheduleSource> findSourceByIssue(long issueId) {
    return dsl.select(
            WORKFLOW_SCHEDULE_OCCURRENCE.WORKFLOW_ID, WORKFLOW_SCHEDULE_OCCURRENCE.WORKFLOW_NAME)
        .from(WORKFLOW_SCHEDULE_OCCURRENCE)
        .where(WORKFLOW_SCHEDULE_OCCURRENCE.ISSUE_ID.eq(issueId))
        .fetchOptional(r -> new ScheduleSource(r.value1(), r.value2()));
  }

  /**
   * 이 정의의 일정이 시작한 실행 중 아직 활성인 것(WP-3364) — 이슈 id 오름차순(부르는 쪽이 이 순서로 잠근다). 휴지통 이슈는 뺀다.
   *
   * <p>일정이 시작한 실행 = 회차가 만든 이슈의 첫 실행이다(이슈와 같은 트랜잭션에서 시작한다). 뒤에 사람이 다시 시작한 실행은 대상이 아니다. started_by 로
   * 가르지 않는 까닭: 사람이 시작한 실행도 그 계정이 영구 삭제되면 NULL 이 된다(ON DELETE SET NULL).
   */
  public List<OpenScheduledRun> findOpenScheduledRuns(long workflowId) {
    var earlier = WORKFLOW_RUN.as("earlier");
    return dsl.select(WORKFLOW_RUN.ID, ISSUE.ID, ISSUE.NUMBER)
        .from(WORKFLOW_SCHEDULE_OCCURRENCE)
        .join(ISSUE)
        .on(ISSUE.ID.eq(WORKFLOW_SCHEDULE_OCCURRENCE.ISSUE_ID))
        .join(WORKFLOW_RUN)
        .on(WORKFLOW_RUN.ISSUE_ID.eq(ISSUE.ID))
        .where(WORKFLOW_SCHEDULE_OCCURRENCE.WORKFLOW_ID.eq(workflowId))
        .and(ISSUE.DELETED_AT.isNull())
        .and(WORKFLOW_RUN.STATUS.in(WorkflowRunRepository.ACTIVE_STATUSES))
        .and(
            DSL.notExists(
                DSL.selectOne()
                    .from(earlier)
                    .where(earlier.ISSUE_ID.eq(ISSUE.ID))
                    .and(earlier.ID.lt(WORKFLOW_RUN.ID))))
        .orderBy(ISSUE.ID)
        .fetch(r -> new OpenScheduledRun(r.value1(), r.value2(), r.value3()));
  }

  /**
   * 남아 있는 일정 실행 한 건(WP-3364).
   *
   * @param runId 활성 실행 id
   * @param issueId 그 실행의 이슈 id
   * @param issueNumber 프로젝트 안 이슈 번호(건너뛴 까닭의 이슈 키)
   */
  public record OpenScheduledRun(long runId, long issueId, int issueNumber) {}

  /**
   * 일정 출처 한 건.
   *
   * @param workflowId 정의 id(정의가 지워지면 null)
   * @param workflowName 처리 당시 정의 이름
   */
  public record ScheduleSource(Long workflowId, String workflowName) {}
}
