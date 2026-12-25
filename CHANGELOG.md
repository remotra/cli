# Changelog

All notable changes to the Remotra CLI are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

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
