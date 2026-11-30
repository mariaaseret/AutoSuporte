# AutoSuporte BPMN

Ferramenta de apoio à revisão de diagramas BPMN com base no Guia de Notação e Modelagem de Processos EPROC-SC e no checklist do Escritório de Gestão e Desburocratização de Processos de Santa Catarina. [Portal do EPROC](https://www.seplan.sc.gov.br/eproc/)

[Acesse a versão 2 em validação no GitHub Pages](https://mariaaseret.github.io/AutoSuporte/v2/)

## Como usar

1. Selecione ou arraste um arquivo `.bpmn` ou `.xml` de até 10 MB. O exemplo disponível na página apresenta um fluxo de serviço público fictício.
2. Abra uma pendência e selecione o elemento indicado para localizá-lo no diagrama. O arquivo precisa conter dados gráficos BPMN DI para exibir a visualização.
3. Abra o **Assistente de revisão** para consultar sugestões de próximos passos e exemplos de redação. Em navegadores e dispositivos que disponibilizam um modelo local pela Prompt API, use **Priorizar com IA** para ordenar as sugestões. O primeiro uso pode exigir o download do modelo pelo navegador.
4. Registre seu parecer nos itens de revisão manual e baixe o relatório em texto. Baixe o relatório antes de abrir outro arquivo ou fechar a página, pois os pareceres ficam na sessão atual.

O processamento ocorre no navegador. O aplicativo carrega a imagem, as fontes e o exemplo da própria compilação. Para priorizar o roteiro, a IA local recebe apenas os tipos e as quantidades de apontamentos. Os textos de tarefas e eventos ficam no aplicativo. A edição do BPMN pode ser feita na ferramenta de modelagem de origem.

## Critérios e manutenção

O catálogo na interface reúne o checklist original e os critérios de modelagem do guia, edição de novembro de 2026. Cada item indica o documento e a seção de referência. A busca do catálogo pode ser filtrada por documento. Em decisões exclusivas, cada caminho deve ter uma legenda que descreva a condição. Nos gateways usados só para convergência, a regra de legendas das saídas fica dispensada.

Os exemplos gráficos do guia orientam a interpretação das verificações visuais, incluindo alinhamento, continuidade entre eventos de mensagem e correções entre participantes. A análise usa as informações gráficas BPMN DI quando elas estão disponíveis. Indícios de desenho, convenções de redação e casos que dependem da finalidade da modelagem podem exigir confirmação do revisor.

Nas decisões com múltiplas saídas não paralelas, defina o fluxo padrão e confirme se ele representa o caminho esperado. Em um gateway exclusivo baseado em eventos, registre `Caminho esperado: nome da saída` na documentação BPMN do gateway. Os gateways paralelos e as saídas incondicionais simultâneas de uma atividade ficam fora desse critério.

- **Conforme** e **Ajuste necessário** mostram verificações concluídas automaticamente ou pareceres registrados pelo revisor.
- **Revisão manual** cobre interpretação de contexto e comparação com informações externas, como Taiga, Camunda, PPN e Instrução de Trabalho. Os itens assistidos trazem indícios quando o arquivo permite.
- **Não se aplica** cobre critérios sem elementos aplicáveis no arquivo ou decisões registradas pelo revisor.

O relatório orienta a revisão técnica. A equipe valida a adequação do processo e formaliza a aprovação no fluxo institucional.

A implementação mantém o catálogo e as regras em `src/validation/`. O [bpmnlint](https://github.com/bpmn-io/bpmnlint) executa as regras do EPROC sobre o modelo lido pelo bpmn-moddle. O [bpmn-js](https://github.com/bpmn-io/bpmn-js) renderiza a visualização. Ao atualizar o checklist, revise as referências dos critérios e execute os testes com diagramas representativos.

## Desenvolvimento

Requer Node.js 22.12 ou posterior e pnpm 11.

```sh
pnpm install --frozen-lockfile
pnpm test
pnpm dev
```

`pnpm build` gera `dist/index.html`, com o aplicativo e os recursos incorporados. Abra o HTML no navegador para uso local ou sirva a pasta `dist/` em uma hospedagem estática. A compilação inclui os avisos de licença das dependências distribuídas.

O GitHub Pages usa a branch `gh-pages` deste repositório. A versão em validação é publicada copiando o conteúdo de `dist/` para a pasta `v2/` dessa branch. Os arquivos de publicação da versão principal ficam na raiz.
