<p align="center">
  <img src="assets/branding/dsh-banner-en.webp" alt="DSH Archive Manager" width="100%">
</p>

<div align="center">

  # DSH Archive Manager

  **Gerenciamento seguro de sessões arquivadas no DeepSeek Harness**

  [简体中文](README.zh-CN.md) · [English](README.en.md) · [日本語](README.ja.md) · [Español](README.es.md) · [Français](README.fr.md) · [Deutsch](README.de.md) · [Русский](README.ru.md) · [Português](README.pt.md)

  [Histórico de alterações](CHANGELOG.md) · [Apache-2.0](LICENSE)

  [![Licença: Apache-2.0](https://img.shields.io/badge/License-Apache--2.0-blue.svg)](LICENSE)
  [![DSH Web Plugin](https://img.shields.io/badge/DSH%20Web-Plugin-0f766e.svg)](https://github.com/MichengAI/dsh-archive-manager)
  [![Compatível com DSH até 0.2.3-alpha.4](https://img.shields.io/badge/DSH-up%20to%200.2.3--alpha.4-2563eb.svg)](#instalação)
</div>

> **oh-my-dsh** · `@local/dsh-archive-manager` · Fork of [MichengAI/dsh-archive-manager v1.6.0](https://github.com/MichengAI/dsh-archive-manager/tree/c19d51dd420ab7a69b07ad0119cbc731aa6f0614) · [Apache-2.0](LICENSE)

## Visão geral

Guarde conversas inativas e recupere-as quando precisar, mantendo sua lista diária de tarefas organizada.

- **Acesso duplo e painel amplo**: Gerencie sessões em **Configurações → Sessões arquivadas** ou ative o ícone na barra lateral principal para abrir um painel centralizado na área de trabalho.
- **Arquivamento e restauração**: Arquive conversas individuais, espaços de trabalho inteiros ou lotes entre projetos, e restaure ou abra sessões diretamente.
- **Busca em texto completo e pré-visualização rápida**: Pesquise simultaneamente em títulos e histórico de mensagens, combine filtros de projeto, favoritos e intervalo de datas com ordenação flexível, e visualize o contexto em Markdown ou texto destacado sem restaurar.
- **Favoritos e limpeza de inativos**: Marque conversas importantes com estrela e filtre por **Apenas favoritas**; pré-visualize e arquive conversas ociosas por dias de inatividade protegendo automaticamente tarefas em execução, interações pendentes e favoritas, com opção imediata de desfazer.
- **Ações na barra lateral e movimentação entre espaços**: Clique com o botão direito nas linhas de espaço de trabalho ou sessão na barra lateral para favoritar, arquivar, mover sessões padrão para outro espaço de trabalho ou copiar/abrir a pasta do projeto.
- **Limpeza de subagentes órfãos e exclusão permanente**: Detecte e remova subagentes residuais cuja sessão principal foi excluída externamente, e apague definitivamente sessões e registros indesejados após confirmação.
- **Multilíngue e pronto para proxy reverso**: Compatível com todos os 8 idiomas integrados do DeepSeek Harness, acompanha o tema claro/escuro e funciona atrás de proxies reversos com prefixo de caminho.

## Capturas de tela

### 1. Painel de gerenciamento de arquivos

Busque, marque como favorita, pré-visualize, restaure e limpe em **Configurações → Sessões arquivadas → Arquivadas**:

![Arquivadas: filtros compartilhados, favoritos e linhas compactas](assets/screenshots/archived-sessions.webp)

Alterne para **Não arquivadas** para pré-visualizar a limpeza de inativos ou arquivar por projeto:

![Não arquivadas: limpeza inteligente e arquivamento por projeto](assets/screenshots/unarchived-sessions.webp)

### 2. Painel principal da área de trabalho (atalho na barra lateral)

Com o atalho na barra lateral ativado, clique no ícone à esquerda para abrir a visualização completa:

![Painel principal: atalho dedicado na barra lateral](assets/screenshots/main-view-panel.webp)

### 3. Menus de contexto da barra lateral e movimentação

Clique com o botão direito em qualquer linha de espaço de trabalho ou sessão na barra lateral para ações rápidas e transferência entre projetos:

| Ações do espaço de trabalho (Copiar/Abrir pasta) | Mover sessão entre espaços |
| :---: | :---: |
| <img src="assets/screenshots/workspace-context-menu.webp" alt="Menu de ações do espaço de trabalho" width="100%"> | <img src="assets/screenshots/session-move-menu.webp" alt="Menu mover sessão" width="100%"> |

## Instalação

Execute os comandos na raiz de oh-my-dsh. Remova primeiro o pacote original se já estiver instalado. As duas versões registram a mesma entrada do DSH.

```sh
dsh plugin --profile web remove @michengai/dsh-archive-manager
dsh plugin --profile web add "$PWD/plugins/dsh-archive-manager"
```

## Configuração do plugin

Abra **Barra lateral → Plugins → `Archive Manager`** para configurar:

- **Localização do acesso (`entryLocation`)**
  - **Ambos (`both`)**: Exibe o ícone na barra lateral esquerda e mantém **Configurações → Sessões arquivadas**.
  - **Apenas barra lateral (`sidebar`)**: Exibe o ícone apenas na barra lateral esquerda e oculta a entrada nas Configurações.
  - **Apenas configurações (`settings`)** (Padrão): Mantém o acesso apenas em **Configurações → Sessões arquivadas**.
- **Estrela de favoritos na barra lateral (`sidebarFavoriteStar`)**
  - **Mostrar tudo (`all`)** (Padrão): Mostra a estrela nas linhas de sessão ao passar o mouse e nas sessões favoritas.
  - **Apenas favoritos (`favorites`)**: Mostra a estrela apenas nas sessões favoritas; oculta a estrela ao passar o mouse nas demais.
  - **Ocultar tudo (`none`)**: Oculta as estrelas na barra lateral (ainda é possível favoritar pelo menu de contexto e filtrar por **Apenas favoritas**).

## Guia de uso

| Ação | Como fazer |
| --- | --- |
| **Arquivar sessões** | Escolha **Arquivar sessão** no menu de contexto da barra lateral, ou selecione sessões em **Não arquivadas** para arquivar em lote |
| **Arquivar espaço / grupo** | Escolha **Arquivar espaço de trabalho** no menu do espaço, ou use o menu **…** de um grupo em **Não arquivadas** (ignora filtros de busca) |
| **Buscar e filtrar** | A busca cobre títulos e mensagens; combine **Apenas favoritas**, ordenação, projeto e intervalo de datas (calendário com predefinições e navegação por teclado) |
| **Pré-visualização rápida** | Clique em um trecho encontrado ou em **Mais ações → Pré-visualização rápida** para ver o contexto sem restaurar |
| **Visualizar ou restaurar** | Clique no título para ler e continuar conversando mantendo arquivada; clique em restaurar ou **Mais ações → Restaurar e abrir** |
| **Favoritar conversas** | Clique na estrela da linha ou use o menu de contexto, e filtre com **Apenas favoritas** |
| **Limpar conversas inativas** | Em **Não arquivadas**, defina os dias de ociosidade (1–36.500), visualize os candidatos e confirme; use **Desfazer este arquivamento** antes de fechar ou recarregar |
| **Mover entre espaços** | Clique com o botão direito em uma sessão padrão na barra lateral e escolha **Mover para espaço de trabalho** |
| **Limpar subagentes órfãos** | Quando subagentes cujas sessões principais foram excluídas externamente forem detectados, clique para limpar no painel organizador e liberar espaço |
| **Reconstruir cache de lista** | Quando faltarem entradas oficiais de cache, um cartão permitirá ler os registros em modo somente leitura e restaurar os títulos |
| **Exclusão permanente** | Selecione as sessões e clique em **Excluir** (ou pelo menu de contexto) para apagar registros e caches após confirmação |
| **Copiar ID da sessão** | Selecione **Copiar ID da sessão** no menu **Mais ações** |

### Notas

- **Favoritos e proteção de inativos**: Favoritos são armazenados pelo host e preservados ao arquivar ou restaurar. A limpeza de inativos exclui automaticamente favoritos, a sessão aberta, sessões em execução e interações pendentes; conversas favoritas ainda podem ser arquivadas manualmente. Não há arquivamento automático em segundo plano.
- **Escopo de busca**: A busca em texto cobre mensagens de usuário e assistente, excluindo saídas de ferramentas, anexos, raciocínio e mensagens de sistema. Não há índice persistente; em históricos grandes, filtre primeiro por projeto, data ou favoritos.
- **Complemento de conteúdo na busca da barra lateral**: A busca nativa usa correspondência de frases por palavra inteira sem segmentação CJK nem trechos internos. Com o plugin ativo, quando os resultados oficiais não completarem uma página (ou a indexação estiver desativada), ele complementa a busca com correspondência literal em até as 200 sessões padrão não arquivadas mais recentes (excluindo sessões vazias, subagentes e auxiliares) dentro de um curto limite de tempo; históricos mais antigos fora dessa janela podem não ser verificados. O aviso para refinar a busca é mantido acima de uma página, retornando silenciosamente ao resultado oficial em caso de falha.
- **Ações em lote e desfazer**: Arquivamento, restauração e exclusão em lote continuam mesmo com falhas individuais e permitem repetir apenas os itens com erro. **Desfazer este arquivamento** só está disponível enquanto a página de gerenciamento permanecer aberta. A exclusão permanente não pode ser desfeita.

## Perguntas frequentes (FAQ)

### Por que o acesso não aparece após a instalação?

Reinicie o DSH Web, force a atualização no navegador (`Ctrl+Shift+R`) e confirme a instalação no perfil ativo. Se ainda não aparecer, execute o comando abaixo para verificar se `ui-workspace-archive-manager` está presente e se o `cordis.patch.yml` do perfil não está desativando `workspace`, `session-projection-cache` ou `ui-workspace`:

```powershell
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$OutputEncoding = [System.Text.Encoding]::UTF8

dsh --profile web --dump-config
```

### Qual a diferença entre arquivar e excluir permanentemente?

Arquivar guarda a conversa para que você possa restaurá-la quando quiser. **A exclusão permanente não pode ser desfeita** e apaga registros, caches e anexos da sessão (a pasta do seu projeto nunca é excluída). Sempre exige confirmação.

## Instalar a partir do código-fonte

```sh
cd plugins/dsh-archive-manager
pnpm install --frozen-lockfile
pnpm test
```

## Licença

Distribuído sob a [Licença Apache 2.0](LICENSE).

[TideDra/dsh-fork-to-workspace](https://github.com/TideDra/dsh-fork-to-workspace) · [MIT](LICENSE.fork-to-workspace)
