package com.workplace.devlink.repository;

import static com.workplace.jooq.Tables.ISSUE;
import static com.workplace.jooq.Tables.ISSUE_DEV_LINK;
import static com.workplace.jooq.Tables.PROJECT;
import static com.workplace.jooq.Tables.PROJECT_DEV_SYNC;

import com.workplace.global.util.Texts;
import java.time.Instant;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.util.Collection;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import lombok.RequiredArgsConstructor;
import org.jooq.DSLContext;
import org.jooq.Field;
import org.jooq.impl.DSL;
import org.springframework.stereotype.Repository;

/**
 * 이슈 개발 연결(issue_dev_link)·프로젝트 동기화 상태(project_dev_sync) 리포지토리(WP-2340).
 *
 * <p>테넌트 격리는 RLS + tenant_id GUC DEFAULT 로 보장된다(앱은 tenant_id 를 넣지 않는다). 동기화가 쓰는 프로젝트 키·저장소 주소 조회도
 * 여기에 둔다 — 기존 프로젝트 리포지토리를 바꾸지 않고, 조회 대상 판정에 필요한 칸만 읽는다.
 */
@Repository
@RequiredArgsConstructor
public class DevLinkRepository {

  /** 종류 — DB CHECK 와 같다. */
  public static final String BRANCH = "BRANCH";

  public static final String COMMIT = "COMMIT";
  public static final String MR = "MR";

  /** 동기화가 읽는 프로젝트 한 개 — 저장소 주소가 없으면 repositoryUrl 이 null. */
  public record ProjectRef(long id, String key, String repositoryUrl) {}

  /** 조회 대상 후보 — 저장소 주소가 있는 프로젝트와 동기화 켬 여부(행이 없으면 켬). */
  public record Candidate(long id, String repositoryUrl, boolean enabled) {}

  /**
   * 프로젝트 동기화 상태 한 행 — syncedRepositoryUrl 은 마지막 성공 때 읽은 저장소 주소(모르면 null). autoStatus 는 MR 상태로 이슈
   * 상태를 자동 변경할지(WP-2343, 기본 끔).
   */
  public record SyncState(
      boolean enabled,
      Instant lastSyncedAt,
      Instant lastAttemptAt,
      String lastError,
      String syncedRepositoryUrl,
      boolean autoStatus) {}

  /**
   * 이슈에 연결할 브랜치·커밋·MR 한 건.
   *
   * @param externalId 브랜치 이름·커밋 sha·MR iid 문자열
   * @param state MR 만 OPENED | MERGED | CLOSED, 그 밖은 null
   * @param pipelineStatus MR 파이프라인 상태 — null 이면 이미 저장된 값을 그대로 둔다(단건 조회를 못 한 MR)
   * @param occurredAt 커밋 일시·MR 갱신 일시·브랜치 마지막 커밋 일시
   */
  public record Link(
      long issueId,
      String kind,
      String externalId,
      String title,
      String author,
      String url,
      String state,
      String sourceBranch,
      String targetBranch,
      String pipelineStatus,
      Instant occurredAt) {}

  /** 이슈 개발 정보 응답용 연결 한 건(조회 전용) — 정렬은 {@link #findLinks} 가 정한다. */
  public record LinkRow(
      String kind,
      String externalId,
      String title,
      String author,
      String url,
      String state,
      String sourceBranch,
      String targetBranch,
      String pipelineStatus,
      Instant occurredAt) {}

  /** 프로젝트 반영 잠금의 네임스페이스(pg_advisory_xact_lock 첫 인자) — 다른 기능의 잠금 종류와 겹치지 않는 값. */
  private static final int LOCK_CLASS = 2340;

  /** 값 길이 상한 — external_id·author·source_branch·target_branch 는 VARCHAR(255). */
  static final int VARCHAR_MAX = 255;

  private final DSLContext dsl;

  /** 활성(삭제되지 않은) 프로젝트의 키·저장소 주소 — 없으면 empty. */
  public Optional<ProjectRef> findProject(long projectId) {
    return dsl.select(PROJECT.ID, PROJECT.KEY, PROJECT.REPOSITORY_URL)
        .from(PROJECT)
        .where(PROJECT.ID.eq(projectId))
        .and(PROJECT.DELETED_AT.isNull())
        .fetchOptional(r -> new ProjectRef(r.value1(), r.value2(), r.value3()));
  }

  /** 저장소 주소가 있는 활성 프로젝트들(id 오름차순)과 동기화 켬 여부 — 조회 대상 판정의 후보. */
  public List<Candidate> findCandidates() {
    return dsl.select(PROJECT.ID, PROJECT.REPOSITORY_URL, PROJECT_DEV_SYNC.ENABLED)
        .from(PROJECT)
        .leftJoin(PROJECT_DEV_SYNC)
        .on(PROJECT_DEV_SYNC.PROJECT_ID.eq(PROJECT.ID))
        .where(PROJECT.DELETED_AT.isNull())
        .and(PROJECT.REPOSITORY_URL.isNotNull())
        .and(DSL.trim(PROJECT.REPOSITORY_URL).ne(""))
        .orderBy(PROJECT.ID)
        .fetch(r -> new Candidate(r.value1(), r.value2(), !Boolean.FALSE.equals(r.value3())));
  }

  /** 프로젝트 이슈 번호 → 이슈 id(삭제되지 않은 이슈만, 없는 번호는 빠진다). */
  public Map<Integer, Long> issueIdsByNumber(long projectId, Set<Integer> numbers) {
    Map<Integer, Long> out = new HashMap<>();
    if (numbers.isEmpty()) return out;
    dsl.select(ISSUE.NUMBER, ISSUE.ID)
        .from(ISSUE)
        .where(ISSUE.PROJECT_ID.eq(projectId))
        .and(ISSUE.NUMBER.in(numbers))
        .and(ISSUE.DELETED_AT.isNull())
        .forEach(r -> out.put(r.value1(), r.value2()));
    return out;
  }

  /**
   * 연결 한 건을 넣거나(UNIQUE issue_id·kind·external_id) 이미 있으면 내용을 고치고 updated_at 을 지금으로 한다. 파이프라인 상태가
   * null 이면 저장된 값을 그대로 둔다 — MR 단건 조회 상한(50건)을 넘어 목록만 받은 MR 이 이전 상태를 지우지 않게.
   */
  public void upsertLink(long projectId, Link link) {
    OffsetDateTime occurred = toOffset(link.occurredAt());
    // 브랜치 이름·작성자 등은 GitLab 이 255자보다 길게 줄 수 있다 — 그대로 넣으면 반영 트랜잭션 전체가 실패해 그 프로젝트가 영영 동기화되지 않으므로
    // (문자 수 기준으로) 잘라 넣는다. external_id 가 잘려도 같은 값은 항상 같게 잘려 멱등성은 유지된다.
    String externalId = clip(link.externalId());
    String author = clip(link.author());
    String sourceBranch = clip(link.sourceBranch());
    String targetBranch = clip(link.targetBranch());
    dsl.insertInto(ISSUE_DEV_LINK)
        .set(ISSUE_DEV_LINK.PROJECT_ID, projectId)
        .set(ISSUE_DEV_LINK.ISSUE_ID, link.issueId())
        .set(ISSUE_DEV_LINK.KIND, link.kind())
        .set(ISSUE_DEV_LINK.EXTERNAL_ID, externalId)
        .set(ISSUE_DEV_LINK.TITLE, link.title())
        .set(ISSUE_DEV_LINK.AUTHOR, author)
        .set(ISSUE_DEV_LINK.URL, link.url())
        .set(ISSUE_DEV_LINK.STATE, link.state())
        .set(ISSUE_DEV_LINK.SOURCE_BRANCH, sourceBranch)
        .set(ISSUE_DEV_LINK.TARGET_BRANCH, targetBranch)
        .set(ISSUE_DEV_LINK.PIPELINE_STATUS, link.pipelineStatus())
        .set(ISSUE_DEV_LINK.OCCURRED_AT, occurred)
        .onConflict(ISSUE_DEV_LINK.ISSUE_ID, ISSUE_DEV_LINK.KIND, ISSUE_DEV_LINK.EXTERNAL_ID)
        .doUpdate()
        .set(ISSUE_DEV_LINK.PROJECT_ID, projectId)
        .set(ISSUE_DEV_LINK.TITLE, link.title())
        .set(ISSUE_DEV_LINK.AUTHOR, author)
        .set(ISSUE_DEV_LINK.URL, link.url())
        .set(ISSUE_DEV_LINK.STATE, link.state())
        .set(ISSUE_DEV_LINK.SOURCE_BRANCH, sourceBranch)
        .set(ISSUE_DEV_LINK.TARGET_BRANCH, targetBranch)
        .set(
            ISSUE_DEV_LINK.PIPELINE_STATUS,
            DSL.coalesce(DSL.val(link.pipelineStatus()), ISSUE_DEV_LINK.PIPELINE_STATUS))
        .set(ISSUE_DEV_LINK.OCCURRED_AT, occurred)
        .set(ISSUE_DEV_LINK.UPDATED_AT, OffsetDateTime.now())
        .execute();
  }

  /** 값을 {@link #VARCHAR_MAX} 문자까지만 남긴다(null 은 그대로). 코드 포인트 단위라 서로게이트 쌍(이모지 등)을 반으로 자르지 않는다. */
  static String clip(String value) {
    return value == null ? null : Texts.headCodePoints(value, VARCHAR_MAX);
  }

  /**
   * 프로젝트 단위 트랜잭션 잠금(pg_advisory_xact_lock) — 반영 트랜잭션 맨 앞에서 잡는다. 같은 프로젝트를 두 곳에서 동시에 반영하면 둘 다 {@link
   * #findMr} 가 「처음 본 MR」로 읽어 MR 전이 이력이 중복되므로, 한쪽이 커밋할 때까지 다른 쪽을 기다리게 한다(기다린 뒤의 조회는 커밋된 최신 상태를 본다).
   * 잠금은 트랜잭션이 끝나면 풀린다. 두 인자 형태의 앞 값({@link #LOCK_CLASS})은 이 기능(WP-2340) 구분용이다.
   */
  public void lockProject(long projectId) {
    dsl.execute("SELECT pg_advisory_xact_lock(?, ?)", LOCK_CLASS, (int) projectId);
  }

  /** 그 이슈에 저장된 MR(iid)의 이전 상태 — 처음 보는 MR 이면 empty. 상태 전이 이력 판단용. */
  public Optional<String> findMr(long issueId, long iid) {
    return dsl.select(ISSUE_DEV_LINK.STATE)
        .from(ISSUE_DEV_LINK)
        .where(ISSUE_DEV_LINK.ISSUE_ID.eq(issueId))
        .and(ISSUE_DEV_LINK.KIND.eq(MR))
        .and(ISSUE_DEV_LINK.EXTERNAL_ID.eq(String.valueOf(iid)))
        .fetchOptional(ISSUE_DEV_LINK.STATE);
  }

  /** 이 프로젝트의 BRANCH 행 중 이름이 {@code keepNames} 에 없는 것을 지운다(완전한 브랜치 목록일 때만 부른다). 지운 수. */
  public int deleteBranchesNotIn(long projectId, Collection<String> keepNames) {
    var condition = ISSUE_DEV_LINK.PROJECT_ID.eq(projectId).and(ISSUE_DEV_LINK.KIND.eq(BRANCH));
    if (!keepNames.isEmpty()) {
      // 저장된 external_id 는 255자로 잘려 있다 — 같은 규칙으로 잘라 비교해야 긴 이름의 브랜치가 매번 지워지지 않는다.
      condition =
          condition.and(
              ISSUE_DEV_LINK.EXTERNAL_ID.notIn(
                  keepNames.stream().map(DevLinkRepository::clip).toList()));
    }
    return dsl.deleteFrom(ISSUE_DEV_LINK).where(condition).execute();
  }

  /**
   * 이 프로젝트에 저장된 MR 행의 iid → 이슈 id 집합 — {@code iids} 로 받은 MR 만. 한 번의 조회로 읽어, 이슈 키가 빠지거나 바뀐 MR 의 옛 행을
   * 골라낼 때 쓴다 (받은 MR 마다 DELETE 를 날리지 않는다).
   */
  public Map<Long, Set<Long>> findMrIssueIds(long projectId, Collection<Long> iids) {
    Map<Long, Set<Long>> out = new HashMap<>();
    if (iids.isEmpty()) return out;
    dsl.select(ISSUE_DEV_LINK.EXTERNAL_ID, ISSUE_DEV_LINK.ISSUE_ID)
        .from(ISSUE_DEV_LINK)
        .where(ISSUE_DEV_LINK.PROJECT_ID.eq(projectId))
        .and(ISSUE_DEV_LINK.KIND.eq(MR))
        .and(ISSUE_DEV_LINK.EXTERNAL_ID.in(iids.stream().map(String::valueOf).toList()))
        .forEach(
            r ->
                out.computeIfAbsent(Long.parseLong(r.value1()), k -> new HashSet<>())
                    .add(r.value2()));
    return out;
  }

  /** 그 이슈의 MR(iid) 행 하나를 지운다 — 이슈 키가 빠지거나 바뀐 MR 의 옛 행 정리용. 이력(MR_*)은 건드리지 않는다. */
  public void deleteMrLink(long issueId, long iid) {
    dsl.deleteFrom(ISSUE_DEV_LINK)
        .where(ISSUE_DEV_LINK.ISSUE_ID.eq(issueId))
        .and(ISSUE_DEV_LINK.KIND.eq(MR))
        .and(ISSUE_DEV_LINK.EXTERNAL_ID.eq(String.valueOf(iid)))
        .execute();
  }

  /**
   * 프로젝트의 연결(BRANCH·COMMIT·MR 모두)을 전부 지운다 — 저장소 주소가 바뀌어 옛 저장소의 연결을 버릴 때. 이슈 이력(MR_*)은 건드리지 않는다. 지운
   * 수.
   */
  public int deleteAllLinks(long projectId) {
    return dsl.deleteFrom(ISSUE_DEV_LINK).where(ISSUE_DEV_LINK.PROJECT_ID.eq(projectId)).execute();
  }

  /** 이슈가 속한 프로젝트 id — 이슈 접근 확인 뒤 연결 판정용. */
  public Optional<Long> findProjectIdOfIssue(long issueId) {
    return dsl.select(ISSUE.PROJECT_ID)
        .from(ISSUE)
        .where(ISSUE.ID.eq(issueId))
        .fetchOptional(ISSUE.PROJECT_ID);
  }

  /**
   * 이슈에 연결된 브랜치·커밋·MR 전부. MR·커밋은 최신순(occurred_at 내림차순, 없는 것은 뒤 · 같으면 나중 행 먼저), 브랜치는 이름순이 되게 한 번에
   * 정렬해 읽는다 — 호출자가 종류별로 나눠 담으면 종류 안의 순서가 그대로 남는다.
   */
  public List<LinkRow> findLinks(long issueId) {
    return dsl.select(
            ISSUE_DEV_LINK.KIND,
            ISSUE_DEV_LINK.EXTERNAL_ID,
            ISSUE_DEV_LINK.TITLE,
            ISSUE_DEV_LINK.AUTHOR,
            ISSUE_DEV_LINK.URL,
            ISSUE_DEV_LINK.STATE,
            ISSUE_DEV_LINK.SOURCE_BRANCH,
            ISSUE_DEV_LINK.TARGET_BRANCH,
            ISSUE_DEV_LINK.PIPELINE_STATUS,
            ISSUE_DEV_LINK.OCCURRED_AT)
        .from(ISSUE_DEV_LINK)
        .where(ISSUE_DEV_LINK.ISSUE_ID.eq(issueId))
        .orderBy(
            ISSUE_DEV_LINK.KIND,
            // 브랜치는 이름순, 나머지는 최신순 — 종류가 다른 행끼리는 섞이지 않으므로 두 키를 함께 둔다.
            DSL.when(ISSUE_DEV_LINK.KIND.eq(BRANCH), ISSUE_DEV_LINK.EXTERNAL_ID).asc(),
            ISSUE_DEV_LINK.OCCURRED_AT.desc().nullsLast(),
            ISSUE_DEV_LINK.ID.desc())
        .fetch(
            r ->
                new LinkRow(
                    r.value1(),
                    r.value2(),
                    r.value3(),
                    r.value4(),
                    r.value5(),
                    r.value6(),
                    r.value7(),
                    r.value8(),
                    r.value9(),
                    toInstant(r.value10())));
  }

  /** 프로젝트 동기화 상태 — 행이 없으면 empty(= 켬, 동기화한 적 없음). */
  public Optional<SyncState> findSync(long projectId) {
    return dsl.select(
            PROJECT_DEV_SYNC.ENABLED,
            PROJECT_DEV_SYNC.LAST_SYNCED_AT,
            PROJECT_DEV_SYNC.LAST_ATTEMPT_AT,
            PROJECT_DEV_SYNC.LAST_ERROR,
            PROJECT_DEV_SYNC.SYNCED_REPOSITORY_URL,
            PROJECT_DEV_SYNC.AUTO_STATUS)
        .from(PROJECT_DEV_SYNC)
        .where(PROJECT_DEV_SYNC.PROJECT_ID.eq(projectId))
        .fetchOptional(
            r ->
                new SyncState(
                    !Boolean.FALSE.equals(r.value1()),
                    toInstant(r.value2()),
                    toInstant(r.value3()),
                    r.value4(),
                    r.value5(),
                    Boolean.TRUE.equals(r.value6())));
  }

  /**
   * 프로젝트 개발 연동 설정(조회 켬 여부·상태 자동 변경)을 저장한다(WP-2343) — 행이 없으면 만든다. null 인자는 바꾸지 않는다(행이 새로 만들어질 때는 조회
   * 켬·상태 자동 변경 끔이 기본). 동기화 결과 칸(커서·오류 등)은 건드리지 않으며, 반대로 {@link #upsertSync} 도 이 두 값을 건드리지 않는다.
   *
   * <p><b>단 한 가지 예외</b>: 조회가 꺼져 있던 행을 켜면(false → true) 커서(last_synced_at)를 비운다. 꺼 둔 동안은 조회가 돌지 않아
   * 커서가 낡았고, 그대로 두면 다시 켠 뒤 첫 조회가 보통 회차로 잡혀 꺼 둔 사이 열린 MR 이 모두 「처음 본 MR」이 되어 걸린 할 일 이슈가 한꺼번에 진행 중으로
   * 바뀐다. 커서가 없으면 그 조회는 첫 조회({@code DevLinkSyncService.Target#firstSync})라 연결만 저장하고 상태는 바꾸지
   * 않는다(WP-2343).
   */
  public void upsertSettings(long projectId, Boolean enabled, Boolean autoStatus) {
    dsl.insertInto(PROJECT_DEV_SYNC)
        .set(PROJECT_DEV_SYNC.PROJECT_ID, projectId)
        .set(PROJECT_DEV_SYNC.ENABLED, enabled == null ? Boolean.TRUE : enabled)
        .set(PROJECT_DEV_SYNC.AUTO_STATUS, autoStatus == null ? Boolean.FALSE : autoStatus)
        .onConflict(PROJECT_DEV_SYNC.PROJECT_ID)
        .doUpdate()
        .set(
            PROJECT_DEV_SYNC.ENABLED,
            DSL.coalesce(DSL.val(enabled, PROJECT_DEV_SYNC.ENABLED), PROJECT_DEV_SYNC.ENABLED))
        .set(
            PROJECT_DEV_SYNC.AUTO_STATUS,
            DSL.coalesce(
                DSL.val(autoStatus, PROJECT_DEV_SYNC.AUTO_STATUS), PROJECT_DEV_SYNC.AUTO_STATUS))
        // 꺼 둔 행을 켜면 낡은 커서를 비운다(메서드 주석) — ON CONFLICT 의 SET 식은 갱신 전 행 값을 읽으므로 ENABLED 는 켜기 전 값이다.
        .set(PROJECT_DEV_SYNC.LAST_SYNCED_AT, cursorAfterSettings(enabled))
        .set(PROJECT_DEV_SYNC.UPDATED_AT, OffsetDateTime.now())
        .execute();
  }

  /** 설정 저장 뒤의 커서 식 — 조회를 켜는 요청이고 저장돼 있던 값이 꺼짐이면 null, 그 밖에는 기존 커서 그대로. */
  private static Field<OffsetDateTime> cursorAfterSettings(Boolean enabled) {
    if (!Boolean.TRUE.equals(enabled)) return PROJECT_DEV_SYNC.LAST_SYNCED_AT;
    return DSL.when(
            PROJECT_DEV_SYNC.ENABLED.isFalse(),
            DSL.inline((OffsetDateTime) null, PROJECT_DEV_SYNC.LAST_SYNCED_AT))
        .otherwise(PROJECT_DEV_SYNC.LAST_SYNCED_AT);
  }

  /**
   * 동기화 결과를 남긴다(행이 없으면 만든다). {@code lastSyncedAt} 이 null 이면 커서를 그대로 두고(실패), 아니면 그 값으로 옮긴다(성공).
   * last_attempt_at·last_error 는 주어진 값으로 덮는다(성공이면 오류 null). {@code syncedRepositoryUrl} 이 null 이면
   * 저장된 값을 그대로 둔다(실패).
   */
  public void upsertSync(
      long projectId,
      Instant lastSyncedAt,
      Instant lastAttemptAt,
      String lastError,
      String syncedRepositoryUrl) {
    OffsetDateTime synced = toOffset(lastSyncedAt);
    OffsetDateTime attempted = toOffset(lastAttemptAt);
    dsl.insertInto(PROJECT_DEV_SYNC)
        .set(PROJECT_DEV_SYNC.PROJECT_ID, projectId)
        .set(PROJECT_DEV_SYNC.LAST_SYNCED_AT, synced)
        .set(PROJECT_DEV_SYNC.LAST_ATTEMPT_AT, attempted)
        .set(PROJECT_DEV_SYNC.LAST_ERROR, lastError)
        .set(PROJECT_DEV_SYNC.SYNCED_REPOSITORY_URL, syncedRepositoryUrl)
        .onConflict(PROJECT_DEV_SYNC.PROJECT_ID)
        .doUpdate()
        .set(
            PROJECT_DEV_SYNC.LAST_SYNCED_AT,
            DSL.coalesce(DSL.val(synced), PROJECT_DEV_SYNC.LAST_SYNCED_AT))
        .set(PROJECT_DEV_SYNC.LAST_ATTEMPT_AT, attempted)
        .set(PROJECT_DEV_SYNC.LAST_ERROR, lastError)
        .set(
            PROJECT_DEV_SYNC.SYNCED_REPOSITORY_URL,
            DSL.coalesce(DSL.val(syncedRepositoryUrl), PROJECT_DEV_SYNC.SYNCED_REPOSITORY_URL))
        .set(PROJECT_DEV_SYNC.UPDATED_AT, OffsetDateTime.now())
        .execute();
  }

  private static OffsetDateTime toOffset(Instant i) {
    return i == null ? null : OffsetDateTime.ofInstant(i, ZoneOffset.UTC);
  }

  private static Instant toInstant(OffsetDateTime t) {
    return t == null ? null : t.toInstant();
  }
}
