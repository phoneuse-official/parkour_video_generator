const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawnSync } = require('child_process');
const { chromium, devices } = require('playwright');

const BLOCKED_REQUEST_PATTERNS = [
  /googletagmanager/i,
  /google-analytics/i,
  /googleads/i,
  /doubleclick/i,
  /facebook\.com\/tr/i,
  /connect\.facebook\.net/i,
  /redditstatic\.com/i,
  /tolt\.io/i,
  /datafa\.st/i,
  /segment\.com/i,
  /segmentcdn/i,
  /posthog/i,
  /clarity\.ms/i,
  /hotjar/i,
  /intercomcdn/i,
  /intercom\.io/i,
  /amplitude/i,
  /mixpanel/i,
  /sentry/i,
];

function semanticWords(value) {
  return String(value || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

function shouldBlockRequest(requestUrl, resourceType) {
  const lowerUrl = String(requestUrl || '').toLowerCase();
  const type = String(resourceType || '').toLowerCase();
  if (type === 'beacon') return true;
  if (type === 'fetch' && /analytics|track|collect|telemetry|pixel/.test(lowerUrl)) return true;
  return BLOCKED_REQUEST_PATTERNS.some((pattern) => pattern.test(lowerUrl));
}

async function installCaptureOptimizations(page) {
  await page.route('**/*', async (route) => {
    const request = route.request();
    if (shouldBlockRequest(request.url(), request.resourceType())) {
      await route.abort();
      return;
    }
    await route.continue();
  });
  page.on('dialog', async (dialog) => {
    try {
      await dialog.dismiss();
    } catch (_) {}
  });
}

async function waitForPageUsable(page, initialWaitMs) {
  const startedAt = Date.now();
  const bodyReadyChecks = [
    async () => page.waitForLoadState('domcontentloaded', { timeout: 8000 }),
    async () => page.waitForFunction(
      () => {
        const text = String(document.body?.innerText || '').trim();
        const visibleMedia = document.querySelectorAll('img, video, canvas, button, a').length;
        return text.length > 120 || visibleMedia >= 6;
      },
      { timeout: 12000 }
    ),
  ];
  for (const check of bodyReadyChecks) {
    try {
      await check();
      break;
    } catch (_) {}
  }
  await page.waitForTimeout(Math.max(900, Number(initialWaitMs || 0)));
  const settled = await page.evaluate(() => {
    const text = String(document.body?.innerText || '').trim();
    const title = String(document.title || '').trim();
    const interactiveNodes = document.querySelectorAll('button, a, img, video, canvas, h1, h2, h3').length;
    return {
      title,
      textLength: text.length,
      interactiveNodes,
      readyState: String(document.readyState || ''),
    };
  }).catch(() => ({ title: '', textLength: 0, interactiveNodes: 0, readyState: '' }));
  return {
    elapsedMs: Date.now() - startedAt,
    ...settled,
  };
}

async function gotoResilient(page, url, waitMs) {
  const attempts = [
    { waitUntil: 'commit', timeout: 18000 },
    { waitUntil: 'domcontentloaded', timeout: 12000 },
  ];
  const failures = [];
  let response = null;
  for (const attempt of attempts) {
    try {
      response = await page.goto(url, attempt);
      const readiness = await waitForPageUsable(page, waitMs);
      return {
        response,
        attempt,
        readiness,
        failures,
      };
    } catch (error) {
      failures.push(`${attempt.waitUntil}:${String(error && error.message ? error.message : error).trim()}`);
    }
  }
  const finalError = new Error(failures.join(' | ') || `navigation failed for ${url}`);
  finalError.failures = failures;
  throw finalError;
}

function classifyDialogIntent(dialogText) {
  const blob = semanticWords(dialogText);
  if (!blob) return 'generic-blocker';
  if (/\b(cookie|consent|privacy|preferences|gdpr|ccpa|tracking)\b/.test(blob)) return 'cookie-consent';
  if (/\b(app store|google play|download the app|get the app|open in app|install|download)\b/.test(blob)) return 'app-install';
  if (/\b(sign up|signup|create account|join now|start free|try free|subscribe|newsletter)\b/.test(blob)) return 'signup-subscribe';
  if (/\b(log in|login|sign in|signin|continue with google|continue with apple|authenticate)\b/.test(blob)) return 'auth-wall';
  if (/\b(survey|feedback|rate us|tell us what you think)\b/.test(blob)) return 'survey';
  return 'generic-blocker';
}

function scoreDismissIntent({ text, aria, title, className, id, dialogText }) {
  const blob = [text, aria, title, className, id].map(semanticWords).join(' ').trim();
  const dialogBlob = semanticWords(dialogText);
  const dialogIntent = classifyDialogIntent(dialogText);
  if (!blob) return -100;
  let score = 0;

  if (/\b(close|dismiss|skip|cancel|later|not now|no thanks|maybe later|continue|continue to site|back|done|got it|leave|exit|hide|remind me later|keep browsing|keep reading|stay on web)\b/.test(blob)) {
    score += 18;
  }
  if (/\b(app store|google play|download|install|get app|get started|sign up|signup|log in|login|subscribe|buy|upgrade|start free|try free|continue with google|continue with apple|open app)\b/.test(blob)) {
    score -= 20;
  }
  if (/\b(close|dismiss|skip|cancel|later|no thanks|continue|x|keep browsing|stay on web)\b/.test(blob) && /\b(download|app|install|subscribe|signup|login)\b/.test(dialogBlob)) {
    score += 12;
  }
  if (/icon|close|dismiss/.test(blob) && blob.length <= 20) {
    score += 6;
  }
  if (/\bprimary|cta|submit|confirm|accept|allow|agree\b/.test(blob) && !/\bclose|dismiss|skip|later|no thanks|keep browsing|stay on web\b/.test(blob)) {
    score -= 8;
  }
  if (blob === 'x') {
    score += 10;
  }
  if (dialogIntent === 'cookie-consent' && /\b(reject|decline|manage|preferences|settings|close|dismiss)\b/.test(blob)) {
    score += 10;
  }
  if (dialogIntent === 'app-install' && /\b(web|browser|stay|continue|later|close|dismiss|skip)\b/.test(blob)) {
    score += 12;
  }
  if (dialogIntent === 'signup-subscribe' && /\b(no thanks|later|skip|close|dismiss|continue reading|keep reading)\b/.test(blob)) {
    score += 12;
  }
  if (dialogIntent === 'auth-wall' && /\b(later|skip|close|dismiss|cancel|back|not now)\b/.test(blob)) {
    score += 12;
  }
  return score;
}

async function dismissBlockingModals(page) {
  const collect = async () => page.evaluate(() => {
    const visible = (el) => {
      if (!el) return false;
      const style = window.getComputedStyle(el);
      const rect = el.getBoundingClientRect();
      return style.visibility !== 'hidden' && style.display !== 'none' && Number(style.opacity || '1') > 0.02 && rect.width > 40 && rect.height > 40;
    };
    const area = (el) => {
      const rect = el.getBoundingClientRect();
      return rect.width * rect.height;
    };
    const viewportArea = Math.max(1, (window.innerWidth || 1) * (window.innerHeight || 1));
    return Array.from(document.querySelectorAll(`
      [role="dialog"],
      [aria-modal="true"],
      dialog,
      .modal,
      .Modal,
      .dialog,
      .Dialog,
      [class*="modal"],
      [class*="dialog"],
      [id*="modal"],
      [id*="dialog"],
      [class*="popup"],
      [class*="overlay"],
      [class*="interstitial"]
    `))
      .filter(visible)
      .map((el, index) => {
        const rect = el.getBoundingClientRect();
        const style = window.getComputedStyle(el);
        const text = String(el.innerText || '').trim().slice(0, 1200);
        const blob = `${text}\n${String(el.className || '')}\n${String(el.id || '')}`.toLowerCase();
        const coverage = area(el) / viewportArea;
        const z = Number(style.zIndex || '0');
        const blockerScore =
          coverage * 100 +
          (style.position === 'fixed' ? 18 : 0) +
          (z >= 100 ? 12 : 0) +
          (/download|install|app|subscribe|signup|sign up|login|log in|cookie|consent|continue reading/.test(blob) ? 12 : 0);
        if (blockerScore < 18) return null;
        const modalId = `projectx-modal-${index}`;
        el.setAttribute('data-projectx-modal-id', modalId);
        const controls = Array.from(el.querySelectorAll('button, a, [role="button"], [aria-label], [title]'))
          .filter(visible)
          .map((control, controlIndex) => {
            const controlId = `${modalId}-action-${controlIndex}`;
            control.setAttribute('data-projectx-action-id', controlId);
            const controlRect = control.getBoundingClientRect();
            return {
              actionId: controlId,
              text: String(control.innerText || '').trim(),
              aria: String(control.getAttribute('aria-label') || ''),
              title: String(control.getAttribute('title') || ''),
              className: String(control.className || ''),
              id: String(control.id || ''),
              href: String(control.getAttribute('href') || ''),
              top: controlRect.top,
              left: controlRect.left,
              width: controlRect.width,
              height: controlRect.height,
            };
          });
        return {
          modalId,
          text,
          blockerScore,
          coverage,
          top: rect.top,
          viewportWidth: window.innerWidth || 0,
          controls,
        };
      })
      .filter(Boolean)
      .sort((a, b) => b.blockerScore - a.blockerScore || a.top - b.top);
  });

  const isVisible = async (modalId) => page.evaluate((currentModalId) => {
    const el = document.querySelector(`[data-projectx-modal-id="${currentModalId}"]`);
    if (!el) return false;
    const style = window.getComputedStyle(el);
    const rect = el.getBoundingClientRect();
    return style.visibility !== 'hidden' && style.display !== 'none' && Number(style.opacity || '1') > 0.02 && rect.width > 40 && rect.height > 40;
  }, modalId);

  const hideModal = async (modalId) => page.evaluate((currentModalId) => {
    const el = document.querySelector(`[data-projectx-modal-id="${currentModalId}"]`);
    if (!el) return false;
    el.setAttribute('data-projectx-hidden', 'true');
    el.style.setProperty('display', 'none', 'important');
    el.style.setProperty('visibility', 'hidden', 'important');
    el.style.setProperty('opacity', '0', 'important');
    el.style.setProperty('pointer-events', 'none', 'important');
    return true;
  }, modalId);

  const result = {
    detected: 0,
    clicked: 0,
    hidden: 0,
    remaining: 0,
    actions: [],
    blockingTextSnippet: '',
  };

  const overlayRoots = await collect();
  result.detected = overlayRoots.length;
  result.blockingTextSnippet = overlayRoots.map((item) => item.text).filter(Boolean).join('\n').slice(0, 1000);

  for (const item of overlayRoots) {
    let dismissed = false;
    const rankedControls = (item.controls || [])
      .map((control) => {
        const score = scoreDismissIntent({ ...control, dialogText: item.text });
        let adjusted = score;
        if (control.top < 220 && control.left > (Number(item.viewportWidth || 0) * 0.58)) adjusted += 2;
        if (control.width <= 56 && control.height <= 56) adjusted += 2;
        return {
          ...control,
          score: adjusted,
          label: control.text || control.aria || control.title || control.className || control.id || '<control>',
        };
      })
      .sort((left, right) => right.score - left.score);

    for (const control of rankedControls.slice(0, 4)) {
      if (control.score < 10) break;
      try {
        await page.locator(`[data-projectx-action-id="${control.actionId}"]`).first().click({ force: true, timeout: 1200 });
        await page.waitForTimeout(260);
        result.clicked += 1;
        result.actions.push(`click:${control.label}`);
        if (!(await isVisible(item.modalId))) {
          dismissed = true;
          break;
        }
      } catch (_) {}
    }

    if (!dismissed) {
      try {
        await page.keyboard.press('Escape');
        await page.waitForTimeout(180);
        if (!(await isVisible(item.modalId))) {
          dismissed = true;
          result.actions.push('keyboard:Escape');
        }
      } catch (_) {}
    }

    if (!dismissed && await isVisible(item.modalId)) {
      const hidden = await hideModal(item.modalId);
      if (hidden) {
        result.hidden += 1;
        result.actions.push('hide:overlay');
      }
    }
  }

  await page.evaluate(() => {
    Array.from(document.querySelectorAll('[style*="overflow: hidden"], body, html')).forEach((el) => {
      if (!el || !el.style) return;
      if (el.style.overflow === 'hidden') el.style.setProperty('overflow', 'auto', 'important');
    });
  });

  result.remaining = (await collect()).length;
  return result;
}

async function promoteEvidenceTab(page, currentUrl) {
  const url = String(currentUrl || '').toLowerCase();
  if (!/compare=|leaderboard|salary|compensation|data/.test(url)) {
    return false;
  }
  const clicked = await page.evaluate(() => {
    const visible = (el) => {
      if (!el) return false;
      const style = window.getComputedStyle(el);
      const rect = el.getBoundingClientRect();
      return style.visibility !== 'hidden' && style.display !== 'none' && rect.width > 24 && rect.height > 18;
    };
    const controls = Array.from(document.querySelectorAll("button, a, [role='tab'], [aria-selected], [data-testid]"))
      .filter(visible)
      .map((el) => {
        const text = String(el.innerText || el.textContent || '').trim().toLowerCase();
        const aria = String(el.getAttribute('aria-label') || '').trim().toLowerCase();
        const blob = `${text}\n${aria}`.trim();
        return { el, blob };
      });
    const salaryControl = controls.find((item) => /\bsalar(y|ies)\b|\bcompensation\b|\bpay\b/.test(item.blob));
    const levelControl = controls.find((item) => /\blevels?\b/.test(item.blob));
    if (!salaryControl || !levelControl) return false;
    salaryControl.el.click();
    return true;
  });
  if (!clicked) return false;
  await page.waitForTimeout(800);
  return true;
}

function easedStops(start, end, count) {
  if (count <= 1) return [Math.round(start)];
  const values = [];
  for (let index = 0; index < count; index += 1) {
    const t = index / (count - 1);
    const eased = 0.5 - 0.5 * Math.cos(Math.PI * t);
    values.push(Math.round(start + ((end - start) * eased)));
  }
  return Array.from(new Set(values));
}

function dedupeNearby(values, minimumGap) {
  const result = [];
  for (const value of values) {
    if (!result.length || Math.abs(value - result[result.length - 1]) >= minimumGap) {
      result.push(value);
    }
  }
  return result;
}

function classifyPageType({ url, title, bodyText }) {
  const blob = `${url}\n${title}\n${bodyText}`.toLowerCase();
  if (/pricing|plans|billing/.test(blob)) return 'pricing';
  if (/docs|documentation|guide|api reference|quickstart|sdk/.test(blob)) return 'docs';
  if (/report|benchmark|heatmap|salary calculator|pay report|ranking|leaderboard/.test(blob)) return 'report';
  if (/dashboard|analytics|metrics|table|filter|explore by|compare|data explorer/.test(blob)) return 'dashboard';
  return 'homepage';
}

async function determineViewportClip(page, pageType) {
  return page.evaluate(({ pageType }) => {
    const visible = (el) => {
      if (!el) return false;
      const style = window.getComputedStyle(el);
      const rect = el.getBoundingClientRect();
      return style.visibility !== 'hidden' && style.display !== 'none' && rect.width > 24 && rect.height > 24;
    };
    const viewportWidth = window.innerWidth || document.documentElement.clientWidth || 0;
    const viewportHeight = window.innerHeight || document.documentElement.clientHeight || 0;
    const selectorsByType = {
      dashboard: "main, article, [role='main'], section, [class*='dashboard'], [class*='table'], [class*='chart'], [class*='card'], [class*='panel']",
      docs: "main, article, [role='main'], section, pre, code, [class*='doc'], [class*='content']",
      report: "main, article, [role='main'], section, table, [class*='ranking'], [class*='leaderboard'], [class*='chart'], [class*='graph']",
      pricing: "main, article, [role='main'], section, [class*='pricing'], [class*='plan'], [class*='tier'], [class*='card']",
      homepage: "main, article, [role='main'], section, [class*='hero'], [class*='feature'], [class*='card'], [class*='pricing'], [class*='plan'], [class*='dashboard'], [class*='app'], [class*='product']",
    };
    const selector = selectorsByType[pageType] || selectorsByType.homepage;
    const candidates = Array.from(document.querySelectorAll(selector))
      .filter(visible)
      .map((el) => {
        const rect = el.getBoundingClientRect();
        const textBlob = String(el.innerText || '').trim().toLowerCase().slice(0, 2000);
        const classBlob = `${String(el.className || '')} ${String(el.id || '')}`.toLowerCase();
        const area = rect.width * rect.height;
        const centerX = rect.left + rect.width / 2;
        const centerPenalty = Math.abs(centerX - viewportWidth / 2) * 1400;
        const coveragePenalty = rect.width > viewportWidth * 0.96 && rect.height > viewportHeight * 0.96 ? 220000 : 0;
        const boost =
          (/explorer|dashboard|filter|table|chart|compare|salary|compensation|ranking|leaderboard|data/.test(`${textBlob}\n${classBlob}`) ? 180000 : 0) +
          (/search|query|plain english|ask anything/.test(textBlob) ? 90000 : 0) +
          (/pricing|plans|tokens|usage|api|models|workspace|console|try free|book demo|get started/.test(`${textBlob}\n${classBlob}`) ? 120000 : 0);
        const genericPenalty =
          pageType === 'homepage' && /team|customers|trusted by|about us|mission|career|blog|press|company/.test(textBlob)
            ? 140000
            : 0;
        return {
          left: rect.left,
          top: rect.top,
          width: rect.width,
          height: rect.height,
          score: area + boost - centerPenalty - coveragePenalty - genericPenalty,
        };
      })
      .sort((a, b) => b.score - a.score);
    const chosen = candidates[0];
    if (pageType === 'dashboard' && viewportWidth >= 960) {
      const hasLeftNav = Array.from(document.querySelectorAll('aside, nav, button, a, [class*="sidebar"], [class*="side"], [class*="nav"]'))
        .filter(visible)
        .some((el) => {
          const rect = el.getBoundingClientRect();
          const text = String(el.innerText || el.textContent || '').toLowerCase();
          return rect.left < viewportWidth * 0.26 && rect.width <= viewportWidth * 0.34 && /sign up|log in|new session|settings|menu|workspace|dashboard|recent/.test(text);
        });
      if (hasLeftNav) {
        const x = Math.round(viewportWidth * 0.22);
        return {
          x,
          y: 0,
          width: Math.round(viewportWidth - x),
          height: viewportHeight,
        };
      }
    }
    if (!chosen) return null;
    const minWidthRatio = pageType === 'homepage' ? 0.58 : pageType === 'dashboard' ? 0.64 : pageType === 'pricing' ? 0.66 : 0.7;
    const minHeightRatio = pageType === 'homepage' ? 0.42 : pageType === 'dashboard' ? 0.5 : 0.48;
    const rawWidth = Math.min(viewportWidth, Math.max(chosen.width + 40, viewportWidth * minWidthRatio));
    const rawHeight = Math.min(viewportHeight, Math.max(chosen.height + 32, viewportHeight * minHeightRatio));
    const x = Math.max(0, Math.min(viewportWidth - rawWidth, chosen.left - (rawWidth - chosen.width) / 2));
    const y = Math.max(0, Math.min(viewportHeight - rawHeight, chosen.top - 20));
    const clip = {
      x: Math.round(x),
      y: Math.round(y),
      width: Math.round(rawWidth),
      height: Math.round(rawHeight),
    };
    if (clip.width >= viewportWidth * 0.94 && clip.height >= viewportHeight * 0.9) {
      return null;
    }
    if (clip.width < 320 || clip.height < 280) {
      return null;
    }
    return clip;
  }, { pageType });
}

async function main() {
  const [url, deviceName, waitMsRaw, targetPath, clipPath] = process.argv.slice(2);
  if (!url || !targetPath) {
    throw new Error("Usage: node page_capture_helper.js <url> <deviceName> <waitMs> <targetPath> [clipPath]");
  }

  const waitMs = Number(waitMsRaw || "3000");
  const browser = await chromium.launch({ headless: true });
  const device = devices[deviceName] || {};
  const context = await browser.newContext({
    viewport: device.viewport || { width: 1440, height: 960 },
    userAgent: device.userAgent || "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
    isMobile: device.isMobile,
    hasTouch: device.hasTouch,
    deviceScaleFactor: device.deviceScaleFactor,
  });

  try {
    const page = await context.newPage();
    await installCaptureOptimizations(page);
    page.setDefaultNavigationTimeout(18000);
    page.setDefaultTimeout(15000);
    const navigation = await gotoResilient(page, url, waitMs);
    const modalIntel = await dismissBlockingModals(page);
    await promoteEvidenceTab(page, page.url());
    await page.waitForTimeout(180);
    const pageIntel = await page.evaluate(({ currentUrl }) => {
      const visible = (el) => {
        const style = window.getComputedStyle(el);
        const rect = el.getBoundingClientRect();
        return style.visibility !== "hidden" && style.display !== "none" && rect.width > 24 && rect.height > 18;
      };
      const countVisible = (selector) => Array.from(document.querySelectorAll(selector)).filter(visible).length;
      const bodyText = String(document.body?.innerText || "");
      const titleText = String(document.title || "");
      const pageType = (() => {
        const blob = `${currentUrl}\n${titleText}\n${bodyText}`.toLowerCase();
        if (/pricing|plans|billing/.test(blob)) return 'pricing';
        if (/docs|documentation|guide|api reference|quickstart|sdk/.test(blob)) return 'docs';
        if (/report|benchmark|heatmap|salary calculator|pay report|ranking|leaderboard/.test(blob)) return 'report';
        if (/dashboard|analytics|metrics|table|filter|explore by|compare|data explorer/.test(blob)) return 'dashboard';
        return 'homepage';
      })();
      const anchorSelectorByType = {
        pricing: "h1, h2, h3, [class*='pricing'], [class*='plan'], [class*='tier'], [class*='card'], section, table",
        docs: "h1, h2, h3, article, main pre, main code, nav a, section",
        report: "h1, h2, h3, [data-testid*='chart'], [class*='chart'], [class*='graph'], [class*='ranking'], table, section",
        dashboard: "h1, h2, h3, [data-testid*='chart'], [class*='chart'], [class*='graph'], [class*='dashboard'], [class*='card'], table, section",
        homepage: "h1, h2, h3, [class*='hero'], [class*='card'], [class*='feature'], [class*='section'], section",
      };
      const viewportHeight = window.innerHeight || document.documentElement.clientHeight || 0;
      const scrollHeight = Math.max(
        document.body?.scrollHeight || 0,
        document.documentElement?.scrollHeight || 0,
      );
      const candidates = Array.from(document.querySelectorAll("main, article, [role='main'], .main, .content, .container, section, [class*='salary'], [class*='comp'], [class*='chart'], [class*='table'], [class*='hero']"))
        .filter(visible)
        .map((el) => {
          const rect = el.getBoundingClientRect();
          const area = rect.width * rect.height;
          const textLength = String(el.innerText || "").trim().length;
          const classBlob = `${String(el.className || '')} ${String(el.id || '')} ${String(el.getAttribute('data-testid') || '')}`.toLowerCase();
          const textBlob = String(el.innerText || "").toLowerCase().slice(0, 1200);
          const top = rect.top + window.scrollY;
          const hasCompTableSignal = /average monthly compensation|salary range chart|trajectory chart|total .*base .*stock .*bonus|base .*stock .*bonus|stock .*bonus|bonus .*mo|total .*mo/.test(textBlob);
          const looksLikeLevelLadder = /software engineer \d|p10|p20|p30|p40|p50|g3|g4|g5|g6|g7|g8|g9|sde ii|principal sde|technical fellow|click for salary/.test(textBlob);
          const keywordBoost =
            (/salary|comp|compensation|median|pay|level|chart|graph|table|breakdown|offer|stock|equity|range|distribution/.test(classBlob + '\n' + textBlob) ? 180000 : 0) +
            (/levels\.fyi|software engineer|senior|e6|e5|l5|l6|meta|microsoft|amazon|google|salesforce|adobe|oracle|servicenow|sap|intuit/.test(textBlob) ? 140000 : 0) +
            (/compare|location inferred|explore by|salary heatmap|salary calculator/.test(textBlob) ? 160000 : 0) +
            (hasCompTableSignal ? 220000 : 0);
          const penalty =
            (looksLikeLevelLadder && !hasCompTableSignal ? 260000 : 0) +
            (/faq|footer|popular pages|privacy policy|terms and conditions|blog|press|who's hiring|request ai summary|download the app|contribute|subscribe|verified salaries in your inbox|learn more|community|about us|logos provided/.test(classBlob + '\n' + textBlob) ? 420000 : 0) +
            Math.max(0, top - viewportHeight * 1.35) * 180;
          return {
            top,
            bottom: rect.bottom + window.scrollY,
            area,
            textLength,
            score: area + textLength * 2 + keywordBoost - penalty,
          };
        })
        .sort((a, b) => b.score - a.score);
      const selected = candidates[0] || null;
      const focusTop = Math.max(0, Math.round((selected?.top ?? 0) - 24));
      const focusBottom = Math.max(
        focusTop + viewportHeight,
        Math.min(scrollHeight, Math.round((selected?.bottom ?? scrollHeight) + 24)),
      );
      const anchorNodes = Array.from(
        document.querySelectorAll(
          anchorSelectorByType[pageType] || anchorSelectorByType.homepage
        )
      )
        .filter(visible)
        .map((el) => {
          const rect = el.getBoundingClientRect();
          const textLength = String(el.innerText || "").trim().length;
          return {
            top: rect.top + window.scrollY,
            height: rect.height,
            textLength,
            tag: String(el.tagName || "").toLowerCase(),
          };
        })
        .filter((item) => item.height >= 60 && item.textLength >= 0)
        .sort((a, b) => a.top - b.top)
        .slice(0, 40);
      const fallbackAnchors = Array.from(document.querySelectorAll("a, button, li, div"))
        .filter(visible)
        .map((el) => {
          const rect = el.getBoundingClientRect();
          const text = String(el.innerText || "").trim();
          return {
            top: rect.top + window.scrollY,
            height: rect.height,
            textLength: text.length,
            tag: String(el.tagName || "").toLowerCase(),
          };
        })
        .filter((item) => item.height >= 36 && item.textLength >= 18)
        .sort((a, b) => a.top - b.top)
        .slice(0, 40);
      const mergedAnchors = (anchorNodes.length ? anchorNodes : fallbackAnchors)
        .filter((item) => item.top >= focusTop && item.top <= focusBottom + viewportHeight)
        .slice(0, 24);
      const stickySelectors = [
        "header",
        "[role='banner']",
        ".sticky",
        ".fixed",
        "[role='dialog']",
        "[aria-modal='true']",
        ".modal",
        ".Modal",
        ".dialog",
        ".Dialog",
        ".cookie",
        ".cookies",
        ".consent",
        "#cookie-banner",
        "#onetrust-banner-sdk",
        ".intercom-lightweight-app",
      ];
      stickySelectors.forEach((selector) => {
        document.querySelectorAll(selector).forEach((el) => {
          const style = window.getComputedStyle(el);
          const blob = `${String(el.textContent || '').toLowerCase()} ${String(el.className || '').toLowerCase()} ${String(el.id || '').toLowerCase()}`;
          const looksLikeOverlay =
            style.position === "fixed" ||
            style.position === "sticky" ||
            selector.includes("cookie") ||
            selector.includes("consent") ||
            selector.includes("dialog") ||
            selector.includes("modal") ||
            /download the levels\.fyi app|app store|google play|subscribe|sign up|log in|login|close/.test(blob);
          if (looksLikeOverlay) {
            el.setAttribute("data-projectx-hidden", "true");
            el.style.setProperty("display", "none", "important");
            el.style.setProperty("visibility", "hidden", "important");
            el.style.setProperty("opacity", "0", "important");
          }
        });
      });
      Array.from(document.querySelectorAll('body *'))
        .filter(visible)
        .forEach((el) => {
          const style = window.getComputedStyle(el);
          if (!(style.position === 'fixed' || style.position === 'sticky')) return;
          const rect = el.getBoundingClientRect();
          const textBlob = `${String(el.textContent || '').toLowerCase()} ${String(el.className || '').toLowerCase()} ${String(el.id || '').toLowerCase()} ${String(el.getAttribute('aria-label') || '').toLowerCase()}`;
          const nearBottom = rect.bottom >= viewportHeight * 0.72;
          const nearSide = rect.left >= (window.innerWidth || 0) * 0.7 || rect.right <= (window.innerWidth || 0) * 0.3;
          const smallOverlay = rect.width <= Math.max(280, (window.innerWidth || 0) * 0.34) && rect.height <= Math.max(220, viewportHeight * 0.26);
          const looksLikeWidget = /chat|help|support|intercom|messenger|assistant|negotiate|feedback|contact us|talk to us|ask ai/.test(textBlob);
          if (nearBottom && nearSide && (smallOverlay || looksLikeWidget)) {
            el.setAttribute('data-projectx-hidden', 'true');
            el.style.setProperty('display', 'none', 'important');
            el.style.setProperty('visibility', 'hidden', 'important');
            el.style.setProperty('opacity', '0', 'important');
          }
        });
      return {
        metrics: {
          textLength: bodyText.trim().length,
          textLines: bodyText.split("\n").map((line) => line.trim()).filter(Boolean).length,
          imageCount: countVisible("img, svg, video, canvas"),
          linkCount: countVisible("a"),
          buttonCount: countVisible("button, [role='button']"),
        },
        focusTop,
        focusBottom,
        viewportHeight,
        scrollHeight,
        anchors: mergedAnchors,
        pageType,
      };
    }, { currentUrl: url });
    const metrics = pageIntel.metrics || {};
    const focusTop = Number(pageIntel.focusTop || 0);
    const focusBottom = Number(pageIntel.focusBottom || 0);
    const viewportHeight = Number(pageIntel.viewportHeight || 0);
    const scrollHeight = Number(pageIntel.scrollHeight || 0);
    const anchors = Array.isArray(pageIntel.anchors) ? pageIntel.anchors : [];
    const pageType = String(pageIntel.pageType || "homepage");
    const finalUrl = String(page.url() || url || "");
    const startsAtHomepageRoot = /^https?:\/\/[^/]+\/?$/.test(finalUrl);
    if (focusTop > 0) {
      await page.evaluate((value) => window.scrollTo({ top: value, behavior: 'instant' }), focusTop);
      await page.waitForTimeout(180);
    }
    const viewportClip = await determineViewportClip(page, pageType);
    const screenshotOptions = viewportClip
      ? { path: targetPath, fullPage: false, clip: viewportClip }
      : { path: targetPath, fullPage: false };
    await page.screenshot(screenshotOptions);
    let clipPayload = null;
    if (clipPath) {
      const maxScroll = Math.max(0, scrollHeight - viewportHeight);
      const clipStart = startsAtHomepageRoot || pageType === "homepage"
        ? 0
        : Math.min(maxScroll, Math.max(0, focusTop));
      const minimumSpanRatio = pageType === "docs" ? 1.2 : pageType === "report" ? 1.0 : pageType === "dashboard" ? 0.95 : 0.85;
      const minimumSpan = Math.round(viewportHeight * minimumSpanRatio);
      const desiredEnd = Math.max(clipStart + minimumSpan, focusBottom - Math.round(viewportHeight * 0.15));
      const clipEnd = Math.min(maxScroll, Math.max(clipStart, desiredEnd));
      if (maxScroll > 120) {
        const framesDir = fs.mkdtempSync(path.join(os.tmpdir(), 'projectx-scroll-'));
        try {
          const baseStopCount = pageType === "docs" ? 12 : pageType === "report" ? 11 : pageType === "dashboard" ? 10 : 9;
          const baseStops = easedStops(clipStart, clipEnd, baseStopCount);
          const anchorStops = anchors
            .map((anchor) => Math.max(clipStart, Math.min(clipEnd, Math.round(Number(anchor.top || 0) - viewportHeight * 0.18))))
            .filter((value) => value >= clipStart && value <= clipEnd);
          const stopPoints = dedupeNearby(
            [...baseStops, ...anchorStops].sort((a, b) => a - b),
            Math.max(36, Math.round(viewportHeight * 0.12)),
          );
          const frameStops = [];
          for (let index = 0; index < stopPoints.length; index += 1) {
            frameStops.push(stopPoints[index]);
            const isAnchorStop = anchorStops.some((value) => Math.abs(value - stopPoints[index]) < 24);
            if (isAnchorStop && index > 0 && index < stopPoints.length - 1) {
              frameStops.push(stopPoints[index]);
            }
          }
          for (let index = 0; index < frameStops.length; index += 1) {
            const y = frameStops[index];
            await page.evaluate((value) => window.scrollTo({ top: value, behavior: 'instant' }), y);
            await page.waitForTimeout(index > 0 && frameStops[index - 1] === y ? 280 : 180);
            const framePath = path.join(framesDir, `frame_${String(index).padStart(3, '0')}.png`);
            await page.screenshot(viewportClip ? { path: framePath, fullPage: false, clip: viewportClip } : { path: framePath, fullPage: false });
          }
          const ffmpeg = spawnSync(
            'ffmpeg',
            [
              '-y',
              '-framerate',
              '4',
              '-i',
              path.join(framesDir, 'frame_%03d.png'),
              '-vf',
              'fps=30,format=yuv420p',
              '-c:v',
              'libx264',
              '-preset',
              'veryfast',
              clipPath,
            ],
            { encoding: 'utf-8' },
          );
          if (ffmpeg.status !== 0 || !fs.existsSync(clipPath)) {
            throw new Error(ffmpeg.stderr || ffmpeg.stdout || 'page clip render failed');
          }
          clipPayload = {
            ok: true,
            maxScroll,
            frameCount: frameStops.length,
            clipStart,
            clipEnd,
            focusTop,
            focusBottom,
            anchorCount: anchorStops.length,
            pageType,
            filename: path.basename(clipPath),
          };
        } finally {
          fs.rmSync(framesDir, { recursive: true, force: true });
        }
      }
    }
    const title = await page.title().catch(() => "");
    const bodyText = await page.locator("body").innerText().catch(() => "");
    const normalizedBodyText = String(bodyText || "");
    if ((!metrics.textLength && normalizedBodyText.trim()) || (!metrics.textLines && normalizedBodyText.trim())) {
      metrics.textLength = normalizedBodyText.trim().length;
      metrics.textLines = normalizedBodyText.split("\n").map((line) => line.trim()).filter(Boolean).length;
    }
    const payload = {
      ok: fs.existsSync(targetPath),
      title,
      finalUrl: page.url(),
      bodyTextSnippet: normalizedBodyText.slice(0, 3000),
      metrics,
      pageIntel: {
        focusTop,
        focusBottom,
        viewportHeight,
        scrollHeight,
        anchorCount: anchors.length,
        pageType,
        viewportClip,
      },
      modalIntel,
      navigation: {
        finalAttempt: navigation.attempt.waitUntil,
        failures: navigation.failures,
        readiness: navigation.readiness,
        httpStatus: navigation.response ? navigation.response.status() : 0,
      },
      filename: path.basename(targetPath),
      clip: clipPayload,
    };
    process.stdout.write(JSON.stringify(payload));
  } finally {
    await context.close();
    await browser.close();
  }
}

main().catch((error) => {
  process.stderr.write(String(error && error.stack ? error.stack : error));
  process.exit(1);
});
