# Git repositories in this workspace

The root repository tracks the Linux Arcade toolkit, shared tooling and workspace documentation. Each project under `addons/` has its own Git repository and history. The toolkit ignores the entire `addons/` directory. A toolkit commit records no addon version pointers.

Run these commands from the toolkit root to see each working tree.

```sh
git status --short --branch
git -C addons/lotus_ascent status --short --branch
git -C addons/outworld_tavern status --short --branch
git -C addons/stamina_lab status --short --branch
```

Use the same `-C` option for `log`, `grep`, `diff`, `add` and `commit`. Paths after `-C` are relative to that repository. For example, to review the Lotus Commander history, run `git -C addons/lotus_ascent log --follow -- src/vscripts/commander.ts`.

## Recreating the workspace

A toolkit clone contains only the toolkit. Clone or restore each addon separately under the exact name shown above. Keep the three folders side by side. Lotus uses Tavern's map scripts and materials at build time. Run `./arcade` from the toolkit root as before. Each addon maintains its own generated-file rules in its local `.gitignore`.

To start another independent project, create its directory under `addons/` and run `git init -b main addons/your_addon`. Add the project's build exclusions before staging files. Configure a separate remote for each project you want to publish.

## History before the split

The toolkit retains the original commits and their IDs. Older documentation can refer to these original IDs. Use `git show <old-id> -- addons/<name>` from the toolkit root to read those changes. To check out an old combined tree, use a separate directory so its tracked files cannot overwrite the independent addon checkouts.

The individual histories start with paths relative to their addon roots. Extracting those paths changed commit IDs. The original local addon checkouts have an old-to-new ID table at `.git/legacy-commit-map`. For example, run `grep '^b415a60' addons/lotus_ascent/.git/legacy-commit-map`. A zero destination means the original commit contributed no retained change to that addon.
