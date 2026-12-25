# ── Stage 1: build ──────────────────────────────────────────────────────────
FROM maven:3.9-eclipse-temurin-17-alpine AS builder

WORKDIR /build

# Cache dependency downloads separately from source compilation.
# This layer is only invalidated when pom.xml changes, not on source edits.
COPY backend-spring/pom.xml ./pom.xml
RUN mvn dependency:go-offline -B

# Compile and package (tests skipped — run them in CI, not in Docker build)
COPY backend-spring/src ./src
RUN mvn clean package -DskipTests -B

# ── Stage 2: runtime — JRE only, no JDK, no Maven, no source ────────────────
FROM eclipse-temurin:17-jre-alpine

WORKDIR /app

# Non-root user for least-privilege container execution
RUN addgroup -S spring && adduser -S spring -G spring
USER spring

COPY --from=builder /build/target/*.jar app.jar

EXPOSE 8080

ENTRYPOINT ["java", "-XX:+UseContainerSupport", "-XX:MaxRAMPercentage=75.0", "-jar", "app.jar"]
