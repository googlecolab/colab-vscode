/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import * as chrome from 'selenium-webdriver/chrome';
import { Builder, By, Key, WebDriver, until } from 'vscode-extension-tester';
import { safeClick } from './ui';

const ELEMENT_WAIT_MS = 10000;
const SIGN_IN_SCREEN_WAIT_MS = 20000;

const OAUTH_WARNING_PATH = /^\/signin\/oauth\/(v\d+\/)?warning$/;
const OAUTH_ID_PATH = /^\/signin\/oauth\/id$/;
const OAUTH_CONSENT_PATH = /^\/signin\/oauth\/(v\d+\/)?consent$/;
const OAUTH_POST_PASSWORD_PATH =
  /^\/signin\/oauth\/((v\d+\/)?warning|id|(v\d+\/)?consent)$/;
const OAUTH_POST_WARNING_PATH = /^\/signin\/oauth\/(id|(v\d+\/)?consent)$/;

/**
 * Performs the OAuth sign-in flow for the Colab extension.
 *
 * @param chromeDriver - The Chrome driver.
 * @param oAuthUrl - The OAuth url.
 * @param expectedRedirectUrl - The expected redirect url.
 */
export async function doOAuthSignIn(
  chromeDriver: WebDriver,
  oAuthUrl: string,
  expectedRedirectUrl: string,
): Promise<void> {
  await chromeDriver.get(oAuthUrl);

  // Input the test account email address.
  const emailInput = await chromeDriver.findElement(
    By.css("input[aria-label*='email' i]"),
  );
  await emailInput.clear();
  await emailInput.sendKeys(process.env.TEST_ACCOUNT_EMAIL ?? '');
  await emailInput.sendKeys(Key.ENTER);

  // Input the test account password. Note that we wait for the page to
  // settle to avoid getting a stale element reference.
  await chromeDriver.wait(
    until.urlContains('accounts.google.com/v3/signin/challenge'),
    ELEMENT_WAIT_MS,
  );
  await chromeDriver.sleep(1000);
  const passwordInput = await chromeDriver.findElement(
    By.css("input[type='password']"),
  );
  await passwordInput.sendKeys(process.env.TEST_ACCOUNT_PASSWORD ?? '');
  await passwordInput.sendKeys(Key.ENTER);

  // Handle the post-password OAuth screens. Testing-mode external OAuth apps
  // show an unverified-app warning before consent (skipping the ID screen),
  // whereas verified 1P apps show the ID screen before consent.
  // Match on URL pathname so query params (e.g. `prompt=consent` or
  // `requestPath=/signin/oauth/v3/consent`) do not match earlier steps.
  await waitForOAuthPath(
    chromeDriver,
    OAUTH_POST_PASSWORD_PATH,
    SIGN_IN_SCREEN_WAIT_MS,
  );
  if (isOAuthPath(await chromeDriver.getCurrentUrl(), OAUTH_WARNING_PATH)) {
    await safeClick(
      chromeDriver,
      By.xpath("//span[text()='Continue']"),
      '"Continue" button not visible on unverified-app warning screen',
    );
    await waitForOAuthPath(
      chromeDriver,
      OAUTH_POST_WARNING_PATH,
      SIGN_IN_SCREEN_WAIT_MS,
    );
  }
  if (isOAuthPath(await chromeDriver.getCurrentUrl(), OAUTH_ID_PATH)) {
    await safeClick(
      chromeDriver,
      By.xpath("//span[text()='Continue']"),
      '"Continue" button not visible on ID screen',
    );
  }

  // Click Allow or Continue to authorize the scope (handles v1, v2, and v3
  // consent screens).
  await waitForOAuthPath(chromeDriver, OAUTH_CONSENT_PATH, ELEMENT_WAIT_MS);
  const consentButton = By.xpath("//span[text()='Allow' or text()='Continue']");
  await chromeDriver.wait(until.elementLocated(consentButton), ELEMENT_WAIT_MS);
  await grantAllGranularScopes(chromeDriver);
  await safeClick(
    chromeDriver,
    consentButton,
    '"Allow" or "Continue" button not visible on consent screen',
  );

  // Check that the test account's authenticated.
  await chromeDriver.wait(
    until.urlContains(expectedRedirectUrl),
    ELEMENT_WAIT_MS,
  );
}

function isOAuthPath(url: string, pathPattern: RegExp): boolean {
  try {
    const parsed = new URL(url);
    return (
      parsed.hostname === 'accounts.google.com' &&
      pathPattern.test(parsed.pathname)
    );
  } catch {
    return false;
  }
}

async function waitForOAuthPath(
  chromeDriver: WebDriver,
  pathPattern: RegExp,
  timeoutMs: number,
): Promise<void> {
  await chromeDriver.wait(
    async () => isOAuthPath(await chromeDriver.getCurrentUrl(), pathPattern),
    timeoutMs,
    `Waiting for accounts.google.com path matching ${pathPattern.toString()}`,
  );
}

/**
 * Ticks all unchecked scope checkboxes on a granular consent screen
 * (`enable_granular_consent=true`). Continuing without them grants nothing,
 * yet still redirects.
 *
 * Uses "Select all" when present (multi-scope screens) and falls back to
 * ticking individual unchecked checkboxes when only a single optional scope
 * is shown (no "Select all" checkbox is rendered).
 *
 * @param chromeDriver - The Chrome driver, on the consent screen.
 */
async function grantAllGranularScopes(chromeDriver: WebDriver): Promise<void> {
  const selectAll = await chromeDriver.findElements(
    By.xpath(
      "//input[@type='checkbox'][@aria-labelledby=//*[normalize-space()='Select all']/@id]",
    ),
  );
  // The native input sits under Material styling, so a WebDriver click can be
  // intercepted; a DOM click fires the same change handler.
  if (selectAll.length > 0) {
    await chromeDriver.executeScript(
      'if (!arguments[0].checked) arguments[0].click();',
      selectAll[0],
    );
    console.log('Ticked "Select all" on the consent screen');
  } else {
    const ticked = await chromeDriver.executeScript<number>(
      `const boxes = [...document.querySelectorAll('input[type="checkbox"]')];
       let count = 0;
       for (const box of boxes) {
         if (!box.checked) {
           box.click();
           count++;
         }
       }
       return count;`,
    );
    console.log(`Ticked ${ticked.toString()} consent checkbox(es)`);
  }
  const unchecked = await chromeDriver.executeScript<number>(
    `return [...document.querySelectorAll('input[type="checkbox"]')]
      .filter((c) => !c.checked).length;`,
  );
  if (unchecked > 0) {
    throw new Error(
      `${unchecked.toString()} consent checkbox(es) still unchecked`,
    );
  }
}

/**
 * Creates a new Chrome WebDriver instance for the OAuth flow.
 *
 * @returns The Chrome WebDriver instance.
 */
export function getOAuthDriver(): Promise<WebDriver> {
  const authDriverArgsPrefix = '--auth-driver:';
  const authDriverArgs = process.argv
    .filter((a) => a.startsWith(authDriverArgsPrefix))
    .map((a) => a.substring(authDriverArgsPrefix.length));
  return new Builder()
    .forBrowser('chrome')
    .setChromeOptions(
      new chrome.Options().addArguments(...authDriverArgs) as chrome.Options,
    )
    .build();
}
