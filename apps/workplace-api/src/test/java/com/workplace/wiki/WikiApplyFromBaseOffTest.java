package com.workplace.wiki;

import static com.workplace.jooq.Tables.USER;
import static com.workplace.jooq.Tables.USER_ROLE;
import static com.workplace.jooq.Tables.WIKI_PAGE;
import static com.workplace.jooq.Tables.WIKI_PAGE_BODY_HISTORY;
import static com.workplace.jooq.Tables.WIKI_REVISION;
import static com.workplace.jooq.Tables.WIKI_SPACE;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.workplace.global.tenant.TenantContext;
import com.workplace.support.ExternalClientMockedTestBase;
import com.workplace.support.TestFixtures;
import com.workplace.wiki.dto.CreatePageRequest;
import com.workplace.wiki.dto.WikiPageDetail;
import com.workplace.wiki.exception.CollabBodyRejectedException;
import com.workplace.wiki.exception.WikiConflictException;
import com.workplace.wiki.exception.WikiForbiddenException;
import com.workplace.wiki.outbound.CollabClient;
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

/** applyFromBase — 동기화 서버가 꺼진 비위임 경로(WP-3233): 현재 본문이 기준본과 같을 때만 바꾼다. */
@TestPropertySource(properties = "workplace.collab.enabled=false")
class WikiApplyFromBaseOffTest extends ExternalClientMockedTestBase {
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
  void 현재_본문이_기준본과_같을_때만_바꾸고_직전_판이_리비전에_남는다() {
    long pageId = seedPage("기준");
    WikiPageDetail r = pageService.applyFromBase(userId, pageId, "기준", "기준\n\n회의록", false);
    assertThat(r.body()).isEqualTo("기준\n\n회의록");
    assertThat(revisionCount(pageId)).isEqualTo(1);
    // 거꾸로 — 현재 본문이 넣은 본문과 같으니 바뀐다. 리비전은 하나 더.
    tenant1();
    pageService.applyFromBase(userId, pageId, "기준\n\n회의록", "기준", true);
    tenant1();
    assertThat(pageService.get(userId, pageId).body()).isEqualTo("기준");
    assertThat(revisionCount(pageId)).isEqualTo(2);
  }

  @Test
  void 보기_권한은_403() {
    long spaceId = seedTeamSpaceWithMember(otherUserId, "VIEWER");
    long pageId = seedPageIn(spaceId, "본문");
    assertThatThrownBy(() -> pageService.applyFromBase(otherUserId, pageId, "본문", "새", false))
        .isInstanceOf(WikiForbiddenException.class);
    tenant1();
    assertThat(pageService.get(userId, pageId).body()).isEqualTo("본문");
  }

  @Test
  void 빈_본문은_allowEmpty_없이는_400이고_있으면_비운다() {
    long pageId = seedPage("본문");
    assertThatThrownBy(() -> pageService.applyFromBase(userId, pageId, "본문", " \n", false))
        .isInstanceOf(CollabBodyRejectedException.class);
    tenant1();
    assertThat(pageService.get(userId, pageId).body()).isEqualTo("본문");
    tenant1();
    assertThat(pageService.applyFromBase(userId, pageId, "본문", "", true).body()).isEmpty();
  }

  @Test
  void 현재_본문이_기준본과_다르면_409() {
    long pageId = seedPage("누가 고친 본문");
    assertThatThrownBy(() -> pageService.applyFromBase(userId, pageId, "기준", "새", false))
        .isInstanceOf(WikiConflictException.class);
    tenant1();
    assertThat(pageService.get(userId, pageId).body()).isEqualTo("누가 고친 본문");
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
