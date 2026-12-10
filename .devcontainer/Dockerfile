FROM mcr.microsoft.com/devcontainers/javascript-node:22-bookworm

RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      poppler-utils poppler-data fonts-ipafont ripgrep \
      python3-pip python3-venv python-is-python3 \
 && rm -rf /var/lib/apt/lists/*

ENV PIP_BREAK_SYSTEM_PACKAGES=1
RUN git config --system --add safe.directory '*'

# AIチャットの窓口（ai.mjs）が使う Claude Agent SDK。版を固定して入れる。
# /node_modules から見えるようにするので、どのフォルダーのプログラムからも import できる
RUN mkdir -p /opt/handson \
 && npm install --prefix /opt/handson --no-audit --no-fund @anthropic-ai/claude-agent-sdk@0.3.337 \
 && npm cache clean --force \
 && ln -s /opt/handson/node_modules /node_modules
