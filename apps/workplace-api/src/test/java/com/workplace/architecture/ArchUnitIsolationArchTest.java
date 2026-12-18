package com.workplace.architecture;

import static com.tngtech.archunit.lang.syntax.ArchRuleDefinition.noClasses;

import com.tngtech.archunit.core.importer.ImportOption;
import com.tngtech.archunit.junit.AnalyzeClasses;
import com.tngtech.archunit.junit.ArchTest;
import com.tngtech.archunit.lang.ArchRule;

/**
 * ArchUnit 은 {@code com.workplace.architecture} 패키지의 테스트에서만 쓴다(WP-2994).
 *
 * <p>이 패키지만 별도 JVM 의 {@code archTest} 로 돌고, 나머지는 Spring 컨텍스트 캐시를 쥔 {@code test} 포크에서 돈다 — 거기서
 * ArchUnit 전체 임포트를 하면 같은 힙에서 OOM 이 난다.
 *
 * <p>이 규칙이 막는 것은 ArchUnit 의존뿐이다 — architecture 패키지 밖의 다른 무거운 테스트는 막지 않는다. 거꾸로 architecture 패키지에는
 * {@code IntegrationTestBase} 를 상속한 테스트(Spring 컨텍스트·Testcontainers)를 두지 않는다 — archTest 는 포크 하나·컨텍스트
 * 없는 가벼운 검사로 설계돼, 거기 두면 test 에서 빠지고 archTest 를 느리게 한다.
 */
@AnalyzeClasses(packages = "com.workplace", importOptions = ImportOption.OnlyIncludeTests.class)
public class ArchUnitIsolationArchTest {

  @ArchTest
  static final ArchRule archUnit_은_architecture_패키지에서만_쓴다 =
      noClasses()
          .that()
          .resideOutsideOfPackage("com.workplace.architecture..")
          .should()
          .dependOnClassesThat()
          .resideInAPackage("com.tngtech.archunit..")
          .because(
              "ArchUnit 전체 임포트는 컨텍스트 캐시와 같은 힙에서 OOM 을 낸다(WP-2994) — com.workplace.architecture 패키지(archTest 태스크)에 둔다");
}
