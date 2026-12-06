# Rotograma no Previna-Se Maps

1. Abra o site via HTTPS ou, para teste no computador, execute `python -m http.server 8000` na pasta do projeto e abra `http://localhost:8000`.
2. Busque a fazenda, selecione a localização correta e abra **Rotograma da área**.
3. Importe um GPX de um trajeto previamente conferido para essa área. O app aceita trilhas (`trk`) ou rotas (`rte`). Inclua pontos de atenção como `wpt` com o nome que deve aparecer no mapa e no aviso.
4. Use **Ver trajeto no mapa** para conferir o desenho antes de iniciar. **Acompanhar com GPS** mostra a posição e avisa ao entrar em um raio de 120 m de um ponto de atenção, quando a precisão reportada pelo aparelho é de até 60 m. A voz depende do navegador e das vozes disponíveis.
5. Use **Fechar trajeto** para encerrar o acompanhamento. Mantenha o app aberto durante o acompanhamento.

O arquivo fica salvo no navegador e aparelho usados na importação. A importação de outro GPX substitui o trajeto salvo para aquela localização. As camadas de mapa offline dependem das áreas já carregadas e do cache disponível no navegador. O rotograma desenha os pontos do GPX, sem calcular caminhos alternativos.

Para atualizar a versão web, publique os arquivos na raiz da implantação usada pelo aplicativo Android. Este pacote contém o código-fonte web e o projeto Android existente. Use a assinatura original em uma eventual compilação de distribuição.
