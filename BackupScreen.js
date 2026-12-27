// The Save Backup and Restore Backup buttons and the box that confirms a
// restore. The file itself is Backup.js's job.
import {applyRestore, isEmptyBackup, makeBackup, planRestore, readBackup} from './Backup.js';
import notificationManager from './NotificationManager.js';

const element = (id) => document.getElementById(id);
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

/**
 * `storage` is null when the browser blocks saving, and the buttons stay
 * hidden. `songsOf(listId)` and `listName(listId)` describe the site's lists,
 * `formatTime` is how the page writes a time, and `restored` redraws it.
 */
export function setupBackup({storage, songsOf, listName, formatTime, restored}) {
  if (!storage) return;
  const file = element('backupFile');
  const dialog = element('restoreDialog');
  let chosen = null;

  element('backupRow').hidden = false;

  element('saveBackup').addEventListener('click', () => {
    const now = new Date();
    const backup = makeBackup(storage, now.getTime());
    if (isEmptyBackup(backup)) {
      notificationManager.showNotification('Nothing to back up yet.', false);
      return;
    }
    const two = (n) => String(n).padStart(2, '0');
    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob([JSON.stringify(backup)], {type: 'application/json'}));
    link.download = `song-sorter-backup-${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}.json`;
    link.click();
    // Not at once: some browsers start reading after the click returns
    setTimeout(() => URL.revokeObjectURL(link.href), 60000);
  });

  element('restoreBackup').addEventListener('click', () => {
    // So choosing the same file again still counts as a change
    file.value = '';
    file.click();
  });

  file.addEventListener('change', async () => {
    if (!file.files.length) return;
    let text = '';
    try {
      text = await file.files[0].text();
    } catch (e) {
      // Unreadable: not a backup
    }
    chosen = readBackup(text);
    if (!chosen || isEmptyBackup(chosen)) {
      notificationManager.showNotification("That file isn't a backup.", false, 5000);
      return;
    }
    describe(chosen, planRestore(storage, chosen, songsOf));
    dialog.showModal();
  });

  function describe(backup, {both, kept}) {
    element('restoreDate').textContent = `Backup from ${formatTime(backup.madeAt)}:`;
    const finished = backup.saves.filter(s => s.record.finished).length;
    const counts = [
      [finished, 'finished ranking', 'finished rankings'],
      [backup.past.length, 'past ranking', 'past rankings'],
      [backup.saves.length - finished, 'sort in progress', 'sorts in progress'],
      [backup.lists.length, 'list of your own', 'lists of your own']
    ];
    element('restoreCounts').replaceChildren(...counts.filter(([n]) => n > 0).map(([n, one, many]) => {
      const item = document.createElement('li');
      item.textContent = plural(n, one, many);
      return item;
    }));
    note('restoreBoth', both, ' has a ranking here and in the file. The older one goes to Past Rankings.',
      ' lists have a ranking here and in the file. The older ones go to Past Rankings.');
    note('restoreKept', kept, ' has a sort in progress here and in the file. The one here stays.',
      ' lists have a sort in progress here and in the file. The ones here stay.');
  }

  // A line about one list by name, or about several by number
  function note(id, found, one, many) {
    const line = element(id);
    line.hidden = found.length === 0;
    if (found.length === 1) {
      const name = document.createElement('b');
      name.textContent = found[0].name ?? listName(found[0].listId) ?? 'One list';
      line.replaceChildren(name, one);
    } else line.textContent = found.length + many;
  }

  for (const id of ['cancelRestore', 'closeRestore']) element(id).addEventListener('click', () => dialog.close());

  element('confirmRestore').addEventListener('click', () => {
    dialog.close();
    // Planned again: another tab may have saved while the box was open
    const {writes} = planRestore(storage, chosen, songsOf);
    if (writes.size === 0) notificationManager.showNotification('Nothing new to restore.');
    else if (!applyRestore(storage, writes)) {
      notificationManager.showNotification('Not enough room to restore. Nothing changed.', false, 5000);
    } else {
      restored();
      notificationManager.showNotification('Backup restored.');
    }
  });
}
