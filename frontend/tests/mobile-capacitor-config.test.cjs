const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const ts = require('typescript')
const { runInSandbox } = require('./vm-sandbox.cjs')
const { loadTs } = require('./load-ts.cjs')

const ROOT = path.resolve(__dirname, '..')

function createMemoryStorage() {
  const map = new Map()
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => { map.set(String(k), String(v)) },
    removeItem: (k) => { map.delete(String(k)) },
    clear: () => { map.clear() },
  }
}

test('apiConfigManager detects Capacitor, normalizes backend URL, and manages access token', () => {
  const storage = createMemoryStorage()
  storage.setItem('autoclip_backend_url', '192.168.1.42:8000/api/v1/')
  storage.setItem('autoclip_backend_token', 'secret-123')

  const mod = loadTs(path.join(ROOT, 'src/utils/apiConfig.ts'), {
    __globals: {
      localStorage: storage,
      window: {
        Capacitor: { isNativePlatform: () => true, getPlatform: () => 'android' },
        location: { protocol: 'https:', hostname: 'localhost' },
      },
    },
  }, path.join(ROOT, 'src/utils'))

  const mgr = mod.apiConfigManager
  assert.equal(mgr.isCapacitor(), true)
  assert.equal(mgr.isReady(), true)
  assert.equal(mgr.getBackendOrigin(), 'http://192.168.1.42:8000')
  assert.equal(mgr.getBaseUrl(), 'http://192.168.1.42:8000/api/v1')
  assert.equal(mgr.getAccessToken(), 'secret-123')
  assert.equal(mgr.getAuthHeaders().Authorization, 'Bearer secret-123')
  assert.equal(
    mgr.appendTokenToUrl('http://192.168.1.42:8000/api/v1/studio/p1/exports/j1/video?download=true'),
    'http://192.168.1.42:8000/api/v1/studio/p1/exports/j1/video?download=true&token=secret-123',
  )

  const updated = mgr.setBackendConnection('https://clip.example.com/', 'new-tok')
  assert.equal(updated.backendOrigin, 'https://clip.example.com')
  assert.equal(updated.baseUrl, 'https://clip.example.com/api/v1')
  assert.equal(storage.getItem('autoclip_backend_url'), 'https://clip.example.com')
  assert.equal(storage.getItem('autoclip_backend_token'), 'new-tok')

  const reset = mgr.resetBackendConnection()
  assert.equal(reset.baseUrl, '/api/v1')
  assert.equal(storage.getItem('autoclip_backend_url'), null)
  assert.equal(storage.getItem('autoclip_backend_token'), null)
  assert.equal(mgr.appendTokenToUrl('/api/v1/test'), '/api/v1/test')
})

test('services/api attaches Authorization header and mediaUrl appends token query param', async () => {
  const storage = createMemoryStorage()
  const cfgMod = loadTs(path.join(ROOT, 'src/utils/apiConfig.ts'), {
    __globals: {
      localStorage: storage,
      window: {
        Capacitor: { isNativePlatform: () => true, getPlatform: () => 'android' },
        location: { protocol: 'https:', hostname: 'localhost' },
      },
    },
  }, path.join(ROOT, 'src/utils'))
  cfgMod.apiConfigManager.setBackendConnection('https://api.example.com', 'tok-xyz')

  let requestInterceptor = null
  const browserOpened = []
  const file = path.join(ROOT, 'src/services/api.ts')
  const js = ts.transpileModule(fs.readFileSync(file, 'utf8').replaceAll('import.meta.env', '__env'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true },
  }).outputText
  const mocks = {
    '../i18n': { t: (k) => k },
    axios: {
      create: () => ({
        defaults: { baseURL: cfgMod.apiConfigManager.getBaseUrl() },
        interceptors: {
          request: { use: (fn) => { requestInterceptor = fn } },
          response: { use() {} },
        },
      }),
    },
    '../utils/errorHandler': { errorHandler: { handleError() {} } },
    '../utils/apiConfig': { apiConfigManager: cfgMod.apiConfigManager },
    '../analytics/workflow': { projectProperties: () => ({}) },
    '../analytics/operations': {
      observeOperation: async (_n, _p, fn) => fn(),
      observeDownload: async (_p, fn) => fn(),
      observeMediaResponse: async (_p, fn) => fn(),
    },
    '../analytics/observer': { workflow: { watch() {} } },
    '../analytics/posthog': { captureBusinessEvent() {} },
    '../analytics/events': { trackVideoImported() {}, trackClipsExported() {}, trackProcessingFailed() {} },
    '@capacitor/browser': { Browser: { open: async (opts) => { browserOpened.push(opts.url) } } },
    '../ui/toast': { acToast: { success() {} } },
  }
  const mod = { exports: {} }
  runInSandbox(js, {
    exports: mod.exports,
    module: mod,
    Blob,
    console,
    require: (id) => {
      if (id in mocks) return mocks[id]
      throw new Error(`Unexpected dependency: ${id}`)
    },
    window: { Capacitor: { isNativePlatform: () => true } },
    document: {},
  }, { filename: file })

  const intercepted = await requestInterceptor({ headers: {} })
  assert.equal(intercepted.baseURL, 'https://api.example.com/api/v1')
  assert.equal(intercepted.headers.Authorization, 'Bearer tok-xyz')
  assert.equal(
    mod.exports.mediaUrl('/projects/p1/clips/c1'),
    'https://api.example.com/api/v1/projects/p1/clips/c1?token=tok-xyz',
  )
  await mod.exports.projectApi.downloadVideo('p1', 'c1')
  assert.deepEqual(browserOpened, [
    'https://api.example.com/api/v1/projects/p1/download?clip_id=c1&token=tok-xyz',
  ])
})

test('externalLinks uses @capacitor/browser when running inside Capacitor', async () => {
  const opened = []
  const file = path.join(ROOT, 'src/utils/externalLinks.tsx')
  const js = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, jsx: ts.JsxEmit.ReactJSX },
  }).outputText
  const mod = { exports: {} }
  runInSandbox(js, {
    exports: mod.exports,
    module: mod,
    console,
    window: { Capacitor: { isNativePlatform: () => true, getPlatform: () => 'android' } },
    require: (id) => {
      if (id === '../i18n') return { t: (k) => k }
      if (id === 'react-i18next') return { useTranslation() {} }
      if (id === 'react') return require('react')
      if (id === 'react/jsx-runtime') return require('react/jsx-runtime')
      if (id === '@capacitor/browser') return { Browser: { open: async (opts) => opened.push(opts.url) } }
      throw new Error(`Unexpected dependency: ${id}`)
    },
  }, { filename: file })

  await mod.exports.openExternalLink('https://autoclip.example.com')
  assert.deepEqual(opened, ['https://autoclip.example.com'])
})

test('mobile html, capacitor config, android network security config, and SettingsPage wiring exist', () => {
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8')
  assert.match(html, /viewport-fit=cover/)

  const capConfig = JSON.parse(fs.readFileSync(path.join(ROOT, 'capacitor.config.json'), 'utf8'))
  assert.equal(capConfig.appId, 'com.autoclip.studio')
  assert.equal(capConfig.appName, 'AutoClip Studio')
  assert.equal(capConfig.webDir, 'dist')
  assert.equal(capConfig.android?.allowMixedContent, false)

  const manifest = fs.readFileSync(path.join(ROOT, 'android/app/src/main/AndroidManifest.xml'), 'utf8')
  assert.match(manifest, /android:networkSecurityConfig="@xml\/network_security_config"/)
  assert.doesNotMatch(manifest, /android:usesCleartextTraffic="true"/)

  const nsc = fs.readFileSync(path.join(ROOT, 'android/app/src/main/res/xml/network_security_config.xml'), 'utf8')
  assert.match(nsc, /cleartextTrafficPermitted="false"/)
  assert.match(nsc, /<domain includeSubdomains="true">local<\/domain>/)

  const viteCfg = fs.readFileSync(path.join(ROOT, 'vite.config.ts'), 'utf8')
  assert.doesNotMatch(viteCfg, /@tauri-apps\/api\/dialog/)
  assert.match(viteCfg, /__AUTOCLIP_BACKEND_URL__/)

  const settingsSrc = fs.readFileSync(path.join(ROOT, 'src/pages/SettingsPage.tsx'), 'utf8')
  assert.match(settingsSrc, /BackendConnectionSetting/)
})
