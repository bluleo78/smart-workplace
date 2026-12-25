package com.workplace.wiki;

import static com.workplace.jooq.Tables.AUDIT_LOG;
import static com.workplace.jooq.Tables.USER;
import static com.workplace.jooq.Tables.USER_ROLE;
import static com.workplace.jooq.Tables.WIKI_PAGE_SHARE;
import static com.workplace.jooq.Tables.WIKI_SPACE;
import static org.assertj.core.api.Assertions.assertThat;

import com.workplace.global.tenant.TenantContext;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.RowLockWaits;
import com.workplace.support.TestFixtures;
import com.workplace.user.service.UserService;
import com.workplace.wiki.dto.CreatePageRequest;
import com.workplace.wiki.dto.WikiPageShareRequest;
import com.workplace.wiki.exception.WikiForbiddenException;
import com.workplace.wiki.service.WikiPageService;
import com.workplace.wiki.service.WikiShareService;
import com.workplace.wiki.service.WikiSpaceService;
import java.sql.Connection;
import java.sql.PreparedStatement;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;

/**
 * AI 에이전트 삭제와 겹친 그 에이전트의 노트 쓰기(WP-3512) — 둘 다 소속(membership) 행을 가장 먼저 잠가 교착 없이 줄 선다. 삭제가 먼저면 쓰기는
 * 거절되고, 쓰기가 먼저면 삭제가 기다렸다가 그 공유까지 해제한다.
 */
class WikiAgentDeleteRaceTest extends IntegrationTestBase {

  @Autowired UserService userService;
  @Autowired WikiSpaceService spaceService;
  @Autowired WikiPageService pageService;
  @Autowired WikiShareService shareService;

  private final List<Long> users = new ArrayList<>();

  /** 스페이스 소유자이자 에이전트를 지우는 관리자. */
  private long owner;

  /** 스페이스에 직접 넣은 편집자 에이전트. */
  private long agent;

  private String agentUsername;

  private long spaceId;
  private long pageId;

  @BeforeEach
  void seed() {
    TenantContext.set(1L);
    owner = member(TestFixtures.createHuman(baseDsl));
    grantUserRole(owner);
    agent = member(TestFixtures.createAgentNoToken(baseDsl));
    agentUsername =
        baseDsl
            .select(USER.USERNAME)
            .from(USER)
            .where(USER.ID.eq(agent))
            .fetchSingle(USER.USERNAME);
    spaceId = spaceService.createTeamSpace(owner, "삭제경합-" + UUID.randomUUID()).id();
    spaceService.addMember(owner, spaceId, agent, "EDITOR");
    pageId = pageService.create(owner, spaceId, new CreatePageRequest(null, "원래 노트")).id();
  }

  @AfterEach
  void cleanup() {
    cleanupInTenant(
        1L,
        () -> {
          baseDsl.deleteFrom(WIKI_SPACE).where(WIKI_SPACE.OWNER_ID.in(users)).execute();
          // 지워진 에이전트의 감사 행은 user_id 가 비어 남으므로 username 으로도 지운다.
          baseDsl
              .deleteFrom(AUDIT_LOG)
              .where(AUDIT_LOG.USER_ID.in(users).or(AUDIT_LOG.USERNAME.eq(agentUsername)))
              .execute();
        });
    baseDsl.deleteFrom(USER_ROLE).where(USER_ROLE.USER_ID.in(users)).execute();
    baseDsl.deleteFrom(USER).where(USER.ID.in(users)).execute();
    TenantContext.clear();
  }

  @Test
  void 삭제가_먼저면_AI_의_공유_저장은_기다렸다가_거절된다() throws Exception {
    Object result = RowLockWaits.race(txManager, 1L, this::deleteAgent, this::shareAsAgent);

    assertThat(result).isInstanceOf(WikiForbiddenException.class);
    assertThat(shareCount()).isZero();
    assertThat(agentExists()).isFalse();
  }

  @Test
  void 공유_저장이_먼저면_삭제가_기다렸다가_그_공유까지_해제한다() throws Exception {
    Object result =
        RowLockWaits.race(
            txManager,
            1L,
            this::shareAsAgent,
            () -> {
              deleteAgent();
              return "삭제됨";
            });

    assertThat(result).isEqualTo("삭제됨");
    assertThat(shareCount()).isZero();
    assertThat(agentExists()).isFalse();
  }

  /**
   * 삭제가 리스너(공유 해제·멤버 제거)를 도는 도중에 에이전트의 공유 저장이 온다. 에이전트의 공간 멤버 행을 밖에서 쥐어 삭제를 그 자리에 세워 둔다 — 저장은 소속
   * 행에서 아무것도 쥐지 않은 채 기다려야 한다. 트리 락이나 멤버 행까지 가면 삭제 끝의 membership CASCADE 와 교착한다.
   */
  @Test
  void 삭제_도중에_온_공유_저장은_아무것도_쥐지_않고_기다린다() throws Exception {
    ExecutorService pool = Executors.newFixedThreadPool(2);
    try (Connection blocker = RowLockWaits.ownerConnection()) {
      blocker.setAutoCommit(false);
      try (PreparedStatement ps =
          blocker.prepareStatement(
              "select 1 from wiki_space_member where user_id = ? for update")) {
        ps.setLong(1, agent);
        ps.executeQuery().close();
      }
      Future<Object> deletion =
          pool.submit(
              () ->
                  RowLockWaits.resultAs(
                      1L,
                      () -> {
                        deleteAgent();
                        return "삭제됨";
                      }));
      RowLockWaits.awaitLockWaiters(1, deletion);
      Future<Object> save = pool.submit(() -> RowLockWaits.resultAs(1L, this::shareAsAgent));
      RowLockWaits.awaitLockWaiters(2, save);
      boolean spaceTreeFree = RowLockWaits.canAdvisoryLock(758, spaceId);

      blocker.rollback();

      assertThat(deletion.get(20, TimeUnit.SECONDS)).isEqualTo("삭제됨");
      assertThat(save.get(20, TimeUnit.SECONDS)).isInstanceOf(WikiForbiddenException.class);
      assertThat(spaceTreeFree).isTrue();
      assertThat(shareCount()).isZero();
      assertThat(agentExists()).isFalse();
    } finally {
      pool.shutdownNow();
      pool.awaitTermination(30, TimeUnit.SECONDS);
    }
  }

  private void deleteAgent() {
    userService.deleteAgent(owner, agent);
  }

  /** 에이전트가 대상 노트를 워크스페이스에 공유한다. */
  private Object shareAsAgent() {
    return shareService.save(
        agent,
        pageId,
        new WikiPageShareRequest("WORKSPACE", "VIEW", false, null, null, null, null));
  }

  private boolean agentExists() {
    return baseDsl.fetchExists(USER, USER.ID.eq(agent));
  }

  private int shareCount() {
    return callInTenant(
        1L, () -> baseDsl.fetchCount(WIKI_PAGE_SHARE, WIKI_PAGE_SHARE.PAGE_ID.eq(pageId)));
  }

  /** 테넌트#1 멤버십을 주고 뒷정리 대상에 넣는다. */
  private long member(long id) {
    withMembership(id);
    users.add(id);
    return id;
  }
}
