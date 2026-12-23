# === Stage 1: Build ===
# 빌드 스테이지는 최종 이미지에 남지 않으므로 stock 이미지를 쓴다 — 하드닝은
# 출하되는 런타임 스테이지에만 적용한다 (정책 A: 런타임만 DHI).
FROM --platform=$BUILDPLATFORM eclipse-temurin:21-jdk AS build

# 래퍼 클라이언트(gradlew)의 힙일 뿐이고, 빌드를 돌리는 데몬의 힙은 gradle.properties 가 정한다.
ENV GRADLE_OPTS="-Xmx512m"
WORKDIR /app

# 의존성 캐싱을 위해 wrapper와 빌드 파일 먼저 복사
COPY gradle/ gradle/
# lombok.config 도 함께 — 없으면 @RequiredArgsConstructor 생성자에 필드의 @Value·@Qualifier 가 옮겨지지 않아
# 이미지에서만 기동이 깨진다(v0.9.69 SmtpMailTransport 「bean of type 'int'」).
# gradle.properties 도 함께 — 빠지면 --no-daemon 이 띄우는 일회용 데몬에 데몬 힙 설정이 닿지 않는다(WP-3269).
COPY gradlew build.gradle.kts settings.gradle.kts gradle.properties lombok.config ./
RUN chmod +x gradlew && ./gradlew dependencies --no-daemon || true

COPY src/ src/

# 코드젠 결과(src/main/generated)는 커밋되어 있으므로 generateJooq(DB 필요) 제외.
RUN ./gradlew bootJar -x test -x generateJooq --no-daemon

# === Stage 2: Runtime ===
# DHI 하드닝 런타임(distroless) — shell/패키지매니저 없음, nonroot(UID 65532) 기본.
# curl 등 진단 도구는 없다(healthcheck 는 compose 에서 제거). 현장 진단은 Docker Debug 사이드카로 수행.
FROM dhi.io/eclipse-temurin:21-debian13

WORKDIR /app
# distroless라 RUN chown 불가 → COPY 시 nonroot(65532) 소유로 복사
COPY --from=build --chown=65532:65532 /app/build/libs/*.jar app.jar
USER 65532

EXPOSE 9090

# 릴리스 버전·커밋(WP-436) — 빌드 인자가 바뀌어도 위 레이어 캐시가 깨지지 않도록 스테이지 맨 끝에 둔다.
# ENV 는 /actuator/info 가 읽고, LABEL 은 이미지 메타데이터로 버전을 식별한다.
ARG APP_VERSION=dev
ARG GIT_SHA=dev
ENV APP_VERSION=$APP_VERSION GIT_SHA=$GIT_SHA
LABEL org.opencontainers.image.version=$APP_VERSION \
      org.opencontainers.image.revision=$GIT_SHA \
      org.opencontainers.image.source=https://gitlab.iacloud.kr/iacloud/smart-workplace

ENTRYPOINT ["java", "-jar", "app.jar"]
