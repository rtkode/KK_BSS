FROM python:3.12-slim AS base
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 UV_COMPILE_BYTECODE=1 UV_LINK_MODE=copy
COPY --from=ghcr.io/astral-sh/uv:0.5.11 /uv /usr/local/bin/uv
WORKDIR /app
COPY pyproject.toml uv.lock ./
RUN uv sync --frozen --no-dev --no-install-project
COPY . .
RUN useradd --system --uid 10001 app && mkdir -p instance media storefronts && chown -R app:app instance media storefronts
USER app
ENV PATH="/app/.venv/bin:$PATH" INSTANCE_DIR=/app/instance MEDIA_DIR=/app/media STOREFRONT_DIR=/app/storefronts
EXPOSE 8000
CMD ["uvicorn", "--factory", "app.main:factory", "--host", "0.0.0.0", "--port", "8000", "--proxy-headers", "--no-server-header", "--forwarded-allow-ips", "*"]
