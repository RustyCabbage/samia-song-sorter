// The "Your Own List" part of the first screen: the paste form, and the
// buttons under a saved list. interface.js tells it what is picked.
import {songListRepo, SongList, DEFAULT_THEME} from './SongListFactory.js';
import {
  decodeListLink, deleteOwnList, encodeListLink, findSameList, isListLink,
  loadOwnLists, parsePaste, saveOwnList, MAX_SONGS, STORE_KEY
} from './OwnLists.js';
import {LinkError, songsFromLink, SPOTIFY_RELAY} from './LinkImport.js';
import {clearList, clearSort, loadSort} from './SavedSort.js';
import notificationManager from './NotificationManager.js';

export const OWN_ARTIST = 'Your Own List';
export const NEW_LIST = 'own:new';

const $ = (id) => document.getElementById(id);

export function createOwnListScreen({storage, current, pick, refresh}) {
  let editing = false;
  // Lists the browser would not keep: gone when the page closes
  const unsaved = new Set();
  // Names the page itself put in the form, which are not trimmed again
  let asIs = new Set();
  const typed = () => parsePaste($('ownSongs').value, asIs);
  function fill(songs) {
    asIs = new Set(songs);
    $('ownSongs').value = songs.join('\n');
  }
  // A slow link must not fill the form after a newer one, or after a switch
  let linkRequest = 0;

  const all = () => songListRepo.getListsByArtist(OWN_ARTIST).map(({id}) => songListRepo.getList(id));
  const plain = (list) => ({id: list.id, name: list.name, songs: list.songs});
  const addToRepo = ({id, name, songs}) =>
    songListRepo.addList(new SongList(id, OWN_ARTIST, name, songs, DEFAULT_THEME));

  // The repo's own lists, made to match what the browser holds
  function reload() {
    const stored = storage ? loadOwnLists(storage) : [];
    for (const list of all()) {
      if (!unsaved.has(list.id) && !stored.some(s => s.id === list.id)) songListRepo.removeList(list.id);
    }
    // A change the browser refused stays as it is on screen
    stored.filter(s => !unsaved.has(s.id)).forEach(addToRepo);
  }

  // With `mustSave`, a list the browser will not keep is left as it was
  function keep(list, {mustSave = false} = {}) {
    const {list: kept, saved} = saveOwnList(storage, list, all().map(plain));
    if (!kept || (mustSave && !saved)) return null;
    if (saved) unsaved.delete(kept.id);
    else unsaved.add(kept.id);
    addToRepo(kept);
    return songListRepo.getList(kept.id);
  }

  const isOwn = () => $('artistSelector').value === OWN_ARTIST;
  const formShown = () => isOwn() && (editing || !current());

  function countNote() {
    const {songs, repeats, extra} = typed();
    const parts = [];
    if (songs.length || repeats.length) {
      parts.push(`${songs.length} ${songs.length === 1 ? 'song' : 'songs'}.`);
      if (repeats.length) {
        parts.push(`${repeats.length} ${repeats.length === 1 ? 'repeat' : 'repeats'} left out ("${repeats[0]}"${repeats.length > 1 ? ' and more' : ''}).`);
      }
      if (extra) parts.push(`${extra} over the limit of ${MAX_SONGS} left out.`);
      parts.push('Track numbers and play times are trimmed.');
    }
    if (editing && current() && !sameSongs(songs, current().songs) && loadSort(storage, current())) {
      parts.push('Saving these songs clears this list\'s ranking.');
    }
    $('ownCount').textContent = parts.join(' ');
  }

  const sameSongs = (a, b) => a.length === b.length && a.every(s => b.includes(s));

  // Show the parts that fit what is picked. Runs after the resume box, so
  // editing can hide it and Start.
  function render() {
    const form = formShown();
    const saved = isOwn() && !form;
    $('ownForm').hidden = !form;
    $('ownSaved').hidden = !saved;
    $('ownActions').hidden = !saved;
    $('ownEditActions').hidden = !(form && editing);
    if (saved) {
      $('ownSaved').textContent = unsaved.has(current().id)
        ? 'Can\'t save in this browser. Closing the tab loses this list.'
        : 'Saved in this browser only.';
    }
    if (form) {
      countNote();
      if (editing) {
        $('startButton').hidden = true;
        $('resumeBox').hidden = true;
        $('pastBox').hidden = true;
      }
    }
    if (!editing && !current()) $('startButton').hidden = false;
  }

  function fillOptions(selector) {
    for (const {id, name} of songListRepo.getListsByArtist(OWN_ARTIST)) {
      selector.add(new Option(name, id));
    }
    selector.add(new Option('New List', NEW_LIST));
  }

  function clearForm() {
    $('ownLink').value = '';
    $('ownName').value = '';
    fill([]);
    $('ownError').textContent = '';
  }

  function leaveEdit() {
    linkRequest++;
    if (editing) clearForm();
    editing = false;
    $('ownError').textContent = '';
  }

  // The list the form describes, kept and returned; null with a reason shown
  function submit() {
    const {songs} = typed();
    if (songs.length < 2) {
      $('ownError').textContent = 'Add at least 2 songs, one per line.';
      $('ownSongs').focus();
      return null;
    }
    const old = editing ? current() : null;
    const list = keep({id: old?.id, name: $('ownName').value, songs},
      {mustSave: Boolean(old) && !unsaved.has(old.id)});
    if (!list) {
      $('ownError').textContent = 'Can\'t save changes in this browser.';
      return null;
    }
    // Only now that the new songs are kept does the old ranking go
    if (old && !sameSongs(songs, old.songs)) clearSort(storage, old.id);
    editing = false;
    clearForm();
    linkRequest++;
    pick(list.id);
    return list;
  }

  async function getSongs() {
    const request = ++linkRequest;
    $('ownError').textContent = '';
    $('ownGet').disabled = true;
    try {
      const found = await songsFromLink($('ownLink').value, {fetchJson, jsonp});
      if (request !== linkRequest) return;
      fill(found.songs.map(s => s.trim()));
      if (!editing && found.name) $('ownName').value = found.name;
      countNote();
      if (found.capped) $('ownError').textContent = 'Spotify shows only a playlist\'s first 100 songs.';
    } catch (e) {
      if (request !== linkRequest) return;
      $('ownError').textContent = e instanceof LinkError ? e.message : 'Couldn\'t get the songs. Try again.';
    } finally {
      $('ownGet').disabled = false;
    }
  }

  async function copyLink() {
    const link = encodeListLink(window.location.href, current());
    try {
      await navigator.clipboard.writeText(link);
      notificationManager.showNotification('Link copied.', true);
    } catch (e) {
      notificationManager.showNotification('Copy failed. Try again.', false);
    }
  }

  function edit() {
    const list = current();
    editing = true;
    $('ownName').value = list.name;
    fill(list.songs);
    $('ownLink').value = '';
    $('ownError').textContent = '';
    render();
    $('ownSongs').focus();
  }

  function cancel() {
    leaveEdit();
    refresh();
  }

  function remove() {
    const list = current();
    if (!window.confirm(`Delete "${list.name}" and its rankings?`)) return;
    deleteOwnList(storage, list.id);
    clearList(storage, list.id);
    unsaved.delete(list.id);
    songListRepo.removeList(list.id);
    pick(all().at(-1)?.id ?? NEW_LIST);
  }

  // A shared link (#list=...) adds its list, or picks the same one already
  // kept. Returns the list's id, or null when there is no readable link.
  function openLink() {
    const {hash, pathname, search} = window.location;
    if (!isListLink(hash)) return null;
    const linked = decodeListLink(hash);
    window.history.replaceState(null, '', pathname + search);
    if (!linked) {
      notificationManager.showNotification('That list link is damaged.', false);
      return null;
    }
    return (findSameList(all(), linked) ?? keep(linked)).id;
  }

  function setup() {
    $('ownLinkHint').textContent = SPOTIFY_RELAY
      ? 'Spotify, Apple Music or Deezer. Apple Music: albums only.'
      : 'Apple Music albums, or Deezer albums and playlists.';
    $('ownGet').addEventListener('click', getSongs);
    $('ownLink').addEventListener('keydown', e => {
      if (e.key === 'Enter') getSongs();
    });
    $('ownSongs').addEventListener('input', () => {
      $('ownError').textContent = '';
      countNote();
    });
    $('ownCopy').addEventListener('click', copyLink);
    $('ownEdit').addEventListener('click', edit);
    $('ownDelete').addEventListener('click', remove);
    $('ownSave').addEventListener('click', submit);
    $('ownCancel').addEventListener('click', cancel);
  }

  // Whether answers for these songs can still be saved under this id: another
  // tab may have changed or deleted the list. Always true for the site's lists.
  function stillHolds(id, songs) {
    if (!id.startsWith('own:') || !storage) return true;
    const stored = loadOwnLists(storage).find(l => l.id === id);
    return Boolean(stored) && sameSongs(stored.songs, songs);
  }

  return {STORE_KEY, fillOptions, formShown, leaveEdit, openLink, reload, render, setup, stillHolds, submit};
}

async function fetchJson(address) {
  const response = await fetch(address, {signal: AbortSignal.timeout(15000)});
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.json();
}

// Deezer answers only as a script that calls a function we name
let jsonpCount = 0;
function jsonp(address) {
  return new Promise((resolve, reject) => {
    const name = `__deezer${++jsonpCount}`;
    const script = document.createElement('script');
    const done = (finish, value) => {
      clearTimeout(timer);
      // A late answer finds a function that does nothing
      window[name] = () => {};
      script.remove();
      finish(value);
    };
    const timer = setTimeout(() => done(reject, new Error('timeout')), 15000);
    window[name] = (data) => done(resolve, data);
    script.onerror = () => done(reject, new Error('blocked'));
    const url = new URL(address);
    url.searchParams.set('output', 'jsonp');
    url.searchParams.set('callback', name);
    script.src = url.href;
    document.head.appendChild(script);
  });
}
