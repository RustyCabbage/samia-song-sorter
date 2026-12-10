/**
 * The toast banner (#copyStatus). A module of its own so the sorters can
 * show toasts without importing interface.js.
 */
export class NotificationManager {
  constructor() {
    this.notificationTimeout = null;
    this.copyStatus = null;
  }

  initialize(copyStatusElement) {
    this.copyStatus = copyStatusElement;
  }

  /**
   * A sticky toast is not replaced by a non-sticky one until it hides
   */
  showNotification(message, isSuccess = true, timeoutDuration = 3000, isSticky = false) {
    if (!this.copyStatus) {
      console.warn('NotificationManager not initialized with DOM element');
      console.log(`Notification: ${message}`);
      return;
    }

    if (this.copyStatus.classList.contains('sticky') && !isSticky) return;

    const isCurrentlyVisible = this.copyStatus.classList.contains('visible');

    if (this.notificationTimeout) {
      clearTimeout(this.notificationTimeout);
      this.notificationTimeout = null;
    }

    this.copyStatus.textContent = message;
    this.copyStatus.classList.toggle('success', isSuccess);
    this.copyStatus.classList.toggle('error', !isSuccess);
    this.copyStatus.classList.toggle('sticky', isSticky);

    if (!isCurrentlyVisible) {
      requestAnimationFrame(() => this.copyStatus.classList.add('visible'));
    }

    this.notificationTimeout = setTimeout(() => {
      this.copyStatus.classList.remove('visible', 'sticky');
    }, timeoutDuration);
  }
}

export const notificationManager = new NotificationManager();
export default notificationManager;