// Editing lists already on the site (scripts/edit-list.mjs), on copies of
// the real artist_data.json and SongListFactory.js. Each result is loaded
// the way the site loads it, so a broken SongListFactory.js fails here.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { listsForPage, planEdit, planDiscography, readDiscography, albumName } from '../scripts/edit-list.mjs';
import { colourChoices } from '../scripts/cover-theme.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const DATA = readFileSync(join(ROOT, 'artist_data.json'), 'utf8');
const FACTORY = readFileSync(join(ROOT, 'SongListFactory.js'), 'utf8');

// The site's list repository built from these texts, in a folder of its own
// (an imported JSON file is cached by its path)
async function siteFrom({ dataText, factoryText }) {
  const dir = mkdtempSync(join(tmpdir(), 'edit-list-'));
  try {
    writeFileSync(join(dir, 'artist_data.json'), dataText);
    writeFileSync(join(dir, 'SongListFactory.js'), factoryText);
    return (await import(pathToFileURL(join(dir, 'SongListFactory.js')).href)).songListRepo;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('the page gets every artist on the site with its lists and discography', () => {
  const artists = listsForPage(DATA, FACTORY);
  const data = JSON.parse(DATA);
  // "other" has its line commented out, so it is not on the site
  assert.deepEqual(artists.map(a => a.key), Object.keys(data).filter(k => k !== 'other'));
  const samia = artists.find(a => a.key === 'samia');
  assert.equal(samia.lists.find(l => l.key === 'honey').songs.length, data.samia.songs.honey.length);
  assert.equal(samia.lists.find(l => l.key === 'preBaby').name, 'Pre-Baby');
  assert.equal(samia.lists.find(l => l.key === 'preBaby').shown, false);
  assert.deepEqual(samia.discography.items.slice(0, 5), [{ album: 'preBaby' }, { album: 'the_baby' }, { album: 'scout' }, { song: 'Desperado' }, { song: 'Born on a Train' }]);
  assert.equal(samia.discography.name, 'Samia Discography');
  assert.equal(artists.find(a => a.key === 'lorde').discography, null);
  // Each discography read here holds the same songs the site builds
  for (const a of artists.filter(x => x.discography)) {
    const songs = a.discography.items.flatMap(i => i.album !== undefined ? data[a.key].songs[i.album] : [i.song]);
    assert.ok(songs.length > 10, a.key);
  }
});

test('discographies read here match the ones the site builds', async () => {
  const repo = await siteFrom({ dataText: DATA, factoryText: FACTORY });
  const data = JSON.parse(DATA);
  for (const a of listsForPage(DATA, FACTORY).filter(x => x.discography)) {
    const songs = a.discography.items.flatMap(i => i.album !== undefined ? data[a.key].songs[i.album] : [i.song]);
    assert.deepEqual(repo.getList(`${a.key}_discography`).songs, songs, a.key);
  }
});

test('editing a list renames, removes, adds and reorders, and a rename reaches the discography', async () => {
  const data = JSON.parse(DATA);
  // "Desperado" is typed into Samia's discography: rename it in a list that holds it
  const nonAlbum = [...data.samia.songs.nonAlbumSingles];
  assert.ok(nonAlbum.includes('Desperado'));
  const songs = nonAlbum.map(s => s === 'Desperado' ? 'Desperado (Live)' : s).filter(s => s !== nonAlbum.at(-1)).concat('A New Song').reverse();
  const plan = planEdit(DATA, FACTORY, {
    artistKey: 'samia', key: 'nonAlbumSingles', name: 'Non-Album Singles', songs, renames: [['Desperado', 'Desperado (Live)']]
  });
  assert.deepEqual(plan.files, ['artist_data.json', 'SongListFactory.js']);
  assert.match(plan.summary, /^Saved Non-Album Singles: 1 renamed, 1 removed, 1 added\.$/);
  assert.equal(plan.message, 'Edit Non-Album Singles (Samia): 1 renamed, 1 removed, 1 added');
  assert.deepEqual(JSON.parse(plan.dataText).samia.songs.nonAlbumSingles, songs);
  const disco = readDiscography(plan.factoryText, 'samia').items;
  assert.ok(disco.some(i => i.song === 'Desperado (Live)'));
  assert.ok(!disco.some(i => i.song === 'Desperado'));
  assert.match(plan.notes.join(' '), /Renamed 1 song in the discography list too/);
  const repo = await siteFrom(plan);
  assert.ok(repo.getList('samia_discography').songs.includes('Desperado (Live)'));
  // The rest of the file is as it was: only the discography array changed
  const outside = t => t.replace(/const samiaDiscography = \[[\s\S]*?\];/, '');
  assert.equal(outside(plan.factoryText), outside(FACTORY));
});

test('a new list name goes in the name map, and the name the key spells takes the entry out', async () => {
  const plan = planEdit(DATA, FACTORY, { artistKey: 'lorde', key: 'virgin', name: 'Virgin (2025)', songs: JSON.parse(DATA).lorde.songs.virgin });
  assert.deepEqual(plan.files, ['SongListFactory.js']);
  assert.equal(albumName(plan.factoryText, 'virgin'), 'Virgin (2025)');
  assert.equal((await siteFrom(plan)).getList('virgin').name, 'Virgin (2025)');
  const back = planEdit(plan.dataText, plan.factoryText, { artistKey: 'lorde', key: 'virgin', name: 'Virgin', songs: JSON.parse(DATA).lorde.songs.virgin });
  assert.equal(back.factoryText, FACTORY);
  // A name with quotes in it stays one string
  const quoted = planEdit(DATA, FACTORY, { artistKey: 'lorde', key: 'virgin', name: 'Lorde\'s "Virgin"', songs: JSON.parse(DATA).lorde.songs.virgin });
  assert.equal((await siteFrom(quoted)).getList('virgin').name, 'Lorde\'s "Virgin"');
});

test('colours changed on the page are checked before they are saved', () => {
  const data = JSON.parse(DATA);
  const theme = data.samia.themes.honey;
  const pick = colourChoices(theme, 'button', []).shades.find(c => c.ok);
  const plan = planEdit(DATA, FACTORY, { artistKey: 'samia', key: 'honey', songs: data.samia.songs.honey, theme: pick.theme });
  assert.deepEqual(plan.files, ['artist_data.json']);
  const saved = JSON.parse(plan.dataText).samia.themes.honey;
  assert.equal(saved.buttonColor, pick.hex);
  assert.equal(saved.cover, theme.cover);
  assert.deepEqual(saved.meshColors, theme.meshColors);
  assert.throws(() => planEdit(DATA, FACTORY, { artistKey: 'samia', key: 'honey', songs: data.samia.songs.honey, theme: { ...theme, textColor: theme.backgroundColor } }),
    /Those colours do not work: the text does not reach 4\.5 on the page/);
});

test('bad song lists are refused with a plain message', () => {
  const songs = JSON.parse(DATA).samia.songs.honey;
  const edit = s => () => planEdit(DATA, FACTORY, { artistKey: 'samia', key: 'honey', songs: s });
  assert.throws(edit([...songs, songs[0].toUpperCase()]), /Honey has a song twice: /);
  assert.throws(edit([...songs, '   ']), /A song has no name/);
  assert.throws(edit(['Only one']), /needs at least 2 songs/);
  assert.throws(edit([...songs, 'Bad\u0007name']), /control character/);
  assert.throws(edit(songs), /Nothing changed/);
  assert.throws(() => planEdit(DATA, FACTORY, { artistKey: 'samia', key: 'nope', songs }), /No list "nope"/);
});

test('a list can be deleted, unless the discography takes it in or it is the artist\'s only one', async () => {
  const plan = planEdit(DATA, FACTORY, { artistKey: 'lorde', key: 'solar_power', remove: true });
  assert.equal(plan.message, 'Delete Solar Power (Lorde)');
  assert.equal(JSON.parse(plan.dataText).lorde.songs.solar_power, undefined);
  assert.equal((await siteFrom(plan)).getList('solar_power'), null);
  // A list with a name map entry loses it too
  const sns = planEdit(DATA, FACTORY, { artistKey: 'sabrina_carpenter', key: 'sns', remove: true });
  assert.deepEqual(sns.files, ['artist_data.json', 'SongListFactory.js']);
  assert.doesNotMatch(sns.factoryText, /'sns':/);
  assert.throws(() => planEdit(DATA, FACTORY, { artistKey: 'samia', key: 'honey', remove: true }), /in the discography list/);
  assert.throws(() => planEdit(DATA, FACTORY, { artistKey: 'blue_october', key: 'foiled', remove: true }), /only list/);
});

test('a discography can be reordered, given songs on no album, and have its typed songs removed', async () => {
  const items = listsForPage(DATA, FACTORY).find(a => a.key === 'conan_gray').discography.items;
  const changed = [...items.filter(i => i.song !== 'Grow'), { song: 'Brand New Song' }];
  const plan = planDiscography(DATA, FACTORY, { artistKey: 'conan_gray', items: changed });
  assert.deepEqual(plan.files, ['SongListFactory.js']);
  assert.equal(plan.message, 'Edit Conan Gray Discography: new songs or order');
  const songs = (await siteFrom(plan)).getList('conan_gray_discography').songs;
  assert.ok(!songs.includes('Grow'));
  assert.equal(songs.at(-1), 'Brand New Song');
  // It keeps the file's own name for the artist (conanGray.songs.x)
  assert.match(plan.factoryText, /\.\.\.conanGray\.songs\.kid_krow,/);
  // A song already on one of the albums can't be typed in again
  assert.throws(() => planDiscography(DATA, FACTORY, { artistKey: 'conan_gray', items: [...items, { song: JSON.parse(DATA).conan_gray.songs.kid_krow[0] }] }),
    /has a song twice/);
  assert.throws(() => planDiscography(DATA, FACTORY, { artistKey: 'conan_gray', items: [{ album: 'nope' }, { song: 'x' }] }), /No list "nope"/);
});

test('an artist without a discography can start one, and it shows on the site', async () => {
  const data = JSON.parse(DATA);
  for (const artistKey of ['lorde', 'BTS', 'blue_october']) {
    const { items, leftOut } = listsForPage(DATA, FACTORY).find(a => a.key === artistKey).start;
    // BTS's Young Forever repeats songs from the two albums before it
    assert.deepEqual(leftOut, artistKey === 'BTS' ? [{ key: 'tmbmil_young_forever', name: 'The Most Beautiful Moment in Life: Young Forever' }] : []);
    if (items.length === 1) items.push({ song: 'A Song Not On Foiled' });
    const plan = planDiscography(DATA, FACTORY, { artistKey, items });
    assert.equal(plan.summary, `Started ${listsForPage(DATA, FACTORY).find(a => a.key === artistKey).name} Discography.`);
    const repo = await siteFrom(plan);
    const list = repo.getList(`${artistKey}_discography`);
    assert.ok(list, artistKey);
    assert.equal(list.songs.length, items.flatMap(i => i.album ? data[artistKey].songs[i.album] : [i.song]).length);
    // Its own lists are all still there, and the page reads it back
    for (const k of Object.keys(data[artistKey].songs)) assert.ok(repo.getList(k), `${artistKey} ${k}`);
    assert.deepEqual(listsForPage(plan.dataText, plan.factoryText).find(a => a.key === artistKey).discography.items, items);
  }
});

test('the artist colours set from the discography are checked too', () => {
  const data = JSON.parse(DATA);
  const items = listsForPage(DATA, FACTORY).find(a => a.key === 'samia').discography.items;
  const base = data.samia.theme ?? data.samia.themes.bloodless;
  const pick = colourChoices(base, 'text', []).shades.find(c => c.ok);
  const plan = planDiscography(DATA, FACTORY, { artistKey: 'samia', items, theme: pick.theme });
  assert.deepEqual(plan.files, ['artist_data.json']);
  assert.equal(JSON.parse(plan.dataText).samia.theme.textColor, pick.hex);
});

test('Windows line endings are kept', () => {
  const crlf = FACTORY.replace(/\n/g, '\r\n');
  const plan = planEdit(DATA, crlf, { artistKey: 'lorde', key: 'virgin', name: 'Virgin (2025)', songs: JSON.parse(DATA).lorde.songs.virgin });
  assert.ok(!/[^\r]\n/.test(plan.factoryText));
  assert.equal(listsForPage(DATA, crlf).length, listsForPage(DATA, FACTORY).length);
});

// Cases from the review of this page
test('list names: a key two artists share is not renamed or unmapped here; other names change in place', () => {
  const data = JSON.parse(DATA);
  // nonAlbumSingles is Samia's and Taylor Swift's
  assert.throws(() => planEdit(DATA, FACTORY, { artistKey: 'samia', key: 'nonAlbumSingles', name: 'Samia Singles', songs: data.samia.songs.nonAlbumSingles }),
    /shared with Taylor Swift/);
  const del = planEdit(DATA, FACTORY, { artistKey: 'samia', key: 'nonAlbumSingles', remove: true });
  assert.equal(albumName(del.factoryText, 'nonAlbumSingles'), 'Non-Album Singles');
  // A key with its own line keeps one line, with the new name
  const sns = planEdit(DATA, FACTORY, { artistKey: 'sabrina_carpenter', key: 'sns', name: 'Short n\' Sweet (Deluxe)', songs: data.sabrina_carpenter.songs.sns });
  assert.equal(albumName(sns.factoryText, 'sns'), 'Short n\' Sweet (Deluxe)');
  assert.equal(sns.factoryText.match(/^ *['"]sns['"]:/gm).length, 1);
});

test('a list edit that would put a name twice in the discography is refused', () => {
  const data = JSON.parse(DATA);
  // "Desperado" is typed into Samia's discography, which also takes Honey in whole
  assert.throws(() => planEdit(DATA, FACTORY, { artistKey: 'samia', key: 'honey', songs: [...data.samia.songs.honey, 'Desperado'] }),
    /The discography has a song twice: Desperado\. Change the song here or in the discography/);
  const renamed = data.samia.songs.nonAlbumSingles.map(s => s === 'Desperado' ? data.samia.songs.honey[0] : s);
  assert.throws(() => planEdit(DATA, FACTORY, { artistKey: 'samia', key: 'nonAlbumSingles', songs: renamed, renames: [['Desperado', data.samia.songs.honey[0]]] }),
    /The discography has a song twice/);
});

test('a list the code uses is never deleted, even when the discography cannot be read', () => {
  const commented = FACTORY.replace('    "Cinder Block"\n', '    "Cinder Block" // last\n');
  assert.notEqual(commented, FACTORY);
  assert.match(readDiscography(commented, 'samia').error, /has comments in it/);
  assert.throws(() => planEdit(DATA, commented, { artistKey: 'samia', key: 'honey', remove: true }), /uses Honey in its code/);
  // Bloodless gives the site its default colours (and is in the discography)
  assert.throws(() => planEdit(DATA, commented, { artistKey: 'samia', key: 'bloodless', remove: true }), /uses Bloodless in its code/);
  assert.equal(listsForPage(DATA, FACTORY).find(a => a.key === 'samia').lists.find(l => l.key === 'bloodless').inCode, true);
});

test('discography text this page cannot read safely is refused, not misread', () => {
  const joined = FACTORY.replace('    "Cinder Block"\n', "    'Cinder' + ' Block'\n");
  assert.match(readDiscography(joined, 'samia').error, /cannot edit/);
  // An inline array, or theme before songs: not "no discography"
  const inline = FACTORY.replace("addArtistToRepo(repo, 'lorde');", "addArtistToRepo(repo, 'lorde', { discography: { songs: ['A', 'B'] } });");
  const lorde = listsForPage(DATA, inline).find(a => a.key === 'lorde');
  assert.equal(lorde.start, null);
  assert.match(lorde.discography.error, /cannot edit/);
  assert.throws(() => planDiscography(DATA, inline, { artistKey: 'lorde', items: [{ album: 'virgin' }, { song: 'X' }] }), /cannot edit/);
});

test('starting a discography works after a config with a trailing comma or comment', async () => {
  const data = JSON.parse(DATA);
  for (const config of ["{ displayName: 'Lorde', }", "{\n    displayName: 'Lorde' // the name\n  }"]) {
    const factoryText = FACTORY.replace("addArtistToRepo(repo, 'lorde');", `addArtistToRepo(repo, 'lorde', ${config});`);
    const items = Object.keys(data.lorde.songs).map(album => ({ album }));
    const plan = planDiscography(DATA, factoryText, { artistKey: 'lorde', items });
    assert.ok((await siteFrom(plan)).getList('lorde_discography'), config);
  }
});

test('new colours from the cover bring their backdrop and cover link', () => {
  const data = JSON.parse(DATA);
  const old = data.samia.themes.honey;
  const fresh = { ...data.lorde.themes.virgin ?? data.lorde.theme };
  const plan = planEdit(DATA, FACTORY, { artistKey: 'samia', key: 'honey', songs: data.samia.songs.honey, theme: fresh });
  const saved = JSON.parse(plan.dataText).samia.themes.honey;
  assert.deepEqual(saved.meshColors, fresh.meshColors);
  assert.equal(saved.cover, fresh.cover);
  assert.notDeepEqual(saved.meshColors, old.meshColors);
  // A made-up cover link is not kept
  const bad = planEdit(DATA, FACTORY, { artistKey: 'samia', key: 'honey', songs: data.samia.songs.honey, theme: { ...fresh, cover: 'javascript:x' } });
  assert.equal(JSON.parse(bad.dataText).samia.themes.honey.cover, old.cover);
});

// Where a list shows: as its own list in the picker (not in the artist's
// excludeAlbums) and inside the artist's discography
test('a list can be hidden from the picker and shown only inside the discography', async () => {
  const data = JSON.parse(DATA);
  data.conan_gray.songs.early_songs = ['Early One', 'Early Two'];
  const dataText = JSON.stringify(data, null, 2);
  const before = listsForPage(dataText, FACTORY).find(a => a.key === 'conan_gray').lists.find(l => l.key === 'early_songs');
  assert.deepEqual([before.shown, before.inDiscography], [true, false]);
  const r = planEdit(dataText, FACTORY, { artistKey: 'conan_gray', key: 'early_songs', songs: ['Early One', 'Early Two'], shown: false, inDiscography: true });
  assert.deepEqual(r.files, ['SongListFactory.js']);
  assert.match(r.summary, /hidden from the picker/);
  assert.match(r.summary, /added to the discography/);
  assert.match(r.factoryText, /addArtistToRepo\(repo, 'conan_gray', \{\n    excludeAlbums: \['early_songs'\],\n    discography: \{/);
  const after = listsForPage(r.dataText, r.factoryText).find(a => a.key === 'conan_gray');
  const list = after.lists.find(l => l.key === 'early_songs');
  assert.deepEqual([list.shown, list.inDiscography], [false, true]);
  assert.deepEqual(after.discography.items.at(-1), { album: 'early_songs' });
  const repo = await siteFrom(r);
  assert.ok(!repo.getListsByArtist('Conan Gray').some(l => l.id === 'early_songs'));
  assert.deepEqual(repo.getList('conan_gray_discography').songs.slice(-2), ['Early One', 'Early Two']);
  // And back: shown on its own, out of the discography
  const back = planEdit(r.dataText, r.factoryText, { artistKey: 'conan_gray', key: 'early_songs', songs: ['Early One', 'Early Two'], shown: true, inDiscography: false });
  assert.match(back.summary, /shown on its own/);
  assert.match(back.summary, /taken out of the discography/);
  const repo2 = await siteFrom(back);
  assert.ok(repo2.getListsByArtist('Conan Gray').some(l => l.id === 'early_songs'));
  assert.ok(!repo2.getList('conan_gray_discography').songs.includes('Early One'));
});

test("Pre-Baby can be shown on its own, and an existing excludeAlbums keeps its comment", async () => {
  const data = JSON.parse(DATA);
  const r = planEdit(DATA, FACTORY, { artistKey: 'samia', key: 'preBaby', songs: data.samia.songs.preBaby, shown: true });
  assert.match(r.factoryText, /excludeAlbums: \['nonAlbumSingles', 'scout'\], \/\/ Don't create/);
  const repo = await siteFrom(r);
  assert.ok(repo.getListsByArtist('Samia').some(l => l.id === 'preBaby'));
  // Still in the discography
  assert.deepEqual(repo.getList('samia_discography').songs.slice(0, 2), data.samia.songs.preBaby.slice(0, 2));
});

test('a list taken out of every place stays in the data, with a note', async () => {
  const data = JSON.parse(DATA);
  const r = planEdit(DATA, FACTORY, { artistKey: 'samia', key: 'scout', songs: data.samia.songs.scout, inDiscography: false });
  assert.match(r.notes.join(' '), /Scout is not on the site now/);
  assert.deepEqual(JSON.parse(r.dataText).samia.songs.scout, data.samia.songs.scout);
  const repo = await siteFrom(r);
  assert.ok(!repo.getList('samia_discography').songs.includes(data.samia.songs.scout[0]));
});

test('where a list shows: refusals say why', () => {
  const data = JSON.parse(DATA);
  // No discography to put it in
  assert.throws(() => planEdit(DATA, FACTORY, { artistKey: 'lorde', key: 'melodrama', songs: data.lorde.songs.melodrama, inDiscography: true }),
    /Lorde has no discography list yet\. Start one under Edit a List first\./);
  // Songs Samia's discography already types out
  assert.throws(() => planEdit(DATA, FACTORY, { artistKey: 'samia', key: 'nonAlbumSingles', songs: data.samia.songs.nonAlbumSingles, inDiscography: true }),
    /has a song twice: Desperado.*Take them out of Non-Album Singles or the discography first/);
  // Blue October's only list, with no discography: nothing would be left on the site
  assert.throws(() => planEdit(DATA, FACTORY, { artistKey: 'blue_october', key: 'foiled', songs: data.blue_october.songs.foiled, shown: false }),
    /leave Blue October with nothing on the site/);
  // Ticks that match what is there change nothing
  assert.throws(() => planEdit(DATA, FACTORY, { artistKey: 'samia', key: 'preBaby', songs: data.samia.songs.preBaby, shown: false, inDiscography: true }), /Nothing changed/);
});

test('an artist with no options gets them when a list is hidden, and deleting a hidden list clears its key', async () => {
  const data = JSON.parse(DATA);
  const r = planEdit(DATA, FACTORY, { artistKey: 'lorde', key: 'virgin', songs: data.lorde.songs.virgin, shown: false });
  assert.match(r.factoryText, /addArtistToRepo\(repo, 'lorde', \{\n    excludeAlbums: \['virgin'\]\n  \}\);/);
  const repo = await siteFrom(r);
  assert.ok(!repo.getListsByArtist('Lorde').some(l => l.id === 'virgin'));
  assert.ok(repo.getListsByArtist('Lorde').some(l => l.id === 'melodrama'));
  const gone = planEdit(r.dataText, r.factoryText, { artistKey: 'lorde', key: 'virgin', remove: true });
  assert.match(gone.factoryText, /addArtistToRepo\(repo, 'lorde', \{\n    excludeAlbums: \[\]\n  \}\);/);
  await siteFrom(gone);
});

test('an artist picked with includeAlbums can still be edited; only a change to where a list shows is refused', () => {
  const data = JSON.parse(DATA);
  const factory = FACTORY.replace("addArtistToRepo(repo, 'lorde');", "addArtistToRepo(repo, 'lorde', {\n    includeAlbums: ['melodrama', 'virgin']\n  });");
  assert.notEqual(factory, FACTORY);
  const r = planEdit(DATA, factory, { artistKey: 'lorde', key: 'melodrama', name: 'Melodrama!', songs: data.lorde.songs.melodrama, shown: true, inDiscography: false });
  assert.match(r.summary, /named "Melodrama!"/);
  assert.throws(() => planEdit(DATA, factory, { artistKey: 'lorde', key: 'melodrama', songs: data.lorde.songs.melodrama, shown: false }), /includeAlbums/);
});

test('a new name holding "$" is saved as typed, both times it is set', async () => {
  const songs = JSON.parse(DATA).lorde.songs.melodrama;
  for (const name of ["Big $'s", 'A $& B', '$$$', 'Then $` Now']) {
    // First a new line in the album name map, then that line changed
    let files = { dataText: DATA, factoryText: FACTORY };
    for (const n of ['First Name', name]) {
      files = planEdit(files.dataText, files.factoryText, { artistKey: 'lorde', key: 'melodrama', name: n, songs });
    }
    assert.equal((await siteFrom(files)).getList('melodrama').name, name);
    const fresh = planEdit(DATA, FACTORY, { artistKey: 'lorde', key: 'melodrama', name, songs });
    assert.equal((await siteFrom(fresh)).getList('melodrama').name, name);
  }
});

test('a key two artists share can be shown by only one of them', async () => {
  const data = JSON.parse(DATA);
  const show = (files, artistKey, shown) => planEdit(files.dataText, files.factoryText, { artistKey, key: 'nonAlbumSingles', songs: data[artistKey].songs.nonAlbumSingles, shown });
  const start = { dataText: DATA, factoryText: FACTORY };
  const samia = show(start, 'samia', true);
  assert.throws(() => show(samia, 'taylor_swift', true), /^Error: Samia already shows a list with the key "nonAlbumSingles".*Hide the Samia list first\./);
  const taylor = show(start, 'taylor_swift', true);
  assert.throws(() => show(taylor, 'samia', true), /Taylor Swift already shows/);
  // Hiding one frees the key for the other
  const swapped = show(show(samia, 'samia', false), 'taylor_swift', true);
  assert.equal((await siteFrom(swapped)).getList('nonAlbumSingles').artist, 'Taylor Swift');
  // Deleting the hidden one still works while the other is shown
  const gone = planEdit(taylor.dataText, taylor.factoryText, { artistKey: 'samia', key: 'nonAlbumSingles', remove: true });
  assert.equal((await siteFrom(gone)).getList('nonAlbumSingles').artist, 'Taylor Swift');
});
