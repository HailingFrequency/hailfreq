# Linux/amd64. The standalone bridge needs Synapse + PostgreSQL, not all extras.
FROM docker.io/library/python@sha256:2dafa4c95926379dcc636436837cce19e084c7c42cf65f141e011529febca06e AS python-base
RUN apk add --no-cache --upgrade \
      apk-tools=3.0.15-r0 libapk=3.0.15-r0 musl=1.2.6-r9 musl-utils=1.2.6-r9 \
      busybox=1.38.0-r13 busybox-binsh=1.38.0-r13 ssl_client=1.38.0-r13 sqlite-libs=3.54.1-r2 \
      libgcc=15.2.0-r9 libstdc++=15.2.0-r9 libpq=19.0-r1

FROM python-base AS builder
RUN apk add --no-cache gcc=15.2.0-r9 musl-dev=1.2.6-r9 libpq-dev=19.0-r1
WORKDIR /build
COPY builder.lock requirements.lock ./
ENV PIP_DISABLE_PIP_VERSION_CHECK=1 PIP_NO_CACHE_DIR=1
RUN python -IB -m pip install --require-hashes --only-binary=:all: --no-deps -r builder.lock && \
    python -IB -m pip download --require-hashes --no-build-isolation --no-deps --dest /downloads -r requirements.lock
# Build psycopg2 against system libpq, not a wheel with a second OpenSSL.
RUN --network=none python -IB -m pip wheel --no-index --find-links=/downloads \
       --require-hashes --no-deps --no-build-isolation --wheel-dir=/wheels -r requirements.lock && \
    python -IB -m venv --without-pip /opt/venv && \
    python -IB -m pip --python /opt/venv install --no-index --no-deps --no-compile /wheels/*.whl && \
    python -IB -m pip --python /opt/venv check

FROM python-base AS runtime
# Drop the system installer and its bundled bootstrap wheel. Retain package metadata for SBOMs.
RUN --network=none python -IB -m pip uninstall --yes pip && \
    python -IB -c "import ensurepip, pathlib, shutil; shutil.rmtree(pathlib.Path(ensurepip.__file__).parent)"
COPY --from=builder /opt/venv /opt/venv
ENV PATH="/opt/venv/bin:${PATH}" HOME=/tmp
ARG REVISION
ARG VERSION
LABEL org.opencontainers.image.title="Hailing Frequency bridge" \
      org.opencontainers.image.source="https://github.com/HailingFrequency/hailfreq" \
      org.opencontainers.image.revision="${REVISION}" \
      org.opencontainers.image.version="${VERSION}" \
      org.opencontainers.image.licenses="AGPL-3.0-or-later" \
      org.opencontainers.image.base.name="docker.io/library/python:3.13-alpine3.25" \
      org.opencontainers.image.base.digest="sha256:2dafa4c95926379dcc636436837cce19e084c7c42cf65f141e011529febca06e"
COPY --chmod=0444 init.py serve.py hail_links.py hail_roles.py hail_layout.py hail_policy.py hail_registration.py /opt/hail/
RUN --network=none chmod 0555 /opt/hail
USER 991:991
RUN --network=none python -IB -c "import sys, synapse, psycopg2, yaml; assert synapse.__version__ == '1.167.1'; sys.path.insert(0, '/opt/hail'); import hail_registration, hail_roles, hail_policy, hail_layout, hail_links"
ENTRYPOINT ["python", "-IB", "/opt/hail/serve.py"]
