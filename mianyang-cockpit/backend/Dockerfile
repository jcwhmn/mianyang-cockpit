# mianyang-cockpit 后端镜像:薄运行层,bootJar 由 rebuild.cmd 在宿主编译
# shortcut: 不在容器里跑 gradle(Docker Hub 被墙拉不到 JDK25 构建镜像),网络通时可改多阶段构建
FROM eclipse-temurin:25-jre
WORKDIR /app
COPY api/build/libs/*.jar app.jar
EXPOSE 8090
ENTRYPOINT ["java", "-jar", "app.jar"]
