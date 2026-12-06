FROM node:24-bookworm-slim
WORKDIR /app
COPY --chown=node:node frota/ ./frota/
RUN install -d -o node -g node /data
USER node
ENV HOST=0.0.0.0 PORT=8080 DB_PATH=/data/frota.sqlite
EXPOSE 8080
CMD ["node", "frota/server.mjs"]
