FROM --platform=$BUILDPLATFORM node:22-alpine@sha256:83d923b3c7447fd998cbada9d918d67f64efc7375a104f4ce681f0e8cd496400 AS browser
WORKDIR /src
COPY spa/administration/package*.json ./
RUN npm ci --no-audit --no-fund
COPY spa/administration/ ./
RUN npm run build

FROM --platform=$BUILDPLATFORM mcr.microsoft.com/dotnet/sdk:10.0@sha256:20ea3ff66cb468380b277c332b64cf816a385e44179a11f43fbd9385de4b0f60 AS api
WORKDIR /src
COPY backend/ ./
RUN dotnet restore Administration.Api --locked-mode
# After the restore: a new version would otherwise repeat it.
ARG VERSION=0.0.0-dev
RUN dotnet publish Administration.Api -c Release --no-restore -p:UseAppHost=false --self-contained false -o /app \
      -p:Version="$VERSION" -p:InformationalVersion="$VERSION" -p:IncludeSourceRevisionInInformationalVersion=false

COPY --from=browser /src/dist/administrator/browser/ /app/wwwroot/
COPY --from=browser /src/dist/administrator/3rdpartylicenses.txt /app/
COPY --from=browser /src/dist/support/browser/ /app/support/
COPY --from=browser /src/dist/support/3rdpartylicenses.txt /app/support-licenses.txt
COPY LICENSE NOTICE TRADEMARKS.md /app/
RUN chmod -R a+rX /app

FROM mcr.microsoft.com/dotnet/aspnet:10.0@sha256:482bca7e7729e4a3231f67968b91a9ae167943e8d9f1c9b3e8f4ec0216c3afeb
WORKDIR /app
# 8080 is for browsers. 8081 has what the products' servers call and the readiness probe: never publish it.
ENV ASPNETCORE_HTTP_PORTS="8080;8081" ADMINISTRATION_INTERNAL_PORT=8081
EXPOSE 8080 8081
COPY --from=api /app/ ./
ARG VERSION=0.0.0-dev
ARG REVISION=dev
LABEL org.opencontainers.image.source=https://github.com/jagveerllc/administration \
      org.opencontainers.image.licenses=AGPL-3.0-only org.opencontainers.image.version=$VERSION \
      org.opencontainers.image.revision=$REVISION
USER $APP_UID
ENTRYPOINT ["dotnet", "Administration.Api.dll"]
