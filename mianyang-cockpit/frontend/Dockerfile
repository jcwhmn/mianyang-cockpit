# mianyang-cockpit 前端镜像:薄运行层(Next standalone),产物由 rebuild.cmd 在宿主编译
# shortcut: 不在容器里跑 npm ci/next build(Docker Hub 拉取受限 + 依赖已在宿主),网络通时可改多阶段构建
FROM node:22-alpine
WORKDIR /app
ENV PORT=3100 HOSTNAME=0.0.0.0 NODE_ENV=production
COPY .next/standalone ./
COPY .next/static ./.next/static
EXPOSE 3100
CMD ["node", "server.js"]
