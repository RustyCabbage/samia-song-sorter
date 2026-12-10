// Git steps for the local add page (scripts/add-server.mjs): commit the files
// an Add changed, list the commits GitHub does not have yet, push them to
// main, and check when the live site has them. Git runs as a program with
// its arguments as a list (no shell), in the repo folder, and never asks for
// a password in the window: if GitHub needs a sign-in, the push fails with a
// message instead of waiting.

import { execFile } from 'node:child_process';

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
        if (err.code === 'ENOENT') return reject(new Error('Git is not installed, or not on the PATH. Install Git for Windows, then try again.'));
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
  const out = await git(root, ['status', '--porcelain', '--untracked-files=no', '--', ...files]);
  return out.split('\n').filter(Boolean).map(l => l.slice(3));
}

// The commit message for what an Add did
export function commitMessage(result) {
  if (result.kind === 'list') return `Add ${result.name} by ${result.artist}`;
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
  if (!changed) throw new Error('Nothing to commit: these files have no changes. Were they committed already?');
  try {
    // --only: the named files alone, whatever else is staged
    await git(root, ['commit', '--only', '-m', message, '--', ...files]);
  } catch (e) {
    if (/user\.email|user\.name|tell me who you are/i.test(e.stderr ?? e.message)) {
      throw new Error('Git does not know your name yet. In the repo folder run: git config user.name "Your Name" and git config user.email "you@example.com", then try again.');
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

// Pushes this folder's main to GitHub. If GitHub has commits this folder
// lacks, they are fetched and this folder's commits are put on top of them
// first. That needs no uncommitted changes in the folder (they could clash
// and be left half-merged), so with any it stops and says which; if putting
// the commits on top clashes, it is undone and nothing is pushed.
export async function pushMain(root) {
  const branch = await branchOf(root);
  if (branch !== BRANCH) throw new Error(`This folder is on the branch "${branch}", not main. Switch to main to push from here.`);
  try { await git(root, ['fetch', 'origin', BRANCH], { timeout: 120000 }); }
  catch (e) { throw new Error(`Could not reach GitHub: ${e.message}`); }
  const behind = Number((await git(root, ['rev-list', '--count', `HEAD..origin/${BRANCH}`])).trim());
  const newer = `GitHub has ${behind} newer commit${behind === 1 ? '' : 's'} than this folder`;
  if (behind > 0) {
    const dirty = await uncommitted(root);
    if (dirty.length) {
      throw new Error(`Not pushed: ${newer}, and these files have changes not committed: ${dirty.join(', ')}. Commit them, or run "git stash", push, then "git stash pop".`);
    }
    try {
      await git(root, ['rebase', `origin/${BRANCH}`]);
    } catch (e) {
      const clashes = (await git(root, ['diff', '--name-only', '--diff-filter=U']).catch(() => '')).split('\n').filter(Boolean);
      await git(root, ['rebase', '--abort']).catch(() => {});
      if (clashes.length) {
        throw new Error(`Not pushed: ${newer}, and they change the same lines of ${clashes.join(', ')}. Your commits are still here. Run "git pull --rebase" in the repo folder, sort out the clash, then push again.`);
      }
      throw new Error(`Not pushed: ${newer}, and putting yours on top failed: ${e.message}`);
    }
  }
  // After the fetch, so commits that reached GitHub some other way are not counted
  const { commits } = await pendingCommits(root);
  if (!commits.length) return { pushed: [], pulled: behind, head: (await git(root, ['rev-parse', 'HEAD'])).trim() };
  try {
    await git(root, ['push', 'origin', `${BRANCH}:${BRANCH}`], { timeout: 120000 });
  } catch (e) {
    throw new Error(`Push failed: ${e.message}`);
  }
  const head = (await git(root, ['rev-parse', 'HEAD'])).trim();
  return { pushed: commits, pulled: behind, head };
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
