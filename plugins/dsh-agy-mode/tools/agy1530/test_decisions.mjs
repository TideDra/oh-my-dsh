// Optional browser verification of the generated, self-contained file.
import assert from 'node:assert/strict'
import { pathToFileURL } from 'node:url'
import { resolve } from 'node:path'

const target = process.argv[2]
assert.ok(target, 'Pass a generated decisions HTML file')
const { chromium } = await import(process.env.PLAYWRIGHT_CORE_PATH || 'playwright-core')
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH })
try {
  const page = await browser.newPage()
  const issues = []
  page.on('pageerror', error => issues.push(error.message))
  page.on('request', request => { if (request.url().startsWith('http')) issues.push('external request') })
  for (const [width, height] of [[1360, 920], [390, 844]]) {
    await page.setViewportSize({ width, height })
    await page.goto(pathToFileURL(resolve(target)).href)
    const groups = page.locator('#groups button')
    assert.equal(await groups.count(), 15)
    assert.equal(await page.locator('#raw option').count(), 26)
    for (const group of await groups.all()) {
      await group.click()
      for (const part of ['native details', 'host .row', 'plugin .row', 'tests code']) {
        assert.ok(await page.locator('#' + part).count())
      }
      await page.locator('#native summary').first().click()
      assert.ok(await page.locator('#native .body').first().isVisible())
      assert.equal(await page.evaluate(() => document.body.scrollWidth <= innerWidth), true)
    }
    const count = await page.evaluate(() => {
      const $ = id => document.getElementById(id)
      let checked = 0
      for (const option of $('raw').options) {
        $('raw').value = option.value
        for (let i = 0; i <= 4; i++) {
          $('used').value = String(i)
          $('used').dispatchEvent(new Event('input'))
          if ($('direct').textContent !== $('projected').textContent) throw new Error('decision differs')
          if (!$('feedback').textContent || document.body.scrollWidth > innerWidth) throw new Error('display')
          if (option.text === 'MAX_TOKENS' && i === 4 && !$('feedback').textContent.includes('exhausted after 4 attempts')) {
            throw new Error('exhaustion display')
          }
          checked++
        }
      }
      return checked
    })
    assert.equal(count, 130)
    console.log(width, 'px', count, 'cases verified')
  }
  assert.deepEqual(issues, [])
} finally {
  await browser.close()
}
