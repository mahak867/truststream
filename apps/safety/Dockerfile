FROM python:3.12-slim
WORKDIR /app
COPY requirements.txt .
COPY wheels/ /wheels/
# Offline install from the vendored wheel; falls back to PyPI only if the wheel is unusable.
RUN pip install --no-cache-dir --no-index --find-links /wheels -r requirements.txt \
 || pip install --no-cache-dir --retries 10 --timeout 60 -r requirements.txt
COPY . .
ENV PYTHONUNBUFFERED=1
CMD ["python", "main.py"]
