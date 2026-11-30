const puppeteer = require('puppeteer');
const path = require('path');
const fs = require('fs');

const ROOT = path.join(__dirname, '..');
const IMAGES_DIR = path.join(ROOT, 'images');
// Only projects with a live URL get checked. Those with their own `image` get a
// liveness check but keep that image instead of a fresh screenshot.
const projects = JSON.parse(fs.readFileSync(path.join(ROOT, 'projects.json'), 'utf8'))
  .projects.filter((p) => p.url);

// CAPTURE=0 runs the liveness and error checks only and leaves the images alone
// (the daily run); anything else also refreshes the screenshots (the weekly run).
const CAPTURE = process.env.CAPTURE !== '0';

// Requests a page may fail without it being a fault of the site: analytics, and the
// free price API both Bitcoin pages fall back from when it rate-limits.
const IGNORE = [/google-analytics|googletagmanager|plausible|netlify-rum/i, /favicon\.ico/i];
const noisy = (text) => IGNORE.some((re) => re.test(text));

async function captureScreenshots() {
  const browser = await puppeteer.launch({
    headless: 'new',
    args: ['--no-sandbox', '--disable-setuid-sandbox'],
  });

  const status = {
    generatedAt: new Date().toISOString(),
    projects: {},
  };

  for (const project of projects) {
    const page = await browser.newPage();
    await page.setViewport({ width: 1280, height: 800, deviceScaleFactor: 1.5 });
    // Pin dark. Every site is dark-only now, so this is belt-and-braces — but CI reports
    // no OS preference (which resolves to light), so it keeps captures deterministic here
    // and on GitHub Actions, and guards any future project that ships a light theme.
    await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: 'dark' }]);

    // What a visitor's console would show: script errors and failed requests
    const issues = new Set();
    const note = (text) => { if (!noisy(text) && issues.size < 6) issues.add(text.slice(0, 160)); };
    page.on('pageerror', (err) => note(`script error: ${err.message}`));
    page.on('requestfailed', (req) => {
      const why = req.failure() ? req.failure().errorText : 'failed';
      if (!/ERR_ABORTED/.test(why)) note(`request failed: ${new URL(req.url()).host} (${why})`);
    });
    page.on('response', (res) => {
      if (res.status() >= 400) note(`HTTP ${res.status()}: ${new URL(res.url()).host}${new URL(res.url()).pathname}`);
    });

    try {
      console.log(`Capturing: ${project.id} (${project.url})`);
      const started = Date.now();
      // A liveness-only check (project ships its own image) just needs the page to load;
      // heavy apps like the map editor never go network-idle.
      const waitUntil = project.image ? 'load' : 'networkidle0';
      const response = await page.goto(project.url, { waitUntil, timeout: 30000 });
      const responseMs = Date.now() - started;
      await new Promise((r) => setTimeout(r, 2000));

      const outputPath = path.join(IMAGES_DIR, `${project.id}.webp`);
      if (!project.image && CAPTURE) {
        await page.screenshot({ path: outputPath, type: 'webp', quality: 78, fullPage: false });
      }

      status.projects[project.id] = {
        up: response !== null && (response.ok() || response.status() === 304),  // 304: cached by an earlier page on the same host
        httpStatus: response ? response.status() : null,
        responseMs,
        capturedAt: new Date().toISOString(),
        issues: [...issues],
      };
      if (issues.size) console.log(`  ${issues.size} issue(s): ${[...issues].join(' | ')}`);
      console.log(`  ${project.image ? 'Checked' : 'Saved: ' + outputPath} (${status.projects[project.id].httpStatus}, ${responseMs}ms)`);
    } catch (err) {
      console.error(`  Error capturing ${project.id}: ${err.message}`);
      status.projects[project.id] = {
        up: false,
        httpStatus: null,
        responseMs: null,
        capturedAt: new Date().toISOString(),
        error: err.message,
      };
    } finally {
      await page.close();
    }
  }

  await browser.close();
  fs.writeFileSync(path.join(ROOT, 'status.json'), JSON.stringify(status, null, 2) + '\n');
  console.log('Wrote status.json');
  console.log('Done.');
}

captureScreenshots();
