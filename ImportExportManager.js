import {DOM, state} from './interface.js';
import notificationManager from './NotificationManager.js';
import {formatDecisions, importSummary, parseDecisions, planImport} from './DecisionText.js';
import { addImportedDecision, checkCurrentComparison, getDecisionHistory } from './sorter/SongSorterFactory.js';

/**
 * Handles exporting decision history and rankings to clipboard
 */
export class DecisionExporter {
  initialize() {
    this.setupEventListeners();
  }

  setupEventListeners() {
    const handlers = {
      copyDecisionsButton: () => this.exportDecisions(state.currentSongList, true),
      copyButton: () => this.exportRanking(state.currentSongList),
      copyHistoryButton: () => this.exportDecisions(state.currentSongList, false),
    };

    Object.entries(handlers).forEach(([id, handler]) => {
      DOM[id]?.addEventListener('click', handler);
    });
  }

  copyToClipboard(text, successMessage) {
    try {
      navigator.clipboard.writeText(text);
      notificationManager.showNotification(successMessage, true);
    } catch (err) {
      console.error('Failed to copy text:', err);
      notificationManager.showNotification("Copy failed. Please try again.", false);
    }
  }

  exportRanking(currentSongList) {
    // Song names only: the list can also hold move arrows and the "why" panel
    const names = DOM.resultList.querySelectorAll('.rank-song .name');
    const songs = Array.from(names, (el, i) => `${i + 1}. ${el.textContent}`);
    const textToCopy = `My ${currentSongList.name} Song Ranking:\n\n${songs.join('\n')}`;
    this.copyToClipboard(textToCopy, "Ranking copied to clipboard!");
  }

  exportDecisions(currentSongList, isPartial) {
    const decisionsText = formatDecisions(getDecisionHistory(), state.useCleanPrefs);
    const historyTitle = isPartial
      ? `My Partial ${currentSongList.name} Decision History (${decisionsText.length})`
      : `My ${currentSongList.name} Decision History`;
    const textToCopy = `${historyTitle}:\n\n${decisionsText.join('\n')}`;

    const successMessage = `${decisionsText.length} ${isPartial ? 'Preferences' : 'History entries'} copied to clipboard!`;
    this.copyToClipboard(textToCopy, successMessage);
  }
}

/**
 * Handles importing decision history from text input
 */
export class DecisionImporter {
  initialize() {
    this.setupEventListeners();
  }

  setupEventListeners() {
    const handlers = {
      closeModal: () => this.closeImportModal(),
      cancelImport: () => this.closeImportModal(),
      confirmImport: () => this.processImportedDecisions(),
      importDecisionsButton: () => this.openImportModal(),
    };

    Object.entries(handlers).forEach(([id, handler]) => {
      DOM[id]?.addEventListener('click', handler);
    });

    // Modal-specific listeners
    DOM.importModal.addEventListener('click', e => {
      if (e.target === DOM.importModal) this.closeImportModal();
    });

    // On the document, so the keys still work after a click on the dialog's
    // text has left the focus on the page
    document.addEventListener('keydown', e => {
      if (DOM.importModal.hidden) return;
      if (e.key === 'Escape') {
        this.closeImportModal();
      } else if (e.key === 'Enter' && e.ctrlKey) {
        this.processImportedDecisions();
      } else if (e.key === 'Tab') {
        // Keep Tab inside the dialog while it is open
        const stops = [...DOM.importModal.querySelectorAll('button, textarea')];
        const first = stops[0];
        const last = stops[stops.length - 1];
        const inside = DOM.importModal.contains(document.activeElement);
        if (!inside || (!e.shiftKey && document.activeElement === last)) {
          e.preventDefault();
          first.focus();
        } else if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        }
      }
    });
  }

  openImportModal() {
    DOM.importModal.hidden = false;
    // Cleared now, not on the next frame, so text pasted at once is kept
    DOM.importTextarea.value = '';
    DOM.importTextarea.focus();
  }

  closeImportModal() {
    if (DOM.importModal.hidden) return;
    DOM.importModal.hidden = true;
    DOM.importTextarea.value = '';
    DOM.importDecisionsButton.focus();
  }

  processImportedDecisions() {
    const text = DOM.importTextarea.value.trim();
    if (!text) {
      notificationManager.showNotification("No decisions to import", false, 5000, true);
      this.closeImportModal();
      return;
    }

    const songs = state.currentSongList.songs;
    const parsedDecisions = parseDecisions(text, songs);
    if (!parsedDecisions.length) {
      notificationManager.showNotification("No valid decisions found", false, 5000, true);
      return;
    }

    const {toAdd, stats} = planImport(parsedDecisions, getDecisionHistory(), songs, state.useCleanPrefs);
    toAdd.forEach(addImportedDecision);
    notificationManager.showNotification(importSummary(stats), true, 5000, true);
    checkCurrentComparison();
    this.closeImportModal();
  }
}

/**
 * Main manager that coordinates import and export functionality
 */
export class ImportExportManager {
  constructor() {
    this.exporter = new DecisionExporter();
    this.importer = new DecisionImporter();
  }

  initialize() {
    this.exporter.initialize();
    this.importer.initialize();
  }
}

export const importExportManager = new ImportExportManager();
export default importExportManager;