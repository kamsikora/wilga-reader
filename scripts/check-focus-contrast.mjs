import { equal, ok } from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

// Uruchom z katalogu projektu. Argument to katalog na izolowany profil Chrome.
const dir = mkdtempSync(join(process.argv[2], 'contrast-'));
const chrome =
  process.env.CHROME_PATH ||
  'C:/Program Files/Google/Chrome/Application/chrome.exe';
const html = readFileSync('sidepanel.html', 'utf8');
const css = readFileSync('src/style.css', 'utf8');

function measure() {
  const { document, getComputedStyle } = globalThis;
  const rgb = (color) => color.match(/[\d.]+/g).map(Number);
  function luminance([r, g, b]) {
    const linear = (v) =>
      v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
    return (
      0.2126 * linear(r / 255) +
      0.7152 * linear(g / 255) +
      0.0722 * linear(b / 255)
    );
  }
  const results = [];
  function check(id, foreground, background, minimum, opacity = 1) {
    const [r, g, b, alpha = 1] = rgb(foreground);
    const weight = alpha * opacity;
    const color = [r, g, b].map(
      (v, i) => v * weight + background[i] * (1 - weight),
    );
    const a = luminance(color);
    const bgl = luminance(background);
    const ratio = (Math.max(a, bgl) + 0.05) / (Math.min(a, bgl) + 0.05);
    results.push({ id, ratio, minimum });
    return color;
  }
  function surface(element) {
    const color = rgb(getComputedStyle(element).backgroundColor);
    return color[3] === 0 ? surface(element.parentElement) : color;
  }
  for (const id of ['preparePack', 'pause']) {
    const button = document.getElementById(id);
    button.hidden = button.disabled = false;
    button.focus();
    button.setAttribute('aria-disabled', 'true');
    const style = getComputedStyle(button);
    if (
      !button.matches(':focus-visible') ||
      style.outlineWidth !== '3px' ||
      style.outlineOffset !== '2px'
    )
      throw new Error('Brak obrysu fokusu: ' + id);
    const background = rgb(
      getComputedStyle(button.closest('section')).backgroundColor,
    );
    check(id, style.outlineColor, background, 3, Number(style.opacity));
  }
  for (const element of document.querySelectorAll('main *')) {
    const style = getComputedStyle(element);
    const id = element.id || element.className || element.localName;
    if (element.matches('textarea, select')) {
      check(id + ' granica', style.borderColor, surface(element), 3);
      check(
        id + ' zewnętrzna',
        style.borderColor,
        surface(element.parentElement),
        3,
      );
    }
    if (element.matches('textarea')) {
      const hint = getComputedStyle(element, '::placeholder');
      check(
        'podpowiedź',
        hint.color,
        surface(element),
        4.5,
        Number(hint.opacity),
      );
    }
    if (element.matches('.status-dot')) {
      const background = surface(element.parentElement);
      check(id, style.backgroundColor, background, 3);
      element.classList.add('active');
      check(id + ' aktywna', style.backgroundColor, background, 3);
    }
    if (
      !element.matches(
        'textarea, select, p, button, label, strong, h1, span:not(.status-dot)',
      )
    )
      continue;
    const size = parseFloat(style.fontSize);
    const large =
      size >= 24 || (size >= 18.5 && Number(style.fontWeight) >= 700);
    check(id + ' tekst', style.color, surface(element), large ? 3 : 4.5);
  }
  document.body.textContent = JSON.stringify(results);
}

// Odtwarzamy stany kontrolek bez uruchamiania syntezy i pobierania głosów.
const fixture = join(dir, 'panel.html');
const failures = [];
for (const theme of ['light', 'dark']) {
  const themedCss = css.replaceAll(
    '(prefers-color-scheme: dark)',
    theme === 'dark' ? 'all' : 'not all',
  );
  writeFileSync(
    fixture,
    html
      .replace(
        /<link[^>]*style\.css[^>]*>/,
        () => '<style>' + themedCss + '</style>',
      )
      .replace(
        /<script[^>]*main\.js[^>]*><\/script>/,
        () =>
          '<script>window.onerror = msg => document.body.textContent = msg; window.onload = ' +
          measure +
          '</script>',
      ),
  );
  const output = execFileSync(
    chrome,
    [
      '--headless',
      '--disable-extensions',
      '--no-first-run',
      '--user-data-dir=' + join(dir, theme),
      '--dump-dom',
      pathToFileURL(fixture).href,
    ],
    {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 30000,
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );
  const result = output.match(/<body>(\[.*\])\s*<\/body>/);
  ok(result, 'Chrome nie zwrócił pomiarów dla ' + theme + output.slice(-240));
  for (const { id, ratio, minimum } of JSON.parse(result[1])) {
    const line = theme + ' ' + id + ' ' + ratio.toFixed(2) + ':1';
    console.log(line);
    if (!(ratio >= minimum)) failures.push(line);
  }
}
equal(failures.length, 0, 'Kontrast poniżej progu — ' + failures.join(', '));
