# Mapa e Central de Frota na mesma Vercel

Depois da atualização, o mapa abre em `https://SEU-SITE/` e a Central de Frota em `https://SEU-SITE/central`. Há também um botão **Central de Frota** no mapa.

1. Extraia o ZIP. Na raiz do repositório já conectado ao projeto da Vercel, coloque as pastas `api`, `db`, `public` e os arquivos `package.json`, `package-lock.json` e `vercel.json`. Use essa raiz como Root Directory. Se já usa `/.well-known/assetlinks.json` para vincular o Android, mantenha o mesmo arquivo em `public/.well-known/assetlinks.json`.
2. No SQL Editor do Neon, abra o banco que vai usar e execute o conteúdo de `db/frota.sql`. As tabelas ficam no schema `previna_frota`.
3. No painel da Vercel, dentro do **mesmo projeto** que já atende ao seu endereço, configure estas variáveis no ambiente **Production**:
   - `DATABASE_URL` com a string de conexão do Neon, de preferência a opção pooled.
   - `CENTRAL_TOKEN` com uma credencial nova e privada de pelo menos 24 caracteres. No PowerShell, você pode gerar uma com `[guid]::NewGuid().ToString("N")`. Guarde o valor fora do código e do chat.
4. Faça commit e push no repositório conectado, ou publique essa raiz pelo seu fluxo existente, e use o novo deployment de produção. Se estiver usando um projeto que só publica arquivos estáticos, configure o deploy para incluir as funções da pasta `api` e usar este `vercel.json`. O framework deste projeto é **Other**. A saída pública é `public`, e a pasta `api` fica na raiz do projeto.
5. Abra o endereço atual seguido de `/central` e entre com o `CENTRAL_TOKEN`. Informe a identificação do canavieiro em **Canavieiro para vincular** e gere o código de vínculo. Gerar outro código invalida o vínculo anterior desse veículo.
6. No APK 4.0 **Previna-Se Piloto**, informe o domínio HTTPS sem `/central` e o código de vínculo. Toque em **Vincular celular ao canavieiro**. O vínculo é salvo após a central confirmar.
7. Na central, busque a fazenda por nome ou número. Se houver várias áreas, escolha a área ou quadrícula pelo mapa e pelas coordenadas. Na primeira vez, importe um GPX autorizado em **Rotograma GPX da área** e clique em **Salvar rotograma da área**. Nas próximas viagens, o rotograma será reutilizado.
8. Selecione um caminhão vinculado e livre, informe o motorista e clique em **Enviar rota ao caminhão**. Com o app aberto e conectado, a rota é consultada periodicamente. O motorista recebe o destino e o desenho do trajeto e confirma **Iniciar viagem atribuída**.
9. Ao encerrar uma viagem, a central pode designar a próxima rota ao mesmo celular. O piloto consulta novas atribuições na tela do app, sem notificações push.

Para atualizar uma instalação da versão anterior, execute `db/frota.sql` novamente antes do deploy. A migração preserva as viagens existentes. Cadastre o GPX por área para despachar novas viagens pelo catálogo. Alterar o GPX da área só afeta futuros despachos. O APK 4.0 continua compatível. Encerre as viagens despachadas antes de trocar `CENTRAL_TOKEN`, pois o código de acesso dessas viagens é derivado desse segredo. O projeto Android para builds futuros fica na pasta `android`.

O Node roda na Vercel. A central usa o Neon para persistir os dados. Se você chegou a criar viagens na versão local SQLite, elas seguem naquele banco e não são importadas automaticamente. Se o botão ainda não aparecer no mapa após o deploy, abra `/central` diretamente e recarregue o mapa, pois a versão anterior do app pode estar em cache.
