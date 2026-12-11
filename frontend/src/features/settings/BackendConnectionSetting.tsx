import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { t } from '../../i18n'
import { Btn, Row } from '../../ui'
import { acToast } from '../../ui/toast'
import { apiConfigManager, normalizeBackendOrigin } from '../../utils/apiConfig'

type ProbeState =
  | { tone: 'idle'; text: string }
  | { tone: 'ok'; text: string }
  | { tone: 'error'; text: string }
  | { tone: 'accent'; text: string }

export default function BackendConnectionSetting() {
  useTranslation()
  const [urlInput, setUrlInput] = useState(() => apiConfigManager.getBackendOrigin?.() || '')
  const [tokenInput, setTokenInput] = useState(() => apiConfigManager.getAccessToken?.() || '')
  const [showToken, setShowToken] = useState(false)
  const [testing, setTesting] = useState(false)
  const [probe, setProbe] = useState<ProbeState>({ tone: 'idle', text: '' })
  const [activeBaseUrl, setActiveBaseUrl] = useState(() => apiConfigManager.getBaseUrl?.() || '/api/v1')
  const isCapacitor = Boolean(apiConfigManager.isCapacitor?.())

  useEffect(() => {
    const unsubscribe = apiConfigManager.addListener?.(() => {
      setActiveBaseUrl(apiConfigManager.getBaseUrl?.() || '/api/v1')
    })
    return () => {
      if (typeof unsubscribe === 'function') unsubscribe()
    }
  }, [])

  const handleSave = () => {
    const trimmed = urlInput.trim()
    if (trimmed && !normalizeBackendOrigin(trimmed)) {
      const msg = t('Invalid server URL. Use http:// or https:// (for example http://192.168.1.50:8000).')
      setProbe({ tone: 'error', text: msg })
      acToast.error(msg)
      return
    }
    try {
      const saved = apiConfigManager.setBackendConnection(trimmed, tokenInput)
      setUrlInput(saved.backendOrigin)
      setActiveBaseUrl(saved.baseUrl)
      setProbe({
        tone: 'ok',
        text: saved.backendOrigin
          ? t('Saved. API requests will target {{url}}.', { url: saved.baseUrl })
          : t('Saved. Using default relative API path (/api/v1).'),
      })
      acToast.success(t('Backend server connection saved'))
    } catch {
      const msg = t('Invalid server URL. Use http:// or https:// (for example http://192.168.1.50:8000).')
      setProbe({ tone: 'error', text: msg })
      acToast.error(msg)
    }
  }

  const handleReset = () => {
    const next = apiConfigManager.resetBackendConnection()
    setUrlInput(next.backendOrigin)
    setTokenInput('')
    setActiveBaseUrl(next.baseUrl)
    setProbe({ tone: 'idle', text: '' })
    acToast.info(t('Backend server connection reset'))
  }

  const handleTest = async () => {
    const trimmed = urlInput.trim()
    let targetOrigin = ''
    if (trimmed) {
      targetOrigin = normalizeBackendOrigin(trimmed)
      if (!targetOrigin) {
        setProbe({
          tone: 'error',
          text: t('Invalid server URL. Use http:// or https:// (for example http://192.168.1.50:8000).'),
        })
        return
      }
    } else {
      targetOrigin = apiConfigManager.getBackendOrigin?.() || ''
      if (isCapacitor && !targetOrigin) {
        setProbe({
          tone: 'error',
          text: t('Enter your AutoClip backend server URL first (for example http://192.168.1.50:8000 or an HTTPS tunnel URL).'),
        })
        return
      }
    }

    const apiBase = targetOrigin ? `${targetOrigin}/api/v1` : '/api/v1'
    const token = tokenInput.trim()
    const controller = typeof AbortController === 'function' ? new AbortController() : undefined
    const timer = controller ? window.setTimeout(() => controller.abort(), 8000) : undefined

    setTesting(true)
    setProbe({ tone: 'accent', text: t('Checking {{url}}...', { url: `${apiBase}/health/` }) })
    try {
      const healthResp = await fetch(`${apiBase}/health/`, {
        method: 'GET',
        ...(controller ? { signal: controller.signal } : {}),
      })
      if (!healthResp.ok) {
        setProbe({
          tone: 'error',
          text: t('Server responded with HTTP {{status}} on /api/v1/health/.', { status: healthResp.status }),
        })
        return
      }

      const healthJson = await healthResp.json().catch(() => null) as { version?: string } | null
      const authHeaders: Record<string, string> = token ? { Authorization: `Bearer ${token}` } : {}
      const authResp = await fetch(`${apiBase}/video-categories`, {
        method: 'GET',
        headers: authHeaders,
        ...(controller ? { signal: controller.signal } : {}),
      })

      if (authResp.status === 401) {
        setProbe({
          tone: 'error',
          text: t('Server is reachable, but Access Token is required or invalid (HTTP 401).'),
        })
        return
      }
      if (!authResp.ok) {
        setProbe({
          tone: 'error',
          text: t('Health check passed, but API probe returned HTTP {{status}}.', { status: authResp.status }),
        })
        return
      }

      const ver = healthJson?.version ? ` (v${healthJson.version})` : ''
      setProbe({
        tone: 'ok',
        text: token
          ? t('Connected and authenticated{{version}}.', { version: ver })
          : t('Connected{{version}}.', { version: ver }),
      })
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      setProbe({
        tone: 'error',
        text: t('Could not reach server: {{error}}', { error: message }),
      })
    } finally {
      if (timer !== undefined) window.clearTimeout(timer)
      setTesting(false)
    }
  }

  return (
    <Row
      stack
      label={t('Backend Server Connection')}
      hint={
        isCapacitor
          ? t('Connect this mobile app to your AutoClip backend running on a PC (run_studio.ps1 -Lan) or HTTPS tunnel.')
          : t('Optional remote AutoClip backend URL and access token. Leave URL empty to use the local /api/v1 endpoint.')
      }
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: 10, width: '100%', maxWidth: 520 }}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <label className="ac-note" htmlFor="backend-server-url-input">{t('Server URL')}</label>
          <input
            id="backend-server-url-input"
            data-testid="backend-server-url-input"
            type="url"
            className="ac-input ac-input--mono"
            placeholder="https://autoclip.example.com or http://192.168.1.50:8000"
            value={urlInput}
            onChange={(e) => setUrlInput(e.target.value)}
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
          />
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <label className="ac-note" htmlFor="backend-access-token-input">{t('Access Token (optional)')}</label>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
            <input
              id="backend-access-token-input"
              data-testid="backend-access-token-input"
              type={showToken ? 'text' : 'password'}
              className="ac-input ac-input--mono"
              placeholder={t('Matches AUTOCLIP_ACCESS_TOKEN on the server')}
              value={tokenInput}
              onChange={(e) => setTokenInput(e.target.value)}
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
            />
            <Btn size="sm" onClick={() => setShowToken((prev) => !prev)}>
              {showToken ? t('Hide') : t('Show')}
            </Btn>
          </div>
        </div>

        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
          <Btn size="sm" data-testid="backend-test-connection-btn" loading={testing} onClick={() => void handleTest()}>
            {t('Test Connection')}
          </Btn>
          <Btn size="sm" variant="cta" data-testid="backend-save-connection-btn" disabled={testing} onClick={handleSave}>
            {t('Save')}
          </Btn>
          <Btn size="sm" variant="text" data-testid="backend-reset-connection-btn" disabled={testing} onClick={handleReset}>
            {t('Reset')}
          </Btn>
        </div>

        {probe.text && (
          <div
            role="status"
            data-testid="backend-connection-status"
            className="ac-note"
            style={{ display: 'flex', alignItems: 'center', gap: 8, margin: 0 }}
          >
            <span
              className={`ac-dot ac-dot--${probe.tone === 'idle' ? 'muted' : probe.tone}`}
              aria-hidden="true"
            />
            <span>{probe.text}</span>
          </div>
        )}

        <p className="ac-note" style={{ margin: 0 }}>
          {t('Active API endpoint')}: <code className="ac-mono">{activeBaseUrl}</code>
        </p>
      </div>
    </Row>
  )
}
