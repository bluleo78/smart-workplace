package com.workplace.approval.repository;

import static com.workplace.jooq.Tables.APPROVAL_FORM;
import static com.workplace.jooq.Tables.USER;

import com.workplace.approval.domain.ApprovalFormValidator;
import com.workplace.approval.dto.ApprovalForm;
import com.workplace.approval.dto.DefaultLine;
import com.workplace.approval.dto.FormField;
import com.workplace.global.org.Departments;
import com.workplace.global.tenant.TenantContext;
import java.time.OffsetDateTime;
import java.util.Collection;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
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
 * 결재 양식 표(approval_form) 접근(WP-3189). 표에 tenant_id·RLS 가 있어 요청 스레드의 테넌트 GUC 가 행을 걸러 준다 — 쿼리에 tenant
 * 조건을 쓰지 않고 INSERT 의 tenant_id 는 GUC 기본값에 맡긴다. 칸·기본 결재선은 JSONB 로 읽고 쓴다.
 */
@Repository
@RequiredArgsConstructor
public class ApprovalFormRepository {

  private final DSLContext dsl;
  private final ObjectMapper objectMapper;

  /** 양식 전부(관리자 목록) — sort_order, id 순. enabledOnly 면 사용 중인 것만(구성원 목록). */
  @Transactional(readOnly = true)
  public List<ApprovalForm> findAll(boolean enabledOnly) {
    Condition cond = enabledOnly ? APPROVAL_FORM.ENABLED.isTrue() : DSL.noCondition();
    return dsl.selectFrom(APPROVAL_FORM)
        .where(cond)
        .orderBy(APPROVAL_FORM.SORT_ORDER, APPROVAL_FORM.ID)
        .fetch(this::toDto);
  }

  /** 한 건 — 없거나 다른 워크스페이스 행이면(RLS) 빈 값. */
  @Transactional(readOnly = true)
  public Optional<ApprovalForm> findById(long id) {
    return dsl.selectFrom(APPROVAL_FORM).where(APPROVAL_FORM.ID.eq(id)).fetchOptional(this::toDto);
  }

  /**
   * 새 양식 추가 — sortOrder 가 null 이면 현재 최대값 + 1(맨 뒤)이되 상한 {@link ApprovalFormValidator#MAX_SORT_ORDER}
   * 를 넘지 않게 자른다(입력 검증의 범위와 같게). 만들어진 행을 돌려준다.
   */
  @Transactional
  public ApprovalForm insert(
      long actorId,
      String name,
      String description,
      String bodyTemplate,
      List<FormField> fields,
      DefaultLine line,
      boolean enabled,
      Integer sortOrder) {
    var order =
        sortOrder != null
            ? DSL.val(sortOrder)
            : DSL.field(
                DSL.select(
                        DSL.least(
                            DSL.coalesce(DSL.max(APPROVAL_FORM.SORT_ORDER), 0).plus(1),
                            DSL.val(ApprovalFormValidator.MAX_SORT_ORDER)))
                    .from(APPROVAL_FORM));
    return dsl.insertInto(APPROVAL_FORM)
        .set(APPROVAL_FORM.NAME, name)
        .set(APPROVAL_FORM.DESCRIPTION, description)
        .set(APPROVAL_FORM.BODY_TEMPLATE, bodyTemplate)
        .set(APPROVAL_FORM.FIELDS, toJsonb(fields))
        .set(APPROVAL_FORM.DEFAULT_LINE, toJsonb(line))
        .set(APPROVAL_FORM.ENABLED, enabled)
        .set(APPROVAL_FORM.SORT_ORDER, order)
        .set(APPROVAL_FORM.CREATED_BY, actorId)
        .set(APPROVAL_FORM.UPDATED_BY, actorId)
        .returning()
        .fetchOne(this::toDto);
  }

  /**
   * 낙관적 잠금 수정 — version 이 같을 때만 고치고 version 을 1 올린다. 고친 행이 없으면 빈 값(원인 구분 — 없음/낡은 version — 은 호출부가
   * 한다).
   */
  @Transactional
  public Optional<ApprovalForm> update(
      long actorId,
      long id,
      int version,
      String name,
      String description,
      String bodyTemplate,
      List<FormField> fields,
      DefaultLine line,
      boolean enabled,
      int sortOrder) {
    return dsl.update(APPROVAL_FORM)
        .set(APPROVAL_FORM.NAME, name)
        .set(APPROVAL_FORM.DESCRIPTION, description)
        .set(APPROVAL_FORM.BODY_TEMPLATE, bodyTemplate)
        .set(APPROVAL_FORM.FIELDS, toJsonb(fields))
        .set(APPROVAL_FORM.DEFAULT_LINE, toJsonb(line))
        .set(APPROVAL_FORM.ENABLED, enabled)
        .set(APPROVAL_FORM.SORT_ORDER, sortOrder)
        .set(APPROVAL_FORM.VERSION, APPROVAL_FORM.VERSION.plus(1))
        .set(APPROVAL_FORM.UPDATED_BY, actorId)
        .set(APPROVAL_FORM.UPDATED_AT, DSL.currentOffsetDateTime())
        .where(APPROVAL_FORM.ID.eq(id).and(APPROVAL_FORM.VERSION.eq(version)))
        .returning()
        .fetchOptional()
        .map(this::toDto);
  }

  /** 주어진 id 중 결재선에 넣을 수 있는 사용자 — 기준은 {@link #findAssignableUserNames}. */
  @Transactional(readOnly = true)
  public Set<Long> findAssignableUserIds(Collection<Long> userIds) {
    return findAssignableUserNames(userIds).keySet();
  }

  /**
   * 주어진 id 중 현재 워크스페이스의 활성 사람(kind HUMAN, 활성, 멤버십 ACTIVE)인 것만 id → 이름으로 돌려준다 — 기본 결재선에 넣을 수 있는 사용자
   * 판별. 결재 모듈은 user 패키지에 의존하지 않으므로 jOOQ 로 직접 읽는다.
   */
  @Transactional(readOnly = true)
  public Map<Long, String> findAssignableUserNames(Collection<Long> userIds) {
    if (userIds.isEmpty()) {
      return Map.of();
    }
    return dsl.select(USER.ID, USER.NAME)
        .from(USER)
        .where(USER.ID.in(userIds))
        .and(Departments.activeHumanMember(USER.ID, DSL.val(TenantContext.require())))
        .fetchMap(USER.ID, USER.NAME);
  }

  /** 값 → JSONB 문자열 직렬화. */
  private JSONB toJsonb(Object value) {
    return JSONB.valueOf(objectMapper.writeValueAsString(value));
  }

  /** 조회 행 → DTO — JSONB 칸·결재선은 레코드로 되살린다. */
  private ApprovalForm toDto(Record r) {
    // 시드·옛 행의 빠진 help/options 는 FormField 생성자가 기본값으로 채운다.
    List<FormField> fields =
        objectMapper.readValue(r.get(APPROVAL_FORM.FIELDS).data(), new TypeReference<>() {});
    DefaultLine line =
        objectMapper.readValue(r.get(APPROVAL_FORM.DEFAULT_LINE).data(), DefaultLine.class);
    OffsetDateTime updated = r.get(APPROVAL_FORM.UPDATED_AT);
    return new ApprovalForm(
        r.get(APPROVAL_FORM.ID),
        r.get(APPROVAL_FORM.BUILT_IN_CODE),
        r.get(APPROVAL_FORM.NAME),
        r.get(APPROVAL_FORM.DESCRIPTION) == null ? "" : r.get(APPROVAL_FORM.DESCRIPTION),
        r.get(APPROVAL_FORM.BODY_TEMPLATE),
        fields,
        line,
        r.get(APPROVAL_FORM.ENABLED),
        r.get(APPROVAL_FORM.SORT_ORDER),
        r.get(APPROVAL_FORM.VERSION),
        updated.toInstant());
  }
}
