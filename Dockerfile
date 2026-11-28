FROM python:3.12-slim
WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir --retries 10 --timeout 60 -r requirements.txt
COPY . .
ENV PYTHONUNBUFFERED=1 PORT=8080 AUTO_OFFSET_RESET=earliest
EXPOSE 8080
CMD ["python", "server.py"]
