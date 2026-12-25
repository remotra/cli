# Remotra CLI

[English](README.md) · [Português](README.pt-BR.md) · [Español](README.es.md)

The Remotra CLI (`@remotra/cli`, command `remotra`) runs in a Remotra project folder. It computes the facts of the
folder (the outline of each document, the declared relations and the links between files, with the address each one
points to, as it was written, and the recorded reviews, never the text) and sends them to Remotra, so the method can
be served one unit at a time. It never carries the method.

**You do not install or run it by hand.** Your coding agent installs the exact version that Remotra's `init` gives it,
checks the integrity digest and the npm provenance, and runs it in the project folder.

## Where it comes from

- The package is published on npm only as [`@remotra/cli`](https://www.npmjs.com/package/@remotra/cli), by npm
  trusted publishing from this repository's `publish.yml`, with provenance. No other name or registry is Remotra's.
- This repository is a mirror of Remotra's private repository, published at each release. Pull requests are not
  merged here; report problems in the issues.

## License

The code is public to be read and checked, and it is not open source. The Remotra CLI License (see `LICENSE` and
`NOTICE`), copyright PARAJO, LLC, lets you use the CLI in your projects, commercial or not, and does not let you sell,
redistribute or modify it. What you build is yours, with the project's whole folder, and you may sell it. The license
does not grant permission to use the Remotra name (section 7). Versions up to 0.3.7 stay under the Apache License 2.0.
The libraries embedded in the built file are listed in `THIRD-PARTY-NOTICES`.
