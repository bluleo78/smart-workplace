package com.workplace.approval.repository;

import static com.workplace.jooq.Tables.APPROVAL_DOC_SEQUENCE;
import static com.workplace.jooq.Tables.APPROVAL_SETTING;
import static com.workplace.jooq.Tables.TENANT;

import com.workplace.global.tenant.TenantContext;
import java.util.Optional;
import lombok.RequiredArgsConstructor;
import org.jooq.DSLContext;
import org.jooq.impl.DSL;
import org.springframework.stereotype.Repository;
import org.springframework.transaction.annotation.Transactional;

/**
 * 결재 회사 설정(approval_setting)·연도별 문서 순번(approval_doc_sequence) 접근(WP-3190). 두 표 모두 tenant_id·RLS 가
 * 있어 요청 스레드의 테넌트 GUC 가 행을 걸러 주므로 쿼리에 tenant 조건을 쓰지 않고, INSERT 의 tenant_id 는 GUC 기본값에 맡긴다.
 */
@Repository
@RequiredArgsConstructor
public class ApprovalSettingRepository {

  private final DSLContext dsl;

  /** 관리자가 정한 접두 — 설정 행이 없거나 접두가 NULL 이면 빈 값. */
  @Transactional(readOnly = true)
  public Optional<String> findDocPrefix() {
    return dsl.select(APPROVAL_SETTING.DOC_PREFIX)
        .from(APPROVAL_SETTING)
        .fetchOptional(APPROVAL_SETTING.DOC_PREFIX);
  }

  /** 이 회사의 slug — 기본 접두의 재료. slug 가 없으면 빈 값. */
  @Transactional(readOnly = true)
  public Optional<String> findTenantSlug() {
    return dsl.select(TENANT.SLUG)
        .from(TENANT)
        .where(TENANT.ID.eq(TenantContext.require()))
        .fetchOptional(TENANT.SLUG);
  }

  /** 접두를 저장한다(없으면 행을 만들고 있으면 덮어쓴다). prefix 가 null 이면 설정을 지우는 것과 같다. */
  @Transactional
  public void upsertDocPrefix(long actorId, String prefix) {
    dsl.insertInto(APPROVAL_SETTING)
        .set(APPROVAL_SETTING.DOC_PREFIX, prefix)
        .set(APPROVAL_SETTING.UPDATED_BY, actorId)
        .onConflict(APPROVAL_SETTING.TENANT_ID)
        .doUpdate()
        .set(APPROVAL_SETTING.DOC_PREFIX, prefix)
        .set(APPROVAL_SETTING.UPDATED_BY, actorId)
        .set(APPROVAL_SETTING.UPDATED_AT, DSL.currentOffsetDateTime())
        .execute();
  }

  /**
   * 그 해의 다음 순번을 내준다 — 한 문장의 upsert 라 동시 상신도 같은 번호를 받지 않는다. 첫 행은 1 을 넣고 1 을 돌려주며, 이후는 next_number 를
   * 1 올린 값을 돌려준다(= 이번에 내준 순번).
   */
  @Transactional
  public int allocate(int year) {
    return dsl.insertInto(APPROVAL_DOC_SEQUENCE)
        .set(APPROVAL_DOC_SEQUENCE.YEAR, year)
        .set(APPROVAL_DOC_SEQUENCE.NEXT_NUMBER, 1)
        .onConflict(APPROVAL_DOC_SEQUENCE.TENANT_ID, APPROVAL_DOC_SEQUENCE.YEAR)
        .doUpdate()
        .set(APPROVAL_DOC_SEQUENCE.NEXT_NUMBER, APPROVAL_DOC_SEQUENCE.NEXT_NUMBER.plus(1))
        .returning(APPROVAL_DOC_SEQUENCE.NEXT_NUMBER)
        .fetchOne(APPROVAL_DOC_SEQUENCE.NEXT_NUMBER);
  }
}
