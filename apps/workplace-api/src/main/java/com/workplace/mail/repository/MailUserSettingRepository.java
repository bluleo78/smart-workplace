package com.workplace.mail.repository;

import static com.workplace.jooq.Tables.MAIL_USER_SETTING;
import static com.workplace.jooq.Tables.PROJECT;

import com.workplace.global.share.ProjectMembership;
import java.util.Optional;
import lombok.RequiredArgsConstructor;
import org.jooq.Condition;
import org.jooq.DSLContext;
import org.jooq.impl.DSL;
import org.springframework.stereotype.Repository;

/**
 * 메일 사용자 설정(WP-1744) 저장소 — 테넌트·사용자당 한 행({@code mail_user_setting}). 테넌트는 RLS GUC 와 tenant_id 기본값이
 * 정하므로 여기서는 user_id 로만 거른다(서명 저장소와 같은 방식).
 */
@Repository
@RequiredArgsConstructor
public class MailUserSettingRepository {

  private final DSLContext dsl;

  /** 내 작성 방식 값(행이 없으면 empty). 값은 DB CHECK 가 PANE·DOCK·WINDOW 로 묶는다. */
  public Optional<String> findComposeMode(long userId) {
    return dsl.select(MAIL_USER_SETTING.COMPOSE_MODE)
        .from(MAIL_USER_SETTING)
        .where(MAIL_USER_SETTING.USER_ID.eq(userId))
        .fetchOptional(MAIL_USER_SETTING.COMPOSE_MODE);
  }

  /**
   * 마지막으로 할 일을 담은 프로젝트의 키(WP-2391). 프로젝트가 삭제됐거나 내가 더는 멤버가 아니면 empty — 담을 수 없는 프로젝트를 기본값으로 내주지 않게.
   * project 모듈을 import 하지 않으려 PROJECT 테이블을 직접 조인한다.
   */
  public Optional<String> findTodoProjectKey(long userId) {
    return dsl.select(PROJECT.KEY)
        .from(MAIL_USER_SETTING)
        .join(PROJECT)
        .on(PROJECT.ID.eq(MAIL_USER_SETTING.TODO_PROJECT_ID))
        .where(MAIL_USER_SETTING.USER_ID.eq(userId))
        .and(aliveMemberProject(userId))
        .fetchOptional(PROJECT.KEY);
  }

  /**
   * 내가 멤버(직접 또는 부서)인 살아 있는 프로젝트인지(WP-2391 리뷰 후속). 할 일 담기는 담당 = 나·마감을 늘 싣는데, OPEN 프로젝트 비멤버는 이슈는 만들 수
   * 있어도 담당·마감 지정이 막혀 실패한다 — 담기 전에 이 판정으로 거른다. 판정 규칙은 global 의 {@link ProjectMembership} 하나만 쓴다.
   */
  public boolean isMemberProject(long userId, String projectKey) {
    return dsl.fetchExists(
        dsl.selectOne()
            .from(PROJECT)
            .where(PROJECT.KEY.eq(projectKey))
            .and(aliveMemberProject(userId)));
  }

  /**
   * {@link #isMemberProject} 의 프로젝트 id 판(WP-2394 리뷰) — 자동 완료 되돌리기가 이슈의 프로젝트에 내가 아직 멤버인지(직접·부서, 삭제 안
   * 됨) 본다. 멤버에서 빠진 사람이 제 제안을 통해 그 프로젝트 이슈 상태를 바꾸지 못하게 한다.
   */
  public boolean isMemberProjectId(long userId, long projectId) {
    return dsl.fetchExists(
        dsl.selectOne()
            .from(PROJECT)
            .where(PROJECT.ID.eq(projectId))
            .and(aliveMemberProject(userId)));
  }

  /** 할 일을 담을 수 있는 프로젝트 조건 — 삭제되지 않았고 내가 멤버(직접·부서)다. 기본값 조회와 담기 검사가 같은 규칙을 쓰게 한 곳에 둔다. */
  private static Condition aliveMemberProject(long userId) {
    return PROJECT.DELETED_AT.isNull().and(ProjectMembership.isMemberOf(PROJECT.ID, userId));
  }

  /** 할 일 담기 프로젝트를 저장한다. 행이 없으면 작성 방식 기본값 DOCK 으로 새로 만든다(compose_mode NOT NULL). */
  public void upsertTodoProjectId(long userId, long projectId) {
    dsl.insertInto(MAIL_USER_SETTING)
        .set(MAIL_USER_SETTING.USER_ID, userId)
        .set(MAIL_USER_SETTING.COMPOSE_MODE, "DOCK")
        .set(MAIL_USER_SETTING.TODO_PROJECT_ID, projectId)
        .onConflict(MAIL_USER_SETTING.TENANT_ID, MAIL_USER_SETTING.USER_ID)
        .doUpdate()
        .set(MAIL_USER_SETTING.TODO_PROJECT_ID, projectId)
        .set(MAIL_USER_SETTING.UPDATED_AT, DSL.currentOffsetDateTime())
        .execute();
  }

  /** 작성 방식을 넣거나 덮어쓴다(테넌트·사용자당 한 행). 덮어쓸 때 updated_at 은 지금으로 바꾼다. */
  public void upsertComposeMode(long userId, String mode) {
    dsl.insertInto(MAIL_USER_SETTING)
        .set(MAIL_USER_SETTING.USER_ID, userId)
        .set(MAIL_USER_SETTING.COMPOSE_MODE, mode)
        .onConflict(MAIL_USER_SETTING.TENANT_ID, MAIL_USER_SETTING.USER_ID)
        .doUpdate()
        .set(MAIL_USER_SETTING.COMPOSE_MODE, mode)
        .set(MAIL_USER_SETTING.UPDATED_AT, DSL.currentOffsetDateTime())
        .execute();
  }
}
