# workplace-stt 이미지 (WP-3443) — Mac 없이 CPU Pod 에서 회의 녹음을 글로 바꾼다(faster-whisper + pyannote).
#
# 스테이지(workplace-converter 와 같은 틀):
#   lock      — 빌드 머신 네이티브 플랫폼에서 uv.lock 의 cpu extra 를 해시 고정 requirements 로 내보낸다(런타임·dev 두 벌)
#   os        — DHI 데비안 베이스 + 시스템 python3·tini·libgomp1(build·runtime·test 공통)
#   build     — os + pip 로 lock 의 런타임 requirements 를 venv(/app/.venv)에 설치(해시 검증)
#   build-dev — build venv 에 dev 그룹(pytest·httpx) 추가
#   base      — os + 실행 환경(runtime·test 공통)
#   test      — base + dev 의존 venv + tests/ 로 `pytest -q`(가짜 엔진·스텁) — `--target test` 빌드 성공 = 전체 통과(기본 빌드는 시험을 돌리지 않는다)
#   runtime   — base + 런타임 venv + app/. 맨 끝에 두어 `docker build` 기본 타깃이 된다
#
# 소리는 PyAV 휠에 든 라이브러리가 읽으므로 ffmpeg 를 깔지 않는다. 화자 구분에는 파형을 넘기므로 pyannote 의
# torchcodec 이 FFmpeg 공유 라이브러리를 못 찾아 내는 경고는 무해하다.
# 모델은 이미지에 넣지 않는다 — 첫 기동 때 HF_HOME(볼륨)에 받는다.

# === lock: uv.lock → 해시 고정 requirements (빌드 머신 네이티브 플랫폼에서만 실행) ===
# uv 를 대상 플랫폼 에뮬레이션에서 돌리면 세그폴트가 나므로(WP-437) lock 해석만 네이티브로 하고 설치는 pip 가 맡는다.
FROM --platform=$BUILDPLATFORM dhi.io/python:3.12-debian13-dev AS lock

WORKDIR /app

RUN pip install --no-cache-dir uv==0.11.10

COPY pyproject.toml uv.lock ./
# --extra cpu: Linux CPU 엔진 의존(CUDA 없는 torch 포함). --no-emit-project: app/ 은 소스 그대로 복사한다.
RUN uv export --frozen --no-dev --extra cpu --no-emit-project -o requirements.txt \
    && uv export --frozen --only-dev --no-emit-project -o requirements-dev.txt

# === os: 런타임 시스템 구성 (build·runtime·test 공통) ===
FROM dhi.io/debian-base:trixie-dev AS os

# 시스템 python3(데비안 3.13) + tini + libgomp1(OpenMP 런타임) + ca-certificates(모델 내려받기).
RUN apt-get update && apt-get install --no-install-recommends -y \
      python3 tini ca-certificates libgomp1 \
    && rm -rf /var/lib/apt/lists/*

# === build: 런타임 의존 venv ===
FROM os AS build

WORKDIR /app

# pip 는 이 빌드 스테이지에만 둔다(runtime 은 os 에서 갈라지므로 pip 가 들어가지 않는다).
RUN apt-get update && apt-get install --no-install-recommends -y python3-pip \
    && rm -rf /var/lib/apt/lists/*

# --require-hashes: lock 의 해시와 다른 배포물을 거부한다. torch 계열(+cpu)은 PyPI 에 없어 pytorch CPU 색인을 더한다.
COPY --from=lock /app/requirements.txt ./
RUN python3 -m venv --without-pip /app/.venv \
    && pip --python /app/.venv/bin/python install --no-cache-dir --require-hashes \
         --extra-index-url https://download.pytorch.org/whl/cpu -r requirements.txt

# === build-dev: test 스테이지용 dev 의존 추가 ===
FROM build AS build-dev
COPY --from=lock /app/requirements-dev.txt ./
RUN pip --python /app/.venv/bin/python install --no-cache-dir --require-hashes -r requirements-dev.txt

# === base: runtime·test 공통 레이어 ===
FROM os AS base

WORKDIR /app

# 작업 데이터·모델 캐시 자리. nonroot(UID 65532)가 쓸 수 있게 만들어 둔다(빈 볼륨을 붙이면 이 소유권을 따른다).
RUN mkdir -p /data/jobs /data/models && chown -R 65532:65532 /data

# 운영은 readOnlyRootFilesystem + /tmp emptyDir 전제 — 홈(라이브러리 캐시·설정)과 임시 파일을 /tmp 로 몬다.
ENV HOME=/tmp TMPDIR=/tmp PATH="/app/.venv/bin:$PATH" PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1

EXPOSE 7100

# tini 를 PID 1 로 두어 종료 신호를 전달하고 자식 프로세스를 회수한다.
ENTRYPOINT ["/usr/bin/tini", "--"]

# === test: 전체 테스트 (`--target test` 빌드 성공 = PASS, 기본 빌드는 시험을 돌리지 않는다) ===
FROM base AS test

COPY --from=build-dev --chown=65532:65532 /app/.venv /app/.venv
COPY --chown=65532:65532 pyproject.toml ./
COPY --chown=65532:65532 app ./app
COPY --chown=65532:65532 tests ./tests
# 시험이 직접 부르는 스크립트(Mac 환경 파일 생성·변환 비교) — test 스테이지에만 둔다.
COPY --chown=65532:65532 scripts/write_env.sh scripts/compare.py ./scripts/

USER 65532
# 캐시 플러그인은 /app 에 .pytest_cache 를 쓰려 하므로 끈다(운영과 같은 쓰기 제약 유지)
RUN pytest -q -p no:cacheprovider

# === runtime (기본 타깃) ===
FROM base AS runtime

COPY --from=build --chown=65532:65532 /app/.venv /app/.venv
COPY --chown=65532:65532 app ./app

# 엔진·데이터·모델 캐시 위치. 시험이 가짜 엔진·임시 폴더를 쓰도록 base 가 아니라 여기에 둔다.
ENV STT_ENGINE=faster-whisper STT_DATA_DIR=/data/jobs HF_HOME=/data/models

USER 65532

# 릴리스 버전·커밋(WP-436) — 빌드 인자가 바뀌어도 위 레이어 캐시가 깨지지 않도록 스테이지 맨 끝에 둔다.
ARG APP_VERSION=dev
ARG GIT_SHA=dev
ENV APP_VERSION=$APP_VERSION GIT_SHA=$GIT_SHA
LABEL org.opencontainers.image.version=$APP_VERSION \
      org.opencontainers.image.revision=$GIT_SHA \
      org.opencontainers.image.source=https://gitlab.iacloud.kr/iacloud/smart-workplace

CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "7100"]
