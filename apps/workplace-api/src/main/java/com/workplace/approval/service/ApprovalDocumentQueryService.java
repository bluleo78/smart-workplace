package com.workplace.approval.service;

import static com.workplace.approval.repository.ApprovalDocumentRepository.instantOrNull;
import static com.workplace.jooq.Tables.APPROVAL_DOCUMENT;
import static com.workplace.jooq.Tables.APPROVAL_FORM;
import static com.workplace.jooq.Tables.APPROVAL_LINE_STEP;
import static com.workplace.jooq.Tables.USER;

import com.workplace.approval.domain.ApprovalBox;
import com.workplace.approval.domain.DocumentStatus;
import com.workplace.approval.domain.StepKind;
import com.workplace.approval.domain.StepState;
import com.workplace.approval.dto.ApprovalDocumentPage;
import com.workplace.approval.dto.ApprovalDocumentSummary;
import com.workplace.approval.repository.ApprovalDocumentRepository;
import com.workplace.jooq.tables.ApprovalLineStep;
import java.util.Arrays;
import java.util.List;
import lombok.RequiredArgsConstructor;
import org.jooq.Condition;
import org.jooq.DSLContext;
import org.jooq.Field;
import org.jooq.impl.DSL;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * 결재 목록함 조회(WP-3190) — box 마다 조건 하나를 `visibleTo` 열람 조건에 겹쳐 한 쪽씩 낸다. 열람 규칙은 저장소 한 곳이라 목록과 단건이 갈라지지
 * 않는다.
 */
@Service
@RequiredArgsConstructor
public class ApprovalDocumentQueryService {

  /** 쪽 크기 기본값·상한 — 상한을 넘으면 상한으로 줄인다. */
  static final int DEFAULT_SIZE = 20;

  static final int MAX_SIZE = 100;

  private final DSLContext dsl;
  private final ApprovalDocumentRepository repository;

  /** 내 함(box)의 문서 목록 — 최근(수정 시각) 먼저. page 는 0부터, size 는 기본 20·최대 100. */
  @Transactional(readOnly = true)
  public ApprovalDocumentPage list(long userId, ApprovalBox box, Integer page, Integer size) {
    int p = page == null || page < 0 ? 0 : page;
    int s = size == null || size < 1 ? DEFAULT_SIZE : Math.min(size, MAX_SIZE);
    Condition where = repository.visibleTo(userId).and(boxCondition(box, userId));

    long total = dsl.fetchCount(DSL.selectOne().from(APPROVAL_DOCUMENT).where(where));

    ApprovalLineStep st = APPROVAL_LINE_STEP.as("cnt_st");
    // 진행 n/m — 참조를 뺀 결재·합의 단계 중 승인·동의가 끝난 수 / 전체 수.
    Field<Integer> done =
        DSL.field(
            DSL.select(DSL.count())
                .from(st)
                .where(st.DOCUMENT_ID.eq(APPROVAL_DOCUMENT.ID))
                .and(st.STATE.in(StepState.APPROVED.name(), StepState.AGREED.name())));
    Field<Integer> totalSteps =
        DSL.field(
            DSL.select(DSL.count())
                .from(st)
                .where(st.DOCUMENT_ID.eq(APPROVAL_DOCUMENT.ID))
                .and(st.STATE.ne(StepState.REFERENCE.name())));
    // 상신 뒤에는 상신 때 복사한 양식 이름, 임시 저장은 지금 양식 이름.
    Field<String> formName =
        DSL.coalesce(
            DSL.field("{0}->>'name'", String.class, APPROVAL_DOCUMENT.FORM_SNAPSHOT),
            APPROVAL_FORM.NAME);

    // 내 차례 종류 — 내가 CURRENT 인 단계의 종류. 한 문서에서 CURRENT 는 한 단계뿐이라 한 건으로 제한해도 같다.
    ApprovalLineStep turn = APPROVAL_LINE_STEP.as("turn_st");
    Field<String> myTurnKind =
        DSL.field(
            DSL.select(turn.KIND)
                .from(turn)
                .where(turn.DOCUMENT_ID.eq(APPROVAL_DOCUMENT.ID))
                .and(turn.USER_ID.eq(userId))
                .and(turn.STATE.eq(StepState.CURRENT.name()))
                .limit(1));

    List<ApprovalDocumentSummary> items =
        dsl.select(
                APPROVAL_DOCUMENT.ID,
                APPROVAL_DOCUMENT.DOC_NUMBER,
                formName,
                APPROVAL_DOCUMENT.TITLE,
                APPROVAL_DOCUMENT.DRAFTER_ID,
                USER.NAME,
                APPROVAL_DOCUMENT.STATUS,
                done,
                totalSteps,
                APPROVAL_DOCUMENT.URGENT,
                APPROVAL_DOCUMENT.SUBMITTED_AT,
                APPROVAL_DOCUMENT.UPDATED_AT,
                APPROVAL_DOCUMENT.VERSION,
                myTurnKind)
            .from(APPROVAL_DOCUMENT)
            .join(APPROVAL_FORM)
            .on(APPROVAL_FORM.ID.eq(APPROVAL_DOCUMENT.FORM_ID))
            .join(USER)
            .on(USER.ID.eq(APPROVAL_DOCUMENT.DRAFTER_ID))
            .where(where)
            .orderBy(APPROVAL_DOCUMENT.UPDATED_AT.desc(), APPROVAL_DOCUMENT.ID.desc())
            .limit(s)
            .offset((long) p * s)
            .fetch(
                r ->
                    new ApprovalDocumentSummary(
                        r.get(APPROVAL_DOCUMENT.ID),
                        r.get(APPROVAL_DOCUMENT.DOC_NUMBER),
                        r.get(formName),
                        r.get(APPROVAL_DOCUMENT.TITLE),
                        r.get(APPROVAL_DOCUMENT.DRAFTER_ID),
                        r.get(USER.NAME),
                        DocumentStatus.valueOf(r.get(APPROVAL_DOCUMENT.STATUS)),
                        r.get(done),
                        r.get(totalSteps),
                        r.get(APPROVAL_DOCUMENT.URGENT),
                        instantOrNull(r.get(APPROVAL_DOCUMENT.SUBMITTED_AT)),
                        instantOrNull(r.get(APPROVAL_DOCUMENT.UPDATED_AT)),
                        r.get(APPROVAL_DOCUMENT.VERSION),
                        r.get(myTurnKind) == null ? null : StepKind.valueOf(r.get(myTurnKind))));
    return new ApprovalDocumentPage(items, total, p, s);
  }

  /** 함마다의 조건 — 받은 쪽은 내 결재선 단계의 상태로, 내 기안 쪽은 기안자·상태로 가른다. */
  private Condition boxCondition(ApprovalBox box, long userId) {
    Condition inProgress = APPROVAL_DOCUMENT.STATUS.eq(DocumentStatus.IN_PROGRESS.name());
    return switch (box) {
      case PENDING -> inProgress.and(myStep(userId, StepState.CURRENT));
      case UPCOMING -> inProgress.and(myStep(userId, StepState.WAITING));
      // 참조는 상신된 뒤에만 — 임시 저장 결재선에 기안자 본인을 참조로 넣으면(본인 금지는 상신 검증) 자기 DRAFT 가 참조함에 섞인다.
      case REFERENCE ->
          APPROVAL_DOCUMENT
              .STATUS
              .ne(DocumentStatus.DRAFT.name())
              .and(myStep(userId, StepState.REFERENCE));
      case DONE ->
          myStep(
              userId,
              StepState.APPROVED,
              StepState.AGREED,
              StepState.REJECTED,
              StepState.DISAGREED);
      case MY_IN_PROGRESS -> mine(userId, DocumentStatus.IN_PROGRESS);
      case MY_APPROVED -> mine(userId, DocumentStatus.APPROVED);
      case MY_REJECTED -> mine(userId, DocumentStatus.REJECTED);
      case MY_WITHDRAWN -> mine(userId, DocumentStatus.WITHDRAWN);
      case MY_DRAFTS -> mine(userId, DocumentStatus.DRAFT);
      // 부서 문서함 — visibleTo 의 부서 줄과 같은 조건(완료 + 내 직접 부서).
      case DEPARTMENT -> repository.inMyDepartment(userId);
    };
  }

  private static Condition mine(long userId, DocumentStatus status) {
    return APPROVAL_DOCUMENT.DRAFTER_ID.eq(userId).and(APPROVAL_DOCUMENT.STATUS.eq(status.name()));
  }

  /** 내 단계가 주어진 상태 중 하나인 문서. */
  private static Condition myStep(long userId, StepState... states) {
    ApprovalLineStep st = APPROVAL_LINE_STEP.as("box_st");
    return DSL.exists(
        DSL.selectOne()
            .from(st)
            .where(st.DOCUMENT_ID.eq(APPROVAL_DOCUMENT.ID))
            .and(st.USER_ID.eq(userId))
            .and(st.STATE.in(Arrays.stream(states).map(Enum::name).toList())));
  }
}
