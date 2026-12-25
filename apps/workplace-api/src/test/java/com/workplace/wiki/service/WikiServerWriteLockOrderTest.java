package com.workplace.wiki.service;

import static com.workplace.jooq.Tables.AUDIT_LOG;
import static com.workplace.jooq.Tables.USER;
import static com.workplace.jooq.Tables.USER_ROLE;
import static com.workplace.jooq.Tables.WIKI_SPACE;
import static org.assertj.core.api.Assertions.assertThat;

import com.workplace.global.tenant.TenantContext;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.RowLockWaits;
import com.workplace.support.TestFixtures;
import com.workplace.wiki.dto.CreatePageRequest;
import com.workplace.wiki.dto.RevisionReason;
import com.workplace.wiki.dto.SavePageRequest;
import com.workplace.wiki.dto.StoreCollabDocRequest;
import com.workplace.wiki.dto.WikiPageDetail;
import com.workplace.wiki.repository.WikiRevisionRepository;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.EnumSource;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * 서버 쓰기도 사람 저장처럼 노트 행을 먼저 쥔 뒤 판 기록을 넣는다(WP-3416).
 *
 * <p>사람 저장은 노트 행을 쥔 채 판 기록을 넣는다. 서버 쓰기가 판 기록을 먼저 넣고 노트 행을 기다리면, 같은 판을 남기는 두 요청이 서로 기다려 하나가 교착으로
 * 끊긴다. 노트 행을 쥔 트랜잭션이 서버 쓰기의 대기를 확인한 뒤 같은 판을 기록해 그 순서를 결정적으로 만든다. saveAsSystem 이 패키지 전용이라 이 패키지에 둔다.
 */
class WikiServerWriteLockOrderTest extends IntegrationTestBase {

  @Autowired WikiSpaceService spaceService;
  @Autowired WikiPageService pageService;
  @Autowired WikiCollabDocService collabDocs;
  @Autowired WikiRevisionRepository revisions;

  private long owner;
  private long spaceId;
  private long pageId;

  /** 심은 직후 상세 — 본문 「기준」. */
  private WikiPageDetail seeded;

  /** 직전 판을 남기는 서버 쓰기. */
  enum ServerWrite {
    리포트_쓰기,
    동기화_서버_저장
  }

  @BeforeEach
  void seed() {
    TenantContext.set(1L);
    owner = TestFixtures.createHuman(baseDsl);
    grantUserRole(owner);
    withMembership(owner);
    spaceId = spaceService.createTeamSpace(owner, "잠금순서-" + UUID.randomUUID()).id();
    WikiPageDetail created = pageService.create(owner, spaceId, new CreatePageRequest(null, "리포트"));
    pageId = created.id();
    seeded =
        pageService.save(owner, pageId, new SavePageRequest(null, "기준", created.version(), false));
  }

  @AfterEach
  void cleanup() {
    cleanupInTenant(
        1L,
        () -> {
          baseDsl.deleteFrom(WIKI_SPACE).where(WIKI_SPACE.ID.eq(spaceId)).execute();
          baseDsl.deleteFrom(AUDIT_LOG).where(AUDIT_LOG.USER_ID.eq(owner)).execute();
        });
    baseDsl.deleteFrom(USER_ROLE).where(USER_ROLE.USER_ID.eq(owner)).execute();
    baseDsl.deleteFrom(USER).where(USER.ID.eq(owner)).execute();
    TenantContext.clear();
  }

  @ParameterizedTest(name = "{0}")
  @EnumSource(ServerWrite.class)
  void 노트_행을_쥔_저장이_같은_판을_남겨도_서버_쓰기와_교착하지_않는다(ServerWrite write) throws Exception {
    CompletableFuture<Void> server = new CompletableFuture<>();
    new TransactionTemplate(txManager)
        .executeWithoutResult(
            s -> {
              // 사람 저장의 앞부분 — 권한 확인 뒤 노트 행을 쥔다.
              pageService.loadForEdit(owner, pageId);
              server.completeAsync(
                  () -> {
                    serverWrite(write);
                    return null;
                  });
              try {
                RowLockWaits.awaitLockWaiter(server);
              } catch (Exception e) {
                throw new AssertionError(e);
              }
              // 사람 저장의 뒷부분 — 서버 쓰기가 이 판을 먼저 넣고 기다리면 여기서 교착한다.
              assertThat(
                      revisions.snapshot(
                          seeded, RevisionReason.SESSION, List.of(owner), null, seeded.updatedAt()))
                  .isTrue();
            });
    server.get(20, TimeUnit.SECONDS);

    TenantContext.set(1L);
    assertThat(pageService.get(owner, pageId).body()).isEqualTo("서버 본문");
  }

  /** 직전 판을 남기며 본문을 「서버 본문」으로 바꾼다 — 별도 스레드라 테넌트를 직접 정한다. */
  private void serverWrite(ServerWrite write) {
    TenantContext.set(1L);
    try {
      switch (write) {
        case 리포트_쓰기 ->
            pageService.saveAsSystem(
                owner,
                pageId,
                new SavePageRequest(null, "서버 본문", seeded.version(), false),
                true,
                true);
        case 동기화_서버_저장 ->
            collabDocs.store(
                pageId,
                new StoreCollabDocRequest(
                    "AQ==", "서버 본문", List.of(owner), null, true, "AI", owner, null, null, null),
                System.nanoTime());
      }
    } finally {
      TenantContext.clear();
    }
  }
}
