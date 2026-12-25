# Changelog

All notable changes to the Remotra CLI are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [1.0.1] - 2026-12-25

### Security

- `remotra sync` now obeys only the reading profiles that Remotra gave. In 1.0.0 and before, a profile edited inside the
  project could make it send words of the documents' text, and one-word values of their headers, such as a name, an e-mail
  or a key. They went to the account of the person who ran `sync`, never to anyone else. We had said that the text of your
  documents never leaves your computer and that, of a header, only a fixed list of fields does; with an edited profile,
  neither was so. If someone else prepared or changed your project, update to 1.0.1.
- The relations a header declares also leave your computer, and so do the proofs of a spec: which criteria each one is for.
  They are not in that fixed list, and the notes of 1.0.0 did not say that they come from the header. Of a relation goes
  the address it points to, as it was written: an id, a path or a web address, which may have a name in it.
- Of a target, only the address goes now. In 1.0.0 and before, free words written beside it, or in its place, left your
  computer too. Remotra refused them and kept nothing, and every `remotra sync` of that project failed. Now the words stay,
  `sync` goes on and says which file has them.
- To know its own profiles, `remotra sync` first sends Remotra the digest of each file of `graph/profiles/`, never its text.
  With one that is not known, it sends nothing else, and says which file it is.

### Fixed

- When a folder of the project, such as `dossier/`, is not found, `remotra sync` stops, sends nothing and says which folder
  and where. Before, it took all of its files out of Remotra. If you removed the folder on purpose, say so with
  `--folder-removed <folder>`.
- A project that was copied, and whose original was then renamed or moved, no longer shares one identity with its copy. One
  of the two gets its own, and its facts start over. To tell them apart, the CLI keeps the path of each project folder in
  your configuration folder. That note never leaves your computer.
- When two commands wait for the same `remotra login` code, the second no longer says that the login failed when it ended
  well.
- A text or code file with tens of thousands of blank lines in a row no longer holds `remotra sync` for a long time.
- When your project gets new extraction profiles, the documents that now send another header field go again, once, even if
  nobody edited them.

### Changed

- `remotra shell` also gives the panel the images of `dossier/`: PNG, JPEG, GIF and WebP files of up to 5 MB, never SVG. They
  go only to the panel open in your browser, and nothing leaves your computer.
- `remotra sync` can send the size of the product that the Brief declares, in levels, without any text. It does so only when
  the version of the method your project uses asks for it.

## [1.0.0] - 2026-12-24

The first version of the Remotra CLI. The versions before it, up to 0.3.7, were previews. They are no longer supported.

### Added

- The commands your coding agent runs in a Remotra project folder:
  - `remotra init` starts the project's graph, and `remotra login` connects the CLI to your account. It shows a code for
    you to compare before the page opens.
  - `remotra sync` computes the facts of the folder and sends them to Remotra. `remotra review` records a review,
    `remotra find` looks for a decision or a section, and `remotra graph` keeps the graph in order.
  - `remotra note` keeps something to be done later.
  - `remotra shell` opens the project's panel in browsers that cannot open a folder themselves, such as Firefox.
  - `remotra hooks` installs checks that run by themselves in your agent and in Git, only after your yes.
- The hooks ask you to confirm before the agent marks something as approved or verified, or takes a document's approval
  back. In Codex, whose hooks cannot ask, you see a line and the write goes on.
- The commit hook looks for secrets in every file of the commit, also in what Git takes for binary, whatever its size. When
  the search goes past 10 seconds or a file does not open, it says which files were not searched.

### What leaves your computer

- `remotra sync` sends facts, never the text of a document nor your code. Of each file it follows, it sends the path, the
  titles of the sections in the form of an anchor, the codes, the header fields of a fixed list, how many words and lines
  there are, and a hash of the file, of each section and of each code. It also sends the relations between them, and of
  each review its state, its date and its hashes, without the reason. It says the version of the CLI and whether the hooks
  are active.
- Of a note, it sends the state and when it is due, never what the note says. Of the transcript of what you said, it sends
  only the path, the hashes and the counts, never a title of it.
- A file whose name says that it holds secrets is left out, with its name.
- `remotra shell` sends nothing out of your computer. A small server runs on it, only for the panel: it answers only on
  `127.0.0.1`, on a port the system chooses, with a new secret at each run, and gives only `remotra.json`, whether the
  graph exists, the CLI's own state, the `.md`, `.yaml`, `.yml` and `.json` files of `dossier/`, and the kept copy of a
  reviewed passage in `graph/records/snapshots/`, by its exact name. It changes no file of the project and follows no
  link. It ends by itself after 8 hours without use.

### What it runs

- The CLI and its hooks do not start a program kept inside the project when a second `remotra.json` sits in a deeper
  folder. The hooks run only a program outside the project, from a package named `@remotra/cli`.
- The hooks do not run a program named by the folder's Git configuration (a filter, a text converter, or the command that
  fetches a missing object). The ban on fetching a missing object needs a recent Git.

### Coming from a preview

- **If you use the hooks, updating the CLI is not enough:** the hook files are kept in each project. In each project, for
  each agent, run `remotra hooks plan --agent <id>` and then the command it prints. Then close and reopen the agent. Codex
  asks you to trust the hooks again.
- The first `remotra sync` sends the whole project again, once. It brings back what an interrupted upload of a preview may
  have lost, and takes out of Remotra the titles of the transcript.
- A project left stuck by a connection that dropped at the end of an upload goes on with the first
  `remotra sync`, with nothing to delete.
- When a document keeps its journal in files split by date, reviews of it may come due once, though nobody edited it.
  Reviewing them again settles it.
- If the CLI is installed inside the project's repository, for example in the `node_modules` at the root of a monorepo, or
  on a Windows network share, the hooks do not run it. Install it in the user folder, and install the hooks again.
