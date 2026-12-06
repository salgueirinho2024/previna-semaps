# Previna-Se Maps com central de frota

## Iniciar a central

Requer Node.js 24 LTS. Em PowerShell, na pasta do projeto:

```powershell
$env:CENTRAL_TOKEN = [guid]::NewGuid().ToString("N")
$env:DB_PATH = "$PWD/frota.sqlite"
node frota/server.mjs
```

Veja a credencial com `$env:CENTRAL_TOKEN` e abra `http://localhost:8080`. Guarde a credencial em local privado. Na hospedagem, configure um segredo fixo, um volume persistente para `DB_PATH` e HTTPS via proxy reverso ou pelo provedor. Use um servidor Node com processo contínuo e disco persistente. Para plataformas que roteiam de fora do contêiner, configure `HOST=0.0.0.0`. A central e o mapa web podem ser hospedados separadamente.

## Operar uma viagem

1. Abra a central, informe a credencial e cadastre a viagem com veículo, motorista e destino. Anexe o GPX do trajeto autorizado para enviar o rotograma ao celular. As trilhas e rotas viram linhas no mapa e os elementos `wpt` viram pontos de atenção.
2. No projeto Android, compile um APK no Android Studio com o SDK 36. Para atualizar uma instalação de produção, assine com a chave original e confira se o versionCode é superior ao publicado.
3. No Android, informe o endereço HTTPS da central e o código daquela viagem. Inicie o GPS com a tela do app visível e conceda localização precisa e notificações.
4. O app tenta enviar posições aproximadamente a cada 10 segundos enquanto o serviço GPS estiver ativo. Sem conexão, os pontos ficam no aparelho. Mantenha a viagem aberta até sincronizar. Se parar o GPS com pontos pendentes, retome com o mesmo código e endereço para enviá-los.
5. No celular, confirme cada etapa quando estiver parado: saída, chegada à frente, carga concluída, chegada à usina e descarga concluída. Os apontamentos ficam na fila local quando o aparelho está sem rede. Na central, confira o GPS, o percurso e os tempos de cada etapa. A lista consulta o servidor a cada 10 segundos e sinaliza posição desatualizada após 90 segundos.
6. Para finalizar, confirme o recebimento na central, pare a coleta no Android e encerre a viagem na central.

O código de uma viagem autoriza apenas envio de posições àquela viagem. O GPS opera em um serviço Android com notificação e opção de parar. A coleta precisa ser iniciada pelo motorista depois de reinício ou encerramento forçado do app. Verifique o comportamento com tela bloqueada e perda de conexão nos aparelhos usados na operação.

O botão **Abrir mapa de fazendas** abre o site já configurado no projeto Android. Publique os arquivos web atualizados nesse site para usar a versão com rotograma. A importação de GPX, os pontos de atenção e a voz estão descritos em ROTOGRAMA.md. O GPX é salvo no aparelho. A central exibe o caminho percorrido pelo GPS.

O código-fonte inclui a central, a API, o banco SQLite inicializado automaticamente e o projeto Android. A validação Android em aparelho real, a publicação e as integrações embarcadas ficam pendentes.

## Rotograma e tempos de ciclo

- O vínculo do GPX é feito na abertura da viagem. O celular baixa o trajeto na primeira conexão e guarda uma cópia para retomar a mesma viagem offline.
- No celular, a linha verde é o trajeto planejado. Os pontos laranja são alertas cadastrados e o ponto azul é a posição do GPS. Esse esquema funciona offline e não tem mapa de fundo.
- O aviso por voz usa as vozes instaladas no Android. O alerta dispara a até 120 m do ponto quando a precisão é de até 60 m. Confira o mapa e os alertas nos aparelhos usados na operação.
- Na central, **Ver percurso e rotograma** sobrepõe o planejado em laranja e o percorrido em verde.
- Os tempos de ida, carregamento, retorno e descarga são calculados entre os apontamentos correspondentes. O tempo total vai da saída à descarga concluída. A média usa os ciclos completos entre as viagens carregadas na lista.
- Antes de encerrar a viagem, confira na central se todos os apontamentos chegaram. Eventos só podem ser enviados enquanto a viagem estiver aberta.
