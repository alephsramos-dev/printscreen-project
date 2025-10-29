const express = require('express');
const archiver = require('archiver');
const puppeteer = require('puppeteer');
const devices = puppeteer.devices;
const path = require('path');
const app = express();
const PORT = process.env.PORT || 3000;
const MAX_DESKTOP_WIDTH = 1420; // cap desktop capture width

app.use(express.urlencoded({ extended: true }));
app.use(express.json());
app.use(express.static(path.join(__dirname, 'views')));

app.get('/', (req, res) => {
    res.sendFile(path.join(__dirname, 'views', 'index.html'));
});

// Helper to create screenshot buffer using Puppeteer
// If a `browser` instance is passed, it will reuse it; otherwise it launches a temporary browser.
async function takeScreenshot(url, options = {}, browser = null) {
    let ownBrowser = false;
    if (!browser) {
        browser = await puppeteer.launch({ headless: true, args: ['--no-sandbox', '--disable-setuid-sandbox'] });
        ownBrowser = true;
    }
    try {
        const page = await browser.newPage();

        if (options.mobile) {
            // Try to use a built-in device descriptor (fallback to manual viewport if not found)
            const device = devices['iPhone X'];
            if (device) {
                await page.emulate(device);
                // override deviceScaleFactor if requested
                if (options.deviceScaleFactor) {
                    const vp = Object.assign({}, device.viewport, { deviceScaleFactor: options.deviceScaleFactor });
                    await page.setViewport(vp);
                }
            } else {
                await page.setViewport({ width: 390, height: 844, deviceScaleFactor: options.deviceScaleFactor || 3, isMobile: true });
                await page.setUserAgent('Mozilla/5.0 (iPhone; CPU iPhone OS 15_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/15.0 Mobile/15E148 Safari/604.1');
            }
        } else {
            const w = Math.min(options.width || 1920, MAX_DESKTOP_WIDTH);
            await page.setViewport({ width: w, height: options.height || 1080, deviceScaleFactor: options.deviceScaleFactor || 5 });
        }

            await page.goto(url, { waitUntil: 'networkidle2', timeout: 30000 });
            // small initial delay to let fonts/dynamic content start
            await page.waitForTimeout(options.waitAfterLoad || 1000);

            // Do a couple of short scroll passes to trigger lazy-load and animations
            if (options.scrollToBottom) {
                await autoScroll(page);
                await page.waitForTimeout(400);
            } else {
                // small gentle scroll to help entrance animations load
                await page.evaluate(() => { window.scrollBy(0, 120); });
                await page.waitForTimeout(200);
                await page.evaluate(() => { window.scrollTo(0, 0); });
            }

            // Wait for the page to reach a stable state (images loaded, DOM stable)
            await waitForStablePage(page, { timeoutMs: options.waitForStableTimeout || 15000, quietMs: options.quietMs || 800 });

        // If requested, capture an "extended" area: viewport height + extra pixels (but not larger than the page)
        if (options.extended && !options.mobile) {
            try {
                const scrollH = await page.evaluate(() => document.body.scrollHeight || document.documentElement.scrollHeight || 0);
                const baseH = options.height || 1080;
                const extra = options.extendedExtra || 800;
                const desired = Math.min(scrollH, baseH + extra);
                const w2 = Math.min(options.width || 1920, MAX_DESKTOP_WIDTH);
                await page.setViewport({ width: w2, height: desired, deviceScaleFactor: options.deviceScaleFactor || 5 });
            } catch (e) {
                // ignore viewport adjust errors and fallback to previous viewport
                console.warn('Could not set extended viewport', e);
            }
        }

        const buffer = await page.screenshot({ type: 'png', fullPage: !!options.fullPage });
        await page.close();
        return buffer;
    } finally {
        if (ownBrowser) await browser.close();
    }
}

// Helper to auto-scroll page (useful for lazy loaded images)
async function autoScroll(page) {
    await page.evaluate(async () => {
        await new Promise((resolve) => {
            const totalHeight = document.body.scrollHeight;
            let distance = 0;
            const step = 250;
            const timer = setInterval(() => {
                window.scrollBy(0, step);
                distance += step;
                if (distance >= totalHeight) {
                    clearInterval(timer);
                    resolve();
                }
            }, 200);
        });
    });
}

// Wait until page is stable: readyState complete, images loaded, and no DOM mutations for quietMs
async function waitForStablePage(page, { timeoutMs = 15000, quietMs = 800 } = {}) {
    try {
        // wait for load event / readyState
        await page.waitForFunction(() => document.readyState === 'complete', { timeout: Math.min(5000, timeoutMs) });

        // wait until images are loaded (or timeout quickly)
        await page.waitForFunction(() => {
            const imgs = Array.from(document.images || []);
            if (imgs.length === 0) return true;
            return imgs.every(i => i.complete && (i.naturalWidth || i.naturalHeight));
        }, { timeout: Math.min(7000, timeoutMs) }).catch(() => { /* ignore image timeout */ });

        // Wait for DOM to be idle: use MutationObserver inside the page
        await page.evaluate(({ quietMs, timeoutMs }) => {
            return new Promise((resolve) => {
                const start = Date.now();
                let lastMut = Date.now();
                const obs = new MutationObserver(() => { lastMut = Date.now(); });
                obs.observe(document, { attributes: true, childList: true, subtree: true, characterData: true });

                function check() {
                    if (Date.now() - lastMut >= quietMs) {
                        obs.disconnect();
                        resolve(true);
                        return;
                    }
                    if (Date.now() - start > timeoutMs) {
                        obs.disconnect();
                        resolve(false);
                        return;
                    }
                    requestAnimationFrame(check);
                }
                check();
            });
        }, { quietMs, timeoutMs });

    } catch (e) {
        // swallow and proceed; we want best-effort stability
        console.warn('waitForStablePage warning', e && e.message);
    }
}

app.post('/screenshot', async (req, res) => {
    const { url } = req.body;
    if (!url) {
        return res.status(400).send('Missing url in body');
    }

    // Normalize URL
    let normalized = url;
    if (!/^https?:\/\//i.test(normalized)) {
        normalized = 'http://' + normalized;
    }

    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', 'attachment; filename="screenshots.zip"');

    const archive = archiver('zip', { zlib: { level: 9 } });
    archive.on('error', err => {
        console.error('Archive error', err);
        res.status(500).end();
    });

    archive.pipe(res);

    try {
        // For backward compatibility, produce two screenshots (desktop and mobile)
        const desktopOptions = { width: 1420, height: 1080, deviceScaleFactor: 4, fullPage: false, waitAfterLoad: 1500 };
        const mobileOptions = { mobile: true, deviceScaleFactor: 4, fullPage: false, waitAfterLoad: 1500 };

        const [desktopBuffer, mobileBuffer] = await Promise.all([
            takeScreenshot(normalized, desktopOptions),
            takeScreenshot(normalized, mobileOptions)
        ]);

        archive.append(desktopBuffer, { name: `Desktop - ${sanitizeFilename(normalized)}.png` });
        archive.append(mobileBuffer, { name: `Mobile - ${sanitizeFilename(normalized)}.png` });

        await archive.finalize();
    } catch (err) {
        console.error('Error taking screenshots', err);
        try { archive.abort(); } catch (e) { }
        if (!res.headersSent) res.status(500).send('Error taking screenshots');
    }
});

// Friendly GET handler so someone opening /screenshot in the browser sees instructions
app.get('/screenshot', (req, res) => {
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.send(`
    <h2>Endpoint /screenshot</h2>
    <p>Este endpoint aceita apenas requisições POST com campo <code>url</code> no corpo (form-urlencoded ou JSON).</p>
    <p>Use a página inicial <a href="/">/</a> ou envie uma requisição POST com o campo <strong>url</strong> para receber um ZIP com as screenshots.</p>
    <pre>POST /screenshot\nBody: url=https://example.com</pre>
  `);
});

// Utility: sanitize filename from URL
function sanitizeFilename(u) {
    try {
        const parsed = new URL(u);
        const name = (parsed.hostname + parsed.pathname).replace(/[^a-z0-9._-]/gi, '_');
        return name.replace(/^_+|_+$/g, '').slice(0, 200);
    } catch (e) {
        return u.replace(/[^a-z0-9._-]/gi, '_').slice(0, 200);
    }
}

// Generate multiple screenshots and return base64 previews
app.post('/generate', async (req, res) => {
    const { url } = req.body;
    if (!url) return res.status(400).json({ error: 'Missing url' });

    let normalized = url;
    if (!/^https?:\/\//i.test(normalized)) normalized = 'http://' + normalized;

    try {
        const browser = await puppeteer.launch({ headless: true, args: ['--no-sandbox', '--disable-setuid-sandbox'] });
        try {
            const defs = [
                // "Extended" = typical initial viewport plus a bit more (useful for design mockups)
                { label: 'Desktop - Extended', options: { width: 1420, height: 1080, deviceScaleFactor: 5, fullPage: false, extended: true, extendedExtra: 800, waitAfterLoad: 2000 } },
                { label: 'Desktop - 1080px', options: { width: 1420, height: 1080, deviceScaleFactor: 5, fullPage: false, waitAfterLoad: 1500 } },
                { label: 'Desktop - FullPage', options: { width: 1420, height: 1080, deviceScaleFactor: 5, fullPage: true, scrollToBottom: true, waitAfterLoad: 2000 } },
                { label: 'Mobile - standard', options: { mobile: true, deviceScaleFactor: 5, fullPage: false, waitAfterLoad: 1500 } }
            ];

            const results = [];
            for (const def of defs) {
                const t0 = Date.now();
                const buf = await takeScreenshot(normalized, def.options, browser);
                const t1 = Date.now();
                results.push({ name: `${def.label} - ${sanitizeFilename(normalized)}.png`, data: buf.toString('base64'), durationMs: t1 - t0 });
            }

            res.json({ screenshots: results });
        } finally {
            await browser.close();
        }
    } catch (err) {
        console.error('generate error', err);
        res.status(500).json({ error: 'Error generating screenshots' });
    }
});

// Download a ZIP with all screenshots (re-generates on demand)
app.post('/download', async (req, res) => {
    const { url } = req.body;
    if (!url) return res.status(400).send('Missing url');

    let normalized = url;
    if (!/^https?:\/\//i.test(normalized)) normalized = 'http://' + normalized;

    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', `attachment; filename="screenshots-${sanitizeFilename(normalized)}.zip"`);

    const archive = archiver('zip', { zlib: { level: 9 } });
    archive.on('error', err => {
        console.error('Archive error', err);
        res.status(500).end();
    });
    archive.pipe(res);

    try {
        const browser = await puppeteer.launch({ headless: true, args: ['--no-sandbox', '--disable-setuid-sandbox'] });
        try {
            const defs = [
                { label: 'Desktop - Extended', options: { width: 1420, height: 1080, deviceScaleFactor: 5, fullPage: false, extended: true, extendedExtra: 800, waitAfterLoad: 2000 } },
                { label: 'Desktop - 1080px', options: { width: 1420, height: 1080, deviceScaleFactor: 5, fullPage: false, waitAfterLoad: 1500 } },
                { label: 'Desktop - FullPage', options: { width: 1420, height: 1080, deviceScaleFactor: 5, fullPage: true, scrollToBottom: true, waitAfterLoad: 2000 } },
                { label: 'Mobile - standard', options: { mobile: true, deviceScaleFactor: 5, fullPage: false, waitAfterLoad: 1500 } }
            ];

            for (const def of defs) {
                const buf = await takeScreenshot(normalized, def.options, browser);
                archive.append(buf, { name: `${def.label} - ${sanitizeFilename(normalized)}.png` });
            }

            await archive.finalize();
        } finally {
            await browser.close();
        }
    } catch (err) {
        console.error('download error', err);
        try { archive.abort(); } catch (e) { }
        if (!res.headersSent) res.status(500).send('Error generating zip');
    }
});

app.listen(PORT, () => {
    console.log(`Server running at http://localhost:${PORT}`);
    console.log('Open the page and insert a URL to get screenshots (desktop + mobile)');
});
