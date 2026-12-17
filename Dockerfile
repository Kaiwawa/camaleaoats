FROM node:24-slim

WORKDIR /app

COPY package.json ./
COPY src ./src

RUN mkdir -p /app/data

ENV PORT=3000
# Dentro do container o bind precisa ser 0.0.0.0 para a porta publicada
# alcançar o processo; quem restringe ao loopback é a publicação da porta
# no host (127.0.0.1:3000:3000). Sem Docker, o default do server é 127.0.0.1.
ENV HOST=0.0.0.0
ENV CAMALEAO_DB_PATH=/app/data/camaleao.db

EXPOSE 3000

CMD ["node", "src/server.ts"]
