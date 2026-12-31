// Wiring that has to survive a real Livewire re-render.
//
//   npm run test:browser                     # against a local `php artisan serve --port=8124`
//   npm run test:browser -- http://host:port
//
// Every check here asserts COMPUTED state after a real server round-trip. That is the whole
// point of the app this runs against: apps/demo has no Livewire runtime, so nothing there ever
// morphs, and this entire class of bug — wiring derived from the DOM once at init, then either
// never re-derived or actively stripped by the morph — was invisible to every existing layer.
// Issues #5, #18 and #19 all landed here.
import { createReporter, expect, launch, newPage, setOrigin, visit } from '../../../demo/tests/browser/lib/harness.mjs';

const args = process.argv.slice(2);
const baseUrl = (args.find((a) => a.startsWith('http')) || 'http://127.0.0.1:8124').replace(/\/$/, '');

setOrigin(baseUrl);

/** Read a field's wiring the way an assistive technology would resolve it. */
const readField = (page, testid) =>
    page.$eval(`[data-testid=${testid}]`, (el) => {
        const control = el.querySelector('input, textarea, select, [role="combobox"]');
        const describedby = (control?.getAttribute('aria-describedby') || '').split(/\s+/).filter(Boolean);
        const label = el.querySelector('label');

        return {
            invalid: el.getAttribute('data-invalid'),
            ariaInvalid: control?.getAttribute('aria-invalid') ?? null,
            // Resolved, not just present: an idref pointing at nothing is worse than no idref,
            // and a stale one is exactly what a morph leaves behind.
            describedby: describedby.map((id) => document.getElementById(id)?.getAttribute('data-slot') ?? `DANGLING:${id}`),
            labelTargetsControl: !!label && !!control && label.getAttribute('for') === control.id && !!control.id,
            hasError: !!el.querySelector('[data-slot="field-error"]'),
        };
    });

/**
 * Nothing is still mutating the subtree.
 *
 * keepWired() re-runs on the mutations its own writes produce, so a sync that is not idempotent
 * would spin forever — quietly, at 100% CPU, with correct-looking attributes. This is the check
 * that would catch that, and it is the reason the writes go through setAttr().
 */
const settles = async (page, selector, ms = 1200) => {
    await page.$eval(selector, (el) => {
        window.__churn = 0;
        new MutationObserver((records) => (window.__churn += records.length)).observe(el, {
            childList: true,
            subtree: true,
            attributes: true,
        });
    });
    await page.waitForTimeout(ms);

    return page.evaluate(() => window.__churn);
};

export async function run({ browser, reporter }) {
    reporter.suite('morph');
    const page = await newPage(browser, { width: 1280, height: 900 });

    // ---------------------------------------------------------------- issue #19
    await visit(page, `${baseUrl}/field`);

    let name = await readField(page, 'field-name');
    await reporter.check('field starts valid', async () =>
        expect.equal(name.invalid, null, 'data-invalid before any submit') || expect.equal(name.ariaInvalid, null, 'aria-invalid before any submit'));

    let email = await readField(page, 'field-email');
    await reporter.check('description is wired before any morph', async () =>
        expect.equal(email.describedby.join(','), 'field-description', 'aria-describedby on first render'));

    await page.click('[data-testid=submit]');
    await page.waitForSelector('[data-testid=field-name] [data-slot="field-error"]');
    await page.waitForTimeout(250);

    name = await readField(page, 'field-name');
    await reporter.check('error morphed in marks the field invalid', async () =>
        expect.equal(name.invalid, 'true', 'data-invalid after a failed submit') ||
        expect.equal(name.ariaInvalid, 'true', 'aria-invalid after a failed submit') ||
        expect.equal(name.describedby.join(','), 'field-error', 'aria-describedby after a failed submit'));

    email = await readField(page, 'field-email');
    await reporter.check('error joins the description rather than replacing it', async () =>
        expect.equal(email.describedby.join(','), 'field-description,field-error', 'aria-describedby with both'));

    await reporter.check('re-wiring settles', async () => {
        const churn = await settles(page, '[data-testid=field-name]');

        return churn > 0 ? `${churn} mutations while idle — the wiring is not converging` : undefined;
    });

    // Wiring has to come back OFF too, or a field stays red once it has ever been wrong.
    await page.click('[data-testid=clear]');
    await page.waitForFunction(() => !document.querySelector('[data-testid=field-name] [data-slot="field-error"]'));
    await page.waitForTimeout(250);

    name = await readField(page, 'field-name');
    await reporter.check('error morphed out withdraws the wiring', async () =>
        expect.equal(name.invalid, null, 'data-invalid once valid again') ||
        expect.equal(name.ariaInvalid, null, 'aria-invalid once valid again') ||
        expect.equal(name.describedby.length, 0, 'aria-describedby once valid again'));

    await reporter.check('no console errors on /field', () => expect.empty(page.blatErrors, 'console errors'));
    reporter.progress('/field');

    // ------------------------------------------------- issue #19, as reported (in a dialog)
    page.blatErrors.length = 0;
    await visit(page, `${baseUrl}/dialog-field`);
    await page.click('[data-testid=open]');
    await page.waitForSelector('[data-testid=submit]', { state: 'visible', timeout: 5000 });
    await page.click('[data-testid=submit]');
    await page.waitForSelector('[data-testid=field-name] [data-slot="field-error"]');
    await page.waitForTimeout(250);

    const dlg = await readField(page, 'field-name');
    await reporter.check('field inside a dialog is wired after a morph', async () =>
        expect.equal(dlg.invalid, 'true', 'data-invalid') || expect.equal(dlg.ariaInvalid, 'true', 'aria-invalid'));
    // ------------------------------------------------------------- issue #25: bound, and teleported
    //
    // A dialog renders its content inside <template x-teleport="body">, so a control in there has
    // no wire:id ancestor in the DOM. Resolving the owning component with a plain closest() found
    // nothing and the bridge fell back to local-only state: the control moved on screen, the
    // property never did, and the prefill never arrived either. Silent, both directions.
    const dialogChoice = () => page.evaluate(() => window.Livewire.all()[0].$wire.$get('choice'));

    await reporter.check('a bound control inside a dialog prefills from the property', async () => {
        const shown = await page.$eval('[data-testid=choice] [data-slot="select-trigger"]', (el) => el.textContent.trim());

        return expect.truthy(shown.includes('Beta'), `the trigger reads "${shown}" for a property holding 'b'`);
    });

    await page.click('[data-testid=choice] [data-slot="select-trigger"]');
    await page.waitForSelector('[role=option]', { state: 'visible', timeout: 5000 });
    for (const opt of await page.$$('[role=option]')) {
        if ((await opt.textContent()).trim() === 'Gamma') { await opt.click(); break; }
    }
    await page.waitForTimeout(700);

    await reporter.check('a bound control inside a dialog writes to the property', async () =>
        expect.equal(await dialogChoice(), 'c', 'the property after picking Gamma inside the dialog'));

    await reporter.check('no console errors on /dialog-field', () => expect.empty(page.blatErrors, 'console errors'));
    reporter.progress('/dialog-field');

    // ------------------------------------- wiring a morph strips, on a re-render that is not about the field
    page.blatErrors.length = 0;
    await visit(page, `${baseUrl}/label-wiring`);

    const before = await readField(page, 'field-auto');
    await reporter.check('label is wired to the control on first render', async () =>
        expect.truthy(before.labelTargetsControl, 'label[for] does not resolve to the control'));

    for (const n of [1, 2]) {
        await page.click('[data-testid=tick]');
        await page.waitForFunction((t) => document.querySelector('[data-testid=ticks]')?.textContent === String(t), n);
        await page.waitForTimeout(250);
    }

    const after = await readField(page, 'field-auto');
    await reporter.check('label survives re-renders that never touch the field', async () =>
        expect.truthy(after.labelTargetsControl, 'label[for] stopped resolving to the control after 2 re-renders'));
    await reporter.check('description idref survives re-renders', async () =>
        expect.equal(after.describedby.join(','), 'field-description', 'aria-describedby after 2 re-renders'));
    // #33: the consumer's id is on the combobox's trigger, so their <label for> reaches it.
    await reporter.check('a combobox id stays on the control its label points at', async () => {
        const wired = await page.evaluate(() => {
            const control = document.getElementById('category-root');
            return { role: control?.getAttribute('role'), label: control?.labels?.[0]?.textContent.trim() ?? null };
        });
        await page.click('[data-testid=field-combobox] label');
        const focused = await page.evaluate(() => document.activeElement?.id);
        await page.keyboard.press('Escape');

        return expect.equal(JSON.stringify(wired), '{"role":"combobox","label":"Category"}', 'the control the label resolves to, after the re-renders') ||
            expect.equal(focused, 'category-root', 'focus after clicking the label');
    });

    // The control's id is minted in the browser (the label has no `for`). Livewire keys nodes by
    // id, so the morph used to see two different nodes and replace the input on every re-render:
    // whoever was typing in it lost focus to <body>.
    await reporter.check('a re-render patches a control with a minted id in place, focus kept', async () => {
        await page.click('[data-testid=control-auto]');
        await page.keyboard.type('ab');
        await page.evaluate(() => {
            window.__control = document.querySelector('[data-testid=control-auto]');
            window.__desc = document.querySelector('[data-testid=field-auto] [data-slot=field-description]');
        });
        const ticks = Number(await page.textContent('[data-testid=ticks]'));
        await page.evaluate(() => window.Livewire.find(document.querySelector('[wire\\:id]').getAttribute('wire:id')).tick());
        await page.waitForFunction((t) => document.querySelector('[data-testid=ticks]')?.textContent === String(t), ticks + 1);
        await page.waitForTimeout(250);
        await page.keyboard.type('c');
        const state = await page.evaluate(() => {
            const control = document.querySelector('[data-testid=control-auto]');
            return {
                same: control === window.__control,
                desc: document.querySelector('[data-testid=field-auto] [data-slot=field-description]') === window.__desc,
                focused: document.activeElement === control,
                value: control.value,
                labelled: control.labels?.[0]?.textContent.trim() ?? null,
            };
        });

        return expect.equal(JSON.stringify(state), '{"same":true,"desc":true,"focused":true,"value":"abc","labelled":"Nickname"}', 'the control after a re-render');
    });

    await reporter.check('no console errors on /label-wiring', () => expect.empty(page.blatErrors, 'console errors'));
    reporter.progress('/label-wiring');

    // ------------------------------------------------------- issue #18 follow-up: trigger replaced
    page.blatErrors.length = 0;
    await visit(page, `${baseUrl}/dialog-popover`);
    await page.click('[data-testid=open]'); // morphs the subtree, THEN shows the dialog
    await page.waitForSelector('[data-slot="dialog-content"] button[role="combobox"]', { state: 'visible', timeout: 5000 });
    await page.waitForTimeout(200);
    await page.click('[data-slot="dialog-content"] button[role="combobox"]');
    // Wait for the panel rather than for a duration: it is teleported and positioned across a
    // couple of frames, and a fixed sleep here is how a suite starts failing for no reason.
    await page.waitForSelector('[data-slot="combobox-content"]', { state: 'visible', timeout: 5000 }).catch(() => {});
    await page.waitForTimeout(200);

    const anchored = await page.evaluate(() => {
        const trigger = document.querySelector('[data-slot="dialog-content"] button[role="combobox"]');
        const panel = [...document.querySelectorAll('[data-slot="combobox-content"]')].find((p) => getComputedStyle(p).display !== 'none');
        if (!trigger || !panel) return { trigger: !!trigger, panel: !!panel };
        const t = trigger.getBoundingClientRect();
        const p = panel.getBoundingClientRect();

        return { trigger: true, panel: true, dx: Math.abs(p.x - t.x), below: p.y >= t.y + t.height - 1, narrower: p.width < t.width - 1, w: Math.round(p.width) };
    });
    await reporter.check('popover anchors to a trigger the morph replaced', async () =>
        expect.truthy(anchored.panel, 'no visible popover') ||
        (anchored.dx > 2 ? `popover is ${Math.round(anchored.dx)}px off its trigger` : undefined) ||
        expect.truthy(anchored.below, 'popover is not below its trigger'));
    await reporter.check('popover is no narrower than its trigger', async () =>
        anchored.narrower ? `popover ${anchored.w}px against a wider trigger` : undefined);
    await reporter.check('no console errors on /dialog-popover', () => expect.empty(page.blatErrors, 'console errors'));
    reporter.progress('/dialog-popover');

    // ------------------------------------------------- issue #5: popover inside a native <dialog>
    page.blatErrors.length = 0;
    await visit(page, `${baseUrl}/native-dialog`);
    await page.click('[data-testid=open]');
    await page.waitForSelector('#native[open]', { timeout: 5000 });
    await page.click('#native [data-slot="select-trigger"]');
    await page.waitForSelector('[data-slot="select-content"]', { state: 'visible', timeout: 5000 }).catch(() => {});
    await page.waitForTimeout(200);

    const layered = await page.evaluate(() => {
        const panel = [...document.querySelectorAll('[data-slot="select-content"]')].find((p) => getComputedStyle(p).display !== 'none');
        if (!panel) return { panel: false };
        const r = panel.getBoundingClientRect();
        const hit = document.elementFromPoint(r.x + r.width / 2, r.y + 8);

        return { panel: true, inDialog: !!panel.closest('dialog'), reachable: !!(hit && panel.contains(hit)) };
    });
    await reporter.check('popover shares the modal top layer', async () =>
        expect.truthy(layered.panel, 'no visible popover') ||
        expect.truthy(layered.inDialog, 'popover was left in <body>, behind the modal') ||
        expect.truthy(layered.reachable, 'popover is painted behind the modal (not hit-testable)'));
    await reporter.check('no console errors on /native-dialog', () => expect.empty(page.blatErrors, 'console errors'));
    reporter.progress('/native-dialog');

    // ---------------------------------------------- issue #21: the server-table toolbar round-trips
    page.blatErrors.length = 0;
    await visit(page, `${baseUrl}/data-table`);

    const table = () =>
        page.evaluate(() => ({
            perPage: document.querySelector('[data-testid=per-page]')?.textContent.trim(),
            visible: document.querySelector('[data-testid=visible]')?.textContent.trim(),
            headers: [...document.querySelectorAll('thead th')].map((t) => t.textContent.trim()).filter(Boolean),
            cells: document.querySelectorAll('tbody tr:first-child td').length,
            toolbarSlot: !!document.querySelector('[data-testid=toolbar-slot]'),
        }));

    const start = await table();
    await reporter.check('server-table renders its toolbar', async () =>
        expect.truthy(start.toolbarSlot, 'the toolbar slot did not render') ||
        expect.equal(start.headers.length, 4, 'columns on first render'));

    // Hide a column. The point of doing this server-side is that the cells stop being built at
    // all, so the count has to drop — a CSS-hidden column would leave it at 4.
    await page.click('[data-slot="server-table"] [data-slot="dropdown-menu-trigger"] button');
    await page.waitForSelector('[data-slot="dropdown-menu-content"]', { state: 'visible', timeout: 5000 });

    const menu = await page.$$eval('[data-slot="dropdown-menu-checkbox-item"]', (els) =>
        els.map((e) => e.textContent.trim()));
    await reporter.check('server-table keeps un-hideable columns out of the menu', async () =>
        expect.truthy(!menu.includes('Name'), `a column marked hideable => false is offered anyway: ${menu.join(', ')}`));

    for (const item of await page.$$('[data-slot="dropdown-menu-checkbox-item"]')) {
        if ((await item.textContent()).trim() === 'Role') {
            await item.click();
            break;
        }
    }
    await page.waitForFunction(() => document.querySelector('[data-testid=visible]')?.textContent.includes('role') === false, null, { timeout: 5000 }).catch(() => {});
    await page.waitForTimeout(250);

    const hidden = await table();
    await reporter.check('server-table hides a column server-side', async () =>
        expect.truthy(!hidden.headers.includes('Role'), `Role is still a header: ${hidden.headers.join(', ')}`) ||
        expect.equal(hidden.cells, 3, 'cells rendered per row after hiding one column'));

    // Reopen: the tick is Alpine state seeded from the server, and a morph that keeps the node
    // would leave the old value behind. This is the check that catches that.
    await page.click('[data-slot="server-table"] [data-slot="dropdown-menu-trigger"] button');
    await page.waitForSelector('[data-slot="dropdown-menu-content"]', { state: 'visible', timeout: 5000 });
    const ticks = await page.$$eval('[data-slot="dropdown-menu-checkbox-item"]', (els) =>
        Object.fromEntries(els.map((e) => [e.textContent.trim(), e.getAttribute('aria-checked')])));

    await reporter.check('server-table column ticks match the server after a morph', async () =>
        expect.equal(ticks.Role, 'false', 'the tick for the column just hidden') ||
        expect.equal(ticks.Email, 'true', 'the tick for a column still shown'));

    await page.keyboard.press('Escape');
    await page.waitForTimeout(200);
    await reporter.check('no console errors on /data-table', () => expect.empty(page.blatErrors, 'console errors'));
    reporter.progress('/data-table');

    // ------------------------- the published bootstrap, in a Livewire app (the get-started path)
    //
    // This page loads resources/js/greenfield.js, which is blatui.js as `blatui:init` writes it,
    // rather than registering into Livewire's Alpine the way the other pages do. It is the
    // configuration a reader lands in by following get-started and then the Livewire page, and it
    // was completely broken: livewire.js is a classic script that runs during parse while a Vite
    // entry is a module that runs after, so `window.Alpine` was already Livewire's by the time the
    // bootstrap's `if (!window.Alpine)` guard was evaluated — and registration was skipped
    // entirely. Alpine ran, Livewire ran, and every BlatUI directive was undefined.
    page.blatErrors.length = 0;
    await visit(page, `${baseUrl}/greenfield`);

    await reporter.check('the published bootstrap registers BlatUI alongside Livewire', async () => {
        const env = await page.evaluate(() => ({
            livewire: !!window.Livewire,
            registered: !!(window.Alpine?.store && window.Alpine.store('theme')),
        }));

        return expect.truthy(env.livewire, 'Livewire is not running on this page, so it proves nothing') ||
            expect.truthy(env.registered, 'BlatUI never registered: Alpine is running, Livewire is running, and the theme store is missing');
    });

    await page.click('[data-testid=submit]');
    await page.waitForSelector('[data-testid=field-name] [data-slot="field-error"]', { timeout: 5000 }).catch(() => {});
    await page.waitForTimeout(300);

    await reporter.check('directives work under the published bootstrap', async () => {
        const f = await page.$eval('[data-testid=field-name]', (el) => ({
            invalid: el.getAttribute('data-invalid'),
            ariaInvalid: el.querySelector('input')?.getAttribute('aria-invalid') ?? null,
        }));

        return expect.equal(f.invalid, 'true', 'data-invalid under the published bootstrap') ||
            expect.equal(f.ariaInvalid, 'true', 'aria-invalid under the published bootstrap');
    });

    // A teleported, anchored popover needs the Alpine plugins on the same instance that walked the
    // tree. Unregistered, it still becomes visible — it just lands in the corner with no data.
    await page.click('[data-testid=menu]');
    await page.waitForSelector('[data-slot="dropdown-menu-content"]', { state: 'visible', timeout: 5000 }).catch(() => {});
    await page.waitForTimeout(300);

    await reporter.check('anchored popovers work under the published bootstrap', async () => {
        const box = await page.evaluate(() => {
            const trigger = document.querySelector('[data-testid=menu]');
            const panel = [...document.querySelectorAll('[data-slot="dropdown-menu-content"]')].find((e) => getComputedStyle(e).display !== 'none');
            if (!trigger || !panel) return null;
            const t = trigger.getBoundingClientRect();
            const p = panel.getBoundingClientRect();

            return { dx: Math.abs(p.x - t.x), px: Math.round(p.x) };
        });

        return expect.truthy(box, 'the menu never opened') ||
            (box.dx > 24 ? `menu opened at x=${box.px}, ${Math.round(box.dx)}px from its trigger — the anchor never ran` : undefined);
    });

    await reporter.check('no console errors on /greenfield', () => expect.empty(page.blatErrors, 'console errors'));
    reporter.progress('/greenfield');

    // ------------------------------------------------- issues #22 / #23: the wire:model bridge
    //
    // Every check below is about the bound value being ONE value. Under `@entangle` there were
    // two — an Alpine copy and the Livewire property — kept level by effects, with the component
    // id frozen into the x-data string at render time. $blatModel keeps none: it reads and writes
    // the property, resolving the path and the component out of the DOM each time.
    page.blatErrors.length = 0;
    await visit(page, `${baseUrl}/wire-model`);

    const echo = (name) => page.$eval(`[data-testid=echo-${name}]`, (el) => el.textContent.trim());
    const prop = (name) => page.evaluate((n) => window.Livewire.all()[0].$wire.$get(n), name);
    const bump = async (testid, label = 'Increase', times = 1) => {
        for (let i = 0; i < times; i++) {
            await page.click(`[data-testid=${testid}] button[aria-label=${label}]`);
            await page.waitForTimeout(120);
        }
    };
    const flush = async (n) => {
        await page.click('[data-testid=tick]');
        await page.waitForFunction((t) => document.querySelector('[data-testid=ticks]')?.textContent === String(t), n);
        await page.waitForTimeout(200);
    };

    // Issue #72: controls sharing an array property. Reloads at the end, so the flush() counts
    // of the checks below still start from zero.
    const states = (testid) => page.$$eval(`[data-testid=${testid}] [aria-checked]`, (els) => els.map((e) => e.getAttribute('aria-checked')).join(','));
    const press = async (testid, n) => {
        await page.locator(`[data-testid=${testid}] [aria-checked]`).nth(n).click();
        await page.waitForTimeout(120);
    };

    await reporter.check('checkboxes on an empty array, or on null, start unticked', async () =>
        expect.equal(await states('terms'), 'false,false,false', 'aria-checked on an empty array') ||
        expect.equal(await states('maybe'), 'false', 'aria-checked on a null property'));

    await press('terms', 0);
    await press('terms', 1);
    await flush(1);
    await reporter.check('ticking adds the value to a bound array', async () =>
        expect.equal(await echo('terms'), '["1","2"]', 'the server property after ticking two') ||
        expect.equal(await states('terms'), 'true,true,false', 'aria-checked after the round trip'));

    await press('terms', 0);
    await flush(2);
    await reporter.check('unticking removes only its own value', async () =>
        expect.equal(await echo('terms'), '["2"]', 'the server property after unticking the first') ||
        expect.equal(await states('terms'), 'false,true,false', 'aria-checked after unticking'));

    await press('alerts', 0);
    await page.waitForTimeout(700);
    await reporter.check('a live switch adds its value to a bound array', async () =>
        expect.equal(await echo('alerts'), '["mail"]', 'the server property after one switch') ||
        expect.equal(await states('alerts'), 'true,false', 'aria-checked on the switches'));

    await page.click('[data-testid=seed]');
    await page.waitForTimeout(700);
    await reporter.check('checkboxes and switches follow an array the server assigns', async () =>
        expect.equal(await states('terms'), 'false,true,true', 'checkboxes after the server assigned [2, 3]') ||
        expect.equal(await states('alerts'), 'false,true', 'switches after the server assigned [sms]'));

    await press('terms', 1);
    await flush(3);
    await reporter.check('unticking removes an integer the server put there', async () =>
        expect.equal(await echo('terms'), '[3]', 'the server property after unticking 2'));

    await visit(page, `${baseUrl}/wire-model`);

    // Stepping arithmetic: raw += step drifts, and the drift is written into the property.
    await page.fill('[data-testid=amount] input', '1.1');
    await page.$eval('[data-testid=amount] input', (el) => el.blur());
    await page.waitForTimeout(200);
    await bump('amount', 'Increase', 8);

    await reporter.check('a run of +step lands on the step, not near it', async () =>
        expect.equal(await page.$eval('[data-testid=amount] input', (el) => el.value), '1.9', '1.1 stepped by 0.1 eight times'));

    await flush(1);
    await reporter.check('a deferred value rides along with the next request', async () =>
        expect.equal(await prop('amount'), 1.9, 'the server property after one round trip') ||
        expect.equal(await echo('amount'), '1.9', 'the server-rendered echo'));

    // .live must commit on its own — no other action to ride along with.
    await bump('live');
    await page.waitForTimeout(700);
    await reporter.check('wire:model.live commits without another request', async () =>
        expect.equal(await echo('live'), '1.0', 'the server-rendered echo after one click'));

    // The other direction: the server assigns, and every component follows without a re-seed.
    await page.click('[data-testid=seed]');
    await page.waitForTimeout(700);
    await reporter.check('components follow a value the server assigns', async () => {
        const shown = await page.evaluate(() => ({
            amount: document.querySelector('[data-testid=amount] input')?.value,
            agreed: document.querySelector('[data-testid=agreed] [role=checkbox]')?.getAttribute('aria-checked'),
            tags: [...document.querySelectorAll('[data-testid=tags] [data-slot="tags-input-item"]')].map((e) => e.textContent.trim()).join(','),
            plan: document.querySelector('[data-testid=plan] [data-slot="select-trigger"]')?.textContent.trim(),
        }));

        return expect.equal(shown.amount, '12.5', 'number-input after the server assigned 12.5') ||
            expect.equal(shown.agreed, 'true', 'checkbox after the server assigned true') ||
            expect.truthy(shown.tags.includes('alpha') && shown.tags.includes('beta'), `tags-input shows "${shown.tags}"`) ||
            expect.truthy(shown.plan?.includes('Pro'), `select shows "${shown.plan}"`);
    });

    // …and it is still bound afterwards: a morph must not leave the binding pointing at nothing.
    await flush(2);
    await bump('amount');
    await flush(3);
    await reporter.check('the binding survives the re-renders in between', async () =>
        expect.equal(await prop('amount'), 12.6, 'the property after stepping a server-assigned value'));

    // ------------------------------------------------------------------ issue #24: range modes
    //
    // `mode="range"` bound nothing at all: it rendered its from/to form fields and stopped, so
    // the one mode a Livewire date filter actually wants had no way to reach a property. A range
    // is one value in two halves, so it binds as one value — and reports the half-picked state
    // rather than hiding it, or the property and what the user sees would disagree.
    await page.click('[data-testid=stay] button');
    await page.waitForSelector('[role=gridcell] button', { state: 'visible', timeout: 5000 });
    await page.click('[role=gridcell] button:has-text("4"):visible');
    await page.waitForTimeout(200);

    await reporter.check('a half-picked range reports what was picked', async () =>
        expect.equal(JSON.stringify(await prop('stay')), '{"from":"2026-03-04","to":null}', 'the property after one end'));

    await page.click('[role=gridcell] button:has-text("9"):visible');
    await page.waitForTimeout(300);
    await flush(4);
    await reporter.check('a completed range rides along with the next request', async () =>
        expect.equal(await echo('stay'), '{"from":"2026-03-04","to":"2026-03-09"}', 'the server-rendered echo'));

    // The popover is teleported and wire:ignore'd, so a value the server assigns reaches it only
    // if the picker pushes it back in. Without that the calendar keeps highlighting what it opened
    // with, and the trigger and the calendar disagree.
    await page.click('[data-testid=seed]');
    await page.waitForTimeout(700);
    await page.click('[data-testid=stay] button');
    await page.waitForTimeout(400);
    await reporter.check('the calendar repaints to a server-assigned range', async () => {
        const marked = await page.$$eval('[data-range-start], [data-range-end]', (els) =>
            els.filter((e) => e.offsetParent !== null).map((e) => e.textContent.trim()));

        // 12–16, which the clicks above never touched: a calendar still showing 4–9 would
        // otherwise pass this on what the user picked rather than on what the server assigned.
        return expect.truthy(marked.includes('12') && marked.includes('16'), `calendar shows [${marked.join(', ')}]`);
    });
    await page.keyboard.press('Escape');
    await page.waitForTimeout(200);

    await reporter.check('a range slider binds both handles', async () => {
        await page.focus('[data-testid=price] [role=slider][aria-label$="minimum"]');
        await page.keyboard.press('ArrowRight');
        await page.waitForTimeout(150);
        await flush(5);

        return expect.equal(JSON.stringify(await prop('price')), '[41,60]', 'the property after one step of the low handle');
    });

    // ------------------------------------------------ the editor's content is the editor's own
    //
    // A contenteditable's value is its children, and its children are server-rendered — so every
    // re-render used to patch them back to whatever the page loaded with, deleting what had been
    // written since without a word. The morph is kept out of that subtree now, which means the
    // value the server assigns can no longer arrive through the morph either: it comes through an
    // effect reading the bound property instead. Both directions have to hold, or the fix has
    // just traded a component that loses your writing for one that ignores the server.
    const story = () => page.$eval('[data-testid=story] [contenteditable]', (el) => el.innerHTML);

    // Typed over whatever the checks above left in it, so this does not depend on their order.
    await page.click('[data-testid=story] [contenteditable]');
    await page.keyboard.press('Control+A');
    await page.keyboard.type('typed by the user');
    const written = await story();

    await flush(6);

    await reporter.check('a re-render does not take back what was typed into the editor', async () =>
        expect.truthy(written.includes('typed by the user'), `the editor held "${written}" before the round trip`) ||
        expect.equal(await story(), written, 'the editor after a round trip') ||
        expect.equal(await prop('story'), written, 'the property it rode along with'));

    await page.click('[data-testid=seed]');
    await page.waitForTimeout(700);

    await reporter.check('a value the server assigns still repaints the editor', async () =>
        expect.equal(await story(), '<p>from the server</p>', 'the editor after the server assigned'));

    // ------------------------------------------------------------ issue #27: the upload's own id
    //
    // Livewire drives the upload FROM the <input type=file>, and dispatches
    // livewire-upload-finish on the node it captured when the upload started. That node has to
    // still be in the document when it lands, or the event never bubbles to the listeners on the
    // component root and the row never leaves 'uploading'. It was not: the input carried a
    // generated id, re-rolled on every render, and Livewire's morph keys on `el.id` when there
    // is no wire:key — so the commit Livewire makes as part of its OWN upload protocol saw a
    // different key and swapped the input out from under the upload in flight.
    //
    // The property below resolving is what makes this worth asserting: the upload itself always
    // worked. Only the browser was left saying otherwise, permanently.
    // Issue #78 as well: the bar is there while the upload runs, and gone once it is done.
    await page.evaluate(() => {
        const root = document.querySelector('[data-testid=upload]');
        window.__sawBar = false;
        new MutationObserver(() => { window.__sawBar ||= !! root.querySelector('[role=progressbar]'); }).observe(root, { childList: true, subtree: true });
    });
    await reporter.check('an upload with no id of its own reaches ready', async () => {
        await page.setInputFiles('[data-testid=upload] input[type=file]', {
            name: 'note.txt',
            mimeType: 'text/plain',
            buffer: Buffer.from('blatui'),
        });

        try {
            await page.waitForSelector('[data-testid=upload] [data-slot="file-upload-item"][data-status=ready]', { timeout: 8000 });
        } catch {
            const status = await page
                .$eval('[data-testid=upload] [data-slot="file-upload-item"]', (el) => el.dataset.status)
                .catch(() => 'no row');

            return `the row is "${status}" — stored server-side as ${JSON.stringify(await prop('upload'))}`;
        }

        return expect.truthy(await prop('upload'), 'the temporary upload on the server');
    });
    await reporter.check('the progress bar shows during the upload and goes once it is done', async () => {
        await page.waitForTimeout(200);

        return expect.truthy(await page.evaluate(() => window.__sawBar), 'no bar was drawn while the file was uploading') ||
            expect.equal(await page.locator('[data-testid=upload] [role=progressbar]').count(), 0, 'bars left after the upload');
    });

    // The other half of the same fix: an id the consumer passes is theirs, and stays on the input.
    await reporter.check('an id the consumer passes is still rendered', async () =>
        expect.equal(await page.$eval('[data-testid=upload-keyed] input[type=file]', (el) => el.id), 'chosen-upload', 'the id prop on the input'));

    // ------------------------------------------- issue #29: the row a reset was supposed to take
    //
    // Surviving the morph (#27) is what made this reachable: the component is patched now, so its
    // list is never rebuilt, and nothing was listening for the server letting the file go. A modal
    // reused to create a second record came up still showing the first one's thumbnail — with the
    // property back to null underneath it. The row now follows the property it claims to show.
    await reporter.check('a reset on the server takes the finished upload off the list', async () => {
        await page.click('[data-testid=clear-upload]');
        await page.waitForFunction(
            () => document.querySelector('[data-testid=echo-upload]')?.textContent.trim() === 'null',
            null,
            { timeout: 5000 },
        );
        await page.waitForTimeout(400);

        const rows = await page.$$eval('[data-testid=upload] [data-slot="file-upload-item"]', (els) => els.length);

        return expect.equal(rows, 0, 'rows left after the property went back to null');
    });

    // The other half of #29: a file the record already holds is a row like any other, and the one
    // thing the component cannot do to it is delete it — so removing it says so instead.
    await reporter.check('a file the server preloaded renders as a row', async () =>
        expect.equal(
            await page.$eval('[data-testid=upload-existing] [data-slot="file-upload-item"][data-existing]', (el) =>
                el.querySelector('img')?.getAttribute('alt')),
            'saved-logo.svg',
            'the preloaded row',
        ));

    await reporter.check('removing a preloaded file announces it rather than withdrawing it', async () => {
        await page.click('[data-testid=upload-existing] [data-slot="file-upload-item"] button[aria-label^="Remove"]');
        await page.waitForTimeout(250);

        return expect.equal(
            await page.$eval('[data-testid=echo-removed]', (el) => el.textContent.trim()),
            'saved-logo.svg',
            'the file-remove detail the consumer heard',
        );
    });

    await reporter.check('no console errors on /wire-model', () => expect.empty(page.blatErrors, 'console errors'));
    reporter.progress('/wire-model');

    // --------------------------------------------------------- issue #31: number-input on a Form
    //
    // Selecting a price and typing over it passes through an empty field. That was sent as null the
    // moment it happened; Livewire leaves a non-nullable typed property uninitialized on null, and
    // the next render read it and threw. An empty field is a draft now, and only blur settles it.
    page.blatErrors.length = 0;
    await visit(page, `${baseUrl}/number-form`);

    const numberValue = (testid) => page.$eval(`[data-testid=${testid}] input`, (el) => el.value);
    const numberEcho = (testid) => page.$eval(`[data-testid=${testid}]`, (el) => el.textContent.trim());
    const failed = [];
    page.on('response', (r) => r.status() >= 500 && failed.push(`${r.status()} ${r.url()}`));

    await page.click('[data-testid=sale] input');
    await page.keyboard.press('ControlOrMeta+A');
    await page.keyboard.type('25.50');
    await page.waitForTimeout(500);
    await page.keyboard.press('ControlOrMeta+A');
    await page.keyboard.press('Backspace');
    await page.waitForTimeout(500);

    await reporter.check('an emptied live field sends nothing while it has focus', async () =>
        expect.empty(failed, 'failed requests') ||
        expect.equal(await numberEcho('echo-sale'), '25.5', 'the non-nullable property while the field is empty') ||
        expect.equal(await numberValue('sale'), '', 'the field, which the user emptied, while it still has focus'));

    await page.keyboard.press('Tab');
    await page.waitForTimeout(500);
    await reporter.check('a never-empty field goes back on blur, at its decimals', async () =>
        expect.equal(await numberValue('sale'), '25.50', 'the field after blur') ||
        expect.equal(await numberEcho('echo-sale'), '25.5', 'the property after blur'));

    // The deferred cost has to be visible to the browser before any request carries it.
    await page.click('[data-testid=cost] input');
    await page.keyboard.press('ControlOrMeta+A');
    await page.keyboard.type('1,9');
    await page.waitForTimeout(300);
    await reporter.check('a value derived from $wire follows a deferred field with no request', async () =>
        expect.equal(await numberEcho('profit'), '23.60', 'profit = 25.50 − 1.9'));
    await page.keyboard.press('Tab');

    // The nullable half: emptying it is a real null, and `required` is what rejects it.
    await page.click('[data-testid=list] input');
    await page.keyboard.press('ControlOrMeta+A');
    await page.keyboard.press('Backspace');
    await page.keyboard.press('Tab');
    await page.click('[data-testid=save]');
    await page.waitForSelector('[data-testid=list] [data-slot="field-error"]');
    await reporter.check('an emptied nullable field reaches the server as null', async () =>
        expect.equal(await numberEcho('echo-list'), 'NULL', 'the nullable property') ||
        expect.equal(await numberEcho('saved'), 'no', 'save() after a failed required rule'));

    await page.click('[data-testid=tick]');
    await page.waitForFunction(() => document.querySelector('[data-testid=ticks]')?.textContent === '1');
    await page.waitForTimeout(200);
    await reporter.check('the formatting survives a re-render', async () =>
        expect.equal(await numberValue('cost'), '1.90', 'cost') ||
        expect.equal(await numberValue('sale'), '25.50', 'sale price'));

    await reporter.check('no console errors on /number-form', () => expect.empty(page.blatErrors, 'console errors'));
    reporter.progress('/number-form');

    // ------------------------------------------------------ issue #32: server-tree-table
    //
    // The rows are the server's and are re-rendered by every request; the browser owns only
    // which branches are open, which row has focus, and where a dragged row lands. A move is
    // shown at once and sent as ONE call on drop — and the next render has the last word,
    // whether the server saved it or refused it.
    page.blatErrors.length = 0;
    await visit(page, `${baseUrl}/tree-table`);

    const TREE = '[data-testid=tree]';
    let posts = 0;
    page.on('request', (r) => r.method() === 'POST' && posts++);
    const treeEcho = (testid) => page.$eval(`[data-testid=${testid}]`, (el) => el.textContent.trim());
    const shownRows = async () => {
        await page.waitForTimeout(150);

        return page.$$eval(`${TREE} tbody tr[data-tree-key]`, (rows) =>
            rows.filter((r) => r.offsetParent).map((r) => `${r.dataset.treeKey}<${r.dataset.treeParent || '-'}>`).join(' '));
    };
    const settleTree = () => page.waitForTimeout(700);
    const dragOnto = async (key, target, fraction) => {
        const handle = await page.locator(`${TREE} tr[data-tree-key="${key}"] [data-slot=server-tree-table-handle]`).boundingBox();
        const box = await page.locator(`${TREE} tr[data-tree-key="${target}"]`).boundingBox();
        await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2);
        await page.mouse.down();
        await page.mouse.move(handle.x + 5, box.y + box.height * fraction, { steps: 10 });
        await page.mouse.up();
    };

    let sent = posts;
    await page.click(`${TREE} tr[data-tree-key="1"] [data-slot=server-tree-table-toggle]`);
    await reporter.check('opening a branch shows its children without a request', async () =>
        expect.equal(await shownRows(), '1<-> 2<1> 3<1> 4<1> 5<-> 8<->', 'visible rows') ||
        expect.equal(posts - sent, 0, 'requests'));

    await page.click('[data-testid=tick]');
    await page.waitForFunction(() => document.querySelector('[data-testid=ticks]')?.textContent === '1');
    await page.waitForTimeout(200);
    await reporter.check('an open branch survives a re-render, and expanded-model records it', async () =>
        expect.equal(await shownRows(), '1<-> 2<1> 3<1> 4<1> 5<-> 8<->', 'visible rows after a re-render') ||
        expect.equal(await treeEcho('echo-expanded'), '["1"]', 'the bound property'));

    // Keyboard: Space picks the row up, the arrows move it, Space drops it.
    await page.$$eval(`${TREE} tbody tr[data-tree-key]`, (rows) => rows.forEach((r) => (r.__probe = true)));
    sent = posts;
    await page.locator(`${TREE} tr[data-tree-key="4"]`).focus();
    for (const key of ['Space', 'ArrowUp', 'ArrowUp', 'Space']) await page.keyboard.press(key);
    await settleTree();
    await reporter.check('a keyboard move is one request, saved, and keeps the row and its focus', async () => {
        const kept = await page.$$eval(`${TREE} tbody tr[data-tree-key]`, (rows) => rows.every((r) => r.__probe));
        const focused = await page.evaluate(() => document.activeElement?.dataset?.treeKey ?? null);

        return expect.equal(posts - sent, 1, 'requests for one move') ||
            expect.equal(await treeEcho('stored'), '1<->0 5<->1 8<->2 4<1>0 2<1>1 3<1>2 6<5>0 7<5>1', 'what the server stored') ||
            expect.truthy(kept, 'the morph replaced rows instead of patching them') ||
            expect.equal(focused, '4', 'the focused row after the server answered');
    });

    // Pointer, with reparent: the middle of a row drops INTO it.
    await page.click(`${TREE} tr[data-tree-key="5"] [data-slot=server-tree-table-toggle]`);
    await page.waitForTimeout(150);
    sent = posts;
    await dragOnto(7, 1, 0.5);
    await settleTree();
    await reporter.check('dragging a row onto another moves it under that parent, in one request', async () =>
        expect.equal(posts - sent, 1, 'requests for one drag') ||
        expect.equal(await treeEcho('stored'), '1<->0 5<->1 8<->2 4<1>0 2<1>1 3<1>2 7<1>3 6<5>0', 'what the server stored') ||
        expect.equal(await shownRows(), '1<-> 4<1> 2<1> 3<1> 7<1> 5<-> 6<5> 8<->', 'visible rows'));

    // The server refuses: the next render puts the row back, with no rollback code in the browser.
    await dragOnto(2, 8, 0.5);
    await settleTree();
    await reporter.check('a move the server refuses is put back by the next render', async () =>
        expect.equal(await treeEcho('refused'), 'locked', 'the refusal') ||
        expect.equal(await shownRows(), '1<-> 4<1> 2<1> 3<1> 7<1> 5<-> 6<5> 8<->', 'visible rows after the refusal'));

    // Removing the focused row must not leave the table without a tab stop.
    await page.locator(`${TREE} tr[data-tree-key="3"]`).focus();
    await page.click(`${TREE} tr[data-tree-key="3"] button[aria-label=Delete]`);
    await settleTree();
    await reporter.check('deleting the focused row hands the tab stop to the first row', async () =>
        expect.equal((await page.$$eval(`${TREE} tr[tabindex="0"]`, (rows) => rows.map((r) => r.dataset.treeKey))).join(','), '1', 'rows with tabindex=0'));

    await page.fill(`${TREE} input[type=search]`, 'sneak');
    await page.waitForTimeout(1200);
    await reporter.check('a search result is shown even when its branch is closed', async () =>
        expect.equal(await shownRows(), '6<->', 'visible rows while searching'));

    await reporter.check('no console errors on /tree-table', () => expect.empty(page.blatErrors, 'console errors'));
    reporter.progress('/tree-table');

    // ------------------------------------- issue #30: a dialog reused for the next record
    //
    // <x-ui.dialog> teleports its content to <body> and shows it, so it never unmounts: the same
    // Alpine component serves every record. The seed arrives as a server-rendered attribute, and
    // an attribute is not a reactive dependency — the effect added for #29 subscribes to the
    // BOUND PROPERTY, which on an edit form is exactly what never moves. So the first open showed
    // nothing, and the second showed the first record's file, while data-blat-value on the root
    // carried the right URL the whole time.
    page.blatErrors.length = 0;
    await visit(page, `${baseUrl}/dialog-value`);

    const shownLogo = () => page.$eval(
        '[data-testid=logo] [data-slot="file-upload-item"][data-existing] img',
        (el) => el.getAttribute('alt'),
    ).catch(() => null);

    const openFor = async (record) => {
        await page.click(`[data-testid=edit-${record}]`);
        await page.waitForFunction(
            (r) => document.querySelector('[data-testid=echo-record]')?.textContent.trim() === r,
            record,
            { timeout: 5000 },
        );
        await page.waitForSelector('[data-testid=logo]', { state: 'visible', timeout: 5000 });
        await page.waitForTimeout(400);
    };

    // Step 1 of the report: the file is there on the FIRST open, with nothing else touched.
    await openFor('a');
    await reporter.check('a record\'s file is on screen the first time the dialog opens', async () =>
        expect.equal(await shownLogo(), 'logo-a.svg', 'the row after opening for A'));

    // Issue #76: the preview opens over the dialog, and Escape is its own. The dialog listens for
    // the key on window as well, so without care one press closed both and took the form along.
    const layers = () => page.evaluate(() => {
        const shown = (sel) => [...document.querySelectorAll(sel)].some((e) => e.offsetWidth > 0 && getComputedStyle(e).visibility !== 'hidden');
        const box = document.querySelector('[data-slot="file-upload-preview"]');
        const top = document.elementFromPoint(innerWidth / 2, 20);

        return { preview: shown('[data-slot="file-upload-preview"]'), dialog: shown('[data-slot="dialog-content"]'), onTop: !! box?.contains(top), focus: !! box?.contains(document.activeElement), hidden: box?.getAttribute('aria-hidden') ?? null };
    });
    await page.click('[data-testid=logo] [data-slot="file-upload-view"]');
    await page.waitForTimeout(500);
    const overDialog = await layers();
    await page.keyboard.press('Escape');
    await page.waitForTimeout(500);
    const afterEscape = await layers();
    await reporter.check('a preview opened inside a dialog is on top of it and takes the focus', async () =>
        expect.equal(JSON.stringify(overDialog), '{"preview":true,"dialog":true,"onTop":true,"focus":true,"hidden":null}', 'the layers after clicking the thumbnail'));
    await reporter.check('Escape closes the preview and leaves the dialog open', async () =>
        expect.equal(afterEscape.preview, false, 'the preview after Escape') ||
        expect.equal(afterEscape.dialog, true, 'the dialog after Escape') ||
        expect.truthy(await page.evaluate(() => document.activeElement?.dataset.slot === 'file-upload-view'), 'the focus did not go back to the thumbnail'));

    // Step 3: the dialog is closed and reopened for a different record. The bound property is
    // null on both sides of that, so only the seed says anything changed.
    await page.click('[data-testid=close]');
    await page.waitForTimeout(300);
    await openFor('b');

    await reporter.check('reopening for another record shows that record\'s file', async () =>
        expect.equal(await shownLogo(), 'logo-b.svg', 'the row after reopening for B'));

    await reporter.check('no console errors on /dialog-value', () => expect.empty(page.blatErrors, 'console errors'));
    reporter.progress('/dialog-value');

    // --------------------------------------------------- issue #27: ids a component made up itself
    //
    // The morph key an element is compared on is wire:id, then wire:key, then its plain id. Nine
    // components generated that id with Str::random, so every re-render produced a new key for the
    // same element and morphdom replaced the node rather than patching it. The two assertions below
    // are the two halves of what that cost: the node's identity, and the state only that node held.
    page.blatErrors.length = 0;
    await visit(page, `${baseUrl}/generated-ids`);

    const tick = async (n) => {
        // Fired from JS, not by clicking: a click would move focus by itself, and focus is one of
        // the things being measured.
        await page.evaluate(() => window.Livewire.all()[0].$wire.tick());
        await page.waitForFunction((t) => document.querySelector('[data-testid=ticks]')?.textContent === String(t), n);
        await page.waitForTimeout(300);
    };

    // Mark every element carrying an id with an expando, which only survives on the same node.
    await page.evaluate(() => {
        window.__marked = [];
        document.querySelectorAll('[data-testid] [id]').forEach((el, i) => {
            el.__probe = i;
            window.__marked.push({ i, id: el.id, owner: el.closest('[data-testid]').dataset.testid });
        });
    });
    await tick(1);

    await reporter.check('a re-render replaces no element that carries an id', async () => {
        const replaced = await page.evaluate(() => {
            const alive = new Set();
            document.querySelectorAll('*').forEach((el) => el.__probe !== undefined && alive.add(el.__probe));

            return window.__marked.filter((m) => !alive.has(m.i)).map((m) => `${m.owner} (#${m.id})`);
        });

        return expect.empty(replaced, 'elements swapped out by the morph');
    });

    // What the swap actually cost. A field the user is typing in is the whole point of the fix.
    await reporter.check('a field survives a re-render with its text and its focus', async () => {
        const typed = {};

        for (const [testid, selector, text] of [
            ['rich-text-editor', '[contenteditable]', 'half a sentence'],
            ['mention-input', 'textarea', 'hi there'],
            ['markdown-editor', 'textarea', '# draft'],
        ]) {
            await page.click(`[data-testid=${testid}] ${selector}`);
            await page.keyboard.type(text);
            await tick(Object.keys(typed).length + 2);

            typed[testid] = await page.evaluate(({ testid: id, selector: sel }) => {
                const el = document.querySelector(`[data-testid=${id}] ${sel}`);

                return {
                    text: (el.value ?? el.textContent).trim(),
                    focused: document.activeElement === el,
                };
            }, { testid, selector });
        }

        return expect.equal(typed['rich-text-editor'].text, 'half a sentence', 'rich-text-editor content') ||
            expect.equal(typed['mention-input'].text, 'hi there', 'mention-input value') ||
            expect.equal(typed['markdown-editor'].text, '# draft', 'markdown-editor value') ||
            expect.truthy(
                Object.values(typed).every((t) => t.focused),
                `focus was lost by: ${Object.entries(typed).filter(([, t]) => !t.focused).map(([k]) => k).join(', ')}`,
            );
    });

    // The wiring those ids used to carry still resolves — a name read off a dangling idref is
    // worse than the swap it replaced.
    await reporter.check('every idref still points at something', async () => {
        const dangling = await page.$$eval('[data-testid] [aria-labelledby], [data-testid] [aria-controls], [data-testid] [aria-describedby], [data-testid] label[for]', (els) =>
            els.flatMap((el) => ['aria-labelledby', 'aria-controls', 'aria-describedby', 'for']
                .flatMap((attr) => (el.getAttribute(attr) || '').split(/\s+/).filter(Boolean))
                .filter((id) => !document.getElementById(id))
                .map((id) => `${el.closest('[data-testid]').dataset.testid}: ${id}`)));

        return expect.empty(dangling, 'idrefs pointing at nothing');
    });

    await reporter.check('no console errors on /generated-ids', () => expect.empty(page.blatErrors, 'console errors'));
    reporter.progress('/generated-ids');

    // ------------------------- issues #45 #46 #47 #48: a checkout form inside <x-ui.dialog>
    //
    // The dialog traps focus, and every list here is teleported to <body>, outside that trap: it
    // took the keyboard back from the combobox search box and from the select's options (#45).
    // The select is wire:model.live with :value, so the round trip rewrites its x-data, which
    // emptied the labels its items had registered and put the placeholder back (#48).
    page.blatErrors.length = 0;
    await visit(page, `${baseUrl}/dialog-checkout`);
    await page.click('[data-testid=open]');
    await page.waitForSelector('[data-slot="dialog-content"]', { state: 'visible', timeout: 5000 });
    await page.waitForTimeout(400);

    const focused = () => page.evaluate(() => {
        const el = document.activeElement;

        return { slot: el?.dataset.slot ?? el?.tagName.toLowerCase(), value: el?.dataset.value ?? null, id: el?.id || null };
    });
    const echoed = (what) => page.$eval(`[data-testid=echo-${what}]`, (el) => el.textContent.trim());

    await reporter.check('a consumer x-init on a button combobox runs (#46)', async () =>
        expect.equal(await page.evaluate(() => window.__comboboxInit), 1, 'times the x-init ran'));

    // A ResizeObserver loop is reported as an error event on window, and Chromium sends it to
    // neither the console nor pageerror, so it is counted here. The first open used to resize the
    // list from inside autoUpdate's observer (the match-width min-width), which is that loop.
    await page.evaluate(() => {
        window.__roLoops = 0;
        window.addEventListener('error', (e) => /ResizeObserver loop/.test(e.message) && window.__roLoops++);
    });
    await page.focus('[data-testid=category] button[role=combobox]');
    await page.keyboard.press('Enter');
    await page.waitForSelector('[data-slot="combobox-content"]', { state: 'visible', timeout: 5000 });
    await page.waitForTimeout(150);
    await reporter.check('the first open of a combobox in a dialog sizes its list without a ResizeObserver loop', async () =>
        expect.equal(await page.evaluate(() => window.__roLoops), 0, 'ResizeObserver loop errors'));
    const inSearch = await page.evaluate(() => document.activeElement?.closest('[data-slot="combobox-content"]') !== null && document.activeElement?.tagName === 'INPUT');
    await page.keyboard.type('dri');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => document.querySelector('[data-testid=echo-category]')?.textContent.trim() === 'drinks', null, { timeout: 5000 }).catch(() => {});
    await reporter.check('inside a dialog, the combobox search box takes the focus and the keyboard picks (#45)', async () =>
        expect.truthy(inSearch, 'the search box did not have the focus once the list opened') ||
        expect.equal(await echoed('category'), 'drinks', 'the category on the server'));

    await page.focus('#branch');
    await page.keyboard.press('ArrowDown');
    await page.waitForSelector('[data-slot="select-content"]', { state: 'visible', timeout: 5000 });
    await page.waitForTimeout(150);
    const onOption = await focused();
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => document.querySelector('[data-testid=stock]'), null, { timeout: 5000 }).catch(() => {});
    await page.waitForTimeout(300);
    const afterPick = await focused();
    await reporter.check('inside a dialog, the select options take the focus and the keyboard picks (#45)', async () =>
        expect.equal(onOption.slot, 'select-item', 'what had the focus once the list opened') ||
        expect.equal(await echoed('branch'), '2', 'the branch on the server') ||
        expect.equal(afterPick.id, 'branch', 'what has the focus after the pick'));

    const branchShown = () => page.$eval('#branch [data-slot=select-value] > span', (el) => el.textContent.trim());
    await reporter.check('the select still names its value after the wire:model.live round trip (#48)', async () =>
        expect.equal(await branchShown(), 'South', 'the trigger text'));

    await page.click('#branch');
    await page.waitForSelector('[data-slot="select-content"]', { state: 'visible', timeout: 5000 });
    await page.click('[data-slot="select-item"][data-value="3"]');
    await page.waitForFunction(() => document.querySelector('[data-testid=echo-branch]')?.textContent.trim() === '3', null, { timeout: 5000 }).catch(() => {});
    await page.waitForTimeout(300);
    await reporter.check('a second pick with the mouse is named too (#48)', async () =>
        expect.equal(await branchShown(), 'East', 'the trigger text'));

    await page.focus('[data-testid=more]');
    await page.keyboard.press('Enter');
    await page.waitForSelector('[data-slot="dropdown-menu-content"]', { state: 'visible', timeout: 5000 });
    await page.waitForTimeout(150);
    const inMenu = await focused();
    await page.keyboard.press('Escape');
    await page.waitForTimeout(200);
    await reporter.check('inside a dialog, a dropdown menu takes the focus, and Escape closes only the menu (#45)', async () =>
        expect.equal(inMenu.slot, 'dropdown-menu-item', 'what had the focus once the menu opened') ||
        expect.truthy(await page.isVisible('[data-slot="dialog-content"]'), 'Escape closed the dialog as well') ||
        expect.truthy(await page.evaluate(() => document.activeElement?.dataset.testid === 'more'), 'Escape did not return the focus to the menu button'));

    await reporter.check('an open list is not hidden from assistive tech by the dialog (#45)', async () => {
        await page.click('#branch');
        await page.waitForSelector('[data-slot="select-content"]', { state: 'visible', timeout: 5000 });
        await page.waitForTimeout(150);
        const hidden = await page.$eval('[data-slot="select-content"]', (el) => el.closest('[aria-hidden="true"]') !== null);
        await page.keyboard.press('Escape');

        return expect.truthy(!hidden, 'the open listbox sits under aria-hidden="true"');
    });

    await reporter.check('a <label for> names the number-input, not a fallback aria-label (#47)', async () =>
        expect.equal(await page.$eval('#amount', (el) => el.getAttribute('aria-label')), null, 'aria-label on the input'));

    await reporter.check('no console errors on /dialog-checkout', () => expect.empty(page.blatErrors, 'console errors'));
    reporter.progress('/dialog-checkout');

    // ------------------------------------- a range picker bound live with :value (#52, #53)
    // The value used to be written into the x-data expression, so the first day of a range
    // changed it and Alpine re-applied it to the live component: `open` went back to false and
    // the popover closed before the second day. Every component with a value did the same.
    page.blatErrors.length = 0;
    await visit(page, `${baseUrl}/date-range`);
    const xData = () => page.$$eval('[x-data*="blatModel"]', (els) => els.map((el) => el.getAttribute('x-data')));
    const rangeOpen = () => page.locator('[role=dialog][aria-label="Choose a date range"]').first().isVisible();
    const day = (n) => page.locator('[role=dialog]:visible [data-slot=calendar] button[data-day]:not([data-outside])').nth(n);
    const echoedRange = async () => `${await page.textContent('[data-testid=echo-from]')} → ${await page.textContent('[data-testid=echo-to]')}`;
    const xDataBefore = await xData();

    await page.click('[data-testid=range] button[x-ref=trigger]');
    await page.waitForTimeout(300);
    const [first, second] = [await day(9).getAttribute('data-day'), await day(13).getAttribute('data-day')];
    await day(9).click();
    await page.waitForFunction((d) => document.querySelector('[data-testid=echo-from]')?.textContent === d, first, { timeout: 5000 }).catch(() => {});
    await page.waitForTimeout(250);
    await reporter.check('a live range picker with :value stays open after the first day', async () =>
        expect.equal(await echoedRange(), `${first} → null`, 'the property after the first day') ||
        expect.truthy(await rangeOpen(), 'the popover closed after the first day'));

    if (! (await rangeOpen())) { // the bug: reopen, so the rest of the section still runs
        await page.click('[data-testid=range] button[x-ref=trigger]');
        await page.waitForTimeout(300);
    }
    await day(13).click();
    await page.waitForFunction((d) => document.querySelector('[data-testid=echo-to]')?.textContent === d, second, { timeout: 5000 }).catch(() => {});
    await page.waitForTimeout(250);
    await reporter.check('the second day completes the range and closes the popover', async () =>
        expect.equal(await echoedRange(), `${first} → ${second}`, 'the property after the second day') ||
        expect.equal(await rangeOpen(), false, 'popover open after the second day') ||
        expect.truthy(page.url().includes(`dateRange[to]=${second}`) || decodeURIComponent(page.url()).includes(`dateRange[to]=${second}`), `the query string: ${page.url()}`));

    await reporter.check('no bound component changes its x-data across round trips', async () => {
        const after = await xData();
        const changed = after.map((x, i) => (x === xDataBefore[i] ? null : i)).filter((i) => i !== null);

        return expect.truthy(after.length === 5, `bound components found: ${after.length}`) ||
            expect.equal(changed.length, 0, 'bound components whose x-data expression changed');
    });

    // #53: today as the end of the range is drawn as an end, not as an unpicked today.
    await page.click('[data-testid=ends-today]');
    await page.waitForTimeout(600);
    await page.click('[data-testid=range] button[x-ref=trigger]');
    await page.waitForTimeout(300);
    await reporter.check('today at the end of a range is drawn like the start, not as today', async () => {
        const looks = await page.evaluate(() => {
            const cal = document.querySelector('[role=dialog][aria-label="Choose a date range"]');
            const today = cal.querySelector('button[data-today]');
            const start = cal.querySelector('button[data-range-start]');

            return { end: today?.hasAttribute('data-range-end'), same: !! today && !! start && getComputedStyle(today).backgroundColor === getComputedStyle(start).backgroundColor };
        });

        return expect.equal(JSON.stringify(looks), '{"end":true,"same":true}', 'today as range end');
    });
    await page.keyboard.press('Escape');

    // #52: locale="es" reaches the calendar inside the picker.
    await page.click('[data-testid=spanish] button[x-ref=trigger]');
    await page.waitForTimeout(300);
    await reporter.check('a date-picker locale reaches its calendar', async () => {
        const caption = await page.$$eval('[role=dialog]', (ds) => ds.filter((d) => getComputedStyle(d).display !== 'none').map((d) => d.querySelector('[data-slot=calendar]')?.innerText ?? '').join(' '));

        return expect.truthy(/octubre de 2026/.test(caption), `the calendar caption: ${caption.slice(0, 80)}`);
    });
    await page.keyboard.press('Escape');

    // A range in the query string, bound without :value: the trigger always showed it, the
    // calendar did not, because only :value was ever rendered into it. And seeding it from the
    // property must not send anything by itself.
    await visit(page, `${baseUrl}/date-range?dateRange[from]=2026-10-06&dateRange[to]=2026-10-09`);
    await page.waitForTimeout(500);
    await page.click('[data-testid=range-plain] button[x-ref=trigger]');
    await page.waitForTimeout(300);
    await reporter.check('a bound picker without :value opens on the range the property holds', async () => {
        const shown = await page.evaluate(() => {
            const d = [...document.querySelectorAll('[role=dialog][aria-label="Choose a date range"]')].find((x) => getComputedStyle(x).display !== 'none');

            return `${d?.querySelector('[data-range-start]')?.dataset.day} → ${d?.querySelector('[data-range-end]')?.dataset.day}`;
        });

        return expect.equal(shown, '2026-10-06 → 2026-10-09', 'the range the calendar highlights') ||
            expect.equal(await page.textContent('[data-testid=renders]'), '1', 'renders after loading and opening (a request went out)');
    });
    await page.keyboard.press('Escape');

    await reporter.check('no console errors on /date-range', () => expect.empty(page.blatErrors, 'console errors'));
    reporter.progress('/date-range');

    // ------------------------------------------------ a create/edit dialog that opens at once (#59)
    // The dialog is bound with wire:model, opened from the browser through $wire.open, reset on
    // dialog-closed and loaded with a direct $wire.edit() call. "At once" is checked as "with no
    // request" for create, and every frame is recorded for edit: the reporter's version showed
    // the previous record for ~500 ms, and only a frame-by-frame record can say that never happens.
    page.blatErrors.length = 0;
    await visit(page, `${baseUrl}/instant?actions=shared`);
    await page.waitForTimeout(300);
    let brandPosts = 0;
    const countPosts = (r) => r.method() === 'POST' && r.url().includes('/livewire') && brandPosts++;
    page.on('request', countPosts);
    const brandWire = (path) => page.evaluate((p) => window.Livewire.all().find((c) => c.name === 'instant-brand-dialog').$wire[p], path);
    // Every distinct state of the dialog over `ms`, as "visible title / name / skeleton|fields".
    const film = (ms) => page.evaluate((ms) => new Promise((done) => {
        const out = []; const t0 = performance.now();
        const tick = () => {
            const el = document.querySelector('[data-testid=brand-dialog]');
            const state = ! el?.checkVisibility() ? 'hidden' : [
                el.querySelector('[data-testid=title]').textContent.trim(),
                el.querySelector('[data-testid=name]').value || '(empty)',
                el.querySelector('[data-testid=skeleton]').checkVisibility() ? 'skeleton' : 'fields',
            ].join(' / ');
            if (out.at(-1) !== state) out.push(state);
            performance.now() - t0 < ms ? requestAnimationFrame(tick) : done(out);
        };
        tick();
    }), ms);
    await page.evaluate(() => {
        window._blatClosed = 0;
        document.querySelector('[data-slot=dialog]').addEventListener('dialog-closed', () => window._blatClosed++);
    });

    brandPosts = 0;
    let frames = film(500);
    await page.click('[data-testid=create]');
    await reporter.check('/instant: "new" opens clean without a request', async () =>
        expect.equal((await frames).join(' → '), 'hidden → New brand / (empty) / fields', 'dialog states') ||
        expect.equal(brandPosts, 0, 'requests'));

    await page.fill('[data-testid=name]', 'Typed, then cancelled');
    await page.keyboard.press('Escape');
    await page.waitForTimeout(700);
    await reporter.check('/instant: Escape closes it, writes open=false back and resets the form once it is off screen', async () =>
        expect.equal(await brandWire('open'), false, '$wire.open') ||
        expect.equal(await brandWire('name'), '', '$wire.name') ||
        expect.equal(await page.evaluate(() => window._blatClosed), 1, 'dialog-closed events'));

    brandPosts = 0;
    frames = film(1000);
    await page.click('[data-testid=edit-3]');
    await reporter.check('/instant: "edit" opens at once on a skeleton, then shows that record, never another one', async () =>
        expect.equal((await frames).join(' → '), 'hidden → Edit brand / (empty) / skeleton → Edit brand / Brand 03 / fields', 'dialog states') ||
        expect.equal(brandPosts, 1, 'requests (the edit call)'));
    await page.keyboard.press('Escape');
    await page.waitForTimeout(700);

    brandPosts = 0;
    frames = film(500);
    await page.click('[data-testid=create]');
    await reporter.check('/instant: "new" right after an edit opens clean, still without a request', async () =>
        expect.equal((await frames).join(' → '), 'hidden → New brand / (empty) / fields', 'dialog states') ||
        expect.equal(brandPosts, 0, 'requests'));

    await page.fill('[data-testid=name]', 'Brand new');
    frames = film(1400);
    await page.click('[data-testid=submit]');
    await reporter.check('/instant: saving closes it from the server, and the fields do not empty while it fades out', async () =>
        expect.equal((await frames).join(' → '), 'New brand / Brand new / fields → hidden', 'dialog states') ||
        expect.equal(await brandWire('name'), '', '$wire.name after closing'));

    await page.evaluate(() => window.Livewire.all().find((c) => c.name === 'instant-brand-dialog').$wire.$set('open', true));
    await page.waitForTimeout(600);
    await reporter.check('/instant: the server opens it through the bound property', async () =>
        expect.equal(await page.evaluate(() => document.querySelector('[data-testid=brand-dialog]').checkVisibility()), true, 'dialog visible'));
    await page.keyboard.press('Escape');
    await page.waitForTimeout(600);
    page.off('request', countPosts);

    await reporter.check('no console errors on /instant', () => expect.empty(page.blatErrors, 'console errors'));
    reporter.progress('/instant');

    // ------------------------------------------------ remote comboboxes over big lists (#61)
    // Searches and pages are #[Renderless] calls that return data; a pick changes the page in the
    // browser and travels with save(). So the request count is the contract: one per search or
    // page, none per pick, one for save.
    page.blatErrors.length = 0;
    await visit(page, `${baseUrl}/remote`);
    await page.waitForTimeout(300);
    let posPosts = 0;
    const countPos = (r) => r.method() === 'POST' && r.url().includes('/livewire') && posPosts++;
    page.on('request', countPos);
    const listed = () => page.locator('[role=listbox]:visible [role=option]').count();
    const customer = page.locator('[data-testid=customer-field] input[role=combobox]');

    posPosts = 0;
    await customer.click();
    await page.waitForTimeout(800);
    const opened = [await listed(), posPosts];
    await page.locator('[role=listbox]:visible').evaluate((l) => { l.scrollTop = l.scrollHeight; });
    await page.waitForTimeout(800);
    await reporter.check('/remote: the customer list opens on a page and scrolls into the next', async () =>
        expect.equal(opened.join(' / '), '30 / 1', 'options / requests on open') ||
        expect.equal(`${await listed()} / ${posPosts}`, '60 / 2', 'after scrolling to the end'));

    posPosts = 0;
    await page.keyboard.type('luis garcia', { delay: 30 });
    await page.waitForTimeout(900);
    const firstMatch = await page.locator('[role=listbox]:visible [role=option]').first().innerText();
    await reporter.check('/remote: a search is one request, back at the top, matched by the server only', async () =>
        expect.equal(posPosts, 1, 'requests for one debounced search') ||
        expect.equal(await listed(), 30, 'options (a new search replaces, and does not page on)') ||
        // Words in any order and without accents: a browser-side filter would have hidden it.
        expect.equal(firstMatch, 'LUIS GARCÍA GARCÍA', 'first match'));

    posPosts = 0;
    await page.keyboard.press('Enter');
    await page.waitForTimeout(100);
    await reporter.check('/remote: a pick shows the card at once, without a request', async () =>
        expect.equal(await page.locator('[data-testid=customer-name]').innerText(), firstMatch, 'card') ||
        expect.equal(await page.locator('[data-testid=customer-field]').isVisible(), false, 'field hidden') ||
        expect.equal(posPosts, 0, 'requests'));

    await page.click('[data-testid=change-customer]');
    await page.click('[data-testid=walk-in]');
    await page.waitForTimeout(100);
    await reporter.check('/remote: the walk-in button picks without the list', async () =>
        expect.equal(await page.locator('[data-testid=customer-name]').innerText(), 'Clientes varios', 'card') ||
        expect.equal(await page.locator('[role=listbox]:visible').count(), 0, 'list open') ||
        expect.equal(posPosts, 0, 'requests'));

    await page.click('[data-testid=change-customer]');
    await page.click('[data-testid=new-customer]');
    await page.waitForTimeout(300);
    await page.fill('[data-testid=new-name]', 'Rosa Nueva');
    await page.fill('[data-testid=new-document]', '12345678');
    posPosts = 0;
    await page.click('[data-testid=new-save]');
    await page.waitForTimeout(600);
    await reporter.check('/remote: a customer created in the dialog lands on the card', async () =>
        expect.equal(await page.locator('[data-testid=customer-name]').innerText(), 'ROSA NUEVA', 'card') ||
        expect.equal(posPosts, 1, 'requests (the create call)'));

    // One line per product: a second scan adds to the line, and adds to what was typed into it.
    const product = page.locator('[data-testid=product-search] input[role=combobox]');
    const qty = (sku) => page.locator(`[data-line="${sku}"] input`).inputValue();
    const scan = async (code) => {
        await product.click();
        await page.keyboard.type(code);
        await page.keyboard.press('Enter');
        await page.waitForTimeout(700);
    };
    posPosts = 0;
    await scan('775000000123');
    await reporter.check('/remote: a scan typed faster than the search adds the line and empties the field', async () =>
        expect.equal(await page.locator('[data-line]').count(), 1, 'lines') ||
        expect.equal(await product.inputValue(), '', 'field') ||
        expect.equal(posPosts, 1, 'requests (the search; the pick is free)'));
    await scan('775000000123');
    const afterSecond = await qty('SKU-00123');
    await page.locator('[data-line="SKU-00123"] input').fill('5');
    await page.locator('[data-line="SKU-00123"] input').blur();
    await page.waitForTimeout(100);
    const typedBack = await page.evaluate(() => window.Livewire.all().find((c) => c.name === 'remote-pos').$wire.lines[0].quantity);
    await scan('775000000123');
    await reporter.check('/remote: the quantity field and $wire.lines follow each other', async () =>
        expect.equal(await page.locator('[data-line]').count(), 1, 'lines') ||
        expect.equal(afterSecond, '2', 'after a second scan') ||
        expect.equal(typedBack, 5, '$wire after typing 5') ||
        expect.equal(await qty('SKU-00123'), '6', 'after a third scan'));

    await scan('775000000007');
    await page.locator('[data-line="SKU-00123"] [data-testid=remove-line]').click();
    await page.waitForTimeout(100);
    await page.locator('[data-line="SKU-00007"] [data-slot=number-input] button').last().click();
    await page.waitForTimeout(100);
    await reporter.check('/remote: removing a line re-points the quantity fields below it', async () =>
        expect.equal(await page.locator('[data-line]').count(), 1, 'lines') ||
        expect.equal(await qty('SKU-00007'), '2', 'the stepper of the line that moved up') ||
        expect.equal(await page.evaluate(() => JSON.stringify(window.Livewire.all().find((c) => c.name === 'remote-pos').$wire.lines.map((l) => l.quantity))), '[2]', '$wire.lines'));

    posPosts = 0;
    await page.click('[data-testid=save]');
    await page.waitForTimeout(600);
    await reporter.check('/remote: save sends everything in one request', async () =>
        expect.equal(await page.locator('[data-testid=saved]').innerText(), 'customer 87019; SKU-00007 x2', 'what the server received') ||
        expect.equal(posPosts, 1, 'requests'));
    page.off('request', countPos);

    await reporter.check('no console errors on /remote', () => expect.empty(page.blatErrors, 'console errors'));
    reporter.progress('/remote');

    // ------------------------------------------------ a long sidebar across wire:navigate (#54)
    // Two layouts around the same Livewire sidebar: one keeps it in @persist, the other renders
    // it again on every visit. Both have to keep the list where it was scrolled, mark exactly
    // the current link (data-active + aria-current) and open the group around it; @persist used
    // to leave the previous link marked, and the plain one put the list back at the top.
    for (const [base, persisted] of [['/nav', true], ['/nav-plain', false]]) {
        page.blatErrors.length = 0;
        await visit(page, `${baseUrl}${base}/5`);
        await page.waitForTimeout(300);
        // Only the docked copy: the mobile drawer holds a second one, hidden.
        const sidebar = (fn, arg) => page.evaluate(([src, a]) => {
            const list = [...document.querySelectorAll('[data-slot=sidebar-content]')].find((el) => el.checkVisibility());
            return new Function('list', 'a', src)(list, a);
        }, [fn, arg]);
        const marked = () => sidebar(`return [...list.querySelectorAll('[data-active=true]')].map((el) => el.textContent.trim() + (el.getAttribute('aria-current') === 'page' ? '' : ' (no aria-current)')).join(', ')`);
        const groupOpen = (g) => sidebar(`return list.querySelector('[data-testid=group-' + a + '] [data-slot=collapsible-content]')?.checkVisibility() ?? 'missing'`, g);
        // Clicked where it is, by mouse: a locator click scrolls the link into view first, which
        // is the one thing these checks must not do to the list.
        const go = async (label) => {
            const box = await page.locator('[data-slot=sidebar-content]:visible a', { hasText: new RegExp(`^${label}$`) }).boundingBox();
            await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
            await page.waitForFunction((t) => document.querySelector('[data-testid=page]')?.textContent === t, label.replace('Sub', 'Page'), { timeout: 5000 }).catch(() => {});
            await page.waitForTimeout(300);
        };

        await reporter.check(`${base}: a full load marks the current sub link and opens its group`, async () =>
            expect.equal(await marked(), 'Sub 5', 'marked links') ||
            expect.equal(await groupOpen(2), true, 'group 2 open'));

        await sidebar(`list.scrollTop = 400; list._blatSame = true`);
        await page.waitForTimeout(100);
        // Whichever link sits mid-list at that scroll: it has to be clicked where it is.
        const target = await sidebar(`const r = list.getBoundingClientRect(); return [...list.querySelectorAll('a')].find((a) => a.getBoundingClientRect().top > r.top + r.height / 2)?.textContent.trim()`);
        await go(target);
        await reporter.check(`${base}: the list keeps its scroll position across a wire:navigate visit`, async () => {
            const top = await sidebar(`return list.scrollTop`);
            return expect.equal(Math.abs(top - 400) <= 1, true, `scrollTop ${top} near 400`);
        });
        await reporter.check(`${base}: after the visit only the new page is marked`, async () =>
            expect.equal(await marked(), target, 'marked links') ||
            expect.equal(await sidebar(`return !!list._blatSame`), persisted, 'same sidebar node (persisted)'));

        await page.evaluate((u) => window.Livewire.navigate(u), `${base}/8`);
        await page.waitForFunction(() => document.querySelector('[data-testid=page]')?.textContent === 'Page 8', null, { timeout: 5000 }).catch(() => {});
        await page.waitForTimeout(300);
        await reporter.check(`${base}: a visit into a closed group opens it`, async () =>
            expect.equal(await marked(), 'Sub 8', 'marked links') ||
            expect.equal(await groupOpen(3), true, 'group 3 open'));

        // A Livewire update renders the sidebar on /livewire/update: the server has no page to match.
        await page.locator('[data-testid=sidebar-refresh]:visible').click();
        await page.waitForFunction(() => [...document.querySelectorAll('[data-testid=sidebar-renders]')].some((el) => el.textContent === '2'), null, { timeout: 5000 }).catch(() => {});
        await page.waitForTimeout(300);
        await reporter.check(`${base}: re-rendering the sidebar keeps the current link and the open groups`, async () =>
            expect.equal(await marked(), 'Sub 8', 'marked links') ||
            expect.equal(await groupOpen(3), true, 'group 3 open') ||
            expect.equal(await groupOpen(2), persisted, 'group 2 (opened by the first visit) still open'));

        // #57: the trigger sits outside @persist, so after a visit it belongs to a provider the
        // persisted sidebar was never rendered in. Both have to keep driving one `open`.
        const rail = () => page.evaluate(() => {
            const el = document.querySelector('[data-slot=sidebar]');
            const trigger = document.querySelector('[data-testid=sidebar-trigger]');
            return `${el?.dataset.state} gap=${el?.firstElementChild.offsetWidth} expanded=${trigger?.getAttribute('aria-expanded')} cookie=${document.cookie.match(/sidebar_state=(\w+)/)?.[1]}`;
        });
        const toggle = async () => {
            await page.click('[data-testid=sidebar-trigger]');
            await page.waitForTimeout(400);
        };
        await toggle();
        await reporter.check(`${base}: after a visit the trigger still collapses the sidebar`, async () =>
            expect.equal(await rail(), 'collapsed gap=0 expanded=false cookie=false', 'sidebar'));
        await page.evaluate((u) => window.Livewire.navigate(u), `${base}/9`);
        await page.waitForFunction(() => document.querySelector('[data-testid=page]')?.textContent === 'Page 9', null, { timeout: 5000 }).catch(() => {});
        await page.waitForTimeout(300);
        await reporter.check(`${base}: a collapsed sidebar stays collapsed across a visit`, async () =>
            expect.equal(await rail(), 'collapsed gap=0 expanded=false cookie=false', 'sidebar'));
        await toggle();
        await reporter.check(`${base}: and the next page's trigger expands it again`, async () =>
            expect.equal(await rail(), 'expanded gap=256 expanded=true cookie=true', 'sidebar'));
        // Below the breakpoint the same trigger opens the drawer, which the persisted sidebar
        // teleported to <body> on the first page.
        const desktop = page.viewportSize();
        await page.setViewportSize({ width: 600, height: desktop.height });
        await page.waitForTimeout(200);
        await toggle();
        await reporter.check(`${base}: after a visit the trigger opens the mobile drawer`, async () =>
            expect.equal(await page.evaluate(() => document.querySelector('[role=dialog][aria-label=Sidebar]')?.checkVisibility() ?? 'missing'), true, 'drawer visible'));
        await page.keyboard.press('Escape');
        await page.setViewportSize(desktop);
        await page.waitForTimeout(300);

        await sidebar(`list.scrollTop = 300`);
        await page.waitForTimeout(100);
        await page.reload();
        await page.waitForTimeout(400);
        await reporter.check(`${base}: a reload restores the scroll position`, async () => {
            const top = await sidebar(`return list.scrollTop`);
            return expect.equal(Math.abs(top - 300) <= 1, true, `scrollTop ${top} near 300`);
        });

        await reporter.check(`no console errors on ${base}`, () => expect.empty(page.blatErrors, 'console errors'));
        reporter.progress(base);
    }

    // ------------------------------------------------ the theme on <html> across wire:navigate (#65)
    // Livewire copies the server's <html> attributes over the live ones and drops the rest, and
    // the server never sends the theme: every dimension the store applies has to come back, on
    // the very frame the new page is painted, and on a back-button visit too.
    page.blatErrors.length = 0;
    await visit(page, `${baseUrl}/nav-plain/1`);
    await page.waitForTimeout(300);
    const themeOnHtml = () => page.evaluate(() => window.__blatTheme());
    await page.evaluate(() => {
        window.__blatTheme = () => {
            const root = document.documentElement;
            const attrs = [...root.attributes].filter((a) => a.name.startsWith('data-')).map((a) => `${a.name}=${a.value}`).sort();
            return [root.classList.contains('dark') ? 'dark' : 'light', ...attrs].join(' ');
        };
        const theme = window.Alpine.store('theme');
        theme.setMode('dark');
        theme.setBase('zinc');
        theme.setPreset('blue');
        theme.setRadius('1');
        theme.setFont('mono');
        theme.setShadow('lg');
        theme.setSpacing('compact');
        theme.setTracking('wide');
        theme.setInputStyle('fill');
        theme.setFontHeading('serif');
    });
    const applied = await themeOnHtml();
    // Every frame of the visit, sampled where the browser is about to paint.
    const sampleFrames = () => page.evaluate(() => {
        window.__blatFrames = new Set();
        const tick = () => {
            window.__blatFrames.add(window.__blatTheme());
            window.__blatSampling = requestAnimationFrame(tick);
        };
        tick();
    });
    const sampled = () => page.evaluate(() => {
        cancelAnimationFrame(window.__blatSampling);
        return [...window.__blatFrames];
    });
    const toPage = async (n, how) => {
        await sampleFrames();
        await how();
        await page.waitForFunction((t) => document.querySelector('[data-testid=page]')?.textContent === t, `Page ${n}`, { timeout: 5000 }).catch(() => {});
        await page.waitForTimeout(300);
    };

    await reporter.check('theme: the store puts every dimension on <html>', async () =>
        expect.equal(applied, 'dark data-base=zinc data-font-heading=serif data-font=mono data-input-style=fill data-radius=1 data-shadow=lg data-spacing=compact data-theme=blue data-tracking=wide', '<html>'));
    await toPage(2, () => page.evaluate((u) => window.Livewire.navigate(u), `${baseUrl}/nav-plain/2`));
    await reporter.check('theme: a wire:navigate visit keeps it on <html>, on every painted frame', async () =>
        expect.equal(await themeOnHtml(), applied, '<html> after the visit') ||
        expect.equal((await sampled()).join(' | '), applied, 'frames painted during the visit'));
    await toPage(1, () => page.goBack());
    await reporter.check('theme: a back-button visit keeps it on <html>', async () =>
        expect.equal(await themeOnHtml(), applied, '<html> after going back') ||
        expect.equal((await sampled()).join(' | '), applied, 'frames painted during the visit'));
    await page.evaluate(() => window.Alpine.store('theme').reset());
    await reporter.check('no console errors on the theme visits', () => expect.empty(page.blatErrors, 'console errors'));
    reporter.progress('theme');

    await page.close();
}


// Standalone entry: this app has one suite, so the runner is the suite.
const browser = await launch();
const reporter = createReporter();
console.log(`BlatUI morph acceptance — ${baseUrl}\n`);
await run({ browser, reporter });
await browser.close();
process.exit(reporter.summary() ? 1 : 0);
