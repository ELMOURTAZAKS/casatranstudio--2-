# ── Stage 1: install all deps (including build tools for native extensions) ──
FROM python:3.11-slim AS builder

WORKDIR /build

RUN apt-get update && apt-get install -y --no-install-recommends \
    build-essential \
    libgomp1 \
    && rm -rf /var/lib/apt/lists/*

COPY ml_service/requirements.txt ./requirements.txt

# Install only production dependencies (exclude test/lint/type-check tools)
RUN pip install --no-cache-dir --prefix=/install \
    fastapi \
    uvicorn \
    xgboost \
    numpy \
    pydantic \
    ortools \
    pymongo \
    pandas \
    scikit-learn \
    optuna \
    simpy \
    networkx \
    httpx

# ── Stage 2: runtime — no build tools, no test deps, no source tests ─────────
FROM python:3.11-slim

RUN apt-get update && apt-get install -y --no-install-recommends \
    libgomp1 \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# Copy only the installed packages from the builder
COPY --from=builder /install /usr/local

# Copy only the production source files (not tests/, demo/, __pycache__)
COPY ml_service/__init__.py \
     ml_service/app.py \
     ml_service/bunching.py \
     ml_service/terminal_eta.py \
     ml_service/optimizer.py \
     ml_service/provenance.py \
     ml_service/mongo_loader.py \
     ml_service/train_models.py \
     ./ml_service/

COPY ml_service/artifacts ./ml_service/artifacts

EXPOSE 8000

CMD ["uvicorn", "ml_service.app:app", "--host", "0.0.0.0", "--port", "8000"]
