// Adds a button to every command block that copies its text. Without JavaScript the blocks can still be selected.
const { copy, copied } = document.currentScript.dataset;

for (const pre of document.querySelectorAll('pre')) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'copy';
  button.textContent = copy;
  button.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(pre.textContent.trim());
      button.textContent = copied;
      setTimeout(() => { button.textContent = copy; }, 2000);
    } catch {
      // No access to the clipboard: select the text, so that the keyboard shortcut works.
      window.getSelection().selectAllChildren(pre);
    }
  });
  const box = document.createElement('div');
  box.className = 'command';
  pre.replaceWith(box);
  box.append(pre, button);
}
