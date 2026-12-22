package com.workplace.wiki.recording.repository;

import static com.workplace.jooq.Tables.TENANT;

import com.workplace.wiki.recording.dto.RecordingPolicy;
import lombok.RequiredArgsConstructor;
import org.jooq.DSLContext;
import org.springframework.stereotype.Repository;

/** 워크스페이스 녹음 설정(tenant 의 열) 접근. tenant 는 RLS 비대상이므로 항상 id 를 명시한다. */
@Repository
@RequiredArgsConstructor
public class RecordingPolicyRepository {

  private final DSLContext dsl;

  /** 테넌트의 녹음 설정. 테넌트가 없으면 예외. */
  public RecordingPolicy find(long tenantId) {
    return dsl.select(TENANT.WIKI_RECORDING_ENABLED, TENANT.WIKI_RECORDING_RETENTION_DAYS)
        .from(TENANT)
        .where(TENANT.ID.eq(tenantId))
        .fetchSingle(r -> new RecordingPolicy(r.value1(), r.value2()));
  }

  /** 녹음 설정을 통째로 바꾼다(retentionDays null = 계속 보관). */
  public void save(long tenantId, RecordingPolicy policy) {
    dsl.update(TENANT)
        .set(TENANT.WIKI_RECORDING_ENABLED, policy.enabled())
        .set(TENANT.WIKI_RECORDING_RETENTION_DAYS, policy.retentionDays())
        .where(TENANT.ID.eq(tenantId))
        .execute();
  }
}
