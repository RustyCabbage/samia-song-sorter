// Git steps for the local add page (scripts/add-server.mjs): commit the files
// an Add changed, list the commits GitHub lacks, push them to main, and check
// when the live site has them. Git runs with its arguments as a list (no
// shell), in the repo folder, and never prompts: if GitHub needs a sign-in,
// the push fails with a message instead of waiting unseen.

import { execFile } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { themeProblems } from './cover-theme.mjs';

// The only files an Add writes. Commit refuses anything else.
export const ADD_FILES = ['artist_data.json', 'SongListFactory.js'];
const BRANCH = 'main';

export function git(root, args, { timeout = 60000 } = {}) {
  return new Promise((resolve, reject) => {
    execFile('git', args, {
      cwd: root,
      timeout,
      windowsHide: true,
      maxBuffer: 16 * 1024 * 1024,
      // No sign-in prompt can wait unseen: HTTPS (and Git Credential
      // Manager) and SSH (a passphrase or a new host key) all fail instead
      env: { GIT_SSH_COMMAND: 'ssh -o BatchMode=yes', ...process.env, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never', LC_ALL: 'C' }
    }, (err, stdout, stderr) => {
      if (err) {
        if (err.code === 'ENOENT') return reject(new Error('Git not found on the PATH. Install Git for Windows and try again.'));
        const text = String(stderr || stdout || err.message).trim();
        const e = new Error(text.split('\n').filter(Boolean).slice(-3).join(' '));
        e.stderr = String(stderr);
        return reject(e);
      }
      resolve(String(stdout));
    });
  });
}

// Tracked files with changes not committed (staged or not), as paths
export async function uncommitted(root, files = []) {
  const out = await git(root, ['status', '--porcelain', '--no-renames', '--untracked-files=no', '--', ...files]);
  return out.split('\n').filter(Boolean).map(l => l.slice(3));
}

// The commit message for what an Add did
export function commitMessage(result) {
  if (result.kind === 'list') return `Add ${result.name} by ${result.artist}${result.placed?.length ? ` (${result.placed.join(', ')})` : ''}`;
  if (result.kind === 'list-theme') return `New colours for ${result.key} (${result.artist})`;
  return `New colours for ${result.artist}`;
}

async function branchOf(root) {
  return (await git(root, ['rev-parse', '--abbrev-ref', 'HEAD'])).trim();
}

// Commits these files as they are now in the folder, and nothing else that
// is staged or changed. Returns { hash, message }.
export async function commitFiles(root, files, message) {
  if (!files.length || files.some(f => !ADD_FILES.includes(f))) throw new Error('Only artist_data.json and SongListFactory.js can be committed from here.');
  const changed = (await git(root, ['status', '--porcelain', '--', ...files])).trim();
  if (!changed) throw new Error('Nothing to commit: these files have no changes. Already committed?');
  try {
    // --only: the named files alone, whatever else is staged
    await git(root, ['commit', '--only', '-m', message, '--', ...files]);
  } catch (e) {
    if (/user\.email|user\.name|tell me who you are/i.test(e.stderr ?? e.message)) {
      throw new Error('Git needs your name and email. In the repo folder run git config user.name "Your Name" and git config user.email "you@example.com", then try again.');
    }
    throw new Error(`Commit failed: ${e.message}`);
  }
  const hash = (await git(root, ['rev-parse', '--short', 'HEAD'])).trim();
  return { hash, message };
}

// The commits on this branch that origin/main does not have, newest first:
// [{ hash, time (seconds), subject, files }]. From what git last fetched, so
// it needs no network.
export async function pendingCommits(root) {
  const branch = await branchOf(root);
  const upstream = `origin/${BRANCH}`;
  try { await git(root, ['rev-parse', '--verify', '--quiet', upstream]); }
  catch { return { branch, commits: [], note: `This folder has no ${upstream} to compare with.` }; }
  const out = await git(root, ['log', '--format=%x1e%h%x1f%ct%x1f%s', '--name-only', `${upstream}..HEAD`]);
  const commits = out.split('\x1e').filter(s => s.trim()).map(block => {
    const [head, ...names] = block.split('\n');
    const [hash, time, subject] = head.split('\x1f');
    return { hash, time: Number(time), subject, files: names.filter(Boolean).length };
  });
  return { branch, commits, note: '' };
}

// True while a rebase, merge or cherry-pick is under way in this folder (the
// owner's own, or one left half done). Git steps here stop rather than touch it.
// Returns the git command that ends it, or '' when none is under way.
const UNDER_WAY = [['rebase-merge', 'rebase'], ['rebase-apply', 'rebase'], ['MERGE_HEAD', 'merge'], ['CHERRY_PICK_HEAD', 'cherry-pick'], ['REVERT_HEAD', 'revert']];
async function midOperation(root) {
  for (const [name, what] of UNDER_WAY) {
    const p = (await git(root, ['rev-parse', '--git-path', name])).trim();
    if (existsSync(resolve(root, p))) return what;
  }
  return '';
}
const underWay = what => `A ${what} is already under way in this folder. Finish it, or run "git ${what} --abort", then try again.`;

// Brings this folder's main up to date with GitHub's: fetches, and if GitHub
// has commits this folder lacks, puts this folder's own commits on top of
// them (a rebase), so a later "git pull" never finds the two apart. Changes
// not committed are set aside for the rebase and put back after (autostash),
// unless GitHub's new commits change the same files, where putting them
// back could leave conflict marks in them. A rebase that clashes is undone
// whole: nothing is left half done. Throws a plain message when it cannot
// sync; returns { pulled } (how many commits came from GitHub).
export async function syncMain(root) {
  const what = await midOperation(root);
  if (what) throw new Error(underWay(what));
  const branch = await branchOf(root);
  if (branch !== BRANCH) throw new Error(`This folder is on the branch "${branch}", not main.`);
  try { await git(root, ['fetch', 'origin', BRANCH], { timeout: 120000 }); }
  catch (e) { throw new Error(`Could not reach GitHub: ${e.message}`); }
  const behind = Number((await git(root, ['rev-list', '--count', `HEAD..origin/${BRANCH}`])).trim());
  if (!behind) return { pulled: 0 };
  const newer = `GitHub has ${behind} commit${behind === 1 ? '' : 's'} this folder lacks`;
  const dirty = await uncommitted(root);
  if (dirty.length) {
    const theirs = (await git(root, ['diff', '--name-only', `HEAD...origin/${BRANCH}`])).split('\n').filter(Boolean);
    const both = dirty.filter(f => theirs.includes(f));
    if (both.length) {
      throw new Error(`${newer}, and they change ${both.join(', ')}, which also ${both.length === 1 ? 'has' : 'have'} changes not committed here. Commit those changes (or run "git stash"), then try again.`);
    }
    // Autostash puts changes back unstaged, so a staged change (other than a
    // new file) would lose its staging, or its staged version. Stop instead.
    const staged = (await git(root, ['diff', '--cached', '--no-renames', '--name-only', '--diff-filter=a'])).split('\n').filter(Boolean);
    if (staged.length) {
      throw new Error(`${newer}, and ${staged.join(', ')} ${staged.length === 1 ? 'has' : 'have'} staged changes not committed. Commit them, or unstage them with "git restore --staged", then try again.`);
    }
  }
  try {
    await git(root, ['rebase', '--autostash', `origin/${BRANCH}`]);
  } catch (e) {
    const clashes = (await git(root, ['diff', '--name-only', '--diff-filter=U']).catch(() => '')).split('\n').filter(Boolean);
    // --abort also puts back what --autostash set aside
    await git(root, ['rebase', '--abort']).catch(() => {});
    if (clashes.length) {
      throw new Error(`${newer}, and they change the same lines of ${clashes.join(', ')} as your commits. Your commits are still here, unchanged. Run "git pull --rebase" in the repo folder and resolve the conflict.`);
    }
    throw new Error(`${newer}, and putting your commits on top failed: ${e.message}`);
  }
  return { pulled: behind };
}

// Loads SongListFactory.js as the site does and prints every list
const LOAD_SITE = `
const { songListRepo: repo } = await import(process.argv[1]);
console.log(JSON.stringify(repo.getAllLists().map(({ id }) => {
  const { artist, name, songs, theme } = repo.getList(id);
  return { artist, name, songs, theme };
})));
`;

// The lists the site would show with the committed files, read in a Node
// process of its own, from a throwaway copy
async function committedLists(root) {
  const dir = mkdtempSync(join(tmpdir(), 'add-check-'));
  try {
    for (const f of ADD_FILES) writeFileSync(join(dir, f), await git(root, ['show', `HEAD:${f}`]));
    writeFileSync(join(dir, 'package.json'), '{"type":"module"}\n');
    const url = pathToFileURL(join(dir, 'SongListFactory.js')).href;
    return await new Promise((done, fail) => {
      execFile(process.execPath, ['--input-type=module', '-e', LOAD_SITE, url], { timeout: 30000, windowsHide: true, maxBuffer: 32 * 1024 * 1024 }, (err, stdout, stderr) => {
        if (err) {
          const why = String(stderr).split('\n').find(l => /^\w*Error\b/.test(l)) ?? err.message;
          return fail(new Error(why.trim()));
        }
        done(JSON.parse(stdout));
      });
    });
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  }
}

// What is wrong with one list, or ''
function listProblem({ artist, name, songs, theme }) {
  const list = `${name} (${artist})`;
  if (!Array.isArray(songs) || songs.length < 2) return `${list} has fewer than 2 songs.`;
  const seen = new Set();
  for (const s of songs) {
    if (typeof s !== 'string' || !s.trim()) return `${list} has a song with no name.`;
    if (s !== s.trim()) return `${list} has a space at the start or end of "${s}".`;
    if (s.includes(' > ')) return `${list} has " > " in "${s}", which copied preferences use between two songs.`;
    if (seen.has(s.toLowerCase())) return `${list} has "${s}" twice.`;
    seen.add(s.toLowerCase());
  }
  const problems = theme ? themeProblems(theme) : ['there are none'];
  if (problems.length) return `the colours of ${list} do not work: ${problems.join('; ')}.`;
  return '';
}

// Throws unless the site loads and its lists are sound with the files as
// committed, which is what a push puts live. GitHub's own check on main only
// runs once the push is live.
export async function checkSite(root) {
  let lists;
  try { lists = await committedLists(root); }
  catch (e) { throw new Error(`Not pushed: the site would not load with these files (${e.message}).`); }
  const problem = lists.length ? lists.map(listProblem).find(Boolean) : 'the site would have no lists.';
  if (problem) throw new Error(`Not pushed: ${problem}`);
  // Lists the site does not show: names only, as the repo's own tests ask
  const data = JSON.parse(await git(root, ['show', 'HEAD:artist_data.json']));
  for (const [artist, { songs }] of Object.entries(data)) {
    for (const [key, names] of Object.entries(songs)) {
      if (!Array.isArray(names) || !names.length) throw new Error(`Not pushed: the list "${key}" (${artist}) has no songs.`);
      const bad = names.find(s => typeof s !== 'string' || !s || s !== s.trim());
      if (bad !== undefined) throw new Error(`Not pushed: the list "${key}" (${artist}) has an empty name or a space at an end: ${JSON.stringify(bad)}.`);
    }
  }
}

// Pushes this folder's main to GitHub, after syncMain has put this folder's
// commits on top of any newer ones there. A clash, or files that would
// break the site, push nothing.
export async function pushMain(root) {
  const what = await midOperation(root);
  if (what) throw new Error(`Not pushed. ${underWay(what)}`);
  const branch = await branchOf(root);
  if (branch !== BRANCH) throw new Error(`This folder is on the branch "${branch}", not main. Switch to main to push from here.`);
  let pulled;
  try { ({ pulled } = await syncMain(root)); }
  catch (e) { throw new Error(/^Could not reach/.test(e.message) ? e.message : `Not pushed: ${e.message}`); }
  // After the fetch, so commits that reached GitHub some other way are not counted
  const { commits } = await pendingCommits(root);
  if (!commits.length) return { pushed: [], pulled, head: (await git(root, ['rev-parse', 'HEAD'])).trim() };
  await checkSite(root);
  try {
    await git(root, ['push', 'origin', `${BRANCH}:${BRANCH}`], { timeout: 120000 });
  } catch (e) {
    throw new Error(`Push failed: ${e.message}`);
  }
  const head = (await git(root, ['rev-parse', 'HEAD'])).trim();
  return { pushed: commits, pulled, head };
}

// The live site's address, from the GitHub remote: github.com/Owner/repo
// is served at https://owner.github.io/repo/.
export async function liveSiteUrl(root) {
  const url = (await git(root, ['remote', 'get-url', 'origin'])).trim();
  const m = url.match(/github\.com[:/]([^/]+)\/([^/]+?)(?:\.git)?\/?$/i);
  if (!m) return null;
  return `https://${m[1].toLowerCase()}.github.io/${m[2]}/`;
}

// Whether the live site serves the artist_data.json of this commit. The
// time in the query keeps any cache from answering with an old copy.
export async function isLive(root, head, { fetchText } = {}) {
  const site = await liveSiteUrl(root);
  if (!site) return { live: false, site: null };
  const want = JSON.parse(await git(root, ['show', `${head}:artist_data.json`]));
  const get = fetchText ?? (async u => {
    const res = await fetch(u, { cache: 'no-store' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.text();
  });
  let got;
  try { got = JSON.parse(await get(`${site}artist_data.json?t=${Date.now()}`)); }
  catch { return { live: false, site }; }
  return { live: JSON.stringify(got) === JSON.stringify(want), site };
}
