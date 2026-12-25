package com.workplace.support;

import static org.awaitility.Awaitility.await;

import com.workplace.global.tenant.TenantContext;
import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.util.concurrent.Callable;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.function.IntPredicate;
import org.jooq.DSLContext;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * 행 잠금 경합 통합 테스트의 공용 대기 헬퍼. 시간 단언 없이 "잠금 대기에 들어섰다"·"신호가 왔다" 조건만 기다려, 두 트랜잭션의 순서를 결정적으로 맞춘다(부하에서도 같은
 * 순서).
 */
public final class RowLockWaits {

  private RowLockWaits() {}

  /**
   * waiter 가 행 잠금을 기다리는 상태가 될 때까지 기다린다(최대 10초). 테스트 풀이 작아 풀 밖의 별도 커넥션(컨테이너 소유자 롤)으로 본다 — 풀에서 빌리면
   * waiter 가 커넥션을 못 받아 잠금에 닿지 못할 수 있다. pg_stat_activity 는 다른 롤 세션의 대기 상태를 권한으로 가리므로 롤과 무관하게 보이는
   * pg_locks 를 본다.
   */
  public static void awaitLockWaiter(Future<?> waiter) throws Exception {
    awaitLockWaiters(1, waiter);
  }

  /** {@link #awaitLockWaiter(Future)} 와 같되, 기다리는 세션이 count 개가 될 때까지 — 마지막에 줄을 선 요청이 waiter 다. */
  public static void awaitLockWaiters(int count, Future<?> waiter) throws Exception {
    awaitNotGranted(null, count, waiter);
  }

  /**
   * {@link #awaitLockWaiter(Future)} 와 같되, waiter 가 자기 tx 커넥션에서 알려 준 pg_backend_pid() 의 대기만 본다(최대
   * 10초). DB 전체의 「잠금 못 얻음」 수를 세면 같은 컨테이너를 쓰는 다른 세션의 대기에 속아 순서가 틀어질 수 있어서다. pid 를 알리기 전에 waiter 가
   * 끝나면 그 결과(예외)를 드러내며 실패한다.
   */
  public static void awaitLockWaiter(CompletableFuture<Integer> pid, Future<?> waiter)
      throws Exception {
    int backendPid;
    try {
      backendPid = pid.get(10, TimeUnit.SECONDS);
    } catch (TimeoutException e) {
      // 요청이 예외로 일찍 끝났으면 시간 초과 대신 그 원인을 드러낸다.
      if (waiter.isDone()) throw finishedBeforeLock(waiter);
      throw new AssertionError("요청이 DB 세션을 열지 못했다");
    }
    awaitNotGranted(backendPid, 1, waiter);
  }

  /** 풀 밖의 컨테이너 소유자 롤 커넥션 — 테스트 풀(최대 2)을 두 요청에 남겨 두려고 막는 tx·pg_locks 관측에 쓴다. 호출자가 닫는다. */
  public static Connection ownerConnection() throws Exception {
    var db = PostgresTestContainer.INSTANCE;
    return DriverManager.getConnection(db.getJdbcUrl(), db.getUsername(), db.getPassword());
  }

  /**
   * 그 행을 지금 바로 잠글 수 있는가 — 못 잠그면 누가 쥐고 있다. 풀 밖 연결로 잠가 보고 바로 놓는다.
   *
   * @param nowaitSql {@code ... for update nowait} 처럼 NOWAIT 로 잠그는 select
   * @param ids nowaitSql 의 bind 값(순서대로)
   */
  public static boolean canLock(String nowaitSql, long... ids) {
    try (Connection c = ownerConnection();
        PreparedStatement ps = c.prepareStatement(nowaitSql)) {
      c.setAutoCommit(false);
      for (int i = 0; i < ids.length; i++) {
        ps.setLong(i + 1, ids[i]);
      }
      ps.executeQuery().close();
      c.rollback();
      return true;
    } catch (SQLException e) {
      // 55P03(lock_not_available)만 「누가 쥐고 있다」 — 다른 오류는 테스트 잘못이라 드러낸다.
      if ("55P03".equals(e.getSQLState())) {
        return false;
      }
      throw new IllegalStateException(e);
    } catch (Exception e) {
      throw new IllegalStateException(e);
    }
  }

  /**
   * 그 행을 쥔 풀 밖의 연결을 연다 — 커밋·롤백하거나 닫으면 놓는다. 호출자가 닫는다. 맞는 행이 없으면 실패한다.
   *
   * @param lockSql {@code ... for update} 처럼 잠그는 select
   * @param ids lockSql 의 bind 값(순서대로)
   */
  public static Connection holdingRow(String lockSql, long... ids) {
    try {
      Connection c = ownerConnection();
      c.setAutoCommit(false);
      try (PreparedStatement ps = c.prepareStatement(lockSql)) {
        for (int i = 0; i < ids.length; i++) {
          ps.setLong(i + 1, ids[i]);
        }
        try (ResultSet rs = ps.executeQuery()) {
          if (!rs.next()) throw new AssertionError("쥘 행이 없다: " + lockSql);
        }
      } catch (Throwable t) {
        c.close();
        throw t;
      }
      return c;
    } catch (Exception e) {
      throw new IllegalStateException(e);
    }
  }

  /** 그 advisory lock(classId, id)을 지금 바로 잡을 수 있는가 — 풀 밖 연결로 잡아 보고 롤백해 놓는다. */
  public static boolean canAdvisoryLock(int classId, long id) {
    try (Connection c = ownerConnection();
        PreparedStatement ps = c.prepareStatement("select pg_try_advisory_xact_lock(?, ?)")) {
      c.setAutoCommit(false);
      ps.setInt(1, classId);
      ps.setInt(2, (int) id);
      try (ResultSet rs = ps.executeQuery()) {
        boolean locked = rs.next() && rs.getBoolean(1);
        c.rollback();
        return locked;
      }
    } catch (Exception e) {
      throw new IllegalStateException(e);
    }
  }

  /** 그 세션이 지금 다른 세션의 잠금을 기다리는가 — {@link #race} 의 secondWaiting 조건으로 쓴다(pid 0 은 아직 시작 전이라 false). */
  public static boolean isBlocked(int pid) {
    try (Connection c = ownerConnection();
        PreparedStatement ps = c.prepareStatement("select cardinality(pg_blocking_pids(?)) > 0")) {
      ps.setInt(1, pid);
      try (ResultSet rs = ps.executeQuery()) {
        return rs.next() && rs.getBoolean(1);
      }
    } catch (Exception e) {
      throw new IllegalStateException(e);
    }
  }

  /**
   * 노트 공간의 트리 락({@code WikiPageRepository.lockSpaceTree}, classId 758)을 쥔 풀 밖의 연결을 연다(WP-3458).
   * 커밋·롤백하거나 닫으면 놓는다. 호출자가 닫는다.
   */
  public static Connection holdingWikiSpaceTree(long spaceId) throws Exception {
    Connection c = ownerConnection();
    c.setAutoCommit(false);
    try (PreparedStatement ps = c.prepareStatement("select pg_advisory_xact_lock(758, ?)")) {
      ps.setInt(1, (int) spaceId);
      ps.execute();
    }
    return c;
  }

  /** backendPid 가 null 이면 DB 전체, 아니면 그 세션에서 「잠금 못 얻음」 세션이 count 개가 될 때까지 기다린다(최대 10초). */
  private static void awaitNotGranted(Integer backendPid, int count, Future<?> waiter)
      throws Exception {
    long deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(10);
    String sql =
        "select count(distinct pid) from pg_locks where not granted"
            + (backendPid == null ? "" : " and pid = ?");
    try (Connection c = ownerConnection();
        PreparedStatement ps = c.prepareStatement(sql)) {
      if (backendPid != null) ps.setInt(1, backendPid);
      while (System.nanoTime() < deadline) {
        try (ResultSet rs = ps.executeQuery()) {
          if (rs.next() && rs.getLong(1) >= count) return;
        }
        // 잠금에 닿기 전에 끝났으면 기다릴 이유가 없다 — 결과(예외)를 그대로 보인다.
        if (waiter.isDone()) throw finishedBeforeLock(waiter);
        Thread.sleep(20); // 잠금 대기 진입을 관측하는 폴링 간격 — 조건 대기다.
      }
    }
    throw new AssertionError(
        backendPid == null ? "행 잠금을 기다리는 상태가 되지 않았다" : "세션 " + backendPid + " 이 잠금 대기에 들어서지 않았다");
  }

  /** waiter 가 잠금 대기에 닿기 전에 끝났음을 알리는 오류 — 결과가 예외면 원인으로 달아 보인다. */
  private static AssertionError finishedBeforeLock(Future<?> waiter) throws Exception {
    Object result = waiter.get();
    return new AssertionError("잠금 대기 전에 끝났다: " + result, result instanceof Throwable t ? t : null);
  }

  /** 잠금을 쥔 쪽이 release 신호를 기다린다(최대 10초). 신호가 오지 않으면 테스트를 실패시킨다. */
  public static void awaitQuietly(CountDownLatch latch) {
    try {
      if (!latch.await(10, TimeUnit.SECONDS)) throw new AssertionError("release 신호가 오지 않았다");
    } catch (InterruptedException e) {
      Thread.currentThread().interrupt();
      throw new AssertionError(e);
    }
  }

  /**
   * first 를 트랜잭션 안에서 실행하고 커밋 전에 멈춘 뒤 second 를 보내, second 가 그 잠금을 기다리는 것을 확인한 뒤 first 를 커밋시킨다.
   * second 의 결과(값 또는 예외)를 돌려준다. 두 스레드 모두 tenantId 컨텍스트로 돈다. 잠금 경합 통합 테스트(WP-1951·WP-820)의 공용 하네스.
   */
  public static Object race(
      PlatformTransactionManager txManager, long tenantId, Runnable first, Callable<Object> second)
      throws Exception {
    return hold(txManager, tenantId, first, second, false, RowLockWaits::awaitLockWaiter);
  }

  /**
   * {@link #race(PlatformTransactionManager, long, Runnable, Callable)} 와 같되 second 의 잠금 대기를 DB 전체가
   * 아니라 second 가 알려 주는 세션(secondPid)으로 좁혀 확인한다. second 는 자기 tx 안에서 pg_backend_pid() 를 secondPid 로
   * 알려야 한다.
   */
  public static Object race(
      PlatformTransactionManager txManager,
      long tenantId,
      Runnable first,
      Callable<Object> second,
      CompletableFuture<Integer> secondPid)
      throws Exception {
    return hold(txManager, tenantId, first, second, false, f2 -> awaitLockWaiter(secondPid, f2));
  }

  /**
   * {@link #race} 와 같은 순서(first 가 커밋 전에 멈춤 → second 가 잠금을 기다림 확인 → first 마무리)이되 first 를 커밋하지 않고
   * 롤백한다. 경합 상대가 끝내 커밋되지 않는 경우(WP-2552 복원 이름 경합의 롤백 쪽)를 재현한다.
   */
  public static Object raceRollingBack(
      PlatformTransactionManager txManager, long tenantId, Runnable first, Callable<Object> second)
      throws Exception {
    return hold(txManager, tenantId, first, second, true, RowLockWaits::awaitLockWaiter);
  }

  /**
   * first 를 트랜잭션 안에서 실행하고 커밋 전에 멈춘 채로 second 를 보내, second 가 그 잠금을 기다리지 않고 5초 안에 끝난 결과(값 또는 예외)를
   * 돌려준다(끝나지 않으면 TimeoutException). 잠금을 잡지 않아야 하는 호출(권한 없는 호출자 등)을 확인하는 데 쓴다. 결과를 받은 뒤 first 를
   * 커밋시킨다.
   */
  public static Object whileHolding(
      PlatformTransactionManager txManager, long tenantId, Runnable first, Callable<Object> second)
      throws Exception {
    return hold(txManager, tenantId, first, second, false, null);
  }

  /**
   * {@link #race} 와 같은 순서이되 「second 가 기다린다」를 호출자가 정한 조건으로 확인한다(WP-3339) — 특정 advisory lock 처럼 기본
   * 확인(「못 얻은 잠금 있음」)보다 좁게 보거나, {@code pg_blocking_pids} 처럼 다르게 볼 때 쓴다. second 는 트랜잭션 안에서 돌고 그 세션의
   * pid 가 조건에 넘어간다. second 가 예외를 던지면 롤백하고 예외를 결과로 돌려준다.
   *
   * @param dsl second 의 트랜잭션에 참여해 pid 를 읽는 DSLContext
   * @param secondWaiting 그 pid 의 세션이 지금 기다리는 중인가 — 호출 스레드가 반복해서 부른다(second 가 시작하기 전에는 pid 0)
   * @param description second 가 기다리지 않고 끝났을 때의 실패 설명
   */
  public static Object race(
      PlatformTransactionManager txManager,
      long tenantId,
      Runnable first,
      Callable<Object> second,
      DSLContext dsl,
      IntPredicate secondWaiting,
      String description)
      throws Exception {
    AtomicInteger pid = new AtomicInteger();
    // pid 조회와 second 호출을 같은 트랜잭션에 묶어 관찰하는 DB 연결이 바뀌지 않게 한다.
    Callable<Object> inTransaction =
        () ->
            new TransactionTemplate(txManager)
                .execute(
                    st -> {
                      pid.set(dsl.fetchOne("SELECT pg_backend_pid()").get(0, Integer.class));
                      try {
                        return second.call();
                      } catch (Exception e) {
                        // 서비스의 예외를 결과로 돌려주되 실패한 작업은 반드시 롤백한다.
                        st.setRollbackOnly();
                        return e;
                      }
                    });
    Waiting waiting =
        f2 -> {
          await()
              .pollInSameThread()
              .atMost(10, TimeUnit.SECONDS)
              .until(() -> f2.isDone() || secondWaiting.test(pid.get()));
          // second 가 먼저 끝났으면 잠금이 빠진 것이다 — 그 결과(예외면 원인)를 함께 보인다.
          if (f2.isDone()) throw new AssertionError(description, finishedBeforeLock(f2));
        };
    return hold(txManager, tenantId, first, inTransaction, false, waiting);
  }

  /**
   * {@link #race} 와 같되, second 가 다른 세션의 잠금에 막힌 순간 whileBlocked 를 한 번 부른다 — 기다리는 동안 무엇을 쥐고 있는지 볼 때
   * 쓴다.
   */
  public static Object raceWhileBlocked(
      PlatformTransactionManager txManager,
      long tenantId,
      Runnable first,
      Callable<Object> second,
      DSLContext dsl,
      Runnable whileBlocked)
      throws Exception {
    return race(
        txManager,
        tenantId,
        first,
        second,
        dsl,
        pid -> {
          if (!isBlocked(pid)) return false;
          whileBlocked.run();
          return true;
        },
        "잠금을 기다리지 않고 끝났다");
  }

  /** request 를 tenantId 컨텍스트로 실행해 값 또는 예외를 돌려준다 — 겹침 테스트의 두 번째 스레드가 쓴다. */
  public static Object resultAs(long tenantId, Callable<Object> request) {
    TenantContext.set(tenantId);
    try {
      return request.call();
    } catch (Exception e) {
      return e;
    } finally {
      TenantContext.clear();
    }
  }

  /** second 가 first 의 잠금을 기다리는 상태가 될 때까지 기다리고, 그러지 않으면 실패한다. */
  private interface Waiting {
    void await(Future<?> second) throws Exception;
  }

  /**
   * race·raceRollingBack·whileHolding 의 공용 몸체 — first 를 커밋 전에 멈춰 잠금을 쥐게 한 뒤 second 를 보낸다. waiting 이
   * 있으면 그것으로 second 의 잠금 대기를 확인한 뒤 first 를 커밋시키고 second 결과를, 없으면(null) first 가 잠금을 쥔 동안 second 결과를
   * 먼저 받고 first 를 커밋시킨다.
   */
  private static Object hold(
      PlatformTransactionManager txManager,
      long tenantId,
      Runnable first,
      Callable<Object> second,
      boolean rollbackFirst,
      Waiting waiting)
      throws Exception {
    CountDownLatch firstDone = new CountDownLatch(1);
    CountDownLatch release = new CountDownLatch(1);
    ExecutorService pool = Executors.newFixedThreadPool(2);
    try {
      Future<?> f1 =
          pool.submit(
              () -> {
                TenantContext.set(tenantId);
                try {
                  new TransactionTemplate(txManager)
                      .executeWithoutResult(
                          st -> {
                            first.run();
                            firstDone.countDown();
                            // 커밋 전에 멈춰 잠금을 쥔 채 second 가 그 잠금을 기다릴 때까지 둔다.
                            // 상한은 main 의 잠금 대기 확인(최대 10초)보다 넉넉히 — 놓아 주기 전에 먼저 풀려 순서가 바뀌지 않게.
                            try {
                              if (!release.await(30, TimeUnit.SECONDS)) {
                                throw new AssertionError("release 신호가 오지 않았다");
                              }
                            } catch (InterruptedException e) {
                              Thread.currentThread().interrupt();
                              throw new AssertionError(e);
                            }
                            // rollbackFirst 면 커밋하지 않고 되돌린다(raceRollingBack, WP-2552).
                            if (rollbackFirst) st.setRollbackOnly();
                          });
                } finally {
                  TenantContext.clear();
                }
              });
      // first 가 커밋 전 멈춤에 닿지 못했으면(예외·지연) 순서를 보장할 수 없다 — 결과를 버리지 않고 그 이유로 실패한다(WP-1647).
      if (!firstDone.await(30, TimeUnit.SECONDS)) {
        if (f1.isDone()) f1.get();
        throw new AssertionError("first 가 커밋 전 멈춤에 닿지 못했다");
      }
      Future<Object> f2 = pool.submit(() -> resultAs(tenantId, second));
      if (waiting == null) {
        // first 가 잠금을 쥔 채이므로, second 가 그 잠금을 기다리면 여기서 시간 초과로 실패한다.
        Object result = f2.get(5, TimeUnit.SECONDS);
        release.countDown();
        f1.get(20, TimeUnit.SECONDS);
        return result;
      }
      // second 가 first 의 잠금을 실제로 기다리는 상태가 된 뒤에 first 를 커밋시킨다 — sleep 으로 가정하면 부하에서 순서가
      // 어긋난다(WP-1646·1647).
      waiting.await(f2);
      release.countDown();
      f1.get(20, TimeUnit.SECONDS);
      return f2.get(20, TimeUnit.SECONDS);
    } finally {
      release.countDown();
      pool.shutdownNow();
      pool.awaitTermination(30, TimeUnit.SECONDS);
    }
  }
}
