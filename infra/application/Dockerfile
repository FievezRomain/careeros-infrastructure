FROM python:3.14-slim-bookworm AS api
ARG SERVICE
WORKDIR /app
RUN pip install --no-cache-dir uv==0.13.9
COPY services/${SERVICE}/pyproject.toml services/${SERVICE}/uv.lock services/${SERVICE}/README.md ./
COPY services/${SERVICE}/src ./src
RUN uv sync --locked --no-dev --no-editable --python /usr/local/bin/python
ENV PATH="/app/.venv/bin:${PATH}" PYTHONUNBUFFERED=1 PYTHONDONTWRITEBYTECODE=1
USER 10001:10001
ENTRYPOINT ["uvicorn", "--factory", "--host", "127.0.0.1", "--no-access-log"]

FROM node:22-bookworm-slim AS frontend
WORKDIR /app
COPY apps/web/package.json apps/web/package-lock.json ./
RUN npm ci
COPY apps/web/index.html apps/web/tsconfig.json apps/web/vite.config.ts ./
COPY apps/web/src ./src
ENV VITE_OIDC_AUTHORITY=http://localhost:8081/realms/careeros \
    VITE_OIDC_CLIENT_ID=careeros-local-web \
    VITE_OIDC_REDIRECT_URI=http://localhost:3000/auth/callback \
    VITE_OIDC_POST_LOGOUT_REDIRECT_URI=http://localhost:3000/sign-in \
    VITE_PROFILE_API_BASE_URL=http://localhost:3000/api/profile
RUN npm run build

FROM nginx:1.31.10 AS web
COPY --from=frontend /app/dist /usr/share/nginx/html
COPY infrastructure/infra/application/nginx.conf /etc/nginx/conf.d/default.conf
