# Remotra CLI

[English](README.md) · [Português](README.pt-BR.md) · [Español](README.es.md)

O Remotra CLI (`@remotra/cli`, comando `remotra`) roda na pasta de um projeto Remotra. Ele calcula os fatos da pasta
(o esboço de cada documento, as relações declaradas e os links entre arquivos, com o endereço para onde cada um
aponta, como foi escrito, e as revisões registradas, nunca o texto) e os envia ao Remotra, para que o método seja
servido uma unidade por vez. Ele nunca carrega o método.

**Você não o instala nem o roda à mão.** O seu agente de código instala a versão exata que o `init` do Remotra lhe dá,
confere o resumo de integridade e a proveniência do npm, e o roda na pasta do projeto.

## De onde vem

- O pacote é publicado no npm só como [`@remotra/cli`](https://www.npmjs.com/package/@remotra/cli), pela publicação
  confiável do npm a partir do `publish.yml` deste repositório, com proveniência. Nenhum outro nome ou registro é do
  Remotra.
- Este repositório é um espelho do repositório privado do Remotra, publicado a cada release. Pull requests não são
  incorporados aqui; relate os problemas nas issues.

## Licença

O código é público para ser lido e conferido, e não é código aberto. A Licença do Remotra CLI (veja `LICENSE` e
`NOTICE`), copyright PARAJO, LLC, deixa você usar o CLI nos seus projetos, comerciais ou não, e não deixa vendê-lo,
redistribuí-lo nem modificá-lo. O que você constrói é seu, com a pasta inteira do projeto, e você pode vender. A
licença não dá permissão para usar o nome Remotra (seção 7). As versões até a 0.3.7 continuam sob a Apache License 2.0.
As bibliotecas embutidas no arquivo construído estão listadas em `THIRD-PARTY-NOTICES`.
