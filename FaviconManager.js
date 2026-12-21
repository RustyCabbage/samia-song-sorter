class FaviconManager {
  constructor() {
    this.canvas = document.createElement('canvas');
    this.ctx = this.canvas.getContext('2d');
    this.size = 32;
    this.canvas.width = this.size;
    this.canvas.height = this.size;
    this.link = null;
  }

  setFavicon(backgroundColor, textColor) {
    this.ctx.clearRect(0, 0, this.size, this.size);

    this.ctx.fillStyle = backgroundColor;
    this.ctx.fillRect(0, 0, this.size, this.size);

    this.ctx.fillStyle = textColor;
    this.ctx.font = 'bold 20px sans-serif';
    this.ctx.textAlign = 'center';
    this.ctx.textBaseline = 'middle';
    this.ctx.fillText('♫', this.size / 2, this.size / 2);

    if (!this.link) {
      this.link = document.querySelector("link[rel~='icon']");
      if (!this.link) {
        this.link = document.createElement('link');
        this.link.rel = 'icon';
        document.head.appendChild(this.link);
      }
    }

    this.link.type = 'image/x-icon';
    this.link.href = this.canvas.toDataURL();
  }
}

export const faviconManager = new FaviconManager();