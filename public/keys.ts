// Mac이면 화면에 적힌 단축키를 Mac 키보드에 맞춰 바꾼다.
export const MAC = /^Mac/.test(navigator.platform);

const NAMES: Record<string, string> = { Ctrl: '⌘', Shift: '⇧', Delete: '⌫' };

export function macKeys(): void {
  for (const el of document.querySelectorAll('kbd')) el.textContent = NAMES[el.textContent!] ?? el.textContent;
  for (const el of document.querySelectorAll<HTMLElement>('[data-tip*="|"]')) {
    const [text, key] = el.dataset.tip!.split('|');
    // Mac에서는 ⇧⌘Z처럼 Shift를 앞에 붙여 쓴다.
    const keys = key.split(' ').map(k => NAMES[k] ?? k).sort((a, b) => Number(b === '⇧') - Number(a === '⇧'));
    el.dataset.tip = `${text}|${keys.join(keys.length > 1 && keys.at(-1)!.length > 1 ? ' ' : '')}`;
  }
}
