package com.workplace.wiki;

import static com.workplace.jooq.Tables.USER;
import static com.workplace.jooq.Tables.USER_ROLE;
import static com.workplace.jooq.Tables.WIKI_PAGE;
import static com.workplace.jooq.Tables.WIKI_PAGE_BODY_HISTORY;
import static com.workplace.jooq.Tables.WIKI_REVISION;
import static com.workplace.jooq.Tables.WIKI_SPACE;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.ArgumentMatchers.isNull;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.workplace.global.tenant.TenantContext;
import com.workplace.support.ExternalClientMockedTestBase;
import com.workplace.support.TestFixtures;
import com.workplace.wiki.dto.CreatePageRequest;
import com.workplace.wiki.dto.WikiPageDetail;
import com.workplace.wiki.exception.WikiForbiddenException;
import com.workplace.wiki.outbound.CollabClient;
import com.workplace.wiki.outbound.CollabClient.CollabApplyResult;
import com.workplace.wiki.outbound.CollabClient.MergeBase;
import com.workplace.wiki.service.WikiPageService;
import com.workplace.wiki.service.WikiSpaceService;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import org.jooq.DSLContext;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.test.context.TestPropertySource;
import org.springframework.transaction.support.TransactionTemplate;

/** applyFromBase — 동기화 서버가 켜진 위임 경로(WP-3233). 3-way 병합 자체는 collab internalRoutes 테스트가 본다. */
@TestPropertySource(properties = "workplace.collab.enabled=true")
class WikiApplyFromBaseTest extends ExternalClientMockedTestBase {
  @Autowired DSLContext dsl;
  @Autowired WikiSpaceService spaceService;
  @Autowired WikiPageService pageService;
  @Autowired CollabClient collab;

  private final List<Long> seededUserIds = new ArrayList<>();
  private long userId;
  private long otherUserId;

  @BeforeEach
  void seed() {
    tenant1();
    userId = seedUser();
    otherUserId = seedUser();
  }

  @AfterEach
  void cleanup() {
    cleanupInTenant(
        1L,
        () -> {
          dsl.deleteFrom(WIKI_SPACE).where(WIKI_SPACE.OWNER_ID.in(seededUserIds)).execute();
          dsl.deleteFrom(USER_ROLE).where(USER_ROLE.USER_ID.in(seededUserIds)).execute();
          dsl.deleteFrom(USER).where(USER.ID.in(seededUserIds)).execute();
        });
    seededUserIds.clear();
    TenantContext.clear();
  }

  @Test
  void 기준본과_주어진_문자열을_그대로_보내고_AI_스냅숏으로_넣는다() {
    long pageId = seedPage("현재 본문");
    when(collab.applyMarkdown(
            eq(1L),
            eq(pageId),
            eq(new MergeBase("기준 본문", null)),
            eq("새 본문"),
            eq(userId),
            anyString(),
            eq(true),
            eq(true),
            eq(false),
            eq(true),
            isNull()))
        .thenReturn(new CollabApplyResult(5, "병합 본문"));
    WikiPageDetail r = pageService.applyFromBase(userId, pageId, "기준 본문", "새 본문", false);
    assertThat(r.version()).isEqualTo(5);
    assertThat(r.body()).isEqualTo("병합 본문");
  }

  @Test
  void 되돌리기는_allowEmpty_와_빈_본문을_그대로_보낸다() {
    long pageId = seedPage("본문");
    when(collab.applyMarkdown(
            eq(1L),
            eq(pageId),
            eq(new MergeBase("넣은 본문", null)),
            eq(""),
            eq(userId),
            anyString(),
            eq(true),
            eq(true),
            eq(true),
            eq(true),
            isNull()))
        .thenReturn(new CollabApplyResult(6, ""));
    assertThat(pageService.applyFromBase(userId, pageId, "넣은 본문", "", true).body()).isEmpty();
  }

  @Test
  void 보기_권한은_403() {
    long spaceId = seedTeamSpaceWithMember(otherUserId, "VIEWER");
    long pageId = seedPageIn(spaceId, "본문");
    assertThatThrownBy(() -> pageService.applyFromBase(otherUserId, pageId, "본문", "새", false))
        .isInstanceOf(WikiForbiddenException.class);
    verify(collab, never())
        .applyMarkdown(
            org.mockito.ArgumentMatchers.anyLong(),
            org.mockito.ArgumentMatchers.anyLong(),
            org.mockito.ArgumentMatchers.any(),
            anyString(),
            org.mockito.ArgumentMatchers.anyLong(),
            anyString(),
            org.mockito.ArgumentMatchers.anyBoolean(),
            org.mockito.ArgumentMatchers.anyBoolean(),
            org.mockito.ArgumentMatchers.anyBoolean(),
            org.mockito.ArgumentMatchers.anyBoolean(),
            org.mockito.ArgumentMatchers.any());
  }

  @Test
  void 트랜잭션_안에서_부르면_예외() {
    long pageId = seedPage("본문");
    tenant1();
    assertThatThrownBy(
            () ->
                new TransactionTemplate(txManager)
                    .execute(s -> pageService.applyFromBase(userId, pageId, "본문", "새", false)))
        .isInstanceOf(IllegalStateException.class);
  }

  private static void tenant1() {
    TenantContext.set(1L);
  }

  private long seedUser() {
    tenant1();
    long id = TestFixtures.createHuman(dsl);
    seededUserIds.add(id);
    return withMembership(id);
  }

  /** 본문을 직접 시드한 노트(저장 경로를 거치지 않으므로 기준본 기록도 지운다). */
  private long seedPageIn(long spaceId, String body) {
    tenant1();
    long id = pageService.create(userId, spaceId, new CreatePageRequest(null, "페이지")).id();
    tenant1();
    new TransactionTemplate(txManager)
        .executeWithoutResult(
            s -> {
              dsl.update(WIKI_PAGE).set(WIKI_PAGE.BODY, body).where(WIKI_PAGE.ID.eq(id)).execute();
              dsl.deleteFrom(WIKI_PAGE_BODY_HISTORY)
                  .where(WIKI_PAGE_BODY_HISTORY.PAGE_ID.eq(id))
                  .execute();
            });
    return id;
  }

  private long seedPage(String body) {
    tenant1();
    return seedPageIn(spaceService.ensurePersonalSpace(userId).id(), body);
  }

  private long seedTeamSpaceWithMember(long member, String role) {
    tenant1();
    long spaceId = spaceService.createTeamSpace(userId, "협업팀-" + UUID.randomUUID()).id();
    tenant1();
    spaceService.addMember(userId, spaceId, member, role);
    tenant1();
    return spaceId;
  }

  private int revisionCount(long pageId) {
    tenant1();
    return new TransactionTemplate(txManager)
        .execute(s -> dsl.fetchCount(WIKI_REVISION, WIKI_REVISION.PAGE_ID.eq(pageId)));
  }
}
