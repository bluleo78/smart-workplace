package com.workplace.architecture;

import static com.tngtech.archunit.lang.syntax.ArchRuleDefinition.noClasses;

import com.tngtech.archunit.core.importer.ImportOption;
import com.tngtech.archunit.junit.AnalyzeClasses;
import com.tngtech.archunit.junit.ArchTest;
import com.tngtech.archunit.lang.ArchRule;

/**
 * 노트 녹음(wiki.recording)은 드라이브를 직접 import 하지 않는다(WP-3231) — 저장 공간 잠금·한도 검사는 공용 포트 {@code
 * file.api.StorageQuotaGuard} 로 한다(CLAUDE.md 「새 도메인 모듈」 원칙).
 */
@AnalyzeClasses(packages = "com.workplace", importOptions = ImportOption.DoNotIncludeTests.class)
public class WikiRecordingBoundaryArchTest {

  @ArchTest
  static final ArchRule 노트_녹음은_드라이브를_직접_쓰지_않는다 =
      noClasses()
          .that()
          .resideInAPackage("com.workplace.wiki.recording..")
          .should()
          .dependOnClassesThat()
          .resideInAPackage("com.workplace.drive..");
}
