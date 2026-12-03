FROM oven/bun@sha256:3aa040e5445efa09d75bb428a64ba50db13e2b3ac9b6b0c7f145615f62b2ee18

RUN apt-get update && apt-get install -y --no-install-recommends git && rm -rf /var/lib/apt/lists/*
ADD --checksum=sha256:6bedfa2586156e7afdea5885c994b4f46e9b60369cb044c67d7bdca8e36af320 https://github.com/can1357/oh-my-pi/releases/download/v19.4.1/omp-linux-arm64 /usr/local/bin/omp
RUN --network=none chmod 0755 /usr/local/bin/omp && \
    HOME=/var/tmp/jstack-image-omp /usr/local/bin/omp auth-gateway stdio </dev/null && \
    install -m 0644 /var/tmp/jstack-image-omp/.omp/natives/19.4.1/embedded-*/pi_natives.linux-arm64.node /usr/local/bin/ && \
    rm -rf /var/tmp/jstack-image-omp
COPY session.ts provider.ts /opt/jstack/
