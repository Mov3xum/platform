FROM alpine:3.20

# Samma version som live (CLAUDE.md § 63). Sänk ALDRIG versionen mot en
# befintlig pb_data — en nedgradering kan göra databasen oläsbar. Live kör
# 0.39.3 (Coolifys standard-image följde :latest); hooksen är testade mot den.
ARG PB_VERSION=0.39.3

RUN apk add --no-cache \
        ca-certificates \
        unzip \
                wget \
    && wget -O /tmp/pb.zip \
        "https://github.com/pocketbase/pocketbase/releases/download/v${PB_VERSION}/pocketbase_${PB_VERSION}_linux_amd64.zip" \
    && unzip /tmp/pb.zip -d /pb \
    && rm /tmp/pb.zip \
    && chmod +x /pb/pocketbase

RUN mkdir -p /pb/pb_migrations /pb/pb_migrations_off /pb/pb_hooks
COPY . /tmp/build_context
RUN if [ -d /tmp/build_context/backend/pocketbase-schema/migrations ]; then \
            cp -R /tmp/build_context/backend/pocketbase-schema/migrations/. /pb/pb_migrations/; \
        elif [ -d /tmp/build_context/migrations ]; then \
            cp -R /tmp/build_context/migrations/. /pb/pb_migrations/; \
        else \
            echo "migrations directory not found in build context" && exit 1; \
        fi \
        && if [ -d /tmp/build_context/backend/pocketbase-schema/hooks ]; then \
            cp -R /tmp/build_context/backend/pocketbase-schema/hooks/. /pb/pb_hooks/; \
        elif [ -d /tmp/build_context/hooks ]; then \
            cp -R /tmp/build_context/hooks/. /pb/pb_hooks/; \
        fi \
        && if [ -f /tmp/build_context/backend/pocketbase-schema/docker-entrypoint.sh ]; then \
            cp /tmp/build_context/backend/pocketbase-schema/docker-entrypoint.sh /pb/docker-entrypoint.sh; \
        else \
            cp /tmp/build_context/docker-entrypoint.sh /pb/docker-entrypoint.sh; \
        fi \
        && chmod +x /pb/docker-entrypoint.sh \
        && rm -rf /tmp/build_context

# Byggmarkör (CLAUDE.md § 63): commit-sha + PB-version läses av
# hooks/build_info.pb.js → GET /api/movexum/build, så CI kan verifiera att
# den nya imagen faktiskt kör. Sätts av .github/workflows/build-pocketbase-image.yml.
ARG MOVEXUM_PB_BUILD=local
ENV MOVEXUM_PB_BUILD=${MOVEXUM_PB_BUILD}
ENV MOVEXUM_PB_VERSION=${PB_VERSION}

EXPOSE 8080

# /pb_data is the only path that needs persistent volume.
# Migrations + hooks are baked into the image; redeploy to apply changes.
# docker-entrypoint.sh startar `serve` med hooksen och — bara när
# MOVEXUM_PB_RUN_MIGRATIONS=true — repots migrationer (standard av, § 63).
# --encryptionEnv: om PB-inställningarna krypterats av en tidigare image
# (t.ex. Coolifys standard-PocketBase) måste samma nyckel sättas som
# POCKETBASE_ENCRYPTION_KEY på tjänsten. Tom variabel = ingen kryptering.
ENTRYPOINT ["/pb/docker-entrypoint.sh"]
