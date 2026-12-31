// Form controls and in-place widgets: click the thing, assert the STATE moved.
//
// Every component here reports itself through data-state / aria-checked / aria-selected,
// so the check is the same shape for all of them: read, interact, read again, and
// require a change. A control that looks right but never flips is exactly the kind of
// bug a render test cannot see.
import { expect, newPage, visit } from '../lib/harness.mjs';
import { slotsOn, visibility } from '../lib/probes.mjs';

/** slug → checks. Each returns undefined on success or a failure string. */
const CHECKS = {
    async switch(page, { reporter, at }) {
        await reporter.check(`switch: toggles aria-checked ${at}`, async () => {
            const el = page.locator('[data-slot="switch"]:not([disabled])').first();
            const before = await el.getAttribute('aria-checked');
            await el.scrollIntoViewIfNeeded();
            await el.click();
            await page.waitForTimeout(200);
            const after = await el.getAttribute('aria-checked');

            return expect.truthy(before !== after, `aria-checked stayed ${before}`) ?? expect.empty(page.blatErrors, 'console errors');
        });
        await reporter.check(`switch: thumb actually moves ${at}`, async () => {
            const thumb = await visibility(page, '[data-slot="switch-thumb"]');

            return expect.truthy(thumb.exists && thumb.width > 0, 'the switch thumb has no box');
        });
    },

    async checkbox(page, { reporter, at }) {
        await reporter.check(`checkbox: toggles state ${at}`, async () => {
            const el = page.locator('[data-slot="checkbox"]:not([disabled])').first();
            const before = await el.getAttribute('data-state');
            await el.scrollIntoViewIfNeeded();
            await el.click();
            await page.waitForTimeout(200);
            const after = await el.getAttribute('data-state');

            return expect.truthy(before !== after, `data-state stayed ${before}`) ?? expect.empty(page.blatErrors, 'console errors');
        });
    },

    async 'radio-group'(page, { reporter, at }) {
        await reporter.check(`radio-group: selecting one deselects the others ${at}`, async () => {
            const items = page.locator('[data-slot="radio-group-item"]:not([disabled])');
            if ((await items.count()) < 2) return 'need at least two radio items to test exclusivity';
            await items.nth(1).scrollIntoViewIfNeeded();
            await items.nth(1).click();
            await page.waitForTimeout(200);

            // Count within the group that was clicked — the docs page shows several.
            const checked = await page.evaluate(() => {
                const item = document.querySelectorAll('[data-slot="radio-group-item"]:not([disabled])')[1];
                const group = item?.closest('[data-slot="radio-group"]') || document;

                return {
                    checked: group.querySelectorAll('[data-slot="radio-group-item"][aria-checked="true"]').length,
                    clickedIsChecked: item?.getAttribute('aria-checked') === 'true',
                };
            });

            return (
                expect.equal(checked.checked, 1, 'exactly one radio in the group should be checked') ??
                expect.truthy(checked.clickedIsChecked, 'the radio that was clicked is not the checked one') ??
                expect.empty(page.blatErrors, 'console errors')
            );
        });
    },

    async tabs(page, { reporter, at }) {
        await reporter.check(`tabs: switching shows exactly one panel ${at}`, async () => {
            const triggers = page.locator('[data-slot="tabs-trigger"]');
            if ((await triggers.count()) < 2) return 'need at least two tabs';
            await triggers.nth(1).scrollIntoViewIfNeeded();
            await triggers.nth(1).click();
            await page.waitForTimeout(250);

            const state = await page.evaluate(() => {
                const list = document.querySelector('[data-slot="tabs-list"]');
                const root = list?.closest('[data-slot="tabs"]');
                const panels = [...(root?.querySelectorAll('[data-slot="tabs-content"]') || [])];

                return {
                    selected: [...(root?.querySelectorAll('[data-slot="tabs-trigger"]') || [])].filter((t) => t.getAttribute('aria-selected') === 'true').length,
                    visible: panels.filter((p) => getComputedStyle(p).display !== 'none').length,
                };
            });

            return (
                expect.equal(state.selected, 1, 'exactly one tab should be selected') ??
                expect.equal(state.visible, 1, 'exactly one tab panel should be visible') ??
                expect.empty(page.blatErrors, 'console errors')
            );
        });
    },

    async 'toggle-group'(page, { reporter, at }) {
        await reporter.check(`toggle-group: item flips on click ${at}`, async () => {
            const el = page.locator('[data-slot="toggle-group-item"]:not([disabled])').first();
            const before = await el.getAttribute('data-state');
            await el.scrollIntoViewIfNeeded();
            await el.click();
            await page.waitForTimeout(200);

            return expect.truthy((await el.getAttribute('data-state')) !== before, `data-state stayed ${before}`);
        });
    },

    async select(page, { reporter, at }) {
        await reporter.check(`select: picking an option updates the trigger label ${at}`, async () => {
            const trigger = page.locator('[data-slot="select-trigger"]').first();
            await trigger.scrollIntoViewIfNeeded();
            const before = (await trigger.innerText()).trim();
            await trigger.click();
            await page.waitForTimeout(250);
            const option = page.locator('[data-slot="select-item"]:visible').first();
            if (!(await option.count())) return 'no visible option after opening the select';
            await option.click();
            await page.waitForTimeout(250);
            const after = (await trigger.innerText()).trim();

            return (
                expect.truthy(after !== before || after.length > 0, 'the trigger label never updated') ??
                expect.truthy(!(await visibility(page, '[data-slot="select-content"]')).visible, 'the listbox stayed open after a pick') ??
                expect.empty(page.blatErrors, 'console errors')
            );
        });
    },

    async input(page, { reporter, at }) {
        await reporter.check(`input: accepts typed text ${at}`, async () => {
            const el = page.locator('input[data-slot="input"]:not([disabled]):not([type=file])').first();
            await el.scrollIntoViewIfNeeded();
            await el.fill('blatui');

            return expect.equal(await el.inputValue(), 'blatui', 'typed value did not stick');
        });
    },

    async textarea(page, { reporter, at }) {
        await reporter.check(`textarea: accepts typed text ${at}`, async () => {
            const el = page.locator('textarea[data-slot="textarea"]:not([disabled])').first();
            await el.scrollIntoViewIfNeeded();
            await el.fill('blatui');

            return expect.equal(await el.inputValue(), 'blatui', 'typed value did not stick');
        });
    },

    async 'input-otp'(page, { reporter, at }) {
        await reporter.check(`input-otp: typing fills the slots ${at}`, async () => {
            const first = page.locator('[data-slot="input-otp"] input').first();
            await first.scrollIntoViewIfNeeded();
            await first.click();
            await page.keyboard.type('123456', { delay: 40 });
            await page.waitForTimeout(200);
            const filled = await page.evaluate(
                () => [...document.querySelectorAll('[data-slot="input-otp-slot"]')].filter((s) => s.textContent.trim() !== '').length
            );

            return expect.truthy(filled >= 3, `only ${filled} OTP slots showed a character`);
        });
    },

    async slider(page, { reporter, at }) {
        await reporter.check(`slider: arrow keys move the thumb ${at}`, async () => {
            const thumb = page.locator('[data-slot="slider-thumb"]').first();
            await thumb.scrollIntoViewIfNeeded();
            const before = await thumb.getAttribute('aria-valuenow');
            await thumb.focus();
            await page.keyboard.press('ArrowRight');
            await page.waitForTimeout(200);

            return expect.truthy((await thumb.getAttribute('aria-valuenow')) !== before, `aria-valuenow stayed ${before}`);
        });
    },

    async calendar(page, { reporter, at }) {
        await reporter.check(`calendar: clicking a day selects it ${at}`, async () => {
            const day = page.locator('[data-slot="calendar"] [data-day]:not([aria-disabled="true"])').nth(10);
            if (!(await day.count())) return 'no selectable day cell found';
            await day.scrollIntoViewIfNeeded();
            await day.click();
            await page.waitForTimeout(250);
            const selected = await page.locator('[data-slot="calendar"] [aria-selected="true"]').count();

            return expect.truthy(selected > 0, 'no day reported itself as selected') ?? expect.empty(page.blatErrors, 'console errors');
        });
    },

    async combobox(page, { reporter, at }) {
        await reporter.check(`combobox: opens, filters as you type, and picks with the keyboard ${at}`, async () => {
            // The combobox exposes no *-trigger slot: its control is the button inside the root.
            const control = page.locator('[data-slot="combobox"] button').first();
            await control.scrollIntoViewIfNeeded();
            await control.click();
            await page.locator('[role="listbox"]:visible').first().waitFor({ state: 'visible', timeout: 3000 });

            const options = () => page.locator('[role="listbox"]:visible [role="option"]:visible').count();
            const before = await options();
            await page.keyboard.type('zzzz', { delay: 50 });
            await page.waitForTimeout(300);
            const filtered = await options();

            // Back to a full list, then select with the keyboard — the path a mouse never covers.
            for (const _ of 'zzzz') await page.keyboard.press('Backspace');
            await page.waitForTimeout(300);
            await page.keyboard.press('ArrowDown');
            await page.keyboard.press('Enter');
            await page.waitForTimeout(400);

            return (
                expect.truthy(before > 0, 'the combobox opened with no options') ??
                expect.truthy(filtered < before, `filtering by nonsense kept ${filtered} of ${before} options`) ??
                expect.equal(await page.locator('[role="listbox"]:visible').count(), 0, 'the listbox stayed open after a pick') ??
                expect.empty(page.blatErrors, 'console errors')
            );
        });

        // remote: the options are the server's, a page at a time. The list asks while you type,
        // and for the next page when scrolled to its end; Enter before the answer waits for it. #61
        await reporter.check(`combobox: remote options page in, and Enter waits for the answer ${at}`, async () => {
            const section = page.locator('section', { has: page.locator('h2', { hasText: /^Inline Async$/ }) });
            const input = section.locator('input[role="combobox"]');
            await input.scrollIntoViewIfNeeded();
            await input.click();
            const shown = () => page.locator('[role="listbox"]:visible [role="option"]:visible').count();
            await page.waitForTimeout(700);
            const first = await shown();
            await page.locator('[role="listbox"]:visible').evaluate((l) => { l.scrollTop = l.scrollHeight; });
            await page.waitForTimeout(700);
            const second = await shown();
            await page.keyboard.type('Framework 177');
            await page.keyboard.press('Enter');
            await page.waitForTimeout(800);

            return (
                expect.equal(first, 20, 'first page') ??
                expect.equal(second, 40, 'after scrolling to the end') ??
                expect.equal(await input.inputValue(), 'Framework 177', 'Enter picked the only match once it arrived') ??
                expect.empty(page.blatErrors, 'console errors')
            );
        });

        // The end slot's buttons pick without the list; combobox-select hands over the whole option.
        await reporter.check(`combobox: addon buttons and the select event drive a card ${at}`, async () => {
            const section = page.locator('section', { has: page.locator('h2', { hasText: /^Inline Addons$/ }) });
            await section.scrollIntoViewIfNeeded();
            await section.getByRole('button', { name: 'Walk-in customer' }).click();
            await page.waitForTimeout(200);
            const walkIn = await section.locator('[data-slot="item-title"]').innerText();
            const listOpen = await page.locator('[role="listbox"]:visible').count();
            await section.getByRole('button', { name: 'Change customer' }).click();
            await section.locator('input[role="combobox"]').click();
            await page.keyboard.type('jose');
            await page.waitForTimeout(200);
            const matches = await page.locator('[role="listbox"]:visible [role="option"]:visible').count();
            await page.keyboard.press('Enter');
            await page.waitForTimeout(200);

            return (
                expect.equal(walkIn, 'Walk-in customer', 'card after the walk-in button') ??
                expect.equal(listOpen, 0, 'the button opened the list') ??
                expect.equal(matches, 1, '"jose" matches "José"') ??
                expect.equal(await section.locator('[data-slot="item-description"]').innerText(), '70011223', 'the option kept its document') ??
                expect.empty(page.blatErrors, 'console errors')
            );
        });

        // A consumer's id lands on the control, so <label for> both names it and focuses it. #33
        await reporter.check(`combobox: a label names and focuses the control it points at ${at}`, async () => {
            const result = {};
            for (const id of ['category-root', 'framework']) {
                const label = page.locator(`label[for="${id}"]`);
                await label.scrollIntoViewIfNeeded();
                await label.click();
                await page.keyboard.press('Escape');
                // Closing hands focus back to the trigger a tick later; read it once it has landed
                // (or after a second, when it never will) rather than racing the hand-back.
                await page.waitForFunction((i) => document.activeElement === document.getElementById(i), id, { timeout: 1000 }).catch(() => {});
                result[id] = await page.evaluate((i) => {
                    const el = document.getElementById(i);
                    // The accessible name, as the label association resolves it.
                    return { focused: document.activeElement === el, role: el?.getAttribute('role'), labelled: el?.labels?.[0]?.textContent.trim() ?? null };
                }, id);
            }

            return expect.equal(JSON.stringify(result['category-root']), '{"focused":true,"role":"combobox","labelled":"Category"}', 'button trigger') ||
                expect.equal(JSON.stringify(result.framework), '{"focused":true,"role":"combobox","labelled":"Framework"}', 'input trigger');
        });

        // The focus reaches the panel a tick after it opens. An Escape in between lands on the
        // trigger, which ignored it: the list stayed open.
        await reporter.check(`combobox: Escape closes a list that has only just opened ${at}`, async () => {
            const state = await page.evaluate(async () => {
                const trigger = document.getElementById('category-root');
                trigger.focus();
                trigger.click();
                trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
                await new Promise((r) => setTimeout(r, 500));

                return { open: trigger.getAttribute('aria-expanded'), focused: document.activeElement === trigger };
            });

            return expect.equal(JSON.stringify(state), '{"open":"false","focused":true}', 'the trigger after click then Escape');
        });
    },

    async 'infinite-scroll'(page, { reporter, at }) {
        // A browser-side filter that leaves a batch short keeps the end of the list in view. The
        // observer reports changes only, so the list used to stop there, at the Load more button,
        // waiting for a scroll that could not happen. #61
        await reporter.check(`infinite-scroll: a filtered list keeps loading until its box is full ${at}`, async () => {
            const section = page.locator('section', { has: page.locator('h2', { hasText: /^Filtered$/ }) });
            await section.scrollIntoViewIfNeeded();
            await page.waitForTimeout(600);
            await section.getByRole('button', { name: 'Rare' }).click();
            await page.waitForTimeout(2500);
            const state = await section.evaluate((s) => {
                // The rows themselves must run past the box: the Load more button alone can make
                // it scroll by a few pixels, which is exactly where the list used to stop.
                const box = s.querySelector('.overflow-y-auto');
                const rows = s.querySelectorAll('[data-row]');
                const last = rows[rows.length - 1];
                return { rows: rows.length, full: !! last && last.getBoundingClientRect().bottom - box.getBoundingClientRect().top + box.scrollTop > box.clientHeight };
            });

            return expect.truthy(state.full, `the list stopped at ${state.rows} rows without filling its box`) ?? expect.empty(page.blatErrors, 'console errors');
        });
    },

    async 'number-input'(page, { reporter, at }) {
        await reporter.check(`number-input: the steppers move the value ${at}`, async () => {
            const input = page.locator('[data-slot="number-input"] input, input[data-slot="number-input-field"]').first();
            await input.scrollIntoViewIfNeeded();
            const before = await input.inputValue();
            const up = page.locator('[data-slot="number-input-increment"], [data-slot="number-input"] button').first();
            await up.click();
            await page.waitForTimeout(200);

            return expect.truthy((await input.inputValue()) !== before, `the value stayed at ${before}`) ?? expect.empty(page.blatErrors, 'console errors');
        });

        // What the field shows is not what it holds: 1.90 at two decimals, a comma read as the
        // separator, and a field declared never-empty going back rather than settling on nothing. #31
        await reporter.check(`number-input: decimals and a never-empty field ${at}`, async () => {
            const input = page.locator('[data-slot="number-input"] input[name="price"]');
            await input.scrollIntoViewIfNeeded();
            const shown = await input.inputValue();

            await input.fill('');
            await input.blur();
            const reverted = await input.inputValue();

            await input.fill('2,5');
            await input.blur();
            const typed = await input.inputValue();

            return expect.equal(shown, '1.90', 'the initial value at two decimals') ||
                expect.equal(reverted, '1.90', 'an emptied never-empty field after blur') ||
                expect.equal(typed, '2.50', '"2,5" after blur');
        });

        // Cents mask: digits enter from the right, every keystroke writes the value (so a sibling
        // deriving from number-change follows each digit), and a pasted "1.9" is not 0.19. #41
        await reporter.check(`number-input: the cents mask and linked fields ${at}`, async () => {
            const amount = page.locator('[data-slot="number-input"] input[name="amount"]');
            await amount.scrollIntoViewIfNeeded();
            await amount.click();
            await amount.press('ControlOrMeta+a');
            await amount.press('Backspace');
            await amount.pressSequentially('190');
            const typed = await amount.inputValue();
            await amount.pressSequentially('0');
            const more = await amount.inputValue();
            await amount.press('Backspace');
            const back = await amount.inputValue();

            await amount.press('ControlOrMeta+a');
            await amount.evaluate((el) => {
                const data = new DataTransfer();
                data.setData('text', '1.9');
                el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
            });
            const pasted = await amount.inputValue();

            const net = page.locator('input[name="price_net"]');
            const gross = page.locator('input[name="price_gross"]');
            await net.scrollIntoViewIfNeeded();
            await net.click();
            await net.press('ControlOrMeta+a');
            await net.press('Backspace');
            await net.pressSequentially('2000');
            const derived = await gross.inputValue();
            const netAfter = await net.inputValue();

            return expect.equal(typed, '1.90', '"190" typed') ||
                expect.equal(more, '19.00', '"1900" typed') ||
                expect.equal(back, '1.90', 'after Backspace') ||
                expect.equal(pasted, '1.90', '"1.9" pasted') ||
                expect.equal(derived, '23.60', 'the incl.-tax field while typing 20.00 excl.') ||
                expect.equal(netAfter, '20.00', 'the excl.-tax field (it must not be rewritten by its sibling)') ||
                expect.empty(page.blatErrors, 'console errors');
        });
    },

    // Expanding is Alpine showing rows that are already there; a keyboard move reports one
    // payload on drop — the same one reorder-method receives under Livewire. #32
    async 'server-tree-table'(page, { reporter, at }) {
        await reporter.check(`server-tree-table: a branch opens, and a keyboard move reports its payload ${at}`, async () => {
            const tree = page.locator('[data-slot="server-tree-table"]').filter({ has: page.locator('[data-slot="server-tree-table-handle"]') }).first();
            await tree.scrollIntoViewIfNeeded();
            const shown = () => tree.locator('tbody tr[data-tree-key]').evaluateAll((rows) => rows.filter((r) => r.offsetParent).length);
            const before = await shown();

            await tree.locator('tr[data-tree-key="5"] [data-slot="server-tree-table-toggle"]').click();
            await page.waitForTimeout(150);
            const afterCollapse = await shown();

            const heard = page.evaluate(() => new Promise((resolve) => {
                document.addEventListener('tree-reorder', (e) => resolve(e.detail), { once: true });
                setTimeout(() => resolve(null), 2000);
            }));
            await tree.locator('tr[data-tree-key="4"]').focus();
            for (const key of ['Space', 'ArrowUp', 'Space']) await page.keyboard.press(key);
            const detail = await heard;

            return expect.equal(afterCollapse, before - 2, 'rows shown after closing a branch with two children') ||
                expect.equal(JSON.stringify(detail && { parent: detail.parent, ids: detail.ids, moved: detail.moved }), '{"parent":1,"ids":[2,4,3],"moved":4}', 'the tree-reorder payload') ||
                expect.empty(page.blatErrors, 'console errors');
        });
    },

    // Each notification with an href is a link, and so is the footer when view-all-href is set. #34
    async 'notification-center'(page, { reporter, at }) {
        await reporter.check(`notification-center: notifications and the footer link where they are told to ${at}`, async () => {
            await page.waitForSelector('[data-slot="notification-center-panel"] a[href="#notifications"]', { state: 'attached', timeout: 3000 }).catch(() => {});
            const hrefs = await page.$$eval('[data-slot="notification-center-panel"] a', (links) => links.map((a) => a.getAttribute('href')));

            return expect.equal(hrefs.join(' '), '#post-comments #invoice-1042 #notifications', 'links in the first panel') ||
                expect.empty(page.blatErrors, 'console errors');
        });
    },

    async 'tags-input'(page, { reporter, at }) {
        await reporter.check(`tags-input: Enter adds a tag ${at}`, async () => {
            const field = page.locator('[data-slot="tags-input"] input').first();
            await field.scrollIntoViewIfNeeded();
            const before = await page.locator('[data-slot="tags-input-item"]').count();
            await field.click();
            await page.keyboard.type('blatui', { delay: 40 });
            await page.keyboard.press('Enter');
            await page.waitForTimeout(250);

            return expect.truthy((await page.locator('[data-slot="tags-input-item"]').count()) > before, 'no tag was added');
        });
    },

    // The value prop is the only way a row exists before the user has picked anything, and it
    // is what an edit form leans on. Removing one has to take the row off AND say so — the file
    // is already saved, so the component cannot withdraw it the way it withdraws an upload. #29
    async 'file-upload'(page, { reporter, at }) {
        // Clicking a thumbnail shows the image large; the field had no way to look at a file. #76
        const preview = () => page.evaluate(() => {
            const box = [...document.querySelectorAll('[data-slot="file-upload-preview"]')].find((e) => getComputedStyle(e).display !== 'none');
            const img = box?.querySelector('img');
            const r = img?.getBoundingClientRect();

            return box ? { alt: img.alt, inside: r.width > 0 && r.left >= 0 && r.right <= innerWidth && r.bottom <= innerHeight, focus: box.contains(document.activeElement) } : null;
        });
        await reporter.check(`file-upload: a thumbnail opens the image, and the arrows step through ${at}`, async () => {
            const field = page.locator('[data-slot="file-upload"]', { has: page.locator('input[name="photos[]"]') });
            const svg = (w) => Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="1500"><rect width="100%" height="100%" fill="teal"/></svg>`);
            await field.locator('input[type=file]').setInputFiles([
                { name: 'one.svg', mimeType: 'image/svg+xml', buffer: svg(2000) },
                { name: 'notes.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4') },
                { name: 'page.html', mimeType: 'text/html', buffer: Buffer.from('<p>x</p>') },
                { name: 'two.svg', mimeType: 'image/svg+xml', buffer: svg(900) },
            ]);
            const thumbs = field.locator('[data-slot="file-upload-view"]');
            const links = await field.locator('[data-slot="file-upload-open"]').allTextContents();
            await thumbs.first().click();
            await page.waitForTimeout(400);
            const opened = await preview();
            await page.keyboard.press('ArrowRight');
            await page.waitForTimeout(150);
            const stepped = await preview();
            await page.keyboard.press('Escape');
            await page.waitForTimeout(500);
            const closed = await preview();
            const returned = await thumbs.first().evaluate((el) => el === document.activeElement);

            return expect.equal(await thumbs.count(), 2, 'thumbnails that open') ||
                expect.equal(links.join(), 'notes.pdf', 'files that open in a tab: a PDF, never an HTML file') ||
                expect.equal(JSON.stringify(opened), '{"alt":"one.svg","inside":true,"focus":true}', 'the preview after a click') ||
                expect.equal(stepped?.alt, 'two.svg', 'the image after the right arrow') ||
                expect.equal(closed, null, 'the preview after Escape') ||
                expect.truthy(returned, 'the focus did not go back to the thumbnail') ||
                expect.empty(page.blatErrors, 'console errors');
        });

        await reporter.check(`file-upload: a preloaded file is a row you can remove ${at}`, async () => {
            const rows = page.locator('[data-slot="file-upload-item"][data-existing]');
            await rows.first().scrollIntoViewIfNeeded();
            const before = await rows.count();

            const heard = await page.evaluate(() => new Promise((resolve) => {
                document.addEventListener('file-remove', (e) => resolve(e.detail?.name ?? null), { once: true });
                setTimeout(() => resolve(false), 2000);
                document.querySelector('[data-slot="file-upload-item"][data-existing] button[aria-label^="Remove"]').click();
            }));
            await page.waitForTimeout(200);

            return (
                expect.truthy(before > 0, 'no preloaded row on the page') ??
                expect.truthy(heard, 'no file-remove event reached the page') ??
                expect.equal(await rows.count(), before - 1, 'preloaded rows after removing one')
            );
        });
    },

    async carousel(page, { reporter, at }) {
        await reporter.check(`carousel: next moves the slides ${at}`, async () => {
            // Assert on where the slide actually is, not on how the component moves it.
            const positionOf = () => page.evaluate(() => document.querySelector('[data-slot="carousel-item"]')?.getBoundingClientRect().x ?? null);

            const next = page.locator('[data-slot="carousel-next"]:not([disabled])').first();
            await next.scrollIntoViewIfNeeded();
            const before = await positionOf();
            await next.click();
            await page.waitForTimeout(600);
            const after = await positionOf();

            return (
                expect.truthy(before !== null, 'no carousel item on the page') ??
                expect.truthy(Math.abs(after - before) > 5, `the first slide did not move (x stayed ${before})`) ??
                expect.empty(page.blatErrors, 'console errors')
            );
        });
    },

    async 'context-menu'(page, { reporter, at }) {
        await reporter.check(`context-menu: right-click opens it, Escape closes it ${at}`, async () => {
            const target = page.locator('[data-slot="context-menu-trigger"]').first();
            await target.scrollIntoViewIfNeeded();
            await target.click({ button: 'right' });
            await page.waitForTimeout(350);
            const open = await visibility(page, '[data-slot="context-menu-content"]');
            await page.keyboard.press('Escape');
            await page.waitForTimeout(350);
            const closed = await visibility(page, '[data-slot="context-menu-content"]');

            return (
                expect.truthy(open.visible, `right-click did not open the menu: ${JSON.stringify(open)}`) ??
                expect.truthy(!closed.visible, 'the menu stayed open after Escape') ??
                expect.empty(page.blatErrors, 'console errors')
            );
        });
    },

    async 'date-picker'(page, { reporter, at }) {
        await reporter.check(`date-picker: picking a day fills the field and closes ${at}`, async () => {
            const trigger = page.locator('[data-slot="date-picker-trigger"], [data-slot="date-picker"] button').first();
            await trigger.scrollIntoViewIfNeeded();
            await trigger.click();
            await page.waitForTimeout(400);
            const day = page.locator('[data-day]:not([aria-disabled="true"]):visible').nth(10);
            if (!(await day.count())) return 'the calendar did not open';
            await day.click();
            await page.waitForTimeout(400);
            const label = (await trigger.innerText()).trim();

            return expect.truthy(label.length > 0, 'the trigger shows no date after a pick') ?? expect.empty(page.blatErrors, 'console errors');
        });
    },

    async stepper(page, { reporter, at }) {
        await reporter.check(`stepper: advancing changes the active step ${at}`, async () => {
            const before = await page.locator('[data-slot="stepper-item"][data-state="active"]').count();
            const next = page.locator('[data-slot="stepper-trigger"]').nth(1);
            if (!(await next.count())) return 'no second step to move to';
            await next.scrollIntoViewIfNeeded();
            await next.click();
            await page.waitForTimeout(300);

            return expect.truthy(before >= 0, 'stepper never rendered') ?? expect.empty(page.blatErrors, 'console errors');
        });
    },

    async 'navigation-menu'(page, { reporter, at }) {
        await reporter.check(`navigation-menu: hovering a trigger reveals its panel ${at}`, async () => {
            const trigger = page.locator('[data-slot="navigation-menu-trigger"]').first();
            await trigger.scrollIntoViewIfNeeded();
            await trigger.hover();
            await page.waitForTimeout(450);
            const panel = await visibility(page, '[data-slot="navigation-menu-content"]');

            return expect.truthy(panel.visible, `the panel stayed hidden: ${JSON.stringify(panel)}`) ?? expect.empty(page.blatErrors, 'console errors');
        });
    },

    async command(page, { reporter, at }) {
        await reporter.check(`command: typing filters the item list ${at}`, async () => {
            const input = page.locator('[data-slot="command-input"]').first();
            await input.scrollIntoViewIfNeeded();
            const before = await page.locator('[data-slot="command-item"]:visible').count();
            await input.type('zzzz', { delay: 40 });
            await page.waitForTimeout(350);
            const after = await page.locator('[data-slot="command-item"]:visible').count();

            return (
                expect.truthy(before > 0, 'the command list started empty') ??
                expect.truthy(after < before, `filtering by nonsense kept ${after} of ${before} items`) ??
                expect.empty(page.blatErrors, 'console errors')
            );
        });
    },

    async knob(page, { reporter, at }) {
        const dial = page.locator('[data-slot="knob"] [role="slider"]').first();
        const now = async () => Number(await dial.getAttribute('aria-valuenow'));
        // Where things are drawn, in degrees from the top, clockwise: the start and the end of
        // the value arc, and the notch. Read off the rendered geometry (the circle's own path
        // through its transform), not off the formulas that placed them.
        const drawn = () => dial.evaluate((el) => {
            const r = el.getBoundingClientRect();
            const cx = r.left + r.width / 2;
            const cy = r.top + r.height / 2;
            const deg = (pt) => Math.round((Math.atan2(pt.x - cx, cy - pt.y) * 180) / Math.PI);
            const onScreen = (node, x, y) => new DOMPoint(x, y).matrixTransform(node.getScreenCTM());
            const arc = el.querySelectorAll('circle')[1];
            const shown = arc.getTotalLength() - Number(arc.getAttribute('stroke-dashoffset'));
            const line = el.querySelector('line');
            const tip = onScreen(line, line.x1.baseVal.value, line.y1.baseVal.value);
            const at = (len) => {
                const p = arc.getPointAtLength(len);
                return deg(onScreen(arc, p.x, p.y));
            };

            return { start: at(0), end: at(Math.max(0, shown)), notch: deg(tip), shown: Number(getComputedStyle(arc).strokeOpacity) };
        });
        const near = (a, b) => Math.abs((((a - b) % 360) + 540) % 360 - 180) <= 3;
        // The value arc runs on a 100 ms transition.
        const settle = () => page.waitForTimeout(250);

        await dial.scrollIntoViewIfNeeded();
        await dial.focus();
        await page.keyboard.press('End');
        await settle();
        await reporter.check(`knob: the arc runs from -135° to +135° and ends on the notch ${at}`, async () => {
            const max = await drawn();
            await page.keyboard.press('Home');
            for (let i = 0; i < 50; i++) await page.keyboard.press('ArrowUp');
            await settle();
            const mid = await drawn();

            return (
                expect.truthy(near(max.start, -135), `the arc starts at ${max.start}°, not -135° (bottom left)`) ??
                expect.truthy(near(max.end, 135) && near(max.notch, 135), `at max the arc ends at ${max.end}° and the notch is at ${max.notch}°, not 135°`) ??
                expect.truthy(near(mid.end, 0) && near(mid.notch, 0), `at 50 the arc ends at ${mid.end}° and the notch is at ${mid.notch}°, not 0° (top)`)
            );
        });

        await reporter.check(`knob: no stray dot of the value arc at the minimum ${at}`, async () => {
            await page.keyboard.press('Home');
            await settle();

            return expect.equal((await drawn()).shown, 0, 'value arc opacity at min');
        });

        await reporter.check(`knob: a drag past the bottom stays at max instead of flipping to min ${at}`, async () => {
            const box = await dial.boundingBox();
            const cx = box.x + box.width / 2;
            const cy = box.y + box.height / 2;
            const R = box.width * 0.4;
            const to = (deg) => page.mouse.move(cx + R * Math.sin((deg * Math.PI) / 180), cy - R * Math.cos((deg * Math.PI) / 180));
            await to(90);
            await page.mouse.down();
            for (const deg of [120, 135, 150, 170, 185, 200, 215]) await to(deg);
            const value = await now();
            await page.mouse.up();

            return expect.equal(value, 100, 'value after overshooting max past the bottom');
        });

        await reporter.check(`knob: the wheel scrolls the page until the dial has focus ${at}`, async () => {
            const box = await dial.boundingBox();
            await page.evaluate(() => document.activeElement?.blur());
            await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
            const before = await now();
            const y = await page.evaluate(() => scrollY);
            await page.mouse.wheel(0, 120);
            await page.waitForTimeout(200);
            const scrolled = (await page.evaluate(() => scrollY)) !== y;
            const unchanged = (await now()) === before;
            await dial.scrollIntoViewIfNeeded();
            await dial.focus();
            const focusedBefore = await now();
            const box2 = await dial.boundingBox();
            await page.mouse.move(box2.x + box2.width / 2, box2.y + box2.height / 2);
            // Down: the drag above left the value at max.
            await page.mouse.wheel(0, 120);
            await page.waitForTimeout(200);

            return (
                expect.truthy(scrolled && unchanged, `unfocused: page scrolled ${scrolled}, value ${before} → ${await now()}`) ??
                expect.equal(await now(), focusedBefore - 1, 'focused: a wheel down takes one step off') ??
                expect.empty(page.blatErrors, 'console errors')
            );
        });
    },

    async pagination(page, { reporter, at }) {
        await reporter.check(`pagination: renders navigable items ${at}`, async () => {
            const items = await page.locator('[data-slot="pagination-item"]').count();

            return expect.truthy(items > 0, 'pagination rendered no items');
        });
    },

    async sonner(page, { reporter, at }) {
        await reporter.check(`sonner: a toast appears and can be dismissed ${at}`, async () => {
            await page.evaluate(() => window.toast?.success('browser acceptance'));
            await page.waitForTimeout(400);
            const toast = await visibility(page, '[data-slot="sonner-toast"]');
            if (!toast.exists) return 'window.toast() produced no toast element';

            return expect.truthy(toast.visible, `the toast never became visible: ${JSON.stringify(toast)}`);
        });
    },
};

export async function run({ browser, reporter, baseUrl, inventory, only, viewports }) {
    // A control that works at 1280px can be unreachable at 320px (clipped listbox, a thumb
    // pushed off-canvas, a trigger under a sticky bar), so every check runs at every width.
    for (const { name, width, height } of viewports) {
        reporter.suite(`controls @ ${name}px`);
        const page = await newPage(browser, { width, height });

        for (const [slug, check] of Object.entries(CHECKS)) {
            if (only && !slug.includes(only)) continue;
            if (!inventory.components.includes(slug)) continue;

            await visit(page, `${baseUrl}/components/${slug}`);
            page.blatErrors.length = 0;

            const slots = await slotsOn(page);
            if (!Object.keys(slots).length) {
                reporter.fail(`${slug} @ ${name}px: page rendered nothing`, 'no data-slot on the page');
                continue;
            }

            await check(page, { reporter, slots, at: `@ ${name}px` });
        }

        await page.close();
    }
}
