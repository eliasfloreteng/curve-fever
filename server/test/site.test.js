import { describe, expect, test } from 'bun:test';
import { join } from 'node:path';
import { UPRIGHT } from '../../js/config.js';
import { site } from '../site.js';

const read = (file) => Bun.file(join(import.meta.dir, '../..', file)).text();

describe('the layout for a phone held upright', () => {
  test('the style sheet and the scripts agree on when it applies', async () => {
    expect((await read('css/style.css')).split(`@media ${UPRIGHT} {`).length).toBe(2);
  });

  test('its first screen has no keyboard instructions', async () => {
    // What is left of the menu without the parts the style sheet hides there.
    const css = (await read('css/style.css')).split(`@media ${UPRIGHT} {`)[1];
    const hidden = ['#player-rows', '#play-btn', '#hint', '.demo-box', '.col-head'];
    const rule = /#menu .col-head[^{]*{ display: none; }/.exec(css)[0];
    for (const part of hidden) expect(rule).toContain(part);
    let shown = '';
    let skip = 0;
    await new HTMLRewriter()
      .on('#play-btn, #hint, .col-head, #attention, #menu .not-upright', {
        element(el) { skip++; el.onEndTag(() => { skip--; }); },
      })
      .on('#menu *', { text(t) { if (!skip) shown += t.text; } })
      .transform(await site(new Request('http://x/'))).text();
    expect(shown).toContain('Play a stranger');
    expect(shown).toContain('Play the computer');
    expect(shown).not.toMatch(/press|space|esc\b|keys?\b/i);
  });
});

test('everything that is kept for offline play is served', async () => {
  const files = /const FILES = \[([^\]]*)\]/.exec(await read('sw.js'))[1].match(/'[^']+'/g);
  for (const file of files) {
    const url = new URL(file.slice(1, -1), 'http://x/');
    expect([url.pathname, (await site(new Request(url))).status]).toEqual([url.pathname, 200]);
  }
});
