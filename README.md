# Checklist aninhada — Power-Up privado para o Trello

Adiciona ao verso do cartão uma checklist com subníveis ilimitados (1 → 1.1 → 1.1.1 …),
com progresso na frente do cartão e no topo do verso.

- Um item com subitens só pode ser marcado quando **todos** os subitens diretos estão marcados.
- Desmarcar um subitem (ou adicionar um subitem novo) desmarca o pai e os níveis acima.
- Os dados ficam no armazenamento de Power-Up do próprio cartão (`t.set('card', 'shared', 'nc', …)`).
  Sem servidor, sem chave de API, sem dados saindo do Trello.

## Estrutura

| Arquivo | Função |
| --- | --- |
| `index.html` + `js/connector.js` | Connector: registra `card-buttons`, `card-back-section`, `card-badges` e `card-detail-badges` |
| `rename.html` + `js/rename.js` | Popup "Renomear checklist" |
| `section.html` + `js/section.js` | Interface da checklist (iframe no verso do cartão) |
| `js/tree.js` | Regras da árvore (funções puras, sem DOM e sem Trello) |
| `js/storage.js` | Formato compacto `{v:1,i:[[id,texto,flags,[filhos]]]}`, controle de tamanho, leitura/gravação |
| `css/section.css` | Estilos (usa os tokens de cor do Trello, com tema claro/escuro) |
| `img/icon.svg` | Ícone cinza da seção e do selo |
| `tests/tree.test.js` | Testes (`node --test`) |
| `dev.html` | Bancada de teste local com um `t` simulado |

---

## 1. Publicar no GitHub Pages

> Passos da interface do GitHub descritos conforme a versão que conheço; os nomes dos menus
> **não foram conferidos nesta sessão**. Se algo estiver diferente, siga a documentação do GitHub Pages.

1. Crie um repositório (pode ser **privado** se o seu plano do GitHub permitir Pages em repositórios
   privados; caso contrário, público. O código não contém segredos).
   Exemplo: `trello-checklist-aninhada`.
2. Envie **o conteúdo desta pasta** para a raiz da branch `main`
   (`index.html` precisa ficar na raiz do repositório).
3. No repositório: **Settings → Pages**. Em *Build and deployment*, escolha
   *Source: Deploy from a branch*, branch **`main`**, pasta **`/ (root)`**, e salve.
4. Aguarde a publicação. A URL final terá o formato:
   `https://SEU-USUARIO.github.io/trello-checklist-aninhada/`
5. Confira no navegador:
   - `https://SEU-USUARIO.github.io/trello-checklist-aninhada/index.html` → página em branco (normal: é o connector).
   - `https://SEU-USUARIO.github.io/trello-checklist-aninhada/img/icon.svg` → mostra o ícone.

O GitHub Pages serve tudo por HTTPS, que é o necessário para o Trello carregar o iframe.

## 2. Registrar o Power-Up no portal de administração do Trello

Nomes de tela e campos conferidos na página oficial
[Managing Apps](https://developer.atlassian.com/cloud/trello/guides/power-ups/managing-apps/)
(consultada em 14/12/2026).

1. Acesse **https://trello.com/apps/admin**. No primeiro acesso, o Trello pede para aceitar o
   *Joint Development Agreement*.
2. Clique em **New** (canto superior direito).
3. Preencha o formulário:
   - **My app will use Power-Up capabilities** (selecione esta opção; é o que mostra o campo do connector)
   - **Name:** `Checklist aninhada`
   - **Workspace:** o Workspace onde o Power-Up será usado (ele fica disponível em todos os quadros desse Workspace)
   - **Email** e **Support Email:** seus contatos
   - **Author:** seu nome ou da sua organização
   - **Iframe Connector URL:** `https://SEU-USUARIO.github.io/trello-checklist-aninhada/index.html`
4. Clique em **Create**. Você será levado ao formulário **Basic Information**
   (lá também é possível enviar um **Icon**; evite fundo transparente).
5. Abra **Capacidades** (em inglês, *Capabilities*) e ative, pelos botões de alternância, exatamente:
   - `card-buttons` (**Botões do cartão**): botão para adicionar a checklist a um cartão
   - `card-back-section` (**Seção do verso do cartão**)
   - `card-badges` (**Emblemas do cartão**)
   - `card-detail-badges` (**Emblemas de detalhes do cartão**)

   > Na interface em português, os campos do cadastro aparecem como **Nome do app**,
   > **Área de trabalho**, **E-mail**, **Entrar em contato com o suporte**, **Autor(a)** e
   > **URL de conector Iframe**. Atenção: essa URL é a do **site publicado**
   > (`…github.io/…/index.html`), não a página do repositório (`github.com/…`), que o GitHub
   > não permite abrir dentro do Trello.
   >
   > As telas **OAuth 2.0** e **Scopes** não precisam ser preenchidas: o Power-Up não usa a API REST.

## 3. Ativar o Power-Up no quadro

> **Não confirmado na documentação consultada.** A documentação oficial só afirma que um
> Power-Up registrado em um Workspace "fica disponível para ativação em todos os quadros desse
> Workspace". O caminho de menu abaixo é o usual, mas confira na sua interface.

1. Abra um quadro do Workspace escolhido.
2. No menu do quadro, abra **Power-Ups** e procure a área de Power-Ups **personalizados/customizados**
   do Workspace (Power-Ups privados não aparecem na busca pública do diretório).
3. Encontre **Checklist aninhada** e clique em **Adicionar/Ativar**.
4. Abra um cartão e, na área de **Power-Ups** do cartão, clique em **Checklist aninhada**.
   A seção aparece no verso só nos cartões em que você a adicionar.

## 4. Como atualizar

1. Altere os arquivos e faça `git push` para a `main`.
2. Aguarde o GitHub Pages publicar (normalmente de segundos a poucos minutos).
3. No Trello, force o recarregamento sem cache:
   - Windows/Linux: **Ctrl+Shift+R** (ou Ctrl+F5)
   - macOS: **Cmd+Shift+R**
4. Se ainda aparecer a versão antiga, feche e reabra o cartão ou limpe o cache do navegador.
   No app móvel, feche e abra o app.

Os dados salvos nos cartões não são afetados por atualizações do código. O formato tem versão
(`v: 1`); se um dia ele mudar, versões antigas do Power-Up entram em modo somente leitura em vez
de sobrescrever dados.

## 5. Limitações conhecidas

- **Limite de 4096 caracteres por cartão** (limite do Trello por escopo/visibilidade). Na prática,
  dezenas de itens curtos ou ~12 itens de 300 caracteres. Acima de 80% aparece o aviso
  "Espaço do cartão: NN%"; acima de 100% a alteração é bloqueada e desfeita na tela.
- **Os itens não aparecem na checklist nativa do Trello, no Butler/automação nem em relatórios,
  buscas ou exportações do Trello.** Só existem dentro deste Power-Up.
- O Trello **recarrega o iframe da seção sempre que os dados do cartão são gravados**
  (comportamento documentado). Para não interromper a digitação, o texto é gravado ao confirmar
  a edição (Enter, Tab, ↑/↓ ou ao sair do campo), não a cada pausa. Foco, texto em edição e
  alterações pendentes são restaurados após o recarregamento. Para gravar também durante a
  digitação, mude `AUTOSAVE_WHILE_TYPING` para `true` em `js/section.js` (pode causar perda de
  caracteres digitados durante o recarregamento).
- Duas pessoas editando ao mesmo tempo: cada gravação relê o valor atual e reaplica a alteração
  local sobre ele, então mudanças em itens diferentes não se perdem. Se a gravação falhar duas
  vezes, a checklist é recarregada e a última alteração precisa ser refeita.
- "Recolhido" é salvo no cartão e vale para todos os membros.
- A biblioteca `https://p.trellocdn.com/power-up.min.js` é carregada **sem** `integrity` (SRI)
  porque o Trello atualiza esse arquivo na mesma URL; um hash fixo quebraria o Power-Up.
- Membros sem permissão de edição no cartão veem a checklist em modo somente leitura.

## Uso

- **Adicionar a checklist ao cartão**: botão **Checklist aninhada** na área de Power-Ups do
  cartão (capability `card-buttons`). O botão some depois que a checklist é adicionada.
- **Renomear ou excluir**: botão **Opções**, à direita do título da seção. "Renomear…" muda o
  nome só daquele cartão (vazio volta para "Checklist aninhada"); "Excluir checklist…" pede
  confirmação e remove a checklist e a seção do cartão.
- **Adicionar item**: botão no fim da lista. Enter cria o próximo item; Esc fecha.
- **Colar lista**: um item por linha; recuo de 2 espaços ou Tab cria subníveis. Marcadores
  como `-`, `*`, `1.` e `1.2` são removidos (a numeração é automática). Colar várias linhas no
  campo de novo item também funciona.
- **Teclado** (os atalhos funcionam, mas não são exibidos na seção):
  Enter edita/salva · Esc cancela · Tab / Shift+Tab mudam o nível (editando) · ↑/↓ navegam ·
  Alt+↑/↓ movem · Espaço marca/desmarca · Delete exclui (com confirmação).

## Desenvolvimento e testes

Requer Node.js 20 ou superior apenas para os testes (o Power-Up em si não usa Node).

```bash
node --test tests/
```

Para testar a interface sem o Trello, sirva a pasta por HTTP (módulos ES não funcionam via
`file://`) e abra `dev.html`. Qualquer servidor estático serve, por exemplo:

```bash
npx --yes http-server -p 8080 .
# depois abra http://localhost:8080/dev.html
```

ou a extensão *Live Server* do VS Code. A bancada permite simular o recarregamento do iframe,
falhas 409, falta de permissão, tema escuro, edição de outra pessoa, preenchimento até 85% e dados
inválidos.
