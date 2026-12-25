// The text every hook of the project runs: the same in the four agents and in Git. It is kept in the project's own files,
// so another version of it only reaches a project when its hooks are installed again (`hooksOutdated`).

/** The mark every hook of the Remotra carries, in the agents' files and in Git's. */
export const HOOK_MARK = "remotra-hook";

/**
 * The fixed one-line loader, the same in the four adapters and the Git hooks: it finds the project root (the agent's
 * variable, or up from the working folder to `remotra.json`), reads `graph/.local/remotra-cli/launch.json` and imports
 * the CLI it names in the same process. It exits 0 with no output when the file is missing, with `REMOTRA_HOOKS=off`,
 * with a missing `cli_path` and on any error of its own.
 *
 * `launch.json` may have come with the project, in a commit, so it is believed only for the `cli_path`, and only when that
 * is this CLI, out of the project:
 * - it is on this machine. The address of a network share is refused before anything asks for it, for Windows sends the
 *   person's sign-in to the server that answers. So the root of the path is `/` or, on Windows, a drive, and no other:
 *   neither `\\server\share\`, longer, nor the lone backslash of `\??\UNC\`, which leads to a share too;
 * - it is written as its real address: one through a link, or through `/proc`, could say where a file is without knowing
 *   the machine;
 * - it is a file of a package named `@remotra/cli`: another program could look in the project for what to run, as `npx`;
 * - no project holds it. The nearest `remotra.json` came with the project too, so every folder above that has one, or is a
 *   repository, counts. The person's own folder does not count as a repository, for the CLI is installed there. A folder
 *   is known by its number on the disk and not by how it is written.
 *
 * It holds no double quote, `$`, backtick, backslash nor `%`, so the same text works inside the double quotes of `sh` and
 * of `cmd.exe`.
 */
// prettier-ignore
export const LOADER = "try{if(process.env.REMOTRA_HOOKS==='off')process.exit(0);const f=require('node:fs'),p=require('node:path'),s=process.env.CLAUDE_PROJECT_DIR||process.cwd();let r=s;for(;;){if(f.existsSync(p.join(r,'remotra.json')))break;const u=p.dirname(r);if(u===r)process.exit(0);r=u}const c=JSON.parse(f.readFileSync(p.join(r,'graph','.local','remotra-cli','launch.json'),'utf8')).cli_path;if(typeof c!=='string'||p.parse(c).root.length!==(p.sep==='/'?1:3)||!f.existsSync(c))process.exit(0);const q=f.realpathSync.native,k=q(c);if(k!==c||JSON.parse(f.readFileSync(p.join(p.dirname(p.dirname(k)),'package.json'),'utf8')).name!=='@remotra/cli')process.exit(0);const i=(x)=>{const t=f.statSync(x,{bigint:true});return t.ino?t.dev+':'+t.ino:q(x)},u=(x)=>{const l=[];for(let d=p.resolve(x);;d=p.dirname(d)){l.push(d);if(p.dirname(d)===d)return l}},o=u(k).map(i);let m=[];try{m=u(q(require('node:os').homedir())).map(i)}catch(e){}for(const d of u(s).concat(u(q(s))))if(o.includes(i(d))&&(f.existsSync(p.join(d,'remotra.json'))||f.existsSync(p.join(d,'.git'))&&!m.includes(i(d))))process.exit(0);const a=process.argv.slice(1);if(a[0]!=='remotra-hook')process.exit(0);process.env.REMOTRA_HOOK_ROOT=r;process.argv=[process.argv[0],k,'hook'].concat(a.slice(1));import(require('node:url').pathToFileURL(k).href).catch(()=>process.exit(0))}catch(e){process.exit(0)}";
