package com.workplace.approval.repository;

import static com.workplace.jooq.Tables.APPROVAL_DOCUMENT;
import static com.workplace.jooq.Tables.APPROVAL_HISTORY;
import static com.workplace.jooq.Tables.APPROVAL_LINE_STEP;
import static com.workplace.jooq.Tables.USER;
import static com.workplace.jooq.Tables.USER_GROUP;

import com.workplace.approval.domain.DocumentStatus;
import com.workplace.approval.domain.HistoryAction;
import com.workplace.approval.domain.StepKind;
import com.workplace.approval.domain.StepState;
import com.workplace.approval.dto.ApprovalDocument.HistoryEntry;
import com.workplace.approval.dto.ApprovalDocument.LineStep;
import com.workplace.approval.dto.LineStepInput;
import com.workplace.approval.exception.ApprovalDocumentConflictException;
import com.workplace.approval.exception.ApprovalDocumentNotFoundException;
import com.workplace.global.org.Departments;
import com.workplace.global.tenant.TenantContext;
import com.workplace.jooq.tables.UserGroup;
import java.time.Instant;
import java.time.OffsetDateTime;
import java.util.Collection;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import lombok.RequiredArgsConstructor;
import org.jooq.Condition;
import org.jooq.DSLContext;
import org.jooq.JSONB;
import org.jooq.Record;
import org.jooq.impl.DSL;
import org.springframework.stereotype.Repository;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.core.type.TypeReference;
import tools.jackson.databind.ObjectMapper;

/**
 * 결재 문서(approval_document)·결재선 단계(approval_line_step)·이력(approval_history) 접근(WP-3190). 세 표 모두
 * tenant_id·RLS 가 있어 요청 스레드의 테넌트 GUC 가 행을 걸러 주므로 쿼리에 tenant 조건을 쓰지 않고, INSERT 의 tenant_id 는 GUC
 * 기본값에 맡긴다. 열람 규칙은 {@link #visibleTo} 한 곳에 둔다.
 */
@Repository
@RequiredArgsConstructor
public class ApprovalDocumentRepository {

  private final DSLContext dsl;
  private final ObjectMapper objectMapper;

  /** 문서 한 행 — 칸 값·양식 복사본은 되살린 모양, 양식 복사본은 JSON 문자열(없으면 null)로 둔다. */
  public record DocumentRow(
      long id,
      long formId,
      String formSnapshotJson,
      String title,
      String body,
      Map<String, Object> fieldValues,
      boolean urgent,
      DocumentStatus status,
      String docNumber,
      long drafterId,
      Long draftDeptId,
      Integer currentSeq,
      Long sourceDocumentId,
      int version,
      OffsetDateTime submittedAt,
      OffsetDateTime completedAt,
      OffsetDateTime updatedAt) {}

  /**
   * 사람(userId)이 볼 수 있는 문서 조건 — (1) 기안자(모든 상태) (2) 결재선(결재·합의·참조)에 든 사람(DRAFT 아닐 때) (3) APPROVED 이고
   * 기안 부서가 내가 &lt;b&gt;직접&lt;/b&gt; 속한 조직도 부서(하위 부서 제외, 활성 사람). 단건·목록·처리가 모두 이 조건 하나를 쓴다.
   */
  public Condition visibleTo(long userId) {
    Condition inLine =
        DSL.exists(
            DSL.selectOne()
                .from(APPROVAL_LINE_STEP)
                .where(APPROVAL_LINE_STEP.DOCUMENT_ID.eq(APPROVAL_DOCUMENT.ID))
                .and(APPROVAL_LINE_STEP.USER_ID.eq(userId)));
    return APPROVAL_DOCUMENT
        .DRAFTER_ID
        .eq(userId)
        .or(APPROVAL_DOCUMENT.STATUS.ne(DocumentStatus.DRAFT.name()).and(inLine))
        .or(inMyDepartment(userId));
  }

  /**
   * 부서 문서함 조건(기획안 열람 권한 표 부서 문서함 줄) — 완료(APPROVED) 문서만, 기안 부서가 내가 직접 속한 조직도 부서(하위 부서 제외, 활성 사람).
   * {@link #visibleTo} 의 부서 줄과 DEPARTMENT 목록함이 같은 조건을 쓰도록 한 곳에 둔다.
   */
  public Condition inMyDepartment(long userId) {
    UserGroup g = USER_GROUP.as("apv_g");
    return APPROVAL_DOCUMENT
        .STATUS
        .eq(DocumentStatus.APPROVED.name())
        .and(
            APPROVAL_DOCUMENT.DRAFT_DEPT_ID.in(
                DSL.select(g.ID)
                    .from(g)
                    .where(Departments.directDepartmentOf(g, DSL.val(userId)))
                    .and(Departments.activeHumanMember(DSL.val(userId), g.TENANT_ID))));
  }

  /** 사람이 볼 수 있는 문서 한 건 — 없거나 못 보거나 다른 워크스페이스(RLS)면 빈 값. */
  @Transactional(readOnly = true)
  public Optional<DocumentRow> findVisible(long id, long userId) {
    return dsl.selectFrom(APPROVAL_DOCUMENT)
        .where(APPROVAL_DOCUMENT.ID.eq(id))
        .and(visibleTo(userId))
        .fetchOptional(this::toRow);
  }

  /** 임시 저장 새 행 — version 0, 번호 없음. 만들어진 id 를 돌려준다. */
  @Transactional
  public long insertDraft(
      long drafterId,
      long formId,
      String title,
      String body,
      Map<String, Object> fieldValues,
      boolean urgent,
      Long draftDeptId) {
    return dsl.insertInto(APPROVAL_DOCUMENT)
        .set(APPROVAL_DOCUMENT.FORM_ID, formId)
        .set(APPROVAL_DOCUMENT.TITLE, title)
        .set(APPROVAL_DOCUMENT.BODY, body)
        .set(APPROVAL_DOCUMENT.FIELD_VALUES, toJsonb(fieldValues))
        .set(APPROVAL_DOCUMENT.URGENT, urgent)
        .set(APPROVAL_DOCUMENT.STATUS, DocumentStatus.DRAFT.name())
        .set(APPROVAL_DOCUMENT.DRAFTER_ID, drafterId)
        .set(APPROVAL_DOCUMENT.DRAFT_DEPT_ID, draftDeptId)
        .returning(APPROVAL_DOCUMENT.ID)
        .fetchOne(APPROVAL_DOCUMENT.ID);
  }

  /**
   * 낙관적 잠금 — version 이 같을 때만 version+1·수정 시각을 올린다. 모든 쓰기(고치기·삭제·상신·처리)의 첫 문장이며, 낡은 version 이면 409 를
   * 던진다 — 이긴 요청만 뒤 쓰기로 간다. 409 변환을 여기 한 곳에 두어 쓰기 경로마다 되풀이하지 않는다.
   */
  @Transactional
  public void lockVersion(long id, int version) {
    int updated =
        dsl.update(APPROVAL_DOCUMENT)
            .set(APPROVAL_DOCUMENT.VERSION, APPROVAL_DOCUMENT.VERSION.plus(1))
            .set(APPROVAL_DOCUMENT.UPDATED_AT, DSL.currentOffsetDateTime())
            .where(APPROVAL_DOCUMENT.ID.eq(id).and(APPROVAL_DOCUMENT.VERSION.eq(version)))
            .execute();
    if (updated != 1) {
      throw new ApprovalDocumentConflictException();
    }
  }

  /** 볼 수 있는 문서 한 건 — 없거나 볼 수 없으면 404(존재를 드러내지 않는다). */
  public DocumentRow requireVisible(long id, long userId) {
    return findVisible(id, userId).orElseThrow(ApprovalDocumentNotFoundException::new);
  }

  /** 결재선을 입력 모양(종류·사람)으로 — 재기안·상신이 결재선을 다시 쓸 때. */
  public List<LineStepInput> findLineInputs(long documentId) {
    return findLine(documentId).stream().map(s -> new LineStepInput(s.kind(), s.userId())).toList();
  }

  /** 시각 변환 — null 이면 null(아직 상신·처리되지 않음). */
  public static Instant instantOrNull(OffsetDateTime t) {
    return t == null ? null : t.toInstant();
  }

  /** 임시 저장 내용 교체(version 은 {@link #lockVersion} 이 이미 올렸다). */
  @Transactional
  public void updateDraft(
      long id,
      long formId,
      String title,
      String body,
      Map<String, Object> fieldValues,
      boolean urgent,
      Long draftDeptId) {
    dsl.update(APPROVAL_DOCUMENT)
        .set(APPROVAL_DOCUMENT.FORM_ID, formId)
        .set(APPROVAL_DOCUMENT.TITLE, title)
        .set(APPROVAL_DOCUMENT.BODY, body)
        .set(APPROVAL_DOCUMENT.FIELD_VALUES, toJsonb(fieldValues))
        .set(APPROVAL_DOCUMENT.URGENT, urgent)
        .set(APPROVAL_DOCUMENT.DRAFT_DEPT_ID, draftDeptId)
        .where(APPROVAL_DOCUMENT.ID.eq(id))
        .execute();
  }

  /**
   * 상신 표시 — 상태 IN_PROGRESS·문서 번호·양식 복사본·지금 차례·상신 시각을 한 번에 쓴다(version 은 {@link #lockVersion} 이 이미
   * 올렸다).
   */
  @Transactional
  public void markSubmitted(long id, String docNumber, String formSnapshotJson, int currentSeq) {
    dsl.update(APPROVAL_DOCUMENT)
        .set(APPROVAL_DOCUMENT.STATUS, DocumentStatus.IN_PROGRESS.name())
        .set(APPROVAL_DOCUMENT.DOC_NUMBER, docNumber)
        .set(APPROVAL_DOCUMENT.FORM_SNAPSHOT, JSONB.valueOf(formSnapshotJson))
        .set(APPROVAL_DOCUMENT.CURRENT_SEQ, currentSeq)
        .set(APPROVAL_DOCUMENT.SUBMITTED_AT, DSL.currentOffsetDateTime())
        .where(APPROVAL_DOCUMENT.ID.eq(id))
        .execute();
  }

  /** 결재선 한 단계의 상태를 바꾼다 — 차례·대기로 돌아가는 단계에 보류 표시가 남지 않도록 함께 내린다. */
  @Transactional
  public void setStepState(long documentId, int seq, StepState state) {
    dsl.update(APPROVAL_LINE_STEP)
        .set(APPROVAL_LINE_STEP.STATE, state.name())
        .set(APPROVAL_LINE_STEP.HELD, false)
        .where(APPROVAL_LINE_STEP.DOCUMENT_ID.eq(documentId))
        .and(APPROVAL_LINE_STEP.SEQ.eq(seq))
        .execute();
  }

  /** 차례 단계의 결정(승인·동의·반려·반대) — 상태·의견·처리 시각을 쓰고 보류 표시를 내린다. */
  @Transactional
  public void decideStep(long documentId, int seq, StepState state, String comment) {
    dsl.update(APPROVAL_LINE_STEP)
        .set(APPROVAL_LINE_STEP.STATE, state.name())
        .set(APPROVAL_LINE_STEP.HELD, false)
        .set(APPROVAL_LINE_STEP.COMMENT, comment)
        .set(APPROVAL_LINE_STEP.ACTED_AT, DSL.currentOffsetDateTime())
        .where(APPROVAL_LINE_STEP.DOCUMENT_ID.eq(documentId))
        .and(APPROVAL_LINE_STEP.SEQ.eq(seq))
        .execute();
  }

  /** 차례 단계 보류 — 상태는 그대로(CURRENT) 두고 보류 표시·의견만 쓴다. */
  @Transactional
  public void holdStep(long documentId, int seq, String comment) {
    dsl.update(APPROVAL_LINE_STEP)
        .set(APPROVAL_LINE_STEP.HELD, true)
        .set(APPROVAL_LINE_STEP.COMMENT, comment)
        .where(APPROVAL_LINE_STEP.DOCUMENT_ID.eq(documentId))
        .and(APPROVAL_LINE_STEP.SEQ.eq(seq))
        .execute();
  }

  /**
   * 차례인 결재자 처리 불가를 seq 단계까지 알렸다고 표시한다 — 같은 단계를 다시 알리지 않게(WP-3196).
   *
   * @return 아직 진행 중이고 지금 차례가 seq 이며 처음 표시했으면 true. 그사이 회수·처리됐거나 이미 알렸으면 false
   */
  @Transactional
  public boolean markUnavailableNotified(long id, int seq) {
    return dsl.update(APPROVAL_DOCUMENT)
            .set(APPROVAL_DOCUMENT.UNAVAILABLE_NOTIFIED_SEQ, seq)
            .where(APPROVAL_DOCUMENT.ID.eq(id))
            .and(APPROVAL_DOCUMENT.STATUS.eq(DocumentStatus.IN_PROGRESS.name()))
            .and(APPROVAL_DOCUMENT.CURRENT_SEQ.eq(seq))
            .and(APPROVAL_DOCUMENT.UNAVAILABLE_NOTIFIED_SEQ.isDistinctFrom(seq))
            .execute()
        > 0;
  }

  /**
   * seq 단계의 처리 불가 표시를 비운다 — 결재자가 복귀했을 때(WP-3196).
   *
   * @return 아직 진행 중이고 지금 차례가 seq 이며 표시가 있었으면 true
   */
  @Transactional
  public boolean clearUnavailableNotified(long id, int seq) {
    return dsl.update(APPROVAL_DOCUMENT)
            .setNull(APPROVAL_DOCUMENT.UNAVAILABLE_NOTIFIED_SEQ)
            .where(APPROVAL_DOCUMENT.ID.eq(id))
            .and(APPROVAL_DOCUMENT.STATUS.eq(DocumentStatus.IN_PROGRESS.name()))
            .and(APPROVAL_DOCUMENT.CURRENT_SEQ.eq(seq))
            .and(APPROVAL_DOCUMENT.UNAVAILABLE_NOTIFIED_SEQ.eq(seq))
            .execute()
        > 0;
  }

  /** 주기 점검이 다룰 문서와 그 차례 단계·차례인 사람. */
  public record TurnRef(long documentId, long drafterId, long turnUserId, int seq) {}

  /**
   * 진행 중(IN_PROGRESS)이고 차례 단계(current_seq)의 사람이 더는 결재할 수 없으며(활성 사람이 아님 — 결재선 배정과 같은 기준), 그 단계를 아직
   * 처리 불가로 알리지 않은(unavailable_notified_seq 가 다르거나 NULL) 문서를 모은다. 주기 점검의 대상 목록이다.
   */
  @Transactional(readOnly = true)
  public List<TurnRef> findUnavailableTurns() {
    return findTurns(
        APPROVAL_DOCUMENT
            .UNAVAILABLE_NOTIFIED_SEQ
            .isDistinctFrom(APPROVAL_DOCUMENT.CURRENT_SEQ)
            .andNot(turnUserActive()));
  }

  /**
   * 지금 차례 단계를 처리 불가로 표시해 두었는데(unavailable_notified_seq = current_seq) 그 사람이 다시 결재할 수 있게 된 진행 중 문서.
   */
  @Transactional(readOnly = true)
  public List<TurnRef> findRecoveredTurns() {
    return findTurns(
        APPROVAL_DOCUMENT
            .UNAVAILABLE_NOTIFIED_SEQ
            .eq(APPROVAL_DOCUMENT.CURRENT_SEQ)
            .and(turnUserActive()));
  }

  /** 차례 단계의 사람이 결재할 수 있는가(활성 사람) — 결재선 배정과 같은 기준. */
  private static Condition turnUserActive() {
    return Departments.activeHumanMember(
        APPROVAL_LINE_STEP.USER_ID, DSL.val(TenantContext.require()));
  }

  /** 진행 중 문서를 차례 단계와 조인해 조건에 맞는 것만 — 두 점검 목록의 본체. */
  private List<TurnRef> findTurns(Condition condition) {
    return dsl.select(
            APPROVAL_DOCUMENT.ID,
            APPROVAL_DOCUMENT.DRAFTER_ID,
            APPROVAL_LINE_STEP.USER_ID,
            APPROVAL_DOCUMENT.CURRENT_SEQ)
        .from(APPROVAL_DOCUMENT)
        .join(APPROVAL_LINE_STEP)
        .on(APPROVAL_LINE_STEP.DOCUMENT_ID.eq(APPROVAL_DOCUMENT.ID))
        .and(APPROVAL_LINE_STEP.SEQ.eq(APPROVAL_DOCUMENT.CURRENT_SEQ))
        .where(APPROVAL_DOCUMENT.STATUS.eq(DocumentStatus.IN_PROGRESS.name()))
        .and(condition)
        .fetch(
            r ->
                new TurnRef(
                    r.get(APPROVAL_DOCUMENT.ID),
                    r.get(APPROVAL_DOCUMENT.DRAFTER_ID),
                    r.get(APPROVAL_LINE_STEP.USER_ID),
                    r.get(APPROVAL_DOCUMENT.CURRENT_SEQ)));
  }

  /** 문서의 지금 차례를 다음 단계로 옮긴다(version 은 {@link #lockVersion} 이 이미 올렸다). */
  @Transactional
  public void moveTurn(long id, int seq) {
    dsl.update(APPROVAL_DOCUMENT)
        .set(APPROVAL_DOCUMENT.CURRENT_SEQ, seq)
        .where(APPROVAL_DOCUMENT.ID.eq(id))
        .execute();
  }

  /** 문서를 끝 상태(APPROVED·REJECTED·WITHDRAWN)로 — 끝난 시각을 찍고 차례를 비운다. */
  @Transactional
  public void finish(long id, DocumentStatus status) {
    dsl.update(APPROVAL_DOCUMENT)
        .set(APPROVAL_DOCUMENT.STATUS, status.name())
        .set(APPROVAL_DOCUMENT.COMPLETED_AT, DSL.currentOffsetDateTime())
        .set(APPROVAL_DOCUMENT.CURRENT_SEQ, (Integer) null)
        .where(APPROVAL_DOCUMENT.ID.eq(id))
        .execute();
  }

  /**
   * 재기안 새 행 — 원문서의 양식·제목·본문·칸 값·긴급·기안 부서를 복사한 DRAFT(version 0, 번호·양식 복사본 없음, source_document_id =
   * 원문서). 만들어진 id 를 돌려준다.
   */
  @Transactional
  public long insertRedraft(DocumentRow source) {
    return dsl.insertInto(APPROVAL_DOCUMENT)
        .set(APPROVAL_DOCUMENT.FORM_ID, source.formId())
        .set(APPROVAL_DOCUMENT.TITLE, source.title())
        .set(APPROVAL_DOCUMENT.BODY, source.body())
        .set(APPROVAL_DOCUMENT.FIELD_VALUES, toJsonb(source.fieldValues()))
        .set(APPROVAL_DOCUMENT.URGENT, source.urgent())
        .set(APPROVAL_DOCUMENT.STATUS, DocumentStatus.DRAFT.name())
        .set(APPROVAL_DOCUMENT.DRAFTER_ID, source.drafterId())
        .set(APPROVAL_DOCUMENT.DRAFT_DEPT_ID, source.draftDeptId())
        .set(APPROVAL_DOCUMENT.SOURCE_DOCUMENT_ID, source.id())
        .returning(APPROVAL_DOCUMENT.ID)
        .fetchOne(APPROVAL_DOCUMENT.ID);
  }

  /**
   * 원문서 행 잠금(SELECT … FOR UPDATE) — 재기안처럼 원문서 행을 바꾸지 않는 쓰기가 같은 문서로 동시에 오면 차례로 줄 세운다. 뒤에 온 요청은 앞
   * 트랜잭션이 끝난 뒤 깨어나 앞이 만든 재기안을 본다(READ COMMITTED 는 문장마다 새로 읽는다).
   */
  @Transactional
  public void lockRow(long id) {
    dsl.select(APPROVAL_DOCUMENT.ID)
        .from(APPROVAL_DOCUMENT)
        .where(APPROVAL_DOCUMENT.ID.eq(id))
        .forUpdate()
        .execute();
  }

  /** 이 문서를 원문서로 둔 재기안이 있는가 — 지운 임시 저장은 행이 없어 세지 않는다. */
  public boolean hasRedraft(long sourceId) {
    return dsl.fetchExists(
        dsl.selectOne()
            .from(APPROVAL_DOCUMENT)
            .where(APPROVAL_DOCUMENT.SOURCE_DOCUMENT_ID.eq(sourceId)));
  }

  /** 처리 이력 한 줄 추가. */
  @Transactional
  public void insertHistory(
      long documentId, long actorId, HistoryAction action, Integer stepSeq, String comment) {
    dsl.insertInto(APPROVAL_HISTORY)
        .set(APPROVAL_HISTORY.DOCUMENT_ID, documentId)
        .set(APPROVAL_HISTORY.ACTOR_ID, actorId)
        .set(APPROVAL_HISTORY.ACTION, action.name())
        .set(APPROVAL_HISTORY.STEP_SEQ, stepSeq)
        .set(APPROVAL_HISTORY.COMMENT, comment)
        .execute();
  }

  /** 문서 삭제 — 결재선·이력은 FK CASCADE 로 함께 지워진다. */
  @Transactional
  public void delete(long id) {
    dsl.deleteFrom(APPROVAL_DOCUMENT).where(APPROVAL_DOCUMENT.ID.eq(id)).execute();
  }

  /** 결재선 교체 — 단계를 전부 지우고 seq 0.. 로 다시 넣는다(참조는 state REFERENCE, 나머지 WAITING). */
  @Transactional
  public void replaceLine(long documentId, List<LineStepInput> line) {
    dsl.deleteFrom(APPROVAL_LINE_STEP)
        .where(APPROVAL_LINE_STEP.DOCUMENT_ID.eq(documentId))
        .execute();
    int seq = 0;
    for (LineStepInput s : line) {
      StepState state = s.kind() == StepKind.REFERENCE ? StepState.REFERENCE : StepState.WAITING;
      dsl.insertInto(APPROVAL_LINE_STEP)
          .set(APPROVAL_LINE_STEP.DOCUMENT_ID, documentId)
          .set(APPROVAL_LINE_STEP.SEQ, seq++)
          .set(APPROVAL_LINE_STEP.KIND, s.kind().name())
          .set(APPROVAL_LINE_STEP.USER_ID, s.userId())
          .set(APPROVAL_LINE_STEP.STATE, state.name())
          .execute();
    }
  }

  /**
   * 문서의 당사자(기안자 + 결재선 사람, 중복 없음) — 변경 신호의 수신자(WP-3633). 임시 저장은 결재선 사람이 아직 볼 수 없어 기안자만이다. 없는 문서면 빈
   * 목록.
   */
  @Transactional(readOnly = true)
  public List<Long> participantIds(long documentId) {
    var drafter =
        dsl.select(APPROVAL_DOCUMENT.DRAFTER_ID)
            .from(APPROVAL_DOCUMENT)
            .where(APPROVAL_DOCUMENT.ID.eq(documentId));
    var line =
        dsl.select(APPROVAL_LINE_STEP.USER_ID)
            .from(APPROVAL_LINE_STEP)
            .join(APPROVAL_DOCUMENT)
            .on(APPROVAL_DOCUMENT.ID.eq(APPROVAL_LINE_STEP.DOCUMENT_ID))
            .where(APPROVAL_LINE_STEP.DOCUMENT_ID.eq(documentId))
            .and(APPROVAL_DOCUMENT.STATUS.ne(DocumentStatus.DRAFT.name()));
    // union 이 중복을 지운다.
    return drafter.union(line).fetch(0, Long.class);
  }

  /** 결재선 단계(순서대로) — 담당자 이름과 함께. */
  @Transactional(readOnly = true)
  public List<LineStep> findLine(long documentId) {
    return dsl.select(APPROVAL_LINE_STEP.fields())
        .select(USER.NAME)
        .from(APPROVAL_LINE_STEP)
        .join(USER)
        .on(USER.ID.eq(APPROVAL_LINE_STEP.USER_ID))
        .where(APPROVAL_LINE_STEP.DOCUMENT_ID.eq(documentId))
        .orderBy(APPROVAL_LINE_STEP.SEQ)
        .fetch(
            r ->
                new LineStep(
                    r.get(APPROVAL_LINE_STEP.SEQ),
                    StepKind.valueOf(r.get(APPROVAL_LINE_STEP.KIND)),
                    r.get(APPROVAL_LINE_STEP.USER_ID),
                    r.get(USER.NAME),
                    StepState.valueOf(r.get(APPROVAL_LINE_STEP.STATE)),
                    r.get(APPROVAL_LINE_STEP.HELD),
                    r.get(APPROVAL_LINE_STEP.COMMENT),
                    instantOrNull(r.get(APPROVAL_LINE_STEP.ACTED_AT))));
  }

  /** 처리 이력(오래된 것부터) — 처리한 사람 이름과 함께(지워진 사람은 null). */
  @Transactional(readOnly = true)
  public List<HistoryEntry> findHistory(long documentId) {
    return dsl.select(APPROVAL_HISTORY.fields())
        .select(USER.NAME)
        .from(APPROVAL_HISTORY)
        .leftJoin(USER)
        .on(USER.ID.eq(APPROVAL_HISTORY.ACTOR_ID))
        .where(APPROVAL_HISTORY.DOCUMENT_ID.eq(documentId))
        .orderBy(APPROVAL_HISTORY.ID)
        .fetch(
            r ->
                new HistoryEntry(
                    HistoryAction.valueOf(r.get(APPROVAL_HISTORY.ACTION)),
                    r.get(APPROVAL_HISTORY.ACTOR_ID),
                    r.get(USER.NAME),
                    r.get(APPROVAL_HISTORY.STEP_SEQ),
                    r.get(APPROVAL_HISTORY.COMMENT),
                    r.get(APPROVAL_HISTORY.CREATED_AT).toInstant()));
  }

  /** 사용자 id → 이름. */
  @Transactional(readOnly = true)
  public Map<Long, String> userNames(Collection<Long> userIds) {
    Map<Long, String> out = new HashMap<>();
    if (!userIds.isEmpty()) {
      dsl.select(USER.ID, USER.NAME)
          .from(USER)
          .where(USER.ID.in(userIds))
          .forEach(r -> out.put(r.get(USER.ID), r.get(USER.NAME)));
    }
    return out;
  }

  /** 부서 이름 — 없으면 빈 값. */
  @Transactional(readOnly = true)
  public Optional<String> departmentName(long deptId) {
    return dsl.select(USER_GROUP.NAME)
        .from(USER_GROUP)
        .where(USER_GROUP.ID.eq(deptId))
        .fetchOptional(USER_GROUP.NAME);
  }

  private JSONB toJsonb(Object value) {
    return JSONB.valueOf(objectMapper.writeValueAsString(value));
  }

  private DocumentRow toRow(Record r) {
    JSONB snapshot = r.get(APPROVAL_DOCUMENT.FORM_SNAPSHOT);
    Map<String, Object> values =
        objectMapper.readValue(
            r.get(APPROVAL_DOCUMENT.FIELD_VALUES).data(), new TypeReference<>() {});
    return new DocumentRow(
        r.get(APPROVAL_DOCUMENT.ID),
        r.get(APPROVAL_DOCUMENT.FORM_ID),
        snapshot == null ? null : snapshot.data(),
        r.get(APPROVAL_DOCUMENT.TITLE),
        r.get(APPROVAL_DOCUMENT.BODY),
        values,
        r.get(APPROVAL_DOCUMENT.URGENT),
        DocumentStatus.valueOf(r.get(APPROVAL_DOCUMENT.STATUS)),
        r.get(APPROVAL_DOCUMENT.DOC_NUMBER),
        r.get(APPROVAL_DOCUMENT.DRAFTER_ID),
        r.get(APPROVAL_DOCUMENT.DRAFT_DEPT_ID),
        r.get(APPROVAL_DOCUMENT.CURRENT_SEQ),
        r.get(APPROVAL_DOCUMENT.SOURCE_DOCUMENT_ID),
        r.get(APPROVAL_DOCUMENT.VERSION),
        r.get(APPROVAL_DOCUMENT.SUBMITTED_AT),
        r.get(APPROVAL_DOCUMENT.COMPLETED_AT),
        r.get(APPROVAL_DOCUMENT.UPDATED_AT));
  }
}
