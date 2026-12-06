# Previna-Se Maps com login, painel e app do caminhão

## Atualizar o site já publicado

1. No Neon, execute **todo** o arquivo `db/frota.sql` no mesmo banco e branch usados em produção. O script atualiza as tabelas existentes.
2. Na Vercel, no projeto do Previna-Se Maps, mantenha `DATABASE_URL` e `CENTRAL_TOKEN` e adicione em **Production**:
   - `CENTRAL_EMAIL`: o seu e-mail de acesso à central.
   - `CENTRAL_PASSWORD`: a senha da central, de pelo menos 12 caracteres.
3. Publique os arquivos deste pacote na raiz do projeto já conectado à Vercel. A configuração usa **Other**, pasta pública `public` e funções na pasta `api`. Se já tiver `/.well-known/assetlinks.json`, preserve-o em `public/.well-known/`.
4. Abra `https://previna-semaps.vercel.app/central` e entre com o e-mail e senha que cadastrou. O APK 5.0 deste piloto está configurado para esse domínio. Para hospedar em outro domínio, atualize a constante `CENTRAL` da classe `DriverActivity` e recompile o Android.

O `CENTRAL_TOKEN` existente é usado para assinar as sessões. Evite alterá-lo com viagens abertas. Alterá-lo invalida as sessões e os códigos de acesso derivados dele. Para restabelecer o acesso de um caminhão após rotacionar esse segredo, salve novamente a senha do caminhão na central.

## Operação

1. Abra **Cadastrar caminhão ou alterar senha**. Informe o login do caminhão, por exemplo `260310`, e uma senha exclusiva com pelo menos 8 caracteres. Se já existia um código de vínculo, salve uma senha para migrar o veículo ao novo login.
2. No APK 5.0, entre uma vez com o login e senha do caminhão. O app guarda a sessão. Ele consulta novas viagens enquanto está aberto e conectado.
3. Na central, busque a fazenda e confirme a área. Cadastre o GPX autorizado uma vez por área. Selecione o caminhão, informe o motorista e clique em **Enviar rota ao caminhão**.
4. O app mostra o destino e o trajeto no mapa. O motorista confirma para começar o GPS. O mapa acompanha o GPS sobre a rota atribuída. O sistema não calcula desvios, instruções de conversão ou novas rotas. O fundo de mapa depende da conexão.
5. A saída é registrada ao confirmar e carregar a viagem. Os apontamentos de chegada à frente, carregamento concluído, chegada à usina e descarga distinguem ida, frente, volta e usina no painel.
6. No APK, **Informar combustível** envia o percentual observado no painel do caminhão. A central sinaliza 20% ou menos e mostra a hora da leitura. Esse valor é manual e precisa de conexão para envio.
7. Confirme que o GPS e os apontamentos chegaram antes de encerrar a viagem na central. Use o teste simulado antes da operação em campo e valide o GPS, a tela bloqueada e a perda de conexão em um Android real.
