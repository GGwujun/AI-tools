FROM python:3.11-slim

LABEL maintainer="GGwujun"

ENV DEBIAN_FRONTEND=noninteractive \
    PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1

WORKDIR /app

# ffmpeg（视频小工具）+ 文泉驿正黑（仅 ~16MB，替代 ~300MB 的 fonts-noto-cjk，大幅缩减镜像体积并解决跨洋推 ACR 超时）
RUN apt-get update && apt-get install -y --no-install-recommends \
    ffmpeg fonts-wqy-zenhei \
    && rm -rf /var/lib/apt/lists/*

COPY requirements.txt .
RUN pip install --no-cache-dir -i https://mirrors.aliyun.com/pypi/simple/ \
    -r requirements.txt

# 增量小依赖单独分层，避免破坏基础 200MB pip 缓存层导致跨洋推 ACR 超时
RUN pip install --no-cache-dir -i https://mirrors.aliyun.com/pypi/simple/ \
    "python-docx>=1.1.0"

COPY app/ ./app/
COPY crawlers/ ./crawlers/
COPY data/ ./data/
COPY start.py .
COPY config.yaml .
RUN mkdir -p /app/download

EXPOSE 8091

HEALTHCHECK --interval=30s --timeout=10s --start-period=15s --retries=3 \
    CMD python3 -c "import urllib.request; urllib.request.urlopen('http://localhost:8091/health')" || exit 1

CMD ["python3", "-m", "uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8091", "--log-level", "info"]
