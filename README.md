# ClipZone — scripts iniciais

Este pacote atualiza o backend enviado para um primeiro fluxo utilizável de contas, upload persistente local, transcrição, sugestão de momentos por IA e exportação MP4 com FFmpeg. Não é a plataforma comercial completa descrita no prompt: fila de workers distribuídos, editor multicamadas, visão computacional, thumbnails geradas por IA e armazenamento escalável precisam de serviços e implementação adicionais.

## Requisitos e instalação

- Node.js 20 ou superior (usa `fetch` e `FormData` nativos).
- FFmpeg e FFprobe instalados no servidor e acessíveis pelo `PATH`.
- Uma API compatível com OpenAI para transcrição (`/v1/audio/transcriptions`) e texto (`/v1/chat/completions`).

```bash
npm install
cp .env.example .env
```

Edite `.env`, defina `SESSION_SECRET` com um valor aleatório forte, e configure `AI_API_KEY`. Não envie `.env` ao GitHub. Depois:

```bash
npm start
```

Abra `http://localhost:3000`. O `server.js` serve arquivos estáticos da mesma pasta; para a interface completa que você enviou, copie seu `index.html` para esta pasta. Caso use outra origem para o frontend, configure `APP_ORIGIN` com a origem exata. O cookie de sessão está configurado para produção em HTTPS.

## Rotas

- `POST /api/register` `{ username, password }` — cria conta; senha de 10–128 caracteres.
- `POST /api/login` `{ username, password }` — inicia sessão segura.
- `GET /api/me`, `POST /api/logout` — estado de sessão e saída.
- `GET /api/projects` — lista os vídeos e clipes do usuário autenticado.
- `POST /api/videos` — upload multipart; campo do arquivo `video`.
- `POST /api/videos/:id/analyze` — FFprobe + transcrição + ranking estimado TOP 3.
- `POST /api/videos/:id/clips` `{ start, end, width, height }` — exporta um MP4 sem marca d'água, até 180 s por corte. 9:16 pode usar `width:720,height:1280`; 1:1, `720,720`; 16:9, `1280,720`.
- `GET /api/clips/:id/download`, `DELETE /api/clips/:id`.
- `DELETE /api/videos/:id`.

Todos os endpoints de projeto, upload e clipe exigem sessão. Os arquivos ficam sob `DATA_DIR`; proteja esse diretório e use disco persistente no servidor. O JSON local serve apenas para protótipo de uma única instância: em produção substitua por banco de dados e armazenamento privado de objetos, evitando compartilhar arquivos ou permissões entre usuários.

## Sobre o código recebido

O `index.html` original usa IndexedDB e exportação no navegador. Este backend tem novas rotas e não altera automaticamente o frontend enviado; a interface precisa ser ligada aos endpoints acima. A análise depende de credenciais válidas. O score representa uma estimativa derivada da transcrição, não previsão garantida de viralização.

## Ainda não implementado

A análise de expressão/acontecimento visual, detecção audiovisual de contexto, fila persistente com progresso e retomada, timelines multipista, comandos de edição aplicados com undo, legendas word-level, geração visual de thumbnails, armazenamento escalável e controle de acesso para equipes não estão resolvidos por estes scripts. Para um produto comercial, configure um worker de vídeo separado, storage privado e banco durável antes de aceitar vídeos de clientes. Não exponha a API key no navegador.
