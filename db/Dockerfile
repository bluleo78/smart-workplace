# dhi.io/postgres:18-debian13 (hardened runtime, 빌드도구 없음)엔 pgvector 미포함.
# -dev 이미지에서 소스 빌드 후 런타임 이미지로 산출물만 복사(멀티스테이지).
#
# 빌드(-dev)·런타임 이미지는 같은 PG 마이너 릴리스로 태그+digest 고정한다(WP-81).
# 떠다니는 18-debian13 태그는 2026-09 에 설치 레이아웃이 /opt/postgresql/18 → /usr/lib/postgresql/18
# 로 바뀌었고, 두 이미지를 다른 시점에 받으면 레이아웃·ABI 가 어긋날 수 있다.
# 올릴 때는 두 값을 같은 릴리스로 함께 교체한다(digest: docker buildx imagetools inspect <image>).
# DHI 는 같은 태그를 보안 수정으로 다시 빌드한다 — digest 를 고정했으므로 마이너가 그대로여도 digest 를 따로 올려야 수정이 들어온다
# (WP-2863: 18.7 의 12-12 재빌드로 glibc 2.41-12+deb13u6·openssl 3.5.10 을 받음).
ARG PG_BUILD_IMAGE=dhi.io/postgres:18.7-debian13-dev@sha256:c66d51c4e58f90689b74f70c98a8b97777765ddb74901b07bd43aabaf32dc210
ARG PG_RUNTIME_IMAGE=dhi.io/postgres:18.7-debian13@sha256:932602a621bc7cfe5b717cf51ea28393bd31e9aff2270cced05177ee44279d7c

FROM ${PG_BUILD_IMAGE} AS build

ARG PGVECTOR_VERSION=0.8.5

USER root
# postgresql-server-dev-18: 서버 헤더(postgres.h). 18.6 -dev 에는 들어 있었지만 18.7 -dev 부터 빠져 따로 설치한다(WP-2447).
# 버전은 베이스에 깔린 postgresql-18 과 같은 판으로 맞춘다 — 헤더와 서버 판이 다르면 확장 ABI 가 어긋날 수 있다.
RUN apt-get update && apt-get install -y --no-install-recommends \
    build-essential git ca-certificates \
    "postgresql-server-dev-18=$(dpkg-query -W -f='${Version}' postgresql-18)" \
    && rm -rf /var/lib/apt/lists/*

RUN git clone --branch v${PGVECTOR_VERSION} --depth 1 https://github.com/pgvector/pgvector.git /tmp/pgvector
WORKDIR /tmp/pgvector
# with_llvm=no: JIT용 LLVM bitcode(clang) 빌드 스킵 — 이미지에 clang 미포함, 확장 동작엔 불필요
# OPTFLAGS="": pgvector 기본 -march=native 제거. 이미지는 빌드 머신(맥 buildx/QEMU 또는 CI 러너)에서 amd64 로 빌드하는데,
# 빌드 CPU 에 맞춘 명령어가 운영 호스트에 없으면 런타임 SIGILL 이 난다(이식성 위해 CPU 튜닝 해제).
RUN make PG_CONFIG=/opt/postgresql/18/bin/pg_config with_llvm=no OPTFLAGS="" \
    && make install PG_CONFIG=/opt/postgresql/18/bin/pg_config with_llvm=no OPTFLAGS="" DESTDIR=/tmp/pgvector-out

# 설치 위치를 경로로 박아두지 않고 pg_config 로 읽어 고정 스테이징 경로에 모은다.
# 베이스 이미지 레이아웃이 바뀌어도(WP-81) 런타임 COPY 는 영향받지 않는다.
RUN PKGLIB="/tmp/pgvector-out$(/opt/postgresql/18/bin/pg_config --pkglibdir)" \
    && SHARE="/tmp/pgvector-out$(/opt/postgresql/18/bin/pg_config --sharedir)" \
    && mkdir -p /tmp/pgvector-stage/lib /tmp/pgvector-stage/extension \
    && cp "$PKGLIB/vector.so" /tmp/pgvector-stage/lib/ \
    && cp "$SHARE"/extension/vector* /tmp/pgvector-stage/extension/

FROM ${PG_RUNTIME_IMAGE}

# 런타임 이미지의 /opt/postgresql/18/{lib,share} 는 실제 설치 위치를 가리키므로(디렉터리든 심볼릭 링크든) 그대로 쓴다.
COPY --from=build /tmp/pgvector-stage/lib/vector.so /opt/postgresql/18/lib/vector.so
COPY --from=build /tmp/pgvector-stage/extension/ /opt/postgresql/18/share/extension/
