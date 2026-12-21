// Commit and push from the local add page (scripts/add-git.mjs through
// scripts/add-server.mjs), on throwaway git repos: a bare one stands in for
// GitHub, one clone is the owner's folder and another makes changes "on
// GitHub" that the folder does not have yet. No network is used.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { request } from 'node:http';
import { readFileSync, writeFileSync, mkdtempSync, copyFileSync, rmSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createAddServer } from '../scripts/add-server.mjs';
import { commitFiles, liveSiteUrl, syncMain, pushMain, checkSite } from '../scripts/add-git.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const FIX = name => join(ROOT, 'tests', 'fixtures', name);
const ALBUM = 'https://open.spotify.com/album/37mwvUCrctINwVYeayXa7h';
const albumHtml = readFileSync(FIX('spotify-embed-album.html'), 'utf8').replace(/"subtitle":"Samia"/g, '"subtitle":"Phoebe Bridgers"');

let top, origin, work, other, server, port, liveText;

const run = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, LC_ALL: 'C' } }).trimEnd();
const setUser = dir => { run(dir, 'config', 'user.name', 'Test'); run(dir, 'config', 'user.email', 'test@example.com'); run(dir, 'config', 'commit.gpgsign', 'false'); };
const subjects = (dir, range) => run(dir, 'log', '--format=%s', range).split('\n').filter(Boolean);

before(async () => {
  top = mkdtempSync(join(tmpdir(), 'add-git-'));
  origin = join(top, 'origin.git');
  run(top, 'init', '-q', '--bare', '-b', 'main', origin);
  const seed = join(top, 'seed');
  run(top, 'init', '-q', '-b', 'main', seed);
  setUser(seed);
  // Bloodless gets a wrong page colour, so redoing its colours changes the file
  const data = JSON.parse(readFileSync(join(ROOT, 'artist_data.json'), 'utf8'));
  data.samia.themes.bloodless.backgroundColor = '#000000';
  writeFileSync(join(seed, 'artist_data.json'), JSON.stringify(data, null, 2) + '\n');
  copyFileSync(join(ROOT, 'SongListFactory.js'), join(seed, 'SongListFactory.js'));
  writeFileSync(join(seed, 'README.md'), 'readme\n');
  run(seed, 'add', '.');
  run(seed, 'commit', '-q', '-m', 'Start');
  run(seed, 'remote', 'add', 'origin', origin);
  run(seed, 'push', '-q', 'origin', 'main');
  work = join(top, 'work');
  other = join(top, 'other');
  run(top, 'clone', '-q', origin, work);
  run(top, 'clone', '-q', origin, other);
  setUser(work);
  setUser(other);
  server = createAddServer({
    root: work,
    fetchHtml: async () => albumHtml,
    fetchImage: async () => readFileSync(FIX('jpeg/base420.jpg')),
    fetchLive: async () => liveText
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  port = server.address().port;
});

after(() => {
  server?.close();
  if (top) rmSync(top, { recursive: true, force: true });
});

function post(path, body = {}) {
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, path, method: 'POST', headers: { host: `localhost:${port}`, 'content-type': 'application/json' } }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, json: JSON.parse(Buffer.concat(chunks).toString('utf8')) }));
    });
    req.on('error', reject);
    req.end(JSON.stringify(body));
  });
}

// Changes artist_data.json "on GitHub", through the other clone
function changeOnGitHub(edit, message) {
  run(other, 'pull', '-q', '--rebase', 'origin', 'main');
  const path = join(other, 'artist_data.json');
  const data = JSON.parse(readFileSync(path, 'utf8'));
  edit(data);
  writeFileSync(path, JSON.stringify(data, null, 2) + '\n');
  run(other, 'commit', '-q', '-am', message);
  run(other, 'push', '-q', 'origin', 'main');
}

test('Commit takes only the files the last Add wrote, with a message naming the list', async () => {
  assert.match((await post('/api/commit')).json.error, /add a list first/);
  assert.deepEqual((await post('/api/pending')).json.commits, []);

  // Something else staged and changed in the folder stays out of the commit
  writeFileSync(join(work, 'notes.txt'), 'mine\n');
  run(work, 'add', 'notes.txt');
  writeFileSync(join(work, 'README.md'), 'edited\n');

  await post('/api/lookup', { link: ALBUM });
  const add = await post('/api/add', { link: ALBUM, artist: 'Phoebe Bridgers', name: 'Bloodless (test)', key: 'bloodless_pb' });
  assert.equal(add.status, 200, JSON.stringify(add.json));
  const c = await post('/api/commit');
  assert.equal(c.status, 200, JSON.stringify(c.json));
  assert.equal(c.json.message, 'Add Bloodless (test) by Phoebe Bridgers');
  assert.equal(run(work, 'rev-parse', '--short', 'HEAD'), c.json.hash);
  assert.deepEqual(run(work, 'show', '--name-only', '--format=', 'HEAD').split('\n').sort(), ['SongListFactory.js', 'artist_data.json']);
  assert.match(run(work, 'status', '--porcelain'), /^A  notes\.txt$/m);
  assert.match(run(work, 'status', '--porcelain'), /^ M README\.md$/m);
  // Once committed, a second press has nothing to do
  assert.match((await post('/api/commit')).json.error, /add a list first/);

  const pending = await post('/api/pending');
  assert.equal(pending.json.branch, 'main');
  assert.equal(pending.json.commits.length, 1);
  assert.equal(pending.json.commits[0].subject, 'Add Bloodless (test) by Phoebe Bridgers');
  assert.equal(pending.json.commits[0].files, 2);
});

test('two Adds before a Commit go into one commit with both files and both names', async () => {
  await post('/api/lookup', { link: ALBUM });
  const list = await post('/api/add', { link: ALBUM, artist: 'Phoebe Bridgers', name: 'Second (test)', key: 'second_pb' });
  assert.equal(list.status, 200, JSON.stringify(list.json));
  const colours = await post('/api/add', { link: ALBUM, artist: 'Samia', key: 'bloodless', themeOnly: true });
  assert.equal(colours.status, 200, JSON.stringify(colours.json));
  assert.deepEqual(colours.json.commitFiles, ['artist_data.json', 'SongListFactory.js']);
  assert.deepEqual(colours.json.handEdits, []);
  const c = await post('/api/commit');
  assert.equal(c.status, 200, JSON.stringify(c.json));
  assert.equal(c.json.message, 'Add Second (test) by Phoebe Bridgers; New colours for bloodless (Samia)');
  assert.deepEqual(run(work, 'show', '--name-only', '--format=', 'HEAD').split('\n').sort(), ['SongListFactory.js', 'artist_data.json']);
  assert.deepEqual(run(work, 'status', '--porcelain', '--', 'artist_data.json', 'SongListFactory.js'), '');
  assert.equal((await post('/api/pending')).json.commits.length, 2);
});

test('with GitHub ahead, Push stops when a file GitHub changed also has changes not committed here, and changes nothing', async () => {
  changeOnGitHub(d => { d.lorde.theme.textColor = d.lorde.theme.textColor.toLowerCase(); }, 'Lorde change on GitHub');
  const data = join(work, 'artist_data.json');
  const saved = readFileSync(data, 'utf8');
  writeFileSync(data, saved + '\n');
  const head = run(work, 'rev-parse', 'HEAD');
  const p = await post('/api/push');
  assert.equal(p.status, 400);
  assert.match(p.json.error, /^Not pushed: GitHub has 1 commit this folder lacks, and they change artist_data\.json, which also has changes not committed here\./);
  assert.equal(run(work, 'rev-parse', 'HEAD'), head);
  assert.match(run(work, 'status', '--porcelain'), /^A  notes\.txt$/m);
  assert.match(run(work, 'status', '--porcelain'), /^ M README\.md$/m);
  assert.match(run(work, 'status', '--porcelain'), /^ M artist_data\.json$/m);
  assert.equal(run(origin, 'log', '-1', '--format=%s', 'main'), 'Lorde change on GitHub');
  writeFileSync(data, saved);
});

test('Push sends every commit GitHub lacks, after taking GitHub\'s newer commits first, and keeps other changes not committed', async () => {
  writeFileSync(join(work, 'loose.txt'), 'not tracked\n');
  const p = await post('/api/push');
  assert.equal(p.status, 200, JSON.stringify(p.json));
  assert.deepEqual(p.json.pushed.map(c => c.subject), ['Add Second (test) by Phoebe Bridgers; New colours for bloodless (Samia)', 'Add Bloodless (test) by Phoebe Bridgers']);
  assert.equal(p.json.pulled, 1);
  assert.deepEqual(subjects(origin, 'main').slice(0, 4),
    ['Add Second (test) by Phoebe Bridgers; New colours for bloodless (Samia)', 'Add Bloodless (test) by Phoebe Bridgers', 'Lorde change on GitHub', 'Start']);
  assert.equal(p.json.head, run(origin, 'rev-parse', 'main'));
  assert.deepEqual((await post('/api/pending')).json.commits, []);
  // Set aside for the rebase and put back after
  assert.equal(readFileSync(join(work, 'README.md'), 'utf8'), 'edited\n');
  assert.equal(readFileSync(join(work, 'notes.txt'), 'utf8'), 'mine\n');
  assert.ok(!run(work, 'stash', 'list'), 'a stash was left behind');
  assert.match(run(work, 'status', '--porcelain'), /^\?\? loose\.txt$/m);
  rmSync(join(work, 'loose.txt'));
  // Nothing left to push: Push says so and pushes nothing
  const again = await post('/api/push');
  assert.deepEqual(again.json.pushed, []);
  run(work, 'reset', '-q', 'notes.txt');
  run(work, 'checkout', '--', 'README.md');
  rmSync(join(work, 'notes.txt'));
});

test('a clash with GitHub pushes nothing and leaves the commit in the folder', async () => {
  const name = 'Bloodless (test)';
  changeOnGitHub(d => { d.phoebe_bridgers.songs.bloodless_pb[0] = 'Changed on GitHub'; }, 'Song renamed on GitHub');
  const path = join(work, 'artist_data.json');
  const data = JSON.parse(readFileSync(path, 'utf8'));
  data.phoebe_bridgers.songs.bloodless_pb[0] = 'Changed here';
  writeFileSync(path, JSON.stringify(data, null, 2) + '\n');
  const done = await commitFiles(work, ['artist_data.json'], `Rename a song in ${name}`);
  const before = run(work, 'rev-parse', 'HEAD');
  const p = await post('/api/push');
  assert.equal(p.status, 400);
  assert.match(p.json.error, /^Not pushed: GitHub has 1 commit this folder lacks, and they change the same lines of artist_data\.json as your commits\. Your commits are still here, unchanged\./);
  assert.equal(run(work, 'diff', '--name-only', '--diff-filter=U'), '');
  assert.equal(run(work, 'status', '--porcelain', '--untracked-files=no'), '');
  assert.equal(run(work, 'rev-parse', 'HEAD'), before);
  assert.equal(run(work, 'rev-parse', '--short', 'HEAD'), done.hash);
  assert.ok(!existsSync(join(work, '.git', 'rebase-merge')) && !existsSync(join(work, '.git', 'rebase-apply')), 'a rebase was left half done');
  assert.notEqual(run(origin, 'log', '-1', '--format=%s', 'main'), `Rename a song in ${name}`);
  // Clear the clash for the tests after this one
  run(work, 'reset', '-q', '--keep', 'HEAD~1');
  run(work, 'pull', '-q', '--rebase', '--autostash', 'origin', 'main');
});

test('an Add over changes already in the files says the commit takes them in too', async () => {
  const path = join(work, 'SongListFactory.js');
  writeFileSync(path, readFileSync(path, 'utf8') + '// by hand\n');
  await post('/api/lookup', { link: ALBUM });
  const r = await post('/api/add', { link: ALBUM, artist: 'Phoebe Bridgers', name: 'Third (test)', key: 'third_pb' });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.deepEqual(r.json.handEdits, ['SongListFactory.js']);
  // A commit made outside the page clears what the page would commit
  run(work, 'commit', '-q', '-am', 'By hand');
  const c = await post('/api/commit');
  assert.equal(c.status, 400);
  assert.match(c.json.error, /Nothing to commit/);
  const next = await post('/api/add', { link: ALBUM, artist: 'Samia', key: 'bloodless', themeOnly: true });
  assert.equal(next.status, 200, JSON.stringify(next.json));
  assert.equal(next.json.commitMessage, 'New colours for bloodless (Samia)');
  run(work, 'reset', '-q', '--hard', 'origin/main');
});

test('Push refuses another branch, and Commit refuses other files', async () => {
  run(work, 'switch', '-q', '-c', 'side');
  const p = await post('/api/push');
  assert.match(p.json.error, /on the branch "side", not main/);
  run(work, 'switch', '-q', 'main');
  await assert.rejects(commitFiles(work, ['README.md'], 'x'), /Only artist_data\.json and SongListFactory\.js/);
  await assert.rejects(commitFiles(work, ['artist_data.json'], 'x'), /Nothing to commit/);
});

test('the live check compares the live artist_data.json with the pushed one', async () => {
  const head = run(work, 'rev-parse', 'HEAD');
  assert.match((await post('/api/live', { head: 'HEAD; rm -rf /' })).json.error, /No commit given/);
  // A local path as origin: no site to check
  assert.deepEqual((await post('/api/live', { head })).json, { live: false, site: null });
  run(work, 'remote', 'set-url', 'origin', 'https://github.com/RustyCabbage/samia-song-sorter.git');
  try {
    assert.equal(await liveSiteUrl(work), 'https://rustycabbage.github.io/samia-song-sorter/');
    liveText = readFileSync(join(ROOT, 'artist_data.json'), 'utf8');
    assert.equal((await post('/api/live', { head })).json.live, false);
    liveText = run(work, 'show', `${head}:artist_data.json`);
    assert.deepEqual((await post('/api/live', { head })).json, { live: true, site: 'https://rustycabbage.github.io/samia-song-sorter/' });
    liveText = '<html>not json';
    assert.equal((await post('/api/live', { head })).json.live, false);
  } finally {
    run(work, 'remote', 'set-url', 'origin', origin);
  }
  run(work, 'remote', 'set-url', 'origin', 'git@github.com:RustyCabbage/samia-song-sorter.git');
  assert.equal(await liveSiteUrl(work), 'https://rustycabbage.github.io/samia-song-sorter/');
  run(work, 'remote', 'set-url', 'origin', origin);
});

test('Commit takes GitHub\'s newer commits first, so a later "git pull" fast-forwards', async () => {
  changeOnGitHub(d => { d.lorde.theme.textColor = d.lorde.theme.textColor.toUpperCase(); }, 'Another change on GitHub');
  await post('/api/lookup', { link: ALBUM });
  const add = await post('/api/add', { link: ALBUM, artist: 'Phoebe Bridgers', name: 'Synced (test)', key: 'synced_pb' });
  assert.equal(add.status, 200, JSON.stringify(add.json));
  const c = await post('/api/commit');
  assert.equal(c.status, 200, JSON.stringify(c.json));
  assert.equal(c.json.pulled, 1);
  assert.equal(c.json.note, '');
  assert.equal(c.json.hash, run(work, 'rev-parse', '--short', 'HEAD'));
  assert.equal(run(work, 'rev-parse', 'HEAD~1'), run(origin, 'rev-parse', 'main'));
  assert.deepEqual(subjects(work, 'origin/main..HEAD'), ['Add Synced (test) by Phoebe Bridgers']);
  // GitHub's main is inside this folder's history, so "git pull --ff-only" works
  run(work, 'merge-base', '--is-ancestor', 'origin/main', 'HEAD');
  // With nothing new on GitHub, a sync takes nothing
  assert.deepEqual(await syncMain(work), { pulled: 0 });
  assert.equal((await post('/api/push')).status, 200);
});

test('a clash at Commit keeps the commit, leaves no rebase half done, and says what to do', async () => {
  changeOnGitHub(d => { d.phoebe_bridgers.songs.synced_pb[0] = 'Changed on GitHub'; }, 'Clashing change on GitHub');
  const path = join(work, 'artist_data.json');
  const data = JSON.parse(readFileSync(path, 'utf8'));
  data.phoebe_bridgers.songs.synced_pb[0] = 'Changed here';
  writeFileSync(path, JSON.stringify(data, null, 2) + '\n');
  const done = await commitFiles(work, ['artist_data.json'], 'Clashing change here');
  await assert.rejects(syncMain(work), /GitHub has 1 commit this folder lacks, and they change the same lines of artist_data\.json as your commits\. Your commits are still here, unchanged\./);
  assert.equal(run(work, 'rev-parse', '--short', 'HEAD'), done.hash);
  assert.equal(run(work, 'status', '--porcelain', '--untracked-files=no'), '');
  assert.ok(!existsSync(join(work, '.git', 'rebase-merge')) && !existsSync(join(work, '.git', 'rebase-apply')), 'a rebase was left half done');
  run(work, 'reset', '-q', '--hard', 'origin/main');
});

test('a rebase the owner has under way is left alone', async () => {
  changeOnGitHub(d => { d.phoebe_bridgers.songs.synced_pb[0] = 'Again on GitHub'; }, 'Third change on GitHub');
  const path = join(work, 'artist_data.json');
  const data = JSON.parse(readFileSync(path, 'utf8'));
  data.phoebe_bridgers.songs.synced_pb[0] = 'Again here';
  writeFileSync(path, JSON.stringify(data, null, 2) + '\n');
  run(work, 'commit', '-q', '-am', 'Mine');
  run(work, 'fetch', '-q', 'origin', 'main');
  assert.throws(() => run(work, 'rebase', 'origin/main'));
  await assert.rejects(syncMain(work), /A rebase is already under way in this folder\. Finish it, or run "git rebase --abort"/);
  await assert.rejects(pushMain(work), /Not pushed\. A rebase is already under way/);
  assert.ok(existsSync(join(work, '.git', 'rebase-merge')) || existsSync(join(work, '.git', 'rebase-apply')), 'the owner\'s rebase was aborted');
  run(work, 'rebase', '--abort');
  run(work, 'reset', '-q', '--hard', 'origin/main');
});

test('with GitHub ahead, a staged change stops the sync rather than lose its staging', async () => {
  changeOnGitHub(d => { d.lorde.theme.textColor = d.lorde.theme.textColor.toLowerCase(); }, 'Fourth change on GitHub');
  writeFileSync(join(work, 'README.md'), 'staged\n');
  run(work, 'add', 'README.md');
  writeFileSync(join(work, 'README.md'), 'staged, then changed again\n');
  const head = run(work, 'rev-parse', 'HEAD');
  const p = await post('/api/push');
  assert.equal(p.status, 400);
  assert.match(p.json.error, /^Not pushed: GitHub has 1 commit this folder lacks, and README\.md has staged changes not committed\./);
  assert.equal(run(work, 'rev-parse', 'HEAD'), head);
  assert.match(run(work, 'status', '--porcelain'), /^MM README\.md$/m);
  assert.equal(run(work, 'show', ':README.md'), 'staged');
  run(work, 'reset', '-q', '--hard', 'origin/main');
});

test('Push sends nothing when the committed files would break the site', async () => {
  run(work, 'reset', '-q', '--hard', 'origin/main');
  const dataPath = join(work, 'artist_data.json');
  const factoryPath = join(work, 'SongListFactory.js');
  const good = readFileSync(dataPath, 'utf8');
  const factory = readFileSync(factoryPath, 'utf8');
  const published = run(origin, 'rev-parse', 'main');
  const songs = d => d.lorde.songs.melodrama;
  const broken = [
    [d => songs(d).splice(1), /^Not pushed: Melodrama \(Lorde\) has fewer than 2 songs\./],
    [d => songs(d).push(songs(d)[0].toUpperCase()), /^Not pushed: Melodrama \(Lorde\) has ".*" twice\./],
    [d => songs(d).push('End space '), /^Not pushed: Melodrama \(Lorde\) has a space at the start or end of "End space "\./],
    [d => d.taylor_swift.songs.covers.push(' b'), /^Not pushed: the list "covers" \(taylor_swift\) has an empty name or a space at an end: " b"\./],
    [d => songs(d).push('A > B'), /^Not pushed: Melodrama \(Lorde\) has " > " in "A > B"/],
    [d => { d.lorde.themes.melodrama.textColor = d.lorde.themes.melodrama.backgroundColor; }, /^Not pushed: the colours of Melodrama \(Lorde\) do not work: the text does not reach 4\.5/]
  ];
  const refused = async message => {
    run(work, 'commit', '-q', '-am', 'Broken');
    const p = await post('/api/push');
    assert.equal(p.status, 400);
    assert.match(p.json.error, message);
    assert.equal(run(origin, 'rev-parse', 'main'), published);
    run(work, 'reset', '-q', '--hard', 'origin/main');
  };
  for (const [edit, message] of broken) {
    const data = JSON.parse(good);
    edit(data);
    writeFileSync(dataPath, JSON.stringify(data, null, 2) + '\n');
    await refused(message);
  }
  writeFileSync(factoryPath, factory.replace('const albumMap = {', "const albumMap = {\n    'x': 'broken,"));
  await refused(/^Not pushed: the site would not load with these files \(SyntaxError/);
  writeFileSync(factoryPath, factory.replace(/^  return repo;$/m, '  return new SongListRepository();'));
  await refused(/^Not pushed: the site would have no lists\./);

  // It is the committed files that are checked, not the folder's copy
  writeFileSync(dataPath, 'not json');
  await checkSite(work);
  run(work, 'reset', '-q', '--hard', 'origin/main');
});
