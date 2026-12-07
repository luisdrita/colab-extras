// Register real Colab menu controls so selection, focus, closing and arrow keys
// follow the same path as the built-in notebook downloads.
(() => {
  const formats = [
    ['pdf', 'Download .pdf'],
    ['html', 'Download .html'],
    ['markdown', 'Download Markdown with images (.zip)']
  ];
  const installed = new WeakSet();
  function install() {
    const bar = window.colab?.global?.notebook?.header?.menubar;
    const file = bar?.googMenu?.getChild?.('file-menu-button')?.getMenu?.();
    const menu = file?.getChild?.('download-submenu-menu-button')?.getMenu?.();
    if (!menu || installed.has(menu) || !bar.getMenuItems || !menu.addChild) return;
    const example = Array.from(bar.getMenuItems(menu)).find(item =>
      item.getElement()?.getAttribute('command') === 'download-ipynb');
    if (!example) return;
    for (const [format, label] of formats) {
      const item = new example.constructor(label);
      menu.addChild(item, true);
      const row = item.getElement();
      row.dataset.colabExtrasExport = format;
      item.listen('action', () => row.dispatchEvent(new Event('colab-extras-export-selected', {bubbles: true})));
    }
    installed.add(menu);
  }
  function onMenuInteraction(event) {
    if (event.target.closest?.('#top-menubar, #file-menu, #download-submenu-menu-button')) install();
  }
  // Colab may initialize or rebuild its header after the content script runs.
  for (const event of ['pointerover', 'pointerdown', 'focusin', 'keydown']) {
    document.addEventListener(event, onMenuInteraction, true);
  }
  install();
})();
