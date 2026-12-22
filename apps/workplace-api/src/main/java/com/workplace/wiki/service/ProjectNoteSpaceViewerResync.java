package com.workplace.wiki.service;

import com.workplace.global.tenant.TenantContext;
import com.workplace.global.tenant.TenantScopedRunner;
import com.workplace.wiki.repository.ProjectNoteSpaceRepository;
import java.util.List;
import java.util.Objects;
import lombok.extern.slf4j.Slf4j;
import net.javacrumbs.shedlock.spring.annotation.SchedulerLock;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * 보기 전용 조직의 노트 공간 재동기화(WP-3225 리뷰 후속) — 롤링 배포 중 아직 남은 옛 버전 Pod 는 프로젝트 조직 역할을 모르고 노트 공간 조직 행을 늘
 * 편집자(EDITOR)로 맞춘다. 그 사이 멤버 변경이 옛 Pod 에서 처리되면 보기 전용(VIEWER) 조직의 공간 행이 EDITOR 로 되돌아가 배포가 끝난 뒤에도 남는다.
 *
 * <p>그래서 기동 10분 뒤부터 1시간마다 보기 전용 조직을 둔 프로젝트의 공간 멤버를 다시 맞춘다 — 배포가 길어져 옛 Pod 가 늦게 되돌려도 다음 주기에 바로잡힌다.
 *
 * <ul>
 *   <li><b>멱등·조용함</b> — {@link ProjectNoteSpaceService#reconcile} 은 프로젝트 테이블의 원하는 상태와 차이가 없으면 아무것도
 *       하지 않는다(알림·공유 해제 없음). 실제로 되돌려진 행을 고칠 때만 수동 멤버 변경과 같은 부수효과(공간 변경 알림 등)가 난다.
 *   <li><b>대상만</b> — 보기 전용 조직이 있고 공간이 이어진 TEAM·OPEN 프로젝트만 돈다(옛 Pod 가 되돌릴 수 있는 것은 그 조직 행뿐이다).
 *   <li><b>프로젝트마다 짧은 트랜잭션</b> — reconcile 이 잡는 프로젝트 잠금(advisory xact lock)을 그 프로젝트가 끝나면 바로 푼다. 한
 *       테넌트 트랜잭션으로 묶으면 첫 프로젝트 잠금을 테넌트 전체가 끝날 때까지 쥐어 그 프로젝트의 멤버 변경이 멈춘다. 한 프로젝트의 실패는 그 프로젝트만 되돌리고
 *       다음으로.
 *   <li><b>여러 대</b> — @SchedulerLock 으로 한 주기에 한 대만 돈다(WP-165). 노트 공간 백필 잠금은 쓰지 않는다 — 기동 백필과 겹쳐도
 *       테넌트를 건너뛰지 않게.
 *   <li><b>테스트</b> — workplace.scheduling.enabled=false 면 @Scheduled 자체가 등록되지 않는다(WP-80). 테스트는
 *       {@link #resyncTenant} 를 부른다.
 * </ul>
 */
@Slf4j
@Component
public class ProjectNoteSpaceViewerResync {

  private final TenantScopedRunner tenantRunner;
  private final ProjectNoteSpaceRepository projects;
  private final ProjectNoteSpaceService service;

  /** 대상 읽기·프로젝트 하나씩의 트랜잭션 — 이미 트랜잭션 안이면(테스트) 그것에 합류한다. */
  private final TransactionTemplate tx;

  public ProjectNoteSpaceViewerResync(
      TenantScopedRunner tenantRunner,
      ProjectNoteSpaceRepository projects,
      ProjectNoteSpaceService service,
      PlatformTransactionManager txManager) {
    this.tenantRunner = tenantRunner;
    this.projects = projects;
    this.service = service;
    this.tx = new TransactionTemplate(txManager);
  }

  /** 주기 진입점 — 기동 10분 뒤 한 번, 그 뒤 1시간마다. 어떤 실패도 다음 주기를 막지 않는다. */
  @Scheduled(initialDelay = 600_000, fixedDelay = 3_600_000)
  @SchedulerLock(name = "ProjectNoteSpaceViewerResync.tick")
  void tick() {
    try {
      // 테넌트 전체를 한 트랜잭션으로 묶지 않는다 — 프로젝트마다 커밋해 프로젝트 잠금을 바로 푼다.
      tenantRunner.forEachActiveTenantWithoutTx(this::resyncTenant);
    } catch (RuntimeException e) {
      // 테넌트 목록 조회 실패 등 — 다음 주기에 다시 시도한다.
      log.warn("보기 전용 조직 노트 공간 재동기화 실패 — 다음 주기에 다시 시도: {}", e.getClass().getSimpleName());
    }
  }

  /**
   * 테넌트 하나의 대상 프로젝트 공간 멤버를 다시 맞춘다 — 대상을 한 트랜잭션에서 읽고, 프로젝트마다 따로 트랜잭션을 연다.
   *
   * @return 확인한 프로젝트 수(차이가 없어 바꾸지 않은 프로젝트도 센다)
   */
  public int resyncTenant(long tenantId) {
    int n = Objects.requireNonNullElse(TenantContext.callAs(tenantId, this::reconcileTargets), 0);
    if (n > 0) log.debug("보기 전용 조직 노트 공간 재동기화 — tenant={} 확인한 프로젝트 {}개", tenantId, n);
    return n;
  }

  /**
   * 지금 테넌트의 대상을 읽고 프로젝트마다 따로 트랜잭션에서 맞춘다 — 대상 필터는 훑는 양을 줄이는 것일 뿐이다(reconcile 은 차이가 없으면 아무것도 안 한다).
   */
  private int reconcileTargets() {
    List<Long> targets =
        Objects.requireNonNullElse(
            tx.execute(s -> projects.findProjectIdsWithViewerDepartmentSpace()), List.of());
    int done = 0;
    for (Long projectId : targets) {
      try {
        tx.executeWithoutResult(s -> service.reconcile(projectId, null));
        done++;
      } catch (RuntimeException e) {
        // 예외 메시지는 싣지 않는다 — DB 오류 메시지에 값이 섞일 수 있다.
        log.warn(
            "보기 전용 조직 노트 공간 재동기화 건너뜀 — project={} ({})", projectId, e.getClass().getSimpleName());
      }
    }
    return done;
  }
}
