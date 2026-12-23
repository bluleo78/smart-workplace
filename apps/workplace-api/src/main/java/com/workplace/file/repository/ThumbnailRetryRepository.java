package com.workplace.file.repository;

import static com.workplace.jooq.Tables.FILE;

import java.time.OffsetDateTime;
import java.util.List;
import java.util.Optional;
import lombok.RequiredArgsConstructor;
import org.jooq.Condition;
import org.jooq.DSLContext;
import org.jooq.impl.DSL;
import org.springframework.stereotype.Repository;

/**
 * 썸네일 재생성 표시(file.thumbnail_retry_at·thumbnail_attempts, WP-3262) 접근. 모두 RLS 컨텍스트(테넌트 트랜잭션) 안에서
 * 부른다. 시각은 DB now() 가 아니라 호출부가 넘긴 앱 시계를 쓴다 — 업로드 때의 표시도 앱 시계라 서로 어긋나지 않게.
 */
@Repository
@RequiredArgsConstructor
public class ThumbnailRetryRepository {
  private final DSLContext dsl;

  /** 다시 만들 때가 된 파일 id 를 표시 시각이 이른 순으로 최대 limit 건. */
  public List<Long> findDue(OffsetDateTime now, int maxAttempts, int limit) {
    return dsl.select(FILE.ID)
        .from(FILE)
        .where(due(now, maxAttempts))
        .orderBy(FILE.THUMBNAIL_RETRY_AT)
        .limit(limit)
        .fetch(FILE.ID);
  }

  /**
   * 파일 하나를 집는다 — 횟수를 올리고 다음 시각을 뒤로 민다. 디코드 전에 커밋해 두면 디코드가 프로세스를 죽여도 횟수가 남는다. 마지막 시도면 다음 시각을 비워, 끝맺기
   * 없이 죽어도 다시 집히지 않을 표시가 남지 않게 한다.
   *
   * @return 그사이 대상이 아니게 됐으면(삭제·만료·다른 쪽이 먼저 집음) 빈 값
   */
  public Optional<Claim> claim(
      long fileId, OffsetDateTime now, int maxAttempts, OffsetDateTime nextRetryAt) {
    return dsl.update(FILE)
        .set(FILE.THUMBNAIL_ATTEMPTS, FILE.THUMBNAIL_ATTEMPTS.plus(1))
        .set(
            FILE.THUMBNAIL_RETRY_AT,
            DSL.when(FILE.THUMBNAIL_ATTEMPTS.plus(1).lt(maxAttempts), nextRetryAt))
        .where(FILE.ID.eq(fileId))
        .and(due(now, maxAttempts))
        .returningResult(FILE.STORAGE_PATH, FILE.THUMBNAIL_ATTEMPTS)
        .fetchOptional(r -> new Claim(r.value1(), r.value2()));
  }

  /**
   * 만든 썸네일을 묶고 표시를 지운다.
   *
   * @return 바뀐 행 수 — 0 이면 행이 없어졌거나 이미 썸네일이 있어, 호출부가 새 파일을 지워야 한다
   */
  public int complete(long fileId, String thumbnailPath) {
    return dsl.update(FILE)
        .set(FILE.THUMBNAIL_PATH, thumbnailPath)
        .setNull(FILE.THUMBNAIL_RETRY_AT)
        .where(unfinished(fileId))
        .execute();
  }

  /**
   * 더 만들지 않는다 — 표시를 지우고 횟수를 상한으로 적는다. 파일 복사가 횟수를 물려받으므로(WP-3277), 상한으로 적어 두어야 만들 수 없는 이미지의 복사본을 다시
   * 디코드하지 않는다.
   */
  public void giveUp(long fileId, int maxAttempts) {
    dsl.update(FILE)
        .set(FILE.THUMBNAIL_ATTEMPTS, maxAttempts)
        .setNull(FILE.THUMBNAIL_RETRY_AT)
        .where(unfinished(fileId))
        .execute();
  }

  /** 시도하지 못했다(예산 부족) — 집을 때 올린 횟수를 돌려주고 다음 시각을 다시 잡는다. */
  public void release(long fileId, OffsetDateTime nextRetryAt) {
    dsl.update(FILE)
        .set(FILE.THUMBNAIL_ATTEMPTS, FILE.THUMBNAIL_ATTEMPTS.minus(1))
        .set(FILE.THUMBNAIL_RETRY_AT, nextRetryAt)
        .where(unfinished(fileId))
        .execute();
  }

  /** 수집과 집기가 같이 쓰는 대상 조건 — 때가 됐고, 썸네일이 없고, 횟수가 남았고, 만료되지 않았다. */
  private static Condition due(OffsetDateTime now, int maxAttempts) {
    return FILE.THUMBNAIL_RETRY_AT
        .le(now)
        .and(FILE.THUMBNAIL_PATH.isNull())
        .and(FILE.THUMBNAIL_ATTEMPTS.lt(maxAttempts))
        .and(FILE.EXPIRES_AT.isNull().or(FILE.EXPIRES_AT.gt(now)));
  }

  /** 끝맺기 UPDATE 의 조건 — 그사이 썸네일이 채워진 행은 건드리지 않는다. */
  private static Condition unfinished(long fileId) {
    return FILE.ID.eq(fileId).and(FILE.THUMBNAIL_PATH.isNull());
  }

  /**
   * 집은 파일.
   *
   * @param storagePath 원본의 저장 경로
   * @param attempts 이번 것을 포함한 시도 횟수
   */
  public record Claim(String storagePath, int attempts) {}
}
