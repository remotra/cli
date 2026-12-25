# Remotra CLI

[English](README.md) · [Português](README.pt-BR.md) · [Español](README.es.md)

El Remotra CLI (`@remotra/cli`, comando `remotra`) se ejecuta en la carpeta de un proyecto de Remotra. Calcula los
hechos de la carpeta (el esquema de cada documento, las relaciones declaradas y los enlaces entre archivos, con la
dirección a la que apunta cada uno, tal como fue escrita, y las revisiones registradas, nunca el texto) y los envía a
Remotra, para que el método se entregue una unidad a la vez. Nunca lleva el método.

**No lo instalas ni lo ejecutas a mano.** Tu agente de código instala la versión exacta que le da el `init` de Remotra,
verifica el resumen de integridad y la procedencia de npm, y lo ejecuta en la carpeta del proyecto.

## De dónde viene

- El paquete se publica en npm solo como [`@remotra/cli`](https://www.npmjs.com/package/@remotra/cli), mediante la
  publicación confiable de npm desde el `publish.yml` de este repositorio, con procedencia. Ningún otro nombre ni
  registro es de Remotra.
- Este repositorio es un espejo del repositorio privado de Remotra, publicado en cada versión. Los pull requests no se
  incorporan aquí; reporta los problemas en los issues.

## Licencia

El código es público para que se pueda leer y revisar, y no es código abierto. La Licencia de Remotra CLI (consulta
`LICENSE` y `NOTICE`), copyright PARAJO, LLC, te permite usar el CLI en tus proyectos, comerciales o no, y no permite
venderlo, redistribuirlo ni modificarlo. Lo que construyes es tuyo, con la carpeta entera del proyecto, y puedes
venderlo. La licencia no otorga permiso para usar el nombre Remotra (sección 7). Las versiones hasta la 0.3.7 siguen
bajo la Apache License 2.0. Las bibliotecas incluidas en el archivo construido están en `THIRD-PARTY-NOTICES`.
