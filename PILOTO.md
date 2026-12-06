# Piloto com um Android conectado por USB

O aplicativo **Previna-Se Piloto** usa um identificador próprio e pode ser instalado ao lado do aplicativo publicado. O APK de teste permite HTTP apenas para o endereço local do piloto. Para um piloto com caminhões em campo, configure a central com HTTPS.

1. Instale Node.js 24 e tenha o `adb` do Android SDK Platform-Tools disponível. Em PowerShell, siga o início de **FROTA.md** para subir a central em `http://127.0.0.1:8080`.
2. Ative a depuração USB em um aparelho de teste, conecte-o ao computador e aceite o vínculo. Execute `adb devices` para conferir a conexão.
3. Execute `adb install -r Previna-Se-Piloto.apk` e `adb reverse tcp:8080 tcp:8080`.
4. Na central, abra uma viagem. No Android, informe `http://127.0.0.1:8080` e o código da viagem. Inicie o GPS, conceda as permissões e use uma área aberta para o primeiro sinal.
5. Confira se chegam posição e etapas à central. Teste com a tela bloqueada. Para conferir a fila offline, remova o redirecionamento com `adb reverse --remove tcp:8080`, aguarde novas posições e restaure com `adb reverse tcp:8080 tcp:8080`.
6. Confirme o recebimento de todas as posições e etapas. Pare o GPS no Android e encerre a viagem na central.

Para validar a API com GPS simulado e banco temporário, execute `node frota/teste-local.mjs`.

## Publicar em HTTPS

Em um servidor com Docker e Compose, aponte um subdomínio para o IP do servidor. Copie `.env.example` para `.env`, informe o subdomínio em `CENTRAL_DOMAIN` e gere uma credencial longa e privada para `CENTRAL_TOKEN`. Com as portas TCP 80 e 443 acessíveis, rode `docker compose up -d --build`. O Caddy atende HTTPS e encaminha o tráfego ao Node. O SQLite fica em um volume persistente. Configure backups desse volume antes do uso operacional.

O APK de piloto pode usar o endereço HTTPS da central. Para distribuir uma atualização do aplicativo publicado, gere uma versão release assinada com a chave já usada na publicação.
