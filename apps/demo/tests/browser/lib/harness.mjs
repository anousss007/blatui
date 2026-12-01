// Shared browser-test plumbing: one Chromium, many pages, and a reporter.
//
// Why this layer exists at all: the bugs that reached users were invisible to every
// other layer. A leaked class that resolves to `display: none` (issue #16), an Alpine
// expression that throws on a nested scope, a popover that opens behind its own
// backdrop — the markup is fine, the render tests pass, and only a real browser
// disagrees. So the rule here is: assert on COMPUTED state after a real interaction,
// never on markup. Markup is what the PHPUnit render tests are for.
import { AsyncLocalStorage } from 'node:async_hooks';
import { mkdirSync } from 'node:fs';

export const SHOTS = new URL('../shots/', import.meta.url).pathname;

/** Console/page errors are a first-class failure: Alpine reports broken expressions there. */
const IGNORED_ERRORS = [/favicon/i];

/**
 * A run must not depend on anything outside this repository.
 *
 * The demo's own content embeds third-party media — 289 picsum placeholders, a handful of
 * Unsplash photos, webfonts on two template pages — which is fine for a docs site and fatal for a
 * test: whether those hosts answer, and how fast, differs between a laptop and a CI runner. It
 * cost a red build on `blocks/login-04` when Unsplash dropped a connection, which said nothing
 * about the component and everything about someone else's network.
 *
 * So nothing leaves the machine. Cross-origin requests are answered here, identically every time,
 * instead of being aborted — an aborted request logs `Failed to load resource` to the console, and
 * a console error is exactly what the pages sweep is watching for. The visual and layout suites
 * register their own stricter blocker afterwards (pinRendering), and Playwright runs the
 * last-registered route first, so their behaviour — and the visual baseline — is untouched.
 */
const PIXEL = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');

async function serveNothingExternal(page) {
    await page.route('**/*', (route) => {
        const url = route.request().url();
        if (url.startsWith(ownOrigin) || url.startsWith('data:') || url.startsWith('blob:')) {
            return route.continue();
        }

        const type = route.request().resourceType();
        if (type === 'image') return route.fulfill({ status: 200, contentType: 'image/png', body: PIXEL });

        return route.fulfill({
            status: 200,
            contentType: type === 'stylesheet' ? 'text/css' : type === 'script' ? 'text/javascript' : 'text/plain',
            body: '',
        });
    });
}

/**
 * Only our own assets count. A few docs examples embed third-party media (a sample mp3, an
 * avatar from github.com) and whether that host answers says nothing about the component —
 * making the suite fail on someone else's uptime would train everyone to ignore it.
 */
let ownOrigin = '';

export function setOrigin(baseUrl) {
    ownOrigin = new URL(baseUrl).origin;
}

const isOurs = (url) => !ownOrigin || url.startsWith(ownOrigin) || url.startsWith('/');

/**
 * The Playwright build the baseline was recorded with, pinned in package.json and installed by
 * the same value in CI. Chromium renders text a little differently between versions, and the
 * visual baseline is a hash of rendered pixels — so a mismatched local install reports dozens of
 * regressions that are really just a different browser. Say so instead of letting someone chase
 * a phantom.
 */
async function warnOnPlaywrightDrift() {
    const [pinned, installed] = await Promise.all([
        import('../../../package.json', { with: { type: 'json' } }).then((m) => m.default.blatui?.playwright).catch(() => null),
        import('playwright/package.json', { with: { type: 'json' } }).then((m) => m.default.version).catch(() => null),
    ]);

    if (pinned && installed && pinned !== installed) {
        console.warn(
            `\n  playwright ${installed} installed, ${pinned} pinned in package.json.\n` +
                `  The visual suite compares rendered pixels, so expect it to disagree with the baseline.\n` +
                `  Install the pinned build:  npm i --no-save playwright@${pinned} && npx playwright install chromium\n`,
        );
    }
}

export async function launch() {
    const { chromium } = await import('playwright').catch(() => {
        console.error('playwright is not installed. Run:\n  npm i -D playwright && npx playwright install chromium');
        process.exit(2);
    });
    await warnOnPlaywrightDrift();
    mkdirSync(SHOTS, { recursive: true });

    return chromium.launch();
}

/**
 * A page that records every console error and uncaught exception it sees.
 * `page.blatErrors` is the list; suites assert it stays empty.
 */
export async function newPage(browser, { width = 1280, height = 900 } = {}) {
    // Clipboard: a few components copy to it, and a headless denial would read as a
    // component throwing rather than as a permission the browser never granted.
    const page = await browser.newPage({
        viewport: { width, height },
        permissions: ['clipboard-read', 'clipboard-write'],
    });
    page.blatErrors = [];
    await serveNothingExternal(page);

    const record = (text) => {
        if (!IGNORED_ERRORS.some((re) => re.test(text))) page.blatErrors.push(text);
    };
    // Same rule as the requestfailed listener below, which has always had it: a third-party host
    // failing says nothing about the component. It reaches the console as well as the request
    // channel, and only one of the two was filtered — so a dropped connection to someone else's
    // CDN failed the run through the door nobody had closed. The message text carries no URL;
    // the location does, and for a resource failure it is the resource that failed.
    page.on('console', (m) => {
        if (m.type() !== 'error') return;
        const from = m.location()?.url || '';
        if (from && !isOurs(from)) return;
        record(m.text());
    });
    page.on('pageerror', (e) => record(`uncaught: ${e.message}`));
    page.on('requestfailed', (r) => {
        if (!isOurs(r.url())) return;
        const reason = r.failure()?.errorText || '';
        // A webfont the browser itself gave up on. Chromium fetches a face lazily, when text
        // first needs it, and cancels the download (ERR_ABORTED) when the run moves to the next
        // page; each self-hosted weight is also declared twice (woff2 and woff), and the face it
        // does not keep is dropped the same way. Neither is the server failing: a missing or
        // broken font still answers 404/500, which reaches the console and fails the run.
        // Chromium 159 (Playwright 1.65) made this race common on CI runners.
        if (reason === 'net::ERR_ABORTED' && r.resourceType() === 'font') return;
        record(`request failed: ${r.url()} (${reason})`);
    });

    return page;
}

/**
 * Load a page and wait for Alpine to have actually booted.
 *
 * A fixed sleep here is the difference between a suite people trust and one they mute: on a
 * docs page with fifty components, interacting 250ms after load sometimes lands before the
 * listeners exist, and the failure looks exactly like a broken component.
 */
export async function visit(page, url) {
    page.blatStep = 'loading the page';
    await page.goto(url, { waitUntil: 'networkidle' });
    page.blatStep = 'waiting for Alpine';
    await page
        .waitForFunction(() => window.Alpine && document.querySelectorAll('[x-cloak]').length === 0, null, { timeout: 5000 })
        .catch(() => {}); // a page with no Alpine at all is a legitimate case
    await page.waitForTimeout(100);
}

/**
 * The attempt of inLanes() an async call belongs to. A result is filed under it, so the results
 * of an attempt that is abandoned — the ones it recorded before it stuck and the ones it would
 * still record from a closed page — can be dropped without touching the other lanes' results.
 */
const attemptScope = new AsyncLocalStorage();

export function createReporter() {
    const results = [];
    let current = '';

    const record = (result) => {
        const attempt = attemptScope.getStore();
        if (attempt?.abandoned) return false;
        results.push({ ...result, suite: current, attempt });

        return true;
    };

    return {
        suite(name) {
            current = name;
        },
        pass(name) {
            record({ name, ok: true });
        },
        fail(name, detail) {
            if (record({ name, ok: false, detail })) {
                console.log(`  ✗ ${name}\n      ${String(detail).split('\n').join('\n      ')}`);
            }
        },
        /** Forget everything an abandoned inLanes() attempt recorded. */
        discard(attempt) {
            for (let i = results.length - 1; i >= 0; i--) {
                if (results[i].attempt === attempt) results.splice(i, 1);
            }
        },
        /** Run one check; a thrown error is a failure, never a crashed run. */
        async check(name, fn) {
            try {
                const detail = await fn();
                if (detail) {
                    this.fail(name, detail);

                    return false;
                }
                this.pass(name);

                return true;
            } catch (e) {
                this.fail(name, e.stack || e.message);

                return false;
            }
        },
        /** One line per page so an hour-long CI run is never silent. */
        progress(label) {
            const done = results.length;
            const bad = results.filter((r) => !r.ok).length;
            process.stdout.write(`  ${bad ? '✗' : '·'} ${label} (${done} checks${bad ? `, ${bad} failed` : ''})\n`);
        },

        summary() {
            const failed = results.filter((r) => !r.ok);
            const bySuite = new Map();
            for (const r of results) {
                const s = bySuite.get(r.suite) || { pass: 0, fail: 0 };
                r.ok ? s.pass++ : s.fail++;
                bySuite.set(r.suite, s);
            }

            console.log('\n─────────────────────────────────────────────');
            for (const [suite, s] of bySuite) {
                console.log(`${s.fail ? '✗' : '✓'} ${suite}: ${s.pass} passed${s.fail ? `, ${s.fail} FAILED` : ''}`);
            }
            console.log(`\n${results.length} checks, ${failed.length} failed`);

            if (failed.length) {
                console.log('\nFailures:');
                for (const f of failed) console.log(`  • [${f.suite}] ${f.name}`);
            }

            return failed.length;
        },
    };
}

/**
 * Walk a list of pages with N browser pages in parallel.
 *
 * The suites cover a few hundred URLs; serial runs are slow enough that nobody would put
 * them in CI, and a suite nobody runs protects nobody. Each lane owns its page, so error
 * logs never cross.
 */
/** How long one item may take before its lane gives up on it. Generous: the slowest suite
 *  spends ~15s on a component; a hang is minutes. */
const ITEM_TIMEOUT = 120_000;

export async function inLanes(browser, items, { lanes = 4, viewport, each, reporter = null, label = 'item', timeout = ITEM_TIMEOUT }) {
    const queue = [...items];

    // A watchdog per item. Nothing else here is bounded: page.evaluate() has no timeout, so one
    // component that never settles used to hold its lane — and the job — until CI's six-hour
    // limit, with nothing in the log to say which one. Now the stuck page is thrown away and the
    // lane carries on with a fresh one.
    //
    // A stuck item gets one more go on that fresh page before it counts as a failure. On CI's
    // shared runners a page now and then stalls for minutes in a step that takes a second
    // everywhere else — a different component each time, and the re-run passes. A page that
    // genuinely never settles stalls twice and still fails. Either way the log names the step it
    // was in (`page.blatStep`, set by the suites), so a stall can be traced instead of guessed.
    const lane = async () => {
        let page = await newPage(browser, viewport);
        for (let item = queue.shift(); item !== undefined; item = queue.shift()) {
            const name = `${label} ${item} @ ${viewport?.width ?? '?'}px: finished within ${timeout / 1000}s`;
            const stuckIn = [];

            while (stuckIn.length < 2) {
                let timer;
                const attempt = { abandoned: false };
                page.blatStep = null;
                const work = attemptScope.run(attempt, () => each(page, item));
                const outcome = await Promise.race([
                    work.then(() => 'done'),
                    new Promise((resolve) => { timer = setTimeout(() => resolve('timeout'), timeout); }),
                ]);
                clearTimeout(timer);
                if (outcome !== 'timeout') break;

                attempt.abandoned = true;
                reporter?.discard(attempt);
                stuckIn.push(page.blatStep ?? 'unknown step');
                work.catch(() => {}); // it rejects once its page is closed below
                await page.close().catch(() => {});
                page = await newPage(browser, viewport);
                if (stuckIn.length === 1) console.log(`  ↻ ${name.replace(/: finished.*/, '')}: stuck in "${stuckIn[0]}" for ${timeout / 1000}s, retrying on a fresh page`);
            }
            if (stuckIn.length < 2) continue;

            const detail = `still running after ${timeout / 1000}s, twice — something on this page never settles (stuck in "${stuckIn.join('", then "')}")`;
            if (reporter) reporter.fail(name, detail);
            else throw new Error(`${name}: ${detail}`);
        }
        await page.close();
    };

    await Promise.all(Array.from({ length: lanes }, lane));
}

/** Assertion helpers that return a failure string (or undefined) rather than throwing. */
export const expect = {
    empty(list, what) {
        if (list.length) return `${what}:\n- ${list.slice(0, 5).join('\n- ')}`;
    },
    equal(actual, wanted, what) {
        if (actual !== wanted) return `${what}: expected ${JSON.stringify(wanted)}, got ${JSON.stringify(actual)}`;
    },
    truthy(value, what) {
        if (!value) return what;
    },
};
