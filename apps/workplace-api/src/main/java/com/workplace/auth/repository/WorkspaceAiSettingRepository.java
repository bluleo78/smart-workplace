package com.workplace.auth.repository;

import static com.workplace.jooq.Tables.WORKSPACE_AI_SETTING;

import java.time.OffsetDateTime;
import java.util.Optional;
import lombok.RequiredArgsConstructor;
import org.jooq.DSLContext;
import org.jooq.impl.DSL;
import org.springframework.stereotype.Repository;

/**
 * 워크스페이스 AI 설정(테넌트당 1행, WP-3175) 저장/조회. RLS 가 현재 테넌트 행만 보이게 하므로 WHERE 없이 자기 테넌트 1행만 다룬다. 공용
 * 비서(workspace_assistant)와 별도 표라 비서를 해제해도 값이 남는다.
 */
@Repository
@RequiredArgsConstructor
public class WorkspaceAiSettingRepository {

  private final DSLContext dsl;

  /** 웹 검색 허용 값 — 행이 없으면 empty(호출자가 허용으로 본다). */
  public Optional<Boolean> findWebSearchAllowed() {
    return dsl.select(WORKSPACE_AI_SETTING.WEB_SEARCH_ALLOWED)
        .from(WORKSPACE_AI_SETTING)
        .fetchOptional(WORKSPACE_AI_SETTING.WEB_SEARCH_ALLOWED);
  }

  /** 테넌트당 1행 upsert — tenant_id 는 컬럼 GUC 기본값으로 채워지고 충돌 대상이다. */
  public void upsertWebSearchAllowed(boolean allowed, long updatedBy) {
    dsl.insertInto(WORKSPACE_AI_SETTING)
        .set(WORKSPACE_AI_SETTING.WEB_SEARCH_ALLOWED, allowed)
        .set(WORKSPACE_AI_SETTING.UPDATED_BY, updatedBy)
        .onConflict(WORKSPACE_AI_SETTING.TENANT_ID)
        .doUpdate()
        .set(
            WORKSPACE_AI_SETTING.WEB_SEARCH_ALLOWED,
            DSL.excluded(WORKSPACE_AI_SETTING.WEB_SEARCH_ALLOWED))
        .set(WORKSPACE_AI_SETTING.UPDATED_BY, DSL.excluded(WORKSPACE_AI_SETTING.UPDATED_BY))
        .set(WORKSPACE_AI_SETTING.UPDATED_AT, OffsetDateTime.now())
        .execute();
  }
}
